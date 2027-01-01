// Each draw reads the film clock, world-space lens and stored splat index. Seeking
// to a frame selects the same objects and uniforms as rendering it in sequence.
import { Loop, uniformArray } from "three/tsl";
import { Color, DataTexture, FloatType, Matrix4, Quaternion, RedFormat, Vector3 } from "three/webgpu";
import { GpuSplats, SplatGenerator, SplatProjector, TSL, type AnySplatObject, type SplatGeneratorContext, type SplatModifier, type TslNode } from "@sparkjsdev/radix";
import { FX_LUMA, FX_NIGHT, FX_ON_SKY, builtSnowAt, fxDefGlows, fxMovesCapture, fxSkyAt, sceneLightAt, type SceneLight } from "./fxMath.ts";
import {
  builtSnowHaze, fxDissolveSplat, fxGradeSplat, fxNightSplat, fxNightStarSplat, fxQuatMul, fxRippleSplat, fxScanSplat,
  fxSnowFlakeSplat, fxSnowSettleSplat, fxUnrollSplat, type FxFields,
} from "./fx.tsl.ts";
import type { PlaceObject } from "./phone.ts";
import { snowBins } from "./snowDepth.ts";
import type { PieceLightState } from "./fitShade.ts";
import { SPILL_MAX, SPILL_SOFT, SPILL_WRAP } from "./lightBudget.ts";
import { patternSplat, volumetricEye } from "./morphlab/patterns.tsl.ts";
import { createMorphUniforms, morphMask, morphStyleColor } from "./morphlab/masks.tsl.ts";
import { createPatternUniforms, setMorphUniforms, setPatternUniforms, type PatternUniforms } from "./morphlab/uniforms.ts";
import { roofHeights, type AirMap } from "./air.ts";
import { weatherAt } from "./weatherMath.ts";
import { withoutSplats, type Formations } from "./formationDraw.ts";
import { fxWindow, type FxDef, type FxItem } from "./track.ts";

const { If, float, mat4, mix, step, uint, uniform, vec3, vec4 } = TSL;
const v3 = (v: readonly number[]) => vec3(v[0], v[1], v[2]);

type SpillSlot = Pick<PieceLightState["slots"][number], "sphere" | "span">;

/** Where a piece light comes nearest a splat at `position` (its point, or the nearest point of its line) and how far. */
export function spillReach({ sphere, span }: SpillSlot, position: TslNode) {
  const length = span.length().toVar();
  const k = position.sub(sphere.xyz).dot(span).div(length.mul(length).max(1e-12)).clamp(-1, 1);
  const nearest = sphere.xyz.add(span.mul(k)).toVar();
  const d = nearest.sub(position).length().toVar();
  return { length, nearest, d };
}

/**
 * A piece light's irradiance at power 1 on a splat at `position` facing `normal`, over the place's light ([spill]):
 * the shader of src/lightBudget.ts spillIrradiance, which test/spill.test.mts holds it to.
 */
export function spillIrradianceNode(slot: SpillSlot, position: TslNode, normal: TslNode,
  { length, nearest, d } = spillReach(slot, position)): TslNode {
  const soft2 = SPILL_SOFT * SPILL_SOFT;
  const at = slot.sphere.xyz, radius = slot.sphere.w, span = slot.span;
  const toward = nearest.sub(position).div(d.max(1e-6));
  // a point: the softened inverse square
  const v = at.sub(position);
  const r2 = v.dot(v).add(soft2), r3 = r2.mul(r2.sqrt());
  // a line: the closed form of a uniform line light, across it and along it
  const u = span.div(length.max(1e-6));
  const a = at.sub(span), b = at.add(span);
  const sa = a.sub(position).dot(u), sb = b.sub(position).dot(u);
  const h = a.sub(position).sub(u.mul(sa)).toVar();
  const hs2 = h.dot(h).add(soft2);
  const ra = hs2.add(sa.mul(sa)).sqrt(), rb = hs2.add(sb.mul(sb)).sqrt();
  const across = sb.div(rb).sub(sa.div(ra)).div(hs2), along = float(1).div(ra).sub(float(1).div(rb));
  const perMeter = float(1).div(length.mul(2).max(1e-6));
  const isLine = length.greaterThanEqual(1e-3);
  const irradiance = (m: TslNode) => isLine.select(
    m.dot(h).mul(across).add(m.dot(u).mul(along)).mul(perMeter), m.dot(v).div(r3));
  const e = irradiance(normal).mul(1 - SPILL_WRAP).add(irradiance(toward).mul(SPILL_WRAP)).max(0);
  const q = d.div(radius.max(1e-6)), q2 = q.mul(q);
  const fade = float(1).sub(q2.mul(q2)).max(0);
  return e.mul(fade.mul(fade));
}

/**
 * A splat's stored color (sRGB-encoded) lit by a gain on each channel: in linear light times 1 + the gain (held to
 * SPILL_MAX), a channel at or below zero as stored. src/lightBudget.ts spillColor is its twin.
 */
export function spillColorNode(stored: TslNode, gain: TslNode): TslNode {
  const rgb = stored.max(0);
  const linear = mix(rgb.div(12.92), rgb.add(0.055).div(1.055).pow(2.4), step(0.04045, rgb));
  const lit = linear.mul(gain.min(SPILL_MAX).add(1));
  const encoded = mix(lit.mul(12.92), lit.max(1e-9).pow(1 / 2.4).mul(1.055).sub(0.055), step(0.0031308, lit));
  return mix(encoded, stored, step(stored, vec3(0)));
}

/**
 * The pieces' shade (src/fitShade.ts) on a part of the scan that piece lights reach by `gain` on each channel: it keeps
 * the place's light off it, not the pieces' own, so (shade + gain) / (1 + gain), the gain held to SPILL_MAX.
 * src/lightBudget.ts spillShade is its twin.
 */
export function spillShadeNode(shade: TslNode, gain: TslNode): TslNode {
  const g = gain.min(SPILL_MAX);
  return g.add(shade).div(g.add(1));
}

/**
 * The gain a film's piece lights give the scan at `position`, on each channel, for spillShadeNode. The shade pass has
 * no splat normal, so it takes a surface facing each light: the most a splat there takes, and about a tenth more than
 * the spill's (70 % of it ignores the normal). The shade it sets, (s + g) / (1 + g), moves by under 1 % for that.
 */
export function spillGainNode(state: PieceLightState, position: TslNode): TslNode {
  const gain = vec3(0).toVar();
  for (const slot of state.slots) {
    const reach = spillReach(slot, position);
    const toward = reach.nearest.sub(position).div(reach.d.max(1e-6));
    gain.addAssign(slot.radiance.mul(spillIrradianceNode(slot, position, toward, reach)));
  }
  return gain;
}

// Like a night pick, add light even on a dark receiver. Fade to zero at the lamp's reach.
// The shade on a string bulb cuts the light above its rim. Rough splat normals get the same
// allowance as daylight spill.
export function nightPoolNode(sphere: TslNode, tint: TslNode, position: TslNode, normal: TslNode, wall?: TslNode, downReach?: number) {
  const v = sphere.xyz.sub(position), d2 = v.dot(v);
  const toward = v.div(d2.max(1e-6).sqrt());
  // Blend to the requested reach directly below the bulb. Squaring the cosine
  // keeps the transition smooth at the horizontal and leaves the ceiling alone.
  let radius = sphere.w;
  if (downReach !== undefined) {
    const down = toward.y.max(0);
    radius = mix(sphere.w, float(downReach), down.mul(down));
  }
  const q = d2.div(radius.mul(radius));
  const edge = q.oneMinus().max(0);
  const facing = normal.dot(toward).mul(1 - SPILL_WRAP).add(SPILL_WRAP);
  // Shaded bulbs reach full strength 30 degrees below horizontal and stop at horizontal.
  const shade = tint.w.mul(TSL.smoothstep(0, 0.5, toward.y).oneMinus()).oneMinus();
  const light = tint.xyz.mul(edge.mul(edge).div(q.mul(8).add(1)).mul(facing).mul(shade));
  // Keep full light on the stone. Allow 2 cm of scatter in splat centers behind the measured face.
  return wall ? light.mul(TSL.smoothstep(-0.02, 0, position.dot(wall.xyz).add(wall.w))) : light;
}

export function nightSpillNode(stored: TslNode, pool: TslNode, weight: TslNode, capture = stored) {
  // Estimate the original brightness from the darkened capture. For gray this inverts
  // nightDark exactly. Keep the texture of the scan and soften overlapping pools.
  const gray = FX_LUMA.reduce((sum, k, i) => sum + k * (FX_NIGHT.darkLumTint[i] + FX_NIGHT.darkBaseTint[i]), 0);
  const lum = stored.dot(v3(FX_LUMA)).div(mix(float(1), float(gray), weight)).clamp(0, 1);
  const light = pool.mul(-1.5).exp().oneMinus().mul(FX_NIGHT.pickSpillStrength * 1.6);
  const lift = light.mul(lum.add(FX_NIGHT.pickSpillLumBase)).mul(weight.mul(weight));
  // Snow laid down after night is still almost white. Reserve 20% of its remaining
  // range, measured before ordinary spill (which can itself take snow past white).
  const ceiling = capture.add(capture.oneMinus().max(0).mul(0.8));
  const base = mix(stored, stored.min(ceiling), weight);
  return base.add(lift.min(ceiling.sub(base).max(0)));
}

/**
 * The selected source already contains the ordered capture effects, including night. Each piece light multiplies a
 * splat's color, in linear light, by 1 + its tint times its irradiance there over the place's light ([spill];
 * src/lightBudget.ts spillIrradiance is this shader's twin and says why).
 */
export function spillOnCapture(source: AnySplatObject, state: PieceLightState): AnySplatObject {
  const cached = state.objects.get(source);
  if (cached) return cached;
  const generator = source.generator;
  const object = { ...source, generator: {
    bind: generator.bind,
    generateCovSplat(index: TslNode, ctx = SplatGenerator.context) {
      // Keep native covariance intact. Only the surface normal needs the shortest principal axis.
      const splat = generator.generateCovSplat ? undefined : generator.generateSplat!(index, ctx).toVar();
      const out = (splat ? GpuSplats.toCov(splat) : generator.generateCovSplat!(index, ctx)).toVar();
      const center = out.get("center");
      const position = ctx.objectToWorld.mul(vec4(center, 1)).xyz.toVar();
      const night = state.night;
      const capture = night && out.get("rgb").toVar();
      const samples = state.slots.map(slot => ({ slot, reach: spillReach(slot, position) }));
      const surfaceNormal = () => {
        const axis = GpuSplats.normalOf(splat ?? GpuSplats.fromCov(out));
        const facing = axis.dot(ctx.viewOrigin.sub(center)).lessThan(0).select(axis.negate(), axis);
        return ctx.objectToWorld.mul(vec4(facing, 0)).xyz.normalize().toVar();
      };
      If(samples.map(s => s.reach.d.lessThan(s.slot.sphere.w)).reduce((a, b) => a.or(b)), () => {
        const normal = surfaceNormal();
        const gain = vec3(0).toVar();
        for (const { slot, reach } of samples) {
          gain.addAssign(slot.radiance.mul(spillIrradianceNode(slot, position, normal, reach)));
        }
        // Only where a light reaches (a dark light leaves the stored color exactly as it was, below zero too).
        If(gain.x.max(gain.y).max(gain.z).greaterThan(0), () => {
          const stored = out.get("rgb").toVar();
          out.get("rgb").assign(spillColorNode(stored, gain));
        });
      });
      if (night) {
        const spheres = uniformArray(night.lamps.map(l => l.sphere), "vec4");
        const tints = uniformArray(night.lamps.map(l => l.tint), "vec4");
        If(night.weight.greaterThan(0), () => {
          const pool = vec3(0).toVar();
          for (const { low, high, first, count, wall, downReach } of night.bounds) {
            const inside = position.sub(low).min(high.sub(position));
            If(inside.x.min(inside.y).min(inside.z).greaterThan(0), () => {
              const normal = surfaceNormal();
              Loop({ start: first, end: first + count }, ({ i }) => {
                pool.addAssign(nightPoolNode(spheres.element(i), tints.element(i), position, normal, wall, downReach));
              });
            });
          }
          If(pool.x.max(pool.y).max(pool.z).greaterThan(0), () => {
            const stored = out.get("rgb").toVar();
            out.get("rgb").assign(nightSpillNode(stored, pool, night.weight, capture));
          });
        });
      }
      return out;
    },
  } };
  state.objects.set(source, object);
  return object;
}

/**
 * The scan as a pass draws it: wrapped in the film's piece lights, or itself when there are none ([gfx-idle]: a film
 * without lit pieces draws its captures untouched).
 */
export const withSpill = (source: AnySplatObject, kind: string, lights: PieceLightState | false | undefined): AnySplatObject =>
  lights && lights.slots.length && (kind === "capture" || kind === "added") ? spillOnCapture(source, lights) : source;

export const modifiersFor = (def: FxDef, place: number, file: number | PlaceObject["kind"]): FxItem[] =>
  def.items.filter(it => it.kind !== "fog" && it.kind !== "morph" && it.kind !== "formation" && it.kind !== "builtSnow" &&
    it.place === place && (file === 0 || file === "capture" || file === "added" || FX_ON_SKY.includes(it.kind)));

// snowbuild groups rows by millimeter of rise. The PLY stays a plain, fully grown surface.
export function snowDepths(comments: unknown, count: number) {
  const bins = snowBins(comments, count);
  if (!bins) {
    throw new Error("builtSnow needs a depth for each splat. Rebuild public/snow.ply with tools/snowbuild.py --install.");
  }
  const width = 2048, height = Math.max(1, Math.ceil(count / width));
  const data = new Float32Array(width * height);
  let offset = 0;
  bins.forEach((n, mm) => {
    data.fill(mm / 1000, offset, offset + n);
    offset += n;
  });
  const texture = new DataTexture(data, width, height, RedFormat, FloatType);
  texture.needsUpdate = true;
  return texture;
}

type SnowLayer = { weight: TslNode; depths?: DataTexture };

function applyItem(it: FxItem, i: TslNode, t: TslNode, cam: TslNode, key: TslNode, s: FxFields,
  pattern?: PatternUniforms, sector?: TslNode, modes?: number[], onSnow = false) {
  const t0 = float(it.t0);
  switch (it.kind) {
    case "pattern":
      if (!pattern) throw new Error("a pattern modifier needs its film uniforms");
      return patternSplat(modes ?? [it.mode], pattern, s, sector);
    case "dissolve":
      return fxDissolveSplat(i, t, t0, it.tBack, v3(it.anchor), float(it.speed), it.reach, it.minY, it.edge, key, s);
    case "scan":
      return fxScanSplat(i, t, t0, v3(it.from), v3(it.dir), float(it.speed), it.reach, it.depth, v3(it.low), v3(it.high), key, s);
    case "night":
      return fxNightSplat(t, it, key, s);
    case "snow":
      if (onSnow) return builtSnowHaze(t, cam, t0, it.grow, it.tMelt, it.melt, it.fog, s);
      return fxSnowSettleSplat(t, cam, t0, it.grow, it.tMelt, it.melt, it.fog, s);
    case "grade":
      return fxGradeSplat(t, t0, float(it.grow), float(it.tClear), float(it.clearS), it, s);
    case "unroll":
      return fxUnrollSplat(i, t, t0, v3(it.from), v3(it.dir), float(it.speed), float(it.lead), it.zone,
        it.twist, it.reach, key, s);
    case "ripple":
      return fxRippleSplat(t, t0, v3(it.anchor), float(it.speed), float(it.amp), it.wave, it.life, s);
  }
}

// Place matrices consist of translation, rotation and a single meters-per-unit scale.
// Convert once for the whole stack. Carry only the change in center back to object
// space so a stationary splat retains its stored center even on a translated scan.
export function createWorldModifier(items: FxItem[], glowKey: number, clock: TslNode,
  lens: TslNode, matrix: Matrix4, patterns?: ReadonlyMap<FxItem, PatternUniforms>, sectors?: ReadonlyMap<FxItem, TslNode>,
  modes?: number[], snow?: SnowLayer): SplatModifier {
  const orientation = new Quaternion();
  const scale = new Vector3();
  matrix.decompose(new Vector3(), orientation, scale);
  const world = mat4(matrix);
  const local = mat4(matrix.clone().invert());
  const q = vec4(...orientation.toArray());
  const inverseQ = vec4(...orientation.clone().conjugate().toArray());
  const key = float(glowKey);
  const windows = items.map(fxWindow);

  return splat => {
    const out = splat.toVar();
    const center = world.mul(vec4(splat.get("center"), 1)).xyz.toVar();
    const fields: FxFields = {
      pos: vec3(center).toVar(), scl: splat.get("scales").mul(scale.x).toVar(),
      quat: fxQuatMul(q, splat.get("quaternion")).toVar(),
      rgba: vec4(splat.get("rgb"), splat.get("opacity")).toVar(),
    };
    if (snow?.depths) {
      const i = splat.get("index"), width = uint(snow.depths.image.width);
      const depth = TSL.textureLoad(snow.depths, TSL.ivec2(i.mod(width), i.div(width)), 0).r;
      fields.pos.y.subAssign(depth.mul(snow.weight.oneMinus()));
    }
    const active = windows.map(([a, b], k) => patterns?.get(items[k])?.active ?? clock.greaterThan(a).and(clock.lessThan(b)));
    items.forEach((it, k) => {
      const pattern = patterns?.get(it);
      If(active[k], () => { applyItem(it, splat.get("index"), clock, lens, key, fields, pattern, sectors?.get(it), modes, !!snow); });
    });
    const whenActive = (writes: (it: FxItem) => boolean, write: () => void) => {
      const conditions = active.filter((_, k) => writes(items[k]));
      if (conditions.length) If(conditions.reduce((a, b) => a.or(b)), write);
    };
    const move = () => { out.get("center").addAssign(local.mul(vec4(fields.pos.sub(center), 0)).xyz); };
    if (snow?.depths) {
      move();
      fields.rgba.a.mulAssign(snow.weight);
    } else whenActive(it => fxMovesCapture(it.kind), move);
    whenActive(it => ["dissolve", "scan", "unroll"].includes(it.kind), () => {
      out.get("scales").assign(fields.scl.div(scale.x));
    });
    whenActive(it => it.kind === "unroll" || (it.kind === "pattern" && (!!it.layout || !!modes?.includes(0))),
      () => { out.get("quaternion").assign(fxQuatMul(inverseQ, fields.quat)); });
    out.get("rgb").assign(fields.rgba.rgb);
    out.get("opacity").assign(fields.rgba.a);
    return out;
  };
}

export type Fx = {
  extras: Extract<PlaceObject, { kind: "effect" }>[];
  install(layers: PlaceObject[][]): void;
  uninstall(layers: PlaceObject[][]): void;
  dispose(): void;
  trackReader(object: AnySplatObject): AnySplatObject;
  glowKey: number;
  glow: number;
  bindLight(setLight: (light: SceneLight) => void): void;
  update(t: number, lens: Vector3): void;
  morphObject(index: number, entry: PlaceObject): AnySplatObject;
  weather?(t: number): ReturnType<typeof weatherAt>;
  sky(t: number): { top: Color; low: Color; ground?: number } | null;
  glows: boolean;
};

function createMorphDraw(it: Extract<FxItem, { kind: "morph" }>, modes = [it.mask]) {
  const u = createMorphUniforms();
  const cached = new WeakMap<AnySplatObject, AnySplatObject>();
  const readers = [0, 1].map(() => new WeakMap<AnySplatObject["generator"], AnySplatObject["generator"]>());
  function objectFor(entry: PlaceObject) {
    const source = entry.object;
    const previous = cached.get(source);
    if (previous) return previous;
    const target = entry.place === it.to;
    const cache = readers[Number(target)];
    let generator = cache.get(source.generator);
    if (!generator) {
      generator = {
        bind: source.generator.bind,
        generateCovSplat(index, context = SplatGenerator.context) {
          const s = GpuSplats.covSplatOf(source.generator, index, context).toVar();
          // objectToWorld includes the survey, scale and the pair's entry * inverse(exit) unfolding.
          const p = context.objectToWorld.mul(vec4(s.get("center"), 1)).xyz.toVar();
          const { visible, edge } = morphMask(modes, u, p);
          s.get("opacity").mulAssign(target ? visible : visible.oneMinus());
          if (target) s.get("rgb").assign(morphStyleColor(u, s.get("rgb"), p, edge));
          return s;
        },
      };
      cache.set(source.generator, generator);
    }
    const object = { ...source, generator };
    cached.set(source, object);
    return object;
  }
  return { update: (t: number) => setMorphUniforms(u, it, t), objectFor };
}

// A stills session can compile extra modes once and select among them with the item's live uniforms.
export type FxModeSet = { pattern?: number[]; morph?: number[]; easePatternProgress?: (progress: number) => number };
export function createFx(def: FxDef, key: number, modes?: FxModeSet, formations?: Formations, air?: AirMap): Fx {
  const clock = uniform(0);
  const lens = uniform(new Vector3());
  const extras: Fx["extras"] = [];
  const draws: ((time: number) => void)[] = [];
  const generators = new Set<AnySplatObject["generator"]>();
  const trackReader = (object: AnySplatObject) => {
    generators.add(object.generator);
    return object;
  };
  // Only procedural flakes consult the measured roof. A covered outdoor road may
  // still carry a full layer of built snow. Restore open air above the roof.
  let roof: DataTexture | undefined;
  if (air) {
    const data = new Float32Array(air.open.length * 4);
    const top = roofHeights(air);
    for (let i=0; i<air.open.length; i++) {
      data[4*i] = air.open[i];
      data[4*i+1] = top[i];
    }
    roof = new DataTexture(data, air.nx, air.nz, undefined, FloatType);
    roof.needsUpdate = true;
  }
  let depths: DataTexture[] | undefined;
  let removed = false;
  const patterns = new Map<FxItem, PatternUniforms>();
  const morphs = new Map<number, ReturnType<typeof createMorphDraw>>();
  for (const [index, it] of def.items.entries()) {
    if (it.kind === "morph") {
      const morph = createMorphDraw(it, modes?.morph);
      morphs.set(index, morph);
      draws.push(morph.update);
      continue;
    }
    if (it.kind === "pattern") {
      const u = createPatternUniforms();
      setPatternUniforms(u, it, 0);
      patterns.set(it, u);
      draws.push(t => {
        setPatternUniforms(u, it, t);
        if (modes?.easePatternProgress) u.progress.value = modes.easePatternProgress(u.progress.value);
      });
      continue;
    }
    if (it.kind === "formation") continue; // it needs the scan: install
    let count: number;
    let generate;
    if (it.kind === "night" && it.stars) {
      const stars = it.stars;
      count = stars.count;
      generate = (i: TslNode) => fxNightStarSplat(i, clock, lens, float(it.t0), float(it.fall), it.tDawn,
        float(it.rise), float(stars.radius), float(key));
    } else if (it.kind === "snow" && it.flakes > 0) {
      count = it.flakes;
      generate = (i: TslNode) => fxSnowFlakeSplat(i, clock, lens, it.t0, float(it.grow), it.tMelt,
        it.melt, v3(it.box), float(it.ground));
    } else continue;
    const generator = { generateSplat(i: TslNode) {
      const { pos, scl, rgba } = generate(i);
      if (it.kind === "snow" && it.shelter && air && roof) {
        const xy = pos.xz.sub(TSL.vec2(air.x0, air.z0)).div(air.res);
        const texel = TSL.ivec2(xy.clamp(TSL.vec2(0), TSL.vec2(air.nx-1, air.nz-1)));
        const cell = TSL.textureLoad(roof, texel, 0);
        const blocked = cell.r.oneMinus().mul(TSL.smoothstep(0, .4, pos.y.sub(cell.g)).oneMinus());
        const opacity = rgba.a.mul(blocked.mul(it.shelter).oneMinus());
        return GpuSplats.Splat(pos, scl, vec4(0, 0, 0, 1), rgba.rgb, opacity, uint(i));
      }
      return GpuSplats.Splat(pos, scl, vec4(0, 0, 0, 1), rgba.rgb, rgba.a, uint(i));
    } };
    const extra = { kind: "effect" as const, place: it.place, visible: false, object: trackReader({ generator, count }) };
    const [a, b] = fxWindow(it);
    draws.push(t => { extra.visible = t > a && t < b; });
    extras.push(extra);
  }

  return {
    ...(def.items.some(it => it.kind === "fog") && { weather: (t: number) => weatherAt(def, t) }),
    extras, glows: fxDefGlows(def), glowKey: key, glow: def.glow, trackReader,
    bindLight(setLight) {
      const draw = (t: number) => setLight(sceneLightAt(def, t));
      draw(clock.value);
      draws.push(draw);
    },
    morphObject(index, entry) {
      const morph = morphs.get(index);
      if (!morph) throw new Error(`film frame names missing morph EFFECTS[${index}]`);
      return trackReader(morph.objectFor(entry));
    },
    install(layers) {
      const swapped = new Set<PlaceObject>(); // the captures whose reader the draws below set at every time
      for (const entry of layers.flat()) {
        if (entry.kind === "effect") continue;
        const isSnow = entry.kind === "added" && entry.source?.name === "snow.ply";
        const cue = isSnow && def.items.find(it => it.kind === "builtSnow" && it.place === entry.place);
        let snow: SnowLayer | undefined;
        if (entry.kind === "added" && cue && cue.kind === "builtSnow") {
          const texture = snowDepths(entry.data.meta.comments, entry.data.count);
          (depths ??= []).push(texture);
          const weight = uniform(0);
          snow = { weight, depths: texture };
          const envelope = { current: 0, at: (t: number) => builtSnowAt(cue, t, 1).weight };
          entry.snowWeight = envelope;
          draws.push(t => {
            weight.value = envelope.current = envelope.at(t);
            entry.visible = weight.value > 0;
          });
        } else if (isSnow) snow = { weight: float(1) };
        const items = modifiersFor(def, entry.place, entry.kind).filter(it => it.kind !== "pattern" || it.mode !== 0 || it.layout || modes?.pattern);
        if (!items.length && !snow?.depths) continue;
        const stored = entry.captured ??= entry.object;
        const volumes = items.filter(it => it.kind === "pattern" && (it.layout || modes?.pattern?.includes(0)));
        // The low index reads the original capture (including its SH and leaf remap).
        // The quotient selects a sector for each active volumetric layout in the ordered stack.
        const generator = volumes.length ? {
          bind: stored.generator.bind,
          generateSplat(index: TslNode, context: SplatGeneratorContext = SplatGenerator.context) {
            const count = uint(Math.max(1, stored.count));
            let copy = index.div(count);
            const sectors = new Map<FxItem, TslNode>();
            for (const it of volumes) {
              const u = patterns.get(it)!;
              const n = TSL.select(modes?.pattern ? u.active.and(u.volumetric) : u.active, uint(u.instanceCount), uint(1));
              sectors.set(it, copy.mod(n));
              copy = copy.div(n);
            }
            const eye = mat4(entry.matrix).mul(vec4(context.viewOrigin, 1)).xyz.toVar();
            for (let k = volumes.length - 1; k >= 0; k--) {
              const it = volumes[k], u = patterns.get(it)!;
              If(modes?.pattern ? u.active.and(u.volumetric) : u.active, () => { eye.assign(volumetricEye(eye, sectors.get(it), u)); });
            }
            const viewOrigin = mat4(entry.matrix.clone().invert()).mul(vec4(eye, 1)).xyz;
            const source = GpuSplats.splatOf(stored.generator, index.mod(count), { ...context, viewOrigin });
            return createWorldModifier(items, key, clock, lens, entry.matrix, patterns, sectors, modes?.pattern, snow)(source);
          },
        } : SplatGenerator.forArrays(entry.arrays, {
          remap: entry.leaves ? "indices" : undefined, modifiers: [createWorldModifier(items, key, clock, lens, entry.matrix, patterns, undefined, modes?.pattern, snow)],
        });
        const modified = { ...stored, generator };
        trackReader(modified);
        const counts = new Map([[1, modified]]);
        const active = items.map(it => {
          const p = patterns.get(it);
          if (p) return () => p.active.value;
          const [a, b] = fxWindow(it);
          return (t: number) => t > a && t < b;
        });
        swapped.add(entry);
        // An idle covariance capture uses its original reader, avoiding a round trip
        // through scales and quaternion. Both programs are built once and reused.
        draws.push(t => {
          if ((!snow?.depths || snow.weight.value === 1 || !entry.visible) && !active.some(on => on(t))) { entry.object = stored; return; }
          const copies = volumes.reduce((n, it) => {
            const u = patterns.get(it)!;
            return n * (u.active.value && u.volumetric.value ? u.instanceCount.value : 1);
          }, 1);
          // Radix locks an object's count in its collection. Count variants share one compiled generator.
          let object = counts.get(copies);
          if (!object) {
            object = { ...modified, count: stored.count * copies };
            counts.set(copies, object);
          }
          entry.object = object;
        });
      }
      const giving = new Map<Extract<PlaceObject, { kind: "capture" }>, { table: DataTexture; on(): boolean }[]>();
      for (const it of def.items) {
        if (it.kind !== "formation") continue;
        const capture = layers[it.place]?.find(entry => entry.kind === "capture");
        if (!capture || !formations) throw new Error(`graphic "${it.name}": a formation needs the engine's formations and the scan of place ${it.place}`);
        // The film's other effects reach the copies as they reach the scan, by the same stored index.
        const others = modifiersFor(def, it.place, 0).filter(other => other.kind !== "pattern");
        const reader = SplatGenerator.forArrays(capture.arrays, { remap: "indices",
          modifiers: others.length ? [createWorldModifier(others, key, clock, lens, capture.matrix)] : undefined });
        const formed = formations.draw(it, capture, reader);
        const extra = { kind: "effect" as const, place: it.place, visible: false, object: trackReader(formed.object) };
        draws.push(t => { extra.visible = formed.update(t); });
        extras.push(extra);
        const table = formed.taken;
        if (table) giving.set(capture, [...giving.get(capture) ?? [], { table, on: () => extra.visible }]);
      }
      // While a figure's splats are away the scan is drawn without them; before and after it is its own reader again.
      for (const [capture, figures] of giving) {
        const stored = capture.captured ??= capture.object;
        const without = new Map<AnySplatObject, Map<string, AnySplatObject>>();
        draws.push(() => {
          const whole = swapped.has(capture) ? capture.object : stored;
          const away = figures.filter(figure => figure.on()), key = figures.map(figure => +figure.on()).join("");
          if (!away.length) { capture.object = whole; return; }
          const made = without.get(whole) ?? new Map<string, AnySplatObject>();
          without.set(whole, made);
          if (!made.has(key)) made.set(key, trackReader(withoutSplats(whole, away.map(figure => figure.table))));
          capture.object = made.get(key)!;
        });
      }
      for (const extra of extras) {
        if (!layers[extra.place]) throw new Error(`an effect names place ${extra.place}, which this film does not have`);
        layers[extra.place].push(extra);
      }
    },
    uninstall(layers) {
      removed = true;
      for (const layer of layers) {
        for (let i = layer.length - 1; i >= 0; i--) {
          const entry = layer[i];
          if (entry.kind === "added") {
            entry.visible = true;
            delete entry.snowWeight;
          }
          if (entry.kind !== "effect") entry.object = entry.captured ?? entry.object;
          else if (extras.includes(entry)) layer.splice(i, 1);
        }
      }
      draws.length = 0;
    },
    dispose() {
      removed = true;
      // Radix weakly caches programs by generator. Dropping it doesn't call writer.dispose().
      // Free our private readers explicitly, never the shared capture readers. TSL uniforms
      // have no dispose method and go away with their draw closures and programs.
      for (const generator of generators) SplatProjector.dispose(generator);
      generators.clear();
      roof?.dispose();
      depths?.forEach(texture => texture.dispose());
      depths = undefined;
      draws.length = extras.length = 0;
      morphs.clear();
      patterns.clear();
    },
    update(t, camera) {
      if (removed) return;
      clock.value = t;
      lens.value.copy(camera);
      for (const draw of draws) draw(t);
    },
    sky(t) {
      const sky = fxSkyAt(def, t);
      return sky && { ...sky, top: new Color(...sky.top), low: new Color(...sky.low) };
    },
  };
}
