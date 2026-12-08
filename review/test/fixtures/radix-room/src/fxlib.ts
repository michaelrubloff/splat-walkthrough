// Each draw reads the film clock, world-space lens and stored splat index. Seeking
// to a frame selects the same objects and uniforms as rendering it in sequence.
import { Color, Matrix4, Quaternion, Vector3 } from "three/webgpu";
import { GpuSplats, SplatGenerator, TSL, type SplatModifier, type TslNode } from "@sparkjsdev/radix";
import { FX_ON_SKY, fxDefGlows, fxMovesCapture, fxSkyAt, fxUnitColor } from "./fxMath.ts";
import {
  fxDissolveSplat, fxNightSplat, fxNightStarSplat, fxQuatMul, fxRippleSplat, fxScanSplat,
  fxSnowFlakeSplat, fxSnowSettleSplat, fxUnrollSplat, type FxFields,
} from "./fx.tsl.ts";
import type { PlaceObject } from "./phone.ts";
import { fxWindow, type FxDef, type FxItem } from "./track.ts";

const { If, float, mat4, uint, uniform, vec3, vec4 } = TSL;
const v3 = (v: readonly number[]) => vec3(v[0], v[1], v[2]);

export const modifiersFor = (def: FxDef, place: number, fileIndex: number): FxItem[] =>
  def.items.filter(it => it.place === place && (fileIndex === 0 || FX_ON_SKY.includes(it.kind)));

function applyItem(it: FxItem, i: TslNode, t: TslNode, cam: TslNode, key: TslNode, s: FxFields) {
  const t0 = float(it.t0);
  switch (it.kind) {
    case "dissolve":
      return fxDissolveSplat(i, t, t0, it.tBack, v3(it.anchor), float(it.speed), it.reach, it.minY, it.edge, key, s);
    case "scan":
      return fxScanSplat(i, t, t0, v3(it.from), v3(it.dir), float(it.speed), it.reach, it.depth, v3(it.low), v3(it.high), key, s);
    case "night": {
      const p = it.pick;
      const zero = [0, 0, 0];
      return fxNightSplat(t, t0, it.fall, it.tDawn, it.rise, !!p, v3(fxUnitColor(p?.rgb ?? zero)),
        float(p?.tol ?? 0), p?.minY ?? 0, v3(p?.at ?? zero), !!p?.normal, v3(p?.normal ?? zero), p?.half ?? 0,
        v3(fxUnitColor(p?.lit ?? zero)), float(p?.gain ?? 0), p?.reach ?? 1, key, s);
    }
    case "snow":
      return fxSnowSettleSplat(t, cam, t0, it.grow, it.tMelt, it.melt, it.fog, s);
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
  lens: TslNode, matrix: Matrix4): SplatModifier {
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
    const active = windows.map(([a, b]) => clock.greaterThan(a).and(clock.lessThan(b)));
    items.forEach((it, k) => {
      If(active[k], () => { applyItem(it, splat.get("index"), clock, lens, key, fields); });
    });
    const whenActive = (writes: (it: FxItem) => boolean, write: () => void) => {
      const conditions = active.filter((_, k) => writes(items[k]));
      if (conditions.length) If(conditions.reduce((a, b) => a.or(b)), write);
    };
    whenActive(it => fxMovesCapture(it.kind), () => {
      out.get("center").addAssign(local.mul(vec4(fields.pos.sub(center), 0)).xyz);
    });
    whenActive(it => ["dissolve", "scan", "unroll"].includes(it.kind), () => {
      out.get("scales").assign(fields.scl.div(scale.x));
    });
    whenActive(it => it.kind === "unroll", () => { out.get("quaternion").assign(fxQuatMul(inverseQ, fields.quat)); });
    out.get("rgb").assign(fields.rgba.rgb);
    out.get("opacity").assign(fields.rgba.a);
    return out;
  };
}

export type Fx = {
  extras: Extract<PlaceObject, { kind: "effect" }>[];
  install(layers: PlaceObject[][]): void;
  update(t: number, lens: Vector3): void;
  sky(t: number): { top: Color; low: Color } | null;
  glows: boolean;
};

export function createFx(def: FxDef, key: number): Fx {
  const clock = uniform(0);
  const lens = uniform(new Vector3());
  const extras: Fx["extras"] = [];
  const draws: ((time: number) => void)[] = [];
  for (const it of def.items) {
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
      return GpuSplats.Splat(pos, scl, vec4(0, 0, 0, 1), rgba.rgb, rgba.a, uint(i));
    } };
    const extra = { kind: "effect" as const, place: it.place, visible: false, object: { generator, count } };
    const [a, b] = fxWindow(it);
    draws.push(t => { extra.visible = t > a && t < b; });
    extras.push(extra);
  }

  return {
    extras, glows: fxDefGlows(def),
    install(layers) {
      for (const entry of layers.flat()) {
        if (entry.kind === "effect") continue;
        const items = modifiersFor(def, entry.place, entry.file);
        if (!items.length) continue;
        const modifier = createWorldModifier(items, key, clock, lens, entry.matrix);
        const generator = SplatGenerator.forArrays(entry.arrays, {
          remap: entry.leaves ? "indices" : undefined, modifiers: [modifier],
        });
        const stored = entry.object;
        const modified = { ...stored, generator };
        const windows = items.map(fxWindow);
        // An idle covariance capture uses its original reader, avoiding a round trip
        // through scales and quaternion. Both programs are built once and reused.
        draws.push(t => { entry.object = windows.some(([a, b]) => t > a && t < b) ? modified : stored; });
      }
      for (const extra of extras) {
        if (!layers[extra.place]) throw new Error(`an effect names place ${extra.place}, which this film does not have`);
        layers[extra.place].push(extra);
      }
    },
    update(t, camera) {
      clock.value = t;
      lens.value.copy(camera);
      for (const draw of draws) draw(t);
    },
    sky(t) {
      const sky = fxSkyAt(def, t);
      return sky && { top: new Color(...sky.top), low: new Color(...sky.low) };
    },
  };
}
