import { NodeMaterial, QuadMesh, Vector2, Vector3, Vector4, type Node, type Texture } from "three/webgpu";
import {
  Fn, If, Loop, clamp, cross, dot, float, fract, int, max, min, mix, normalize, pow,
  screenCoordinate, screenSize, screenUV, smoothstep, step, texture, uniform, uniformArray, vec2, vec3, vec4,
} from "three/tsl";
import { QTAB } from "./camera-sim.ts";
import { bloomLodFor } from "./shape.ts";
import { tabWindow, type PhoneCam } from "./track.ts";

type Scalar = Node<"float">;
type Pair = Node<"vec2">;
type Triple = Node<"vec3">;
type Quat = Node<"vec4">;

// The quadVert pass covers the current target. Its fragment result is already in the intended color space.
export function fullScreenPass(fragment: Node<"vec4">) {
  const material = new NodeMaterial();
  material.depthTest = material.depthWrite = material.toneMapped = false;
  material.fragmentNode = fragment;
  return new QuadMesh(material) as QuadMesh & { material: NodeMaterial };
}

// qrot and qconj rotate a ray and invert a unit quaternion.
const qrot = (q: Quat, v: Triple) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));
const qconj = (q: Quat) => vec4(q.xyz.negate(), q.w);

// nlerpQ takes the short arc. qAt uses the same interpolation between samples.
const nlerpQ = (a: Quat, b: Quat, t: Scalar) =>
  normalize(mix(a, dot(a, b).lessThan(0).select(b.negate(), b), t));

// hash12 uses the same floating point hash in both passes.
const hash12 = (p: Pair) => {
  const v = fract(p.xyx.mul(0.1031));
  const p3 = v.add(dot(v, v.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
};

// gl_FragCoord in the GLSL noise and shutter jitter starts at the lower left.
const fragCoord = () => vec2(screenCoordinate.x, screenSize.y.sub(screenCoordinate.y));

// toLinear decodes each sampled channel before the sensor integrates it.
export const toLinear = (rgb: Triple) => {
  const c = max(rgb, 0);
  return mix(c.div(12.92), pow(c.add(0.055).div(1.055), 2.4), step(0.04045, c));
};

export function createSensorPass(cam: PhoneCam, width: number, height: number, reference: Texture,
  ref: [number, number], out: [number, number]) {
  const table = Array.from({ length: QTAB }, () => new Vector4(0, 0, 0, 1));
  const [t0, t1] = tabWindow(cam);
  const u = {
    tRef: texture(reference), refTan: uniform(new Vector2(...ref)), outTan: uniform(new Vector2(...out)),
    qTab: uniformArray(table, "vec4" as const), tabT0: uniform(t0), tabT1: uniform(t1),
    readout: uniform(cam.readout), exposure: uniform(cam.exposure), rsCorr: uniform(cam.rsCorrection),
    k1: uniform(cam.k1), ca: uniform(cam.ca), bloom: uniform(cam.bloom), bloomLod: uniform(bloomLodFor(width, height)),
    seed: uniform(0),
  };

  // qAt interpolates adjacent orientations within the readout and exposure window.
  const qAt = (t: Scalar) => {
    const f = clamp(t.sub(u.tabT0).div(u.tabT1.sub(u.tabT0)), 0, 1).mul(QTAB - 1);
    const i = int(min(f.floor(), QTAB - 2));
    return nlerpQ(u.qTab.element(i), u.qTab.element(i.add(1)), f.sub(float(i)));
  };

  // refUv maps an upward view ray to the top of the reference texture at v = 0.
  const refUv = (ray: Triple) => vec2(ray.x, ray.y.negate()).div(ray.z.negate()).div(u.refTan).mul(0.5).add(0.5);

  // sensorFrag main integrates ten shutter samples, then adds veiling glare from the reference mip chain.
  const quad = fullScreenPass(Fn(() => {
    const p = vec2(screenUV.x, screenUV.y.oneMinus()).mul(2).sub(1);
    const pd = p.mul(u.outTan);
    const r2 = dot(pd, pd).div(dot(u.outTan, u.outTan));
    const distort = u.k1.mul(r2).add(1);
    const rowT = screenUV.y.mul(u.readout);
    const qE = nlerpQ(qAt(u.readout.mul(0.5)), qAt(rowT), u.rsCorr);
    const qEi = qconj(qE);
    const jitter = hash12(fragCoord().add(u.seed.mul(17)));
    const acc = vec3(0).toVar();
    const centerRay = vec3(0).toVar();
    Loop(10, ({ i }) => {
      const tt = rowT.add(float(i).add(jitter).div(10).sub(0.5).mul(u.exposure));
      const qR = qAt(tt);
      for (const [ch, component] of (["r", "g", "b"] as const).entries()) {
        const cs = u.ca.mul(r2).mul(1 - ch).add(1);
        const d = normalize(vec3(pd.mul(distort).mul(cs), -1));
        const ray = qrot(qR, qrot(qEi, d));
        const c = toLinear(u.tRef.sample(refUv(ray)).level(float(0)).rgb);
        acc[component].addAssign(c[component]);
        if (ch === 1) If(i.equal(5), () => { centerRay.assign(ray); });
      }
    });
    const cu = refUv(centerRay);
    const g1 = toLinear(u.tRef.sample(cu).level(u.bloomLod.add(4)).rgb);
    const g2 = toLinear(u.tRef.sample(cu).level(u.bloomLod.add(6)).rgb);
    const glow = max(g1.mul(0.6).add(g2.mul(0.4)).sub(0.55), 0);
    return vec4(acc.div(10).add(glow.mul(u.bloom)), 1);
  })());
  return { quad, uniforms: u, table };
}

// vnoise interpolates the four hashes around a noise sample.
const vnoise = (p: Pair) => {
  const i = p.floor();
  const f = fract(p);
  const w = f.mul(f).mul(f.mul(-2).add(3));
  const a = mix(hash12(i), hash12(i.add(vec2(1, 0))), w.x);
  const b = mix(hash12(i.add(vec2(0, 1))), hash12(i.add(1)), w.x);
  return mix(a, b, w.y).mul(2).sub(1);
};

// luma weights linear detail and the encoded noise envelope.
const luma = (c: Triple) => dot(c, vec3(0.2126, 0.7152, 0.0722));

// toSrgb writes the transfer function explicitly.
const toSrgb = (rgb: Triple) => {
  const c = clamp(rgb, 0, 1);
  return mix(c.mul(12.92), pow(c, 1 / 2.4).mul(1.055).sub(0.055), step(0.0031308, c));
};

// shoulder compresses highlights above 0.88.
export const shoulder = (x: Scalar, bounded = false) => {
  const knee = float(0.88);
  const headroom = knee.oneMinus();
  // Some WebGPU drivers return non-finite tanh values for extreme hot points.
  // tanh(8) is already within 0.00000023 of white before scaling by headroom.
  const rise = x.sub(knee).div(headroom);
  return x.lessThan(knee).select(x, (bounded ? rise.min(8) : rise).tanh().mul(headroom).add(knee));
};

export function createIspPass(cam: PhoneCam, width: number, height: number, sensor: Texture, boundedHighlights = false) {
  const u = {
    tA: texture(sensor), texel: uniform(new Vector2(1 / width, 1 / height)), gain: uniform(1),
    wb: uniform(new Vector3(1, 1, 1)), sharpen: uniform(cam.sharpen), shading: uniform(cam.shading),
    noiseAmt: uniform(cam.noise), seed: uniform(0), aspect: uniform(new Vector2(1, height / width)),
  };
  // ispFrag main applies the luma mask, gains, lens shading, shoulder, grain and dither.
  const quad = fullScreenPass(Fn(() => {
    const sample = (uv: Pair) => u.tA.sample(uv).rgb;
    const c = sample(screenUV);
    const pair = (offset: Pair) => sample(screenUV.add(offset)).add(sample(screenUV.sub(offset)));
    const n4 = pair(vec2(u.texel.x, 0)).add(pair(vec2(0, u.texel.y)));
    const d4 = pair(u.texel).add(pair(vec2(u.texel.x, u.texel.y.negate())));
    const blur = c.mul(4).add(n4.mul(2)).add(d4).div(16);
    const detail = clamp(luma(c).sub(luma(blur)), -0.05, 0.05);
    const exposed = max(c.add(detail.mul(u.sharpen)), 0).mul(u.gain.mul(u.wb));
    const q = screenUV.mul(2).sub(1).mul(u.aspect);
    const r2 = dot(q, q).div(dot(u.aspect, u.aspect));
    const shaded = exposed.mul(u.shading.mul(pow(r2, 1.5)).oneMinus());
    const tone = (x: Scalar) => shoulder(x,boundedHighlights);
    const s = toSrgb(vec3(tone(shaded.r), tone(shaded.g), tone(shaded.b)));
    const y = luma(s);
    const sigma = u.noiseAmt.mul(y.oneMinus().mul(0.6).add(0.7))
      .mul(smoothstep(0, 0.06, y)).mul(smoothstep(0.92, 1, y).oneMinus());
    const px = fragCoord();
    const fine = hash12(px.add(u.seed.mul(131))).mul(2).sub(1);
    const blot = vnoise(px.div(1.7).add(u.seed.mul(19.3)));
    const nl = fine.mul(0.45).add(blot.mul(0.8)).mul(sigma);
    const nc = vec2(vnoise(px.div(2.3).add(u.seed.mul(7.1)).add(50)),
      vnoise(px.div(2.3).add(u.seed.mul(5.3)).add(90))).mul(sigma).mul(0.35);
    const noise = vec3(nc.x, nc.x.add(nc.y).mul(-0.5), nc.y).add(nl);
    const dither = hash12(px.mul(1.37).add(u.seed)).sub(0.5).div(255);
    return vec4(clamp(s.add(noise).add(dither), 0, 1), 1);
  })());
  return { quad, uniforms: u };
}
