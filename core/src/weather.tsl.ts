import * as THREE from "three/webgpu";
import { Discard, Fn, If, Loop, Var, cameraProjectionMatrixInverse, float, mix, mrt, screenUV, smoothstep, step, struct, texture, texture3D, uniform, vec2, vec3, vec4 } from "three/tsl";
import { Splats, SplatProjection, SplatRenderer } from "@sparkjsdev/radix";
import { flatAir, roofHeights, type AirMap } from "./air.ts";
import { AIR, blurLod, gaussian, glowGrid, noiseCube, scaleHeight, type Weather } from "./weatherMath.ts";
import { fullScreenPass, toLinear } from "./camera-sim.tsl.ts";
import { FX_NIGHT } from "./fxMath.ts";
import type { Sky } from "./glow.tsl.ts";
import type { Engine } from "./phone.ts";

export const WEATHER_METHOD = "splat-walkthrough-phone-depth";
export type WeatherPass = ReturnType<typeof makeWeather>;

export function weatherProblem(e: Engine) {
  if (e.gpu.backend === "webgl2") return "WebGL2 has no splat depth output for fog. Use WebGPU.";
  if (e.layers.length > 1) return "Fog cannot span several places.";
  if (e.fit || e.hasGraphics) return `This film has ${e.fit ? "fitted graphics" : "graphics"}. Fog cannot be drawn with graphics. Remove the fog or the graphics.`;
}

export function skyLimit(meters: Float32Array) {
  return meters.length ? AIR.skyFraction * meters.sort()[Math.floor(meters.length / 100)] : 1e30;
}

function skyDistance(e: Engine) {
  const sky = e.layers[0].find(entry => entry.kind === "sky");
  if (!sky) return 1e30;
  const { bundle } = Splats.get(sky.data);
  const p = new THREE.Vector3();
  const distances = new Float32Array(sky.leaves?.length ?? sky.data.count);
  let n = 0;
  for (let i = 0; i < distances.length; i++) {
    Splats.loadCenter(bundle, sky.leaves?.[i] ?? i, p);
    const d = p.applyMatrix4(sky.matrix).length();
    if (Number.isFinite(d) && d > 0) distances[n++] = d;
  }
  return skyLimit(distances.subarray(0, n));
}

// The projection registry is global. Each renderer keeps its own threshold across resizes.
const thresholds = new WeakMap<THREE.Object3D, ReturnType<typeof threshold>>();
const threshold = (meters: number) => uniform(meters);
const skyFrom = Fn(builder => thresholds.get(builder.object)!);
const clipPoint = () => vec4(vec2(screenUV.x, screenUV.y.oneMinus()).mul(2).sub(1), 0.5, 1);

function registerDepth() {
  if (SplatProjection.names().includes(WEATHER_METHOD)) return;
  const { vertex, fragment } = SplatProjection.get("ewa");
  SplatProjection.define(WEATHER_METHOD, {
    extends: "ewa",
    varyings: { axial: "float" },
    vertex: { placeCorner(ctx) {
      vertex.placeCorner(ctx);
      ctx.out.get("axial").assign(vertex.center(ctx).z.negate());
    } },
    fragment(ctx) {
      const alpha = fragment.alpha({ ...ctx, distanceSquared: fragment.distanceSquared(ctx) }).min(1).toVar();
      If(alpha.lessThan(ctx.params.minAlpha), () => { Discard(); });
      const ray = cameraProjectionMatrixInverse.mul(clipPoint()).xyz.normalize();
      const d = ctx.varyings.axial.div(ray.z.negate()).max(1e-5).toVar();
      const moments = vec3(d, float(1).div(d), d.greaterThan(skyFrom()).select(1, 0));
      return { output: SplatProjection.weighted(ctx.varyings.rgb, alpha), splatDepth: SplatProjection.weighted(moments, alpha) };
    },
  });
}

// Red estimates the distant component's contribution to green. Refine once after
// subtracting the foreground's contribution to red. Empty coverage belongs to sky.
// What is left of red is the sky's own share. Under AIR.skyShareFloor of red it is
// mostly half-float rounding. Holding it there moves the distance by that share at most.
export function splitDepth(red: number, green: number, blue: number, alpha: number) {
  const place = Math.max(0, Math.min(1, alpha - blue));
  const first = place / Math.max(1e-6, green);
  const inverse = green - blue * blue / Math.max(1e-6, red * AIR.skyShareFloor, red - first * place);
  return { sky: 1 - alpha + blue, distance: place / Math.max(1e-6, inverse) };
}

/** splitDepth in the shader: the share that is not sky and its distance. */
export function splitNode(red: Scalar, green: Scalar, blue: Scalar, alpha: Scalar) {
  const place = alpha.sub(blue).clamp().toVar();
  const first = place.div(green.max(1e-6));
  const rest = red.sub(first.mul(place)).max(red.mul(AIR.skyShareFloor)).max(1e-6);
  const inverse = green.sub(blue.mul(blue).div(rest));
  return { place, distance: place.div(inverse.max(1e-6)).toVar() };
}

function airTexture(map: AirMap) {
  const roof = roofHeights(map);
  const values = new Uint16Array(4 * map.ground.length);
  for (let i = 0; i < map.ground.length; i++) {
    values[4 * i] = THREE.DataUtils.toHalfFloat(map.ground[i]);
    values[4 * i + 1] = THREE.DataUtils.toHalfFloat(map.open[i]);
    values[4 * i + 2] = THREE.DataUtils.toHalfFloat(map.under[i] ?? 65504);
    values[4 * i + 3] = THREE.DataUtils.toHalfFloat(roof[i]);
  }
  const tex = new THREE.DataTexture(values, map.nx, map.nz, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

type Scalar = THREE.Node<"float">;
type RGB = THREE.Node<"vec3">;
type Pair = THREE.Node<"vec2">;

export const coverNode = (open: Scalar, thinning: number = AIR.coverThinning) =>
  open.oneMinus().mul(thinning).oneMinus();

export const openNode = (open: Scalar, roof: Scalar, y: Scalar) =>
  mix(open, 1, smoothstep(0, AIR.roofFade, y.sub(roof)));

export const tintNode = (covered: RGB, open: RGB, openness: Scalar, local: RGB) =>
  mix(mix(covered, open, openness), local, AIR.local);

export const skyFogNode = (y: Scalar, amount: Scalar) =>
  amount.mul(AIR.skyDepth).div(y.max(0).add(AIR.horizon));

export function skyTailNode(height: Scalar, y: Scalar, scale: Scalar, low: Scalar) {
  const up = (h: Scalar) => height.mul(-1).div(h).exp().mul(h);
  const column = up(scale).add(up(scale.mul(AIR.tailHeight)).mul(AIR.tail));
  return column.mul(AIR.density).mul(low).div(y.max(1e-6));
}

export function surroundingNode(rgb: RGB, alpha: Scalar, air: RGB) {
  const captured = toLinear(rgb.div(alpha.max(1e-6)));
  return mix(air, captured, alpha.clamp());
}

export function blurLodNode(loss: Scalar, maxLod: number) {
  // Ease in the resolution offset over the first mip so clear air stays sharp.
  const base = loss.mul(AIR.blur);
  return base.add(base.min(1).mul(maxLod - AIR.blur)).max(0);
}

export const fogNode = (d: Scalar, reach: Scalar, amount: Scalar) =>
  d.div(reach).sub(AIR.fogStart).max(0).pow(AIR.fogPower).mul(amount);

export const fogReachNode = (depth: Scalar, reach: Scalar) =>
  depth.pow(1 / AIR.fogPower).add(AIR.fogStart).mul(reach);

export function densityNode(y: Scalar, d: Scalar, bank: Scalar, body: Scalar, scale: Scalar, low: Scalar) {
  const h = scale.mul(bank.mul(AIR.bankVariation).add(1));
  const exponent = y.mul(-1).div(h);
  const rho = exponent.exp().mul(body.mul(AIR.bodyVariation).add(1))
    .add(exponent.div(AIR.tailHeight).exp().mul(AIR.tail));
  return rho.mul(d.div(AIR.fade).min(1)).mul(AIR.density).mul(low);
}

export function tailNode(a: Scalar, slope: Scalar, length: Scalar, scale: Scalar, low: Scalar) {
  const b = a.add(slope.mul(length)).max(0);
  const integral = (h: Scalar) => {
    const span = a.sub(b).abs().div(h);
    const mean = span.lessThan(1e-4).select(1, span.mul(-1).exp().oneMinus().div(span.max(1e-6)));
    return length.mul(a.min(b).mul(-1).div(h).exp()).mul(mean);
  };
  return integral(scale).add(integral(scale.mul(AIR.tailHeight)).mul(AIR.tail)).mul(AIR.density).mul(low);
}

function encode(value: RGB) {
  const c = value.max(0);
  return mix(c.mul(12.92), c.pow(1 / 2.4).mul(1.055).sub(0.055), step(0.0031308, c));
}

export function composeNode(scan: RGB, coverage: Scalar, bg: RGB, local: RGB, below: Scalar,
  weight: Scalar, through: Scalar, light: RGB, halo: Scalar) {
  const background = mix(bg, encode(local), below.mul(weight));
  const over = scan.add(background.mul(coverage.oneMinus()));
  const scattered = local.sub(AIR.haloThreshold).max(0).mul(halo).mul(through.oneMinus());
  return encode(toLinear(over).mul(through).add(light).add(scattered));
}

// The scan averaged onto a small grid, then blurred twice. Every size fills the same cells.
function makeSurroundings(color: THREE.Texture, ref: THREE.RenderTarget, width: number, height: number) {
  const grid = glowGrid(ref.width, ref.height, width, height);
  const target = () => new THREE.RenderTarget(grid.width, grid.height, {
    type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
  });
  const cells = target(), across = target(), local = target(), wide = target();
  const texel = vec2(1 / grid.width, 1 / grid.height);
  const average = fullScreenPass(Fn(() => {
    const taps = Array.from({ length: AIR.glowTaps }, (_, i) => (i + 0.5) / AIR.glowTaps - 0.5);
    const sum = vec4(0).toVar();
    for (const x of taps) for (const y of taps) {
      sum.addAssign(texture(color, screenUV.add(texel.mul(vec2(x, y)))).level(float(grid.lod)));
    }
    return sum.div(taps.length ** 2);
  })());
  const blur = (source: THREE.RenderTarget, sigma: number, x: number, y: number) => fullScreenPass(Fn(() => {
    const read = (k: number) => texture(source.texture, screenUV.add(texel.mul(vec2(k * x, k * y)))).level(float(0));
    const [center, ...side] = gaussian(sigma);
    const sum = read(0).mul(center).toVar();
    side.forEach((weight, i) => sum.addAssign(read(i + 1).add(read(-i - 1)).mul(weight)));
    return sum;
  })());
  const steps: [THREE.RenderTarget, ReturnType<typeof fullScreenPass>][] = [
    [cells, average],
    [across, blur(cells, grid.local, 1, 0)], [local, blur(across, grid.local, 0, 1)],
    [across, blur(local, grid.wide, 1, 0)], [wide, blur(across, grid.wide, 0, 1)],
  ];
  return {
    local: local.texture, wide: wide.texture, steps,
    render(renderer: Engine["renderer"]) {
      for (const [to, quad] of steps) {
        renderer.setRenderTarget(to);
        quad.render(renderer);
      }
    },
    dispose() {
      for (const [, quad] of steps) quad.material.dispose();
      for (const to of [cells, across, local, wide]) to.dispose();
    },
  };
}

function volumeTexture() {
  const n = AIR.cube;
  const tile = new THREE.Data3DTexture(noiseCube(), n, n, n);
  tile.format = THREE.RedFormat;
  tile.wrapS = tile.wrapT = tile.wrapR = THREE.RepeatWrapping;
  tile.minFilter = tile.magFilter = THREE.LinearFilter;
  tile.needsUpdate = true;
  return tile;
}

function makeWeather(e: Engine) {
  const map = e.air ?? flatAir(0);
  const air = airTexture(map);
  const { renderer, rtRef } = e;
  const width = e.rtA?.width ?? rtRef.width, height = e.rtA?.height ?? rtRef.height;
  const softest = blurLod(width, height);
  const scan = new THREE.RenderTarget(rtRef.width, rtRef.height, {
    type: THREE.HalfFloatType, depthBuffer: false, count: 2, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
  });
  const [color, depth] = scan.textures;
  color.name = "output";
  depth.name = "splatDepth";
  depth.generateMipmaps = false;
  depth.magFilter = depth.minFilter = THREE.NearestFilter;
  const surroundings = makeSurroundings(color, rtRef, width, height);
  const outputs = SplatRenderer.blendOutputs(mrt({ output: vec4(0), splatDepth: vec4(0) }));
  for (const attachment of scan.textures) outputs.setClearColor(attachment.name, 0, 0);

  const inverse = uniform(new THREE.Matrix4()), rotation = uniform(new THREE.Matrix4());
  const zenith = uniform(new THREE.Color()), horizon = uniform(new THREE.Color()), ground = uniform(1);
  const half = new THREE.RenderTarget(Math.ceil(rtRef.width / 2), Math.ceil(rtRef.height / 2), {
    type: THREE.HalfFloatType, count: 2, depthBuffer: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
  });
  half.textures[0].name = "surface";
  half.textures[1].name = "beyond";
  const tile = volumeTexture();
  const eye = uniform(new THREE.Vector3()), wind = uniform(new THREE.Vector3());
  const roadWeight = uniform(0), amount = uniform(0), reach = uniform(1), low = uniform(0), scale = uniform(1), halo = uniform(0);
  const open = uniform(new THREE.Vector3()), covered = uniform(new THREE.Vector3());
  const rain = uniform(0), wet = uniform(0), sun = uniform(0), time = uniform(0);
  const rayAtPixel = () => rotation.mul(vec4(inverse.mul(clipPoint()).xyz, 0)).xyz.normalize().toVar();
  const depthAt = (uv: Pair) => {
    const m = texture(depth, uv).level(float(0)).toVar();
    return splitNode(m.r, m.g, m.b, m.a);
  };
  const field = (p: RGB) => texture(air, p.xz.sub(vec2(map.x0, map.z0))
    .div(vec2(map.nx * map.res, map.nz * map.res))).level(float(0)).toVar();
  const noise = (p: RGB) => texture3D(tile, p.add(0.5).div(AIR.cube), float(0)).r.mul(2).sub(1);
  const picture = (lod: Scalar) => texture(color, screenUV).level(lod).toVar();
  const surrounding = (light: THREE.Texture) => {
    const c = texture(light, screenUV).level(float(0)).toVar();
    return vec4(surroundingNode(c.rgb, c.a, open), c.a);
  };
  const around = () => mix(surrounding(surroundings.local), surrounding(surroundings.wide), AIR.wideShare).toVar();
  const fog = (d: Scalar) => fogNode(d, reach, amount);
  const floorDistance = (ray: RGB) => {
    const toFloor = (p: RGB) => eye.y.sub(field(p).r).max(0).div(ray.y.negate().max(1e-6));
    return toFloor(eye.add(ray.mul(toFloor(eye)))).toVar();
  };

  // RGB is the accumulated in-scattering. Alpha is the light still transmitted.
  // A sky ray integrates its remaining exponential columns to infinity. A
  // downward ray through uncovered road ends at the local floor instead.
  function integrate(ray: RGB, distance: Scalar, local: RGB, sky: boolean) {
    const limit = distance.min(AIR.march).toVar();
    const shape = fogNode(distance, reach, float(1));
    const depth = (sky ? mix(skyFogNode(ray.y, float(1)), shape, smoothstep(AIR.roadStart, AIR.roadFull, ray.y.negate())) : shape).toVar();
    const totalFog = depth.mul(amount).toVar();
    const last = float(0).toVar(), priorFog = float(0).toVar();
    const light = vec3(0).toVar(), through = float(1).toVar();
    const scatter = (mist: Scalar, fogChange: Scalar, height: Scalar, openness: Scalar) => {
      const tau = mist.add(fogChange.mul(coverNode(openness))).toVar();
      const absorbed = tau.negate().exp().oneMinus().toVar();
      const tint = tintNode(covered, open, openness, local);
      const shade = mix(AIR.shadeLow, AIR.shadeHigh, height.div(scale.mul(AIR.scaleDivisor)).clamp());
      const lit = tint.mul(mix(1, shade, mist.div(tau.max(1e-6))));
      light.addAssign(lit.mul(through).mul(absorbed));
      through.mulAssign(absorbed.oneMinus());
    };
    Loop(AIR.steps, ({ i }) => {
      const next = float(i).add(1).div(AIR.steps).pow(AIR.stepPower).mul(limit).toVar();
      const d = last.add(next).mul(0.5).toVar();
      const p = eye.add(ray.mul(d)).toVar();
      const cell = field(p);
      const height = p.y.sub(cell.r).max(0).toVar();
      const bank = noise(vec3(p.x, 0, p.z).div(AIR.bankSize));
      const body = noise(p.sub(wind).div(vec3(AIR.bodySize, AIR.bodyHeight, AIR.bodySize)));
      const mist = densityNode(height, d, bank, body, scale, low).mul(next.sub(last)).toVar();
      const pathFog = fog(next).min(totalFog).toVar();
      scatter(mist, pathFog.sub(priorFog), height, openNode(cell.g, cell.a, p.y).toVar());
      priorFog.assign(pathFog);
      last.assign(next);
    });
    const p = eye.add(ray.mul(limit)).toVar();
    const cell = field(p);
    const height = p.y.sub(cell.r).max(0).toVar();
    const mistTo = (d: Scalar) => tailNode(height, ray.y, d.sub(limit), scale, low);
    let tail: Scalar = mistTo(distance);
    if (sky) {
      tail = ray.y.greaterThanEqual(0).select(skyTailNode(height, ray.y, scale, low), tail);
    }
    const allMist = tail.toVar(), priorMist = float(0).toVar();
    const openness = openNode(cell.g, cell.a, p.y).toVar();
    // Fog and mist both take the cover they pass through, not the cover at the end of the march.
    // The mist keeps its closed form, and each step takes its part of it.
    If(allMist.add(totalFog.sub(priorFog)).greaterThan(1e-4), () => {
      const end = (sky ? fogReachNode(depth, reach).max(AIR.farEnd) : distance).toVar();
      Loop(AIR.farSteps, ({ i }) => {
        const next = float(i).add(1).div(AIR.farSteps).pow(AIR.stepPower).mul(end.sub(limit)).add(limit).toVar();
        const q = eye.add(ray.mul(last.add(next).mul(0.5))).toVar();
        const under = field(q);
        openness.assign(openNode(under.g, under.a, q.y));
        const pathFog = fog(next).min(totalFog).toVar();
        const mistEnd = sky ? ray.y.greaterThanEqual(0).select(next, next.min(distance)) : next;
        const pathMist = mistTo(mistEnd.toVar()).min(allMist).toVar();
        scatter(pathMist.sub(priorMist).max(0).toVar(), pathFog.sub(priorFog).max(0), height, openness);
        priorFog.assign(pathFog);
        priorMist.assign(pathMist);
        last.assign(next);
      });
    });
    scatter(allMist.sub(priorMist).max(0).toVar(), totalFog.sub(priorFog).max(0), height, openness);
    return vec4(light, through);
  }

  const result = struct({ surface: "vec4", beyond: "vec4" }, "WeatherLight");
  const march = () => {
    const { distance, place } = depthAt(screenUV);
    const ray = rayAtPixel(), local = around().rgb;
    const surface = vec4(0, 0, 0, 1).toVar(), beyond = vec4(0, 0, 0, 1).toVar();
    If(place.greaterThan(0), () => { surface.assign(integrate(ray, distance, local, false)); });
    If(place.lessThan(1), () => {
      const end = ray.y.lessThan(0).select(floorDistance(ray), float(AIR.march));
      beyond.assign(integrate(ray, end, local, true));
    });
    return result(surface, beyond);
  };
  const sample = Var(Fn(march)());
  const volume = fullScreenPass(vec4(0));
  volume.material.fragmentNode = mrt({ surface: sample.get("surface"), beyond: sample.get("beyond") });

  const composite = fullScreenPass(Fn(() => {
    const ray = rayAtPixel();
    const { place, distance } = depthAt(screenUV);
    const size = vec2(half.width, half.height);
    const cell = screenUV.mul(size).sub(0.5).floor().add(0.5);
    const nearest = distance.toVar(), farthest = distance.toVar();
    const mixed = float(0).toVar();
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const uv = cell.add(vec2(x, y)).clamp(vec2(0.5), size.sub(0.5)).div(size);
      const neighbor = depthAt(uv);
      nearest.assign(nearest.min(neighbor.distance));
      farthest.assign(farthest.max(neighbor.distance));
      // Bilinear taps must have integrated both components used at this pixel.
      const missing = neighbor.place.equal(1).and(place.lessThan(1)).or(neighbor.place.equal(0).and(place.greaterThan(0)));
      mixed.assign(missing.select(1, mixed));
    }
    const surface = vec4(0).toVar(), beyond = vec4(0).toVar();
    const edge = farthest.greaterThan(nearest.mul(AIR.edgeRatio)).or(mixed.greaterThan(0));
    If(edge, () => {
      const exact = march();
      surface.assign(exact.get("surface"));
      beyond.assign(exact.get("beyond"));
    }).Else(() => {
      surface.assign(texture(half.textures[0], screenUV).level(float(0)));
      beyond.assign(texture(half.textures[1], screenUV).level(float(0)));
    });

    const c = picture(float(0)), local = around();
    const sky = mix(horizon, zenith, ray.y.clamp().pow(FX_NIGHT.skyZenithPow));
    const bg = mix(sky, horizon.mul(ground), ray.y.mul(-FX_NIGHT.skyGroundSlope).clamp());
    const airLight = mix(beyond, surface, place).toVar();
    const below = smoothstep(AIR.roadStart, AIR.roadFull, ray.y.negate());
    const lod = blurLodNode(fog(distance).negate().exp().oneMinus(), softest);
    const soft = picture(lod);
    const scanColor = mix(c.rgb, soft.rgb.mul(c.a.div(soft.a.max(1e-5))), edge.select(0, place));
    const rgb = composeNode(scanColor, c.a, bg, local.rgb, below, roadWeight, airLight.a, airLight.rgb, halo.mul(local.a)).toVar();
    // Optional depth treatments. Keep rain fragments in front of the measured
    // surface, wet only the floor band and attenuate low sunlight under cover.
    If(wet.add(sun).greaterThan(0), () => {
      const p = eye.add(ray.mul(distance.min(200))).toVar();
      const terrain = field(p);
      const skyShare = openNode(terrain.g, terrain.a, p.y);
      const floor = smoothstep(.06, .32, p.y.sub(terrain.r).abs()).oneMinus().mul(below).mul(place);
      const sheen = ray.y.abs().oneMinus().clamp().pow(4);
      const ripple = noise(vec3(p.x.mul(7), p.z.mul(16), time.mul(1.8))).mul(.18).add(.82);
      const glazed = rgb.mul(.72).add(encode(local.rgb).mul(sheen).mul(ripple).mul(.48));
      rgb.assign(mix(rgb, glazed, floor.mul(wet).mul(skyShare)));
      const facing = ray.x.mul(.8685).add(ray.y.mul(.1597)).sub(ray.z.mul(.4692)).max(0);
      const shaft = facing.pow(10).mul(.32).add(.06).mul(distance.div(20).clamp().mul(place).add(place.oneMinus()));
      rgb.addAssign(vec3(1, .58, .24).mul(shaft).mul(sun).mul(skyShare));
    });
    If(rain.greaterThan(0), () => {
      // Three projected curtains at distinct distances. Only a traversed, open
      // portion contributes. Animate vertical streaks in world space for exact seeks.
      for (const d of [1.7, 4.6, 9.2]) {
        const drop = eye.add(ray.mul(d)).toVar();
        const sky = field(drop);
        const above = openNode(sky.g, sky.a, drop.y);
        const through = smoothstep(d-.2, d+.2, distance).mul(place).add(place.oneMinus());
        const streak = noise(drop.add(vec3(0, time.mul(8), 0)).mul(vec3(125, 6, 125)));
        const mask = smoothstep(.68, .96, streak).mul(through).mul(above).mul(rain);
        rgb.addAssign(vec3(.22, .25, .28).mul(mask));
      }
    });
    return vec4(rgb, 1);
  })());
  const quads = [volume, composite];
  return {
    scan, rtRef, half, quads, surroundings,
    prepare() {
      renderer.setRenderTarget(scan);
      renderer.setClearColor(0, 0);
      renderer.setMRT(outputs);
    },
    pass(w: Weather, sky?: Sky) {
      eye.value.copy(e.refCam.position);
      wind.value.set(w.u[0], 0, w.u[1]).multiplyScalar(w.t * w.drift);
      roadWeight.value = w.low || w.amount ? w.weight : 0;
      amount.value = w.amount * w.weight;
      reach.value = w.reach;
      low.value = w.low * w.weight;
      scale.value = scaleHeight(w);
      halo.value = w.halo;
      rain.value = (w.rain ?? 0)*w.weight;
      wet.value = (w.wet ?? 0)*w.weight;
      sun.value = (w.sun ?? 0)*w.weight;
      time.value = w.t;
      open.value.fromArray(w.color ?? map.airOpen);
      covered.value.fromArray(w.color ?? map.airCovered);
      inverse.value.copy(e.refCam.projectionMatrixInverse);
      rotation.value.extractRotation(e.refCam.matrixWorld);
      if (sky) {
        zenith.value.copy(sky.top);
        horizon.value.copy(sky.low);
        ground.value = sky.ground ?? FX_NIGHT.skyGroundScale;
      } else {
        zenith.value.setHex(e.clear, THREE.LinearSRGBColorSpace);
        horizon.value.copy(zenith.value);
        ground.value = 1;
      }
      surroundings.render(renderer);
      renderer.setRenderTarget(half);
      volume.render(renderer);
      renderer.setRenderTarget(rtRef);
      composite.render(renderer);
    },
    dispose() {
      for (const q of quads) q.material.dispose();
      surroundings.dispose();
      half.dispose();
      tile.dispose();
      air.dispose();
      scan.dispose();
    },
  };
}

export function ensureWeather(e: Engine): WeatherPass {
  if (e.weather?.rtRef === e.rtRef) return e.weather;
  registerDepth();
  if (!thresholds.has(e.splats)) thresholds.set(e.splats, threshold(skyDistance(e)));
  e.weather?.dispose();
  return e.weather = makeWeather(e);
}
