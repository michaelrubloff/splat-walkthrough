import * as THREE from "three/webgpu";
import { Fn, cameraPosition, cubeTexture, float, mix, normalWorld, positionWorld, positionWorldDirection,
  reflect, texture, uniform, vec3, vec4 } from "three/tsl";
import { gradeColorNode, nightColor, snowCold, snowHazeColor, snowSurfaceWeights } from "./fx.tsl.ts";
import type { Grade, SceneLight } from "./fxMath.ts";
import type { RGB, V3 } from "./gfxPlan.ts";
import { drawInOrder, drawPlace, type Engine } from "./phone.ts";

export type { SceneLight };

/** Surveyed ground diffuse, calibrated against the scan's white street markings. */
export const groundDiffuseLight = (light: THREE.Node<"vec3">) => mix(vec3(0.88, 0.90, 0.94), light, 0.56);

const PROBE_SIZE = 64;
const probeTarget = (size: number) => new THREE.CubeRenderTarget(size, { type: THREE.HalfFloatType,
  colorSpace: THREE.NoColorSpace, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
  magFilter: THREE.LinearFilter });

/** Renders the six faces. A coverage bake clears to transparent and leaves out the film's sky: alpha is the scan. */
async function bakeTarget(e: Engine, at: V3, place: number, size: number, coverage: boolean) {
  if (e.gpu.backend !== "webgpu") throw new Error("scan lighting requires WebGPU");
  const target = probeTarget(size);
  const cube = new THREE.CubeCamera(Math.min(0.01, e.refCam.near), e.refCam.far, target);
  cube.coordinateSystem = e.renderer.coordinateSystem;
  cube.updateCoordinateSystem();
  cube.position.fromArray(at);
  cube.updateMatrixWorld(true);
  try {
    for (const [face, camera] of cube.children.entries()) {
      target.texture.mipmapsAutoUpdate = face === 5;
      await drawPlace(e, camera as THREE.Camera, place, coverage ? { target, face, coverage } : { target, face });
    }
    if (e.disposed) throw new Error("the phone renderer is disposed");
    return target;
  } catch (error) {
    target.dispose();
    throw error;
  }
}

/** Faces use Three's cube orientation, including the WebGPU X flip on lookup. */
export async function bakeProbe(e: Engine, at: V3, place: number, size = PROBE_SIZE): Promise<THREE.CubeTexture> {
  const target = await bakeTarget(e, at, place, size, false);
  (e.probeTargets ??= new Set()).add(target);
  return target.texture;
}

// ---- calibrated light: the probe's irradiance, scaled so a 0.85 white matches the scan's own whites ----

/**
 * A probe, its cosine-weighted irradiance as L2 spherical harmonics, and the place's gain for each channel; `drawn` is
 * the white as the renderer draws it (drawnWhite), the gain's target, when the white's probe saw enough of it; `white`
 * the target in stored values (drawn, else the adjusted sheet color or level).
 */
export type FitLight = { probe: THREE.CubeTexture; sh: Float32Array; gain: V3; drawn?: V3; white?: V3 };
/** src/place.json measured.white: the scan's whites (tools/placesheet.py). */
export type WhitePatch = { level: number; at: V3; normal: V3; rgb?: V3 };
/** src/place.json measured.whites: local whites spread over the scan (tools/placesheet.py). */
export type LocalWhite = WhitePatch & { rgb: V3; area: number; clipped: boolean };

export const WHITE_REACH = 20; // meters: the farthest a piece looks for its local white
const WHITE_FACING = Math.cos(Math.PI / 3); // the white's normal within 60 degrees of the piece's main facing
const WHITE_TIE = 1; // meters: an unclipped white this much farther than a clipped one still wins

/**
 * The local white a piece at `at` calibrates against: the nearest within 20 m whose normal is within 60 degrees of
 * the piece's main facing (any normal for a piece without one, such as an arrow), an unclipped one preferred over a
 * clipped one less than a meter nearer. None in reach: undefined (the place's white then).
 */
export function nearestWhite(whites: readonly LocalWhite[], at: V3, facing: V3 | undefined): LocalWhite | undefined {
  const unit = (v: V3) => { const n = Math.hypot(...v) || 1; return v.map(c => c / n); };
  const face = facing && unit(facing);
  const reach = whites.map(w => ({ w, d: Math.hypot(w.at[0] - at[0], w.at[1] - at[1], w.at[2] - at[2]) }))
    .filter(({ w, d }) => d <= WHITE_REACH
      && (!face || unit(w.normal).reduce((sum, c, i) => sum + c * face[i], 0) >= WHITE_FACING - 1e-9))
    .sort((a, b) => a.d - b.d);
  if (!reach.length) return undefined;
  return (reach.find(({ w, d }) => !w.clipped && d <= reach[0].d + WHITE_TIE) ?? reach[0]).w;
}
export const WHITE_ALBEDO = 0.85;
export const WHITE_PROBE_OUT = 0.1; // meters: how far out along its normal a white's own probe stands

/**
 * Where a white's calibration probe stands: 0.1 m out along its normal. Its `at` is the patch's center, on the
 * surface, where the surface's own splats straddle the probe and fill much of the half it faces with the white's own
 * color: at Chambers' tiled wall they made 40 % of the irradiance there, and the gain came out about a third low.
 * Beyond them the probe sees the light the surface gets, as a piece standing in front of it does.
 */
export function whiteProbeAt(white: { at: V3; normal: V3 }): V3 {
  const length = Math.hypot(...white.normal) || 1;
  return white.at.map((c, i) => c + WHITE_PROBE_OUT * white.normal[i] / length) as V3;
}

/**
 * The world direction (unit) of a probe texel as read back: face in Three's order (+X, -X, +Y, -Y, +Z, -Z of the
 * hardware cube, which WebGPU lookups reach with x negated), col from the left, row from the first in memory. These
 * are the directions three's WebGPU CubeCamera (fov -90) renders into each texel.
 */
export function cubeTexelDirection(face: number, col: number, row: number, size: number): V3 {
  const s = (2 * (col + 0.5)) / size - 1, t = (2 * (row + 0.5)) / size - 1;
  const d: V3 = face === 0 ? [-1, -t, -s] : face === 1 ? [1, -t, s] : face === 2 ? [-s, 1, t]
    : face === 3 ? [-s, -1, -t] : face === 4 ? [-s, -t, 1] : [s, -t, -1];
  const n = Math.hypot(...d);
  return [d[0] / n, d[1] / n, d[2] / n];
}

// Real L2 harmonics (Y00, Y1-1, Y10, Y11, Y2-2, Y2-1, Y20, Y21, Y22), and the cosine lobe's band factors over pi,
// so a uniform radiance of 1 gives an irradiance of 1.
const shBasis = (x: number, y: number, z: number) => [0.282095, 0.488603 * y, 0.488603 * z, 0.488603 * x,
  1.092548 * x * y, 1.092548 * y * z, 0.315392 * (3 * z * z - 1), 1.092548 * x * z, 0.546274 * (x * x - y * y)];
const SH_BAND = [1, 2 / 3, 2 / 3, 2 / 3, 1 / 4, 1 / 4, 1 / 4, 1 / 4, 1 / 4];
const SKY_ALPHA = 0.05;
/** A probe texel's solid angle, up to a constant. */
const texelWeight = (col: number, row: number, size: number) => {
  const s = (2 * (col + 0.5)) / size - 1, t = (2 * (row + 0.5)) / size - 1;
  const r2 = 1 + s * s + t * t;
  return 1 / (r2 * Math.sqrt(r2));
};

/**
 * Cosine-weighted irradiance of a probe as 27 floats (nine RGB coefficients). faces: six RGBA faces as read back
 * (cubeTexelDirection), size texels square. A texel the scan does not cover (alpha < 0.05) above the horizon is `sky`.
 */
export function irradianceSH(faces: Float32Array[], size: number, sky: RGB): Float32Array {
  const acc = new Float64Array(27);
  let total = 0;
  for (let face = 0; face < 6; face++) {
    const data = faces[face];
    for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
      const weight = texelWeight(col, row, size);
      const [x, y, z] = cubeTexelDirection(face, col, row, size);
      const k = (row * size + col) * 4;
      const color = data[k + 3] < SKY_ALPHA && y > 0 ? sky : data.subarray(k, k + 3);
      const basis = shBasis(x, y, z);
      for (let m = 0; m < 9; m++) for (let c = 0; c < 3; c++) acc[m * 3 + c] += color[c] * basis[m] * weight;
      total += weight;
    }
  }
  const sh = new Float32Array(27);
  for (let m = 0; m < 9; m++) for (let c = 0; c < 3; c++) {
    sh[m * 3 + c] = (acc[m * 3 + c] * 4 * Math.PI / total) * SH_BAND[m];
  }
  return sh;
}

const DRAWN_CONE = Math.cos(Math.PI / 3); // the white's probe looks back at it within 60 degrees
const decodeSrgb = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const encodeSrgb = (l: number) => l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;

/**
 * The white as the renderer draws it, seen from its probe (whiteProbeAt), in the probe's own values: the texels within
 * 60 degrees of the way back to the surface, each by its solid angle and coverage, averaged in linear light and encoded
 * again. The film's sensor decodes these sRGB values before it blends them, so a camera a few meters away sees tiles and
 * grout, or paint and cracks, mixed that way. The renderer blends every splat there, darker and bluer ones too:
 * Queensboro's stop line is drawn at [0.711, 0.721, 0.792] where its sheet's `rgb` (the median of its brightest
 * low-saturation splats) says [0.907, 0.912, 0.961]. Undefined where the scan covers less than half of that view.
 */
export function drawnWhite(faces: Float32Array[], size: number, normal: V3): V3 | undefined {
  const length = Math.hypot(...normal) || 1;
  const back = normal.map(c => -c / length);
  const linear = [0, 0, 0];
  let covered = 0, total = 0;
  for (let face = 0; face < 6; face++) for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
    const d = cubeTexelDirection(face, col, row, size);
    if (d[0] * back[0] + d[1] * back[1] + d[2] * back[2] < DRAWN_CONE) continue;
    const weight = texelWeight(col, row, size), k = (row * size + col) * 4, alpha = faces[face][k + 3];
    total += weight;
    if (!(alpha > 0)) continue;
    // Read back premultiplied: the surface's own color is the texel over its coverage.
    for (let c = 0; c < 3; c++) linear[c] += weight * alpha * decodeSrgb(Math.max(0, faces[face][k + c] / alpha));
    covered += weight * alpha;
  }
  return covered >= 0.5 * total ? linear.map(v => encodeSrgb(v / covered)) as V3 : undefined;
}

/** Irradiance (over pi) on a surface facing n, from irradianceSH's coefficients. */
export function evalIrradiance(sh: Float32Array, n: V3): RGB {
  const length = Math.hypot(...n) || 1;
  const basis = shBasis(n[0] / length, n[1] / length, n[2] / length);
  return [0, 1, 2].map(c => Math.max(0, basis.reduce((sum, b, m) => sum + sh[m * 3 + c] * b, 0)));
}

const luminance = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** The factor that brings a 0.85 white facing `normal`, lit by `sh`, to the measured white's luminance. */
export function lightGain(sh: Float32Array, normal: V3, level: number): number {
  return level / (WHITE_ALBEDO * luminance(evalIrradiance(sh, normal)));
}

/**
 * The gain for each channel: with the white's measured color, the one that brings a 0.85 white facing its normal to
 * that color (so a probe tinted by blue sky still gives the scan's own white); without it (an older sheet), lightGain
 * on every channel.
 */
export function whiteGain(sh: Float32Array, white: Omit<WhitePatch, "at"> & { at?: V3 }): V3 {
  if (!white.rgb) {
    const gain = lightGain(sh, white.normal, white.level);
    return [gain, gain, gain];
  }
  const irradiance = evalIrradiance(sh, white.normal), rgb = white.rgb;
  return [0, 1, 2].map(c => rgb[c] / (WHITE_ALBEDO * irradiance[c])) as V3;
}

/** Emitted luminance of an opal lightbox, relative to the scan's reference white, in linear light. */
export const FACE_GLOW = 4;
/** Minimum tube output in the film's stored color units, also used without a reference white. */
export const UNCALIBRATED_BACKLIGHT = 0.90;

/** The lamp produces its own light. The fitted material adds what the unpowered face reflects separately. */
export function backlight(light: THREE.CubeTexture | FitLight | undefined, glow = FACE_GLOW): number {
  const white = light && "sh" in light && light.white ? luminance(light.white.map(decodeSrgb)) : 0;
  const minimumWhite = decodeSrgb(UNCALIBRATED_BACKLIGHT) / FACE_GLOW;
  return encodeSrgb(glow * Math.max(minimumWhite, white));
}

/** The shader twin of evalIrradiance: nine RGB coefficients and a unit normal. */
export function irradianceNode(sh: THREE.Node<"vec3">[], n: THREE.Node<"vec3">): THREE.Node<"vec3"> {
  const { x, y, z } = n;
  const terms: [THREE.Node<"float">, number][] = [[float(1), 0.282095], [y, 0.488603], [z, 0.488603], [x, 0.488603],
    [x.mul(y), 1.092548], [y.mul(z), 1.092548], [z.mul(z).mul(3).sub(1), 0.315392], [x.mul(z), 1.092548],
    [x.mul(x).sub(y.mul(y)), 0.546274]];
  return terms.map(([basis, scale], m) => sh[m].mul(basis.mul(scale))).reduce((sum, term) => sum.add(term)).max(0);
}

/**
 * What a calibrated probe shows where the scan is empty, by the irradiance's rule: a texel with alpha < 0.05 above the
 * horizon is the sky; elsewhere the scan's own color (black where it is empty below the horizon).
 */
export const probeFill = (texel: THREE.Node<"vec4">, dir: THREE.Node<"vec3">, sky: THREE.Node<"vec3">) =>
  texel.a.lessThan(SKY_ALPHA).and(dir.y.greaterThan(0)).select(sky, texel.rgb);

/** The fill shader: the coverage probe looked up in direction `dir`, empty sky filled. */
export const probeFillNode = (coverage: THREE.CubeTexture, dir: THREE.Node<"vec3">, sky: THREE.Node<"vec3">) =>
  vec4(probeFill(cubeTexture(coverage, dir, float(0)), dir, sky), 1);

/** Does the film draw something behind the scan (a background color or sky), as the probes of bakeProbe show? */
const drawsBackground = (e: Engine) => !!(e.skyDay ?? e.bgSky) || e.clear !== 0;

/**
 * A calibrated piece's reflection cube: what a camera at `at` sees. With a film background, a bake like bakeProbe's;
 * otherwise the coverage probe with its empty sky filled (probeFill), drawn face by face into a new cube.
 */
async function reflectionTarget(e: Engine, at: V3, place: number, coverage: THREE.CubeRenderTarget, sky: RGB) {
  if (drawsBackground(e)) return bakeTarget(e, at, place, coverage.width, false);
  const target = probeTarget(coverage.width);
  const cube = new THREE.CubeCamera(0.01, 10, target);
  cube.position.fromArray(at);
  cube.updateMatrixWorld(true);
  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthTest: false, depthWrite: false,
    toneMapped: false, fog: false, blending: THREE.NoBlending });
  material.colorNode = probeFillNode(coverage.texture, positionWorldDirection, uniform(new THREE.Vector3(...sky)));
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  box.position.fromArray(at);
  const scene = new THREE.Scene().add(box);
  try {
    await drawInOrder(e, async () => {
      const r = e.renderer, mrt = r.getMRT();
      r.setMRT(null);
      try {
        cube.update(r, scene); // six faces in the probe's orientation; mipmaps after the last
      } finally {
        r.setMRT(mrt);
      }
    });
    if (e.disposed) throw new Error("the phone renderer is disposed");
    return target;
  } catch (error) {
    target.dispose();
    throw error;
  } finally {
    box.geometry.dispose();
    material.dispose();
  }
}

async function readFaces(e: Engine, target: THREE.CubeRenderTarget): Promise<Float32Array[]> {
  const size = target.width, faces: Float32Array[] = [];
  for (let face = 0; face < 6; face++) {
    const data = await e.renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size, 0, face);
    faces.push(data instanceof Uint16Array ? Float32Array.from(data, v => THREE.DataUtils.fromHalfFloat(v))
      : Float32Array.from(data as ArrayLike<number>));
  }
  return faces;
}

async function bakeIrradiance(e: Engine, at: V3, place: number, sky: RGB) {
  const target = await bakeTarget(e, at, place, PROBE_SIZE, true);
  try {
    const faces = await readFaces(e, target);
    return { target, faces, sh: irradianceSH(faces, target.width, sky) };
  } catch (error) {
    target.dispose();
    throw error;
  }
}

type WhiteSample = { raw: V3; center: number; drawn?: V3; white: V3 };
type Calibration = WhiteSample & { gain: V3; scale?: V3 };
export class WhiteGainError extends Error {}
// Recorded RGB gains span 1.166 to 2.600. Allow fourfold headroom on either side, rounded outward.
const PLACE_GAIN_MIN = 0.25, PLACE_GAIN_MAX = 12;
// Cache the sample, but check its raw channels against the current place before limiting them.
const gains = new WeakMap<Engine, Map<string, Promise<WhiteSample>>>();

/**
 * Aim for the white as drawn. Where a local probe sees too little of it, adjust the sheet color by the place's
 * drawn-to-sheet ratio if known. Limit color correction to 25 % either side of the luminance gain.
 */
export async function placeGain(e: Engine, place: number, white: WhitePatch, skyLevel: number,
  local?: { field: string; reference: V3; scale?: V3 }): Promise<Calibration> {
  const byKey = gains.get(e) ?? new Map<string, Promise<WhiteSample>>();
  gains.set(e, byKey);
  const scale = local?.scale;
  const key = JSON.stringify([place, white.level, white.at, white.normal, white.rgb ?? null, skyLevel, scale]);
  let pending = byKey.get(key);
  if (!pending) {
    pending = (async () => {
      const { target, faces, sh } = await bakeIrradiance(e, whiteProbeAt(white), place, [skyLevel, skyLevel, skyLevel]);
      target.dispose();
      const drawn = drawnWhite(faces, target.width, white.normal);
      const rgb = drawn ?? (scale && white.rgb ? white.rgb.map((v, c) => v * scale[c]) as V3 : white.rgb);
      const raw = whiteGain(sh, { ...white, rgb });
      const center = rgb ? lightGain(sh, white.normal, luminance(rgb)) : raw[0];
      const targetWhite: V3 = rgb ?? [white.level, white.level, white.level];
      return { raw, center, drawn, white: targetWhite };
    })();
    byKey.set(key, pending);
    pending.catch(() => { if (byKey.get(key) === pending) byKey.delete(key); });
  }
  const sample = await pending; // renderer and readback errors propagate unchanged
  const { raw, center } = sample;
  let reason: string | undefined;
  if (!raw.every(v => Number.isFinite(v) && v > 0)) {
    reason = "the scan probe gives a nonpositive or nonfinite gain in a color channel";
  } else if (local) {
    const ratios = raw.map((v, c) => v / local.reference[c]);
    if (!ratios.every(r => r >= 0.25 && r <= 4)) {
      reason = `gain [${ratios.map(v => v.toFixed(3)).join(", ")}] relative to measured.white is outside 0.25x to 4x`;
    }
  } else if (!raw.every(v => v >= PLACE_GAIN_MIN && v <= PLACE_GAIN_MAX)) {
    reason = `gain [${raw.map(v => v.toFixed(3)).join(", ")}] is outside ${PLACE_GAIN_MIN}x to ${PLACE_GAIN_MAX}x`;
  }
  if (reason) {
    if (byKey.get(key) === pending) byKey.delete(key);
    throw new WhiteGainError(`src/place.json: ${local?.field ?? "measured.white"} at [${white.at}]: ${reason}`
      + (local ? "" : "; run python -I tools/placesheet.py again"));
  }
  const limited = raw.map(v => Math.min(1.25 * center, Math.max(0.75 * center, v))) as V3;
  return { ...sample, gain: limited, scale: sample.drawn ? undefined : scale };
}

/**
 * A piece's light calibrated against a white of the scan (the place's, or a local one: nearestWhite): its probe at
 * `at`, read back once for its irradiance, where open sky counts as bright as the place's white `skyLevel` (an open
 * sky is at least as bright as the whitest surface it lights). The gain comes from a probe 0.1 m in front of the white
 * (whiteProbeAt), once per white, and brings a 0.85 white there to the white as drawn (placeGain). Its reflections see
 * that sky too, or the film's own background when it draws one (reflectionTarget).
 */
export async function bakeLight(e: Engine, at: V3, place: number, white: WhitePatch,
  skyLevel = white.level, calibration?: Calibration): Promise<FitLight> {
  const { gain, drawn, white: local } = calibration ?? await placeGain(e, place, white, skyLevel);
  const sky: RGB = [skyLevel, skyLevel, skyLevel];
  const { target: coverage, sh } = await bakeIrradiance(e, at, place, sky);
  let reflection: THREE.CubeRenderTarget;
  try {
    reflection = await reflectionTarget(e, at, place, coverage, sky);
  } finally {
    coverage.dispose();
  }
  (e.probeTargets ??= new Set()).add(reflection);
  return { probe: reflection.texture, sh, gain, ...(drawn ? { drawn } : {}), white: local };
}

type Scalar = THREE.Node<"float">;
export type FitSurface = {
  materials: THREE.NodeMaterial[]; // a worn surface and its unworn twin share lighting
  albedo: THREE.Node<"vec3">; emission: THREE.Node<"vec3">; roughness: Scalar; metalness: Scalar;
  clock: ReturnType<typeof uniform<"float", number>>; elementMask: boolean;
  rustproof?: boolean; // glass and plastic: the rust treatment leaves it alone
  flicker?: FlickerHook;
};
/** How a surface takes the flicker treatment's gain (0.24..1, flickerGain): a lightbox puts it on one tube, not its whole face. */
export type FlickerHook = (emission: THREE.Node<"vec3">, gain: THREE.Node<"float">) => THREE.Node<"vec3">;
// Treatments are composed at build time, before Three compiles the material.
export const fitSurfaces = new WeakMap<THREE.Material, FitSurface>();
const rgb = (v: RGB) => vec3(v[0], v[1], v[2]);
const scalar = (v: number | Scalar) => typeof v === "number" ? float(v) : v;
export type FitMaterialOptions = {
  haloOnly?: boolean; // no physical surface when this piece's light is switched off
  wearRivets?: boolean; // a smooth sheet has patchy wear without a regular pattern of fasteners
  map?: THREE.Texture; color: RGB; roughness: number | Scalar; metalness: number | Scalar; emissive?: RGB; seeThrough?: boolean;
  albedoNode?: THREE.Node<"vec3">; emissionNode?: THREE.Node<"vec3">; elementMask?: boolean; trim?: RGB;
  rustproof?: boolean; // glass and plastic: the rust treatment leaves it alone (a screen's face)
  flicker?: FlickerHook; // the flicker treatment's gain goes here in place of dimming the whole emission
  prelit?: boolean; // Albedo already includes measured illumination. The probe supplies reflections.
};

export type FitMaterialFactory = (o: FitMaterialOptions) => THREE.MeshBasicNodeMaterial;

/**
 * A fitted surface lit by a probe. With a FitLight, diffuse is the albedo times the probe's irradiance (spherical
 * harmonics) times the gain, and reflections are the probe times the gain; with a bare cube, slim-guide's light.
 */
export function fittedMaterial(o: FitMaterialOptions, light: THREE.CubeTexture | FitLight) {
  const calibrated = "sh" in light ? {
    sh: Array.from({ length: 9 }, (_, m) => uniform(new THREE.Vector3().fromArray(light.sh, m * 3))),
    gain: uniform(new THREE.Vector3(...light.gain)),
  } : undefined;
  const probe = "sh" in light ? light.probe : light;
  const material = new THREE.MeshBasicNodeMaterial({ toneMapped: false, fog: false, transparent: !!o.seeThrough,
    depthWrite: !o.seeThrough });
  const map = o.map && texture(o.map);
  const clock = uniform(0);
  const s: FitSurface = { materials: [material], albedo: o.albedoNode ?? (map ? rgb(o.color).mul(map.rgb) : rgb(o.color)),
    emission: o.emissionNode ?? rgb(o.emissive ?? [0, 0, 0]), roughness: scalar(o.roughness),
    metalness: scalar(o.metalness), clock, elementMask: !!o.elementMask, ...(o.rustproof && { rustproof: true }),
    ...(o.flicker && { flicker: o.flicker }) };
  fitSurfaces.set(material, s);
  // A seek changes only uniforms. Replacing a look can change the ordered cues and
  // the constants compiled into the grade, including when removing the last cue.
  type Slot = { kind: "night" | "snow"; weight: typeof clock; fog: typeof clock }
    | { kind: "grade"; weight: typeof clock; grade: Grade };
  let slots: Slot[] = [];
  function setLight(l: SceneLight) {
    clock.value = l.time;
    if (slots.length !== l.cues.length || slots.some((slot, i) => {
      const next = l.cues[i];
      return slot.kind !== next.kind || (slot.kind === "grade" && next.kind === "grade" && slot.grade !== next.grade);
    })) {
      slots = l.cues.map(cue => cue.kind === "grade"
        ? { kind: cue.kind, weight: uniform(0), grade: cue.grade }
        : { kind: cue.kind, weight: uniform(0), fog: uniform(0) });
      const node = surfaceColor();
      for (const mat of s.materials) {
        mat.colorNode = node;
        mat.needsUpdate = true;
      }
    }
    l.cues.forEach((cue, i) => {
      const slot = slots[i];
      slot.weight.value = cue.weight;
      if (cue.kind === "snow" && slot.kind === "snow") slot.fog.value = cue.fog;
    });
  }

  const face = probe.images[0] as { width: number } | undefined;
  const lastMip = float(Math.floor(Math.log2(face?.width ?? 1)));
  const surfaceColor = () => Fn(() => {
    const eye = cameraPosition.sub(positionWorld);
    const dist = eye.length();
    const cues = slots.map(slot => {
      if (slot.kind === "grade") return slot;
      if (slot.kind === "night") return { ...slot, cold: null, haze: null };
      return { ...slot, ...snowSurfaceWeights(slot.weight, dist, slot.fog) };
    });
    type Weather = Exclude<(typeof cues)[number], { kind: "grade" }>;
    const tint = (light: THREE.Node<"vec3">, cue: Weather) =>
      cue.cold === null ? nightColor(light, cue.weight) : mix(light, snowCold(light, cue.weight), cue.cold);
    // The coarsest face mip is a broad directional average. Gloss samples a
    // narrower footprint about the world-space reflected view direction.
    const irradiance = () => calibrated
      ? irradianceNode(calibrated.sh, normalWorld).mul(calibrated.gain) : cubeTexture(probe, normalWorld, lastMip).rgb;
    const probeReflection = cubeTexture(probe, reflect(eye.normalize().negate(), normalWorld),
      s.roughness.mul(lastMip)).rgb;
    const rawReflection = calibrated ? probeReflection.mul(calibrated.gain) : probeReflection;
    const reflectance = mix(s.roughness.oneMinus().mul(0.04), 1, s.metalness);
    const weather: Weather[] = [];
    const reflected = () => {
      const diffuse = o.prelit ? s.albedo : weather.reduce(tint, irradiance()).mul(s.albedo);
      const reflection = o.prelit ? rawReflection : weather.reduce(tint, rawReflection);
      const specular = reflection.mul(mix(vec3(1), s.albedo, s.metalness));
      return mix(diffuse, specular, reflectance);
    };
    const mist = (color: THREE.Node<"vec3">) => {
      for (const cue of weather) if (cue.haze !== null) color = snowHazeColor(color, cue.haze);
      return color;
    };
    // Prelit paint starts with capture color. Other surfaces get weather on the
    // probe first, then the grade once on the shaded paint, metal and reflections.
    let color = o.prelit ? reflected() : undefined;
    let emission = s.emission;
    for (const cue of cues) {
      if (cue.kind === "grade") {
        if (!o.haloOnly) color = gradeColorNode(color ?? mist(reflected()), cue.grade, cue.weight);
        continue;
      }
      if (cue.haze !== null) emission = emission.mul(cue.haze.oneMinus());
      if (o.prelit) {
        color = tint(color!, cue);
        if (cue.haze !== null) color = snowHazeColor(color, cue.haze);
      } else if (color) {
        // Weather *after* a grade changes its contribution too. Carry only that
        // difference forward so a zero-weight grade leaves probe lighting exact.
        let delta = tint(color, cue).sub(tint(mist(reflected()), cue));
        if (cue.haze !== null) delta = delta.mul(cue.haze.oneMinus());
        weather.push(cue);
        color = mist(reflected()).add(delta).max(0);
      } else weather.push(cue);
    }
    // Preserve the original shader for ungraded materials. Emission sits outside
    // the grade. A lift in reflected light must not push an already bright bulb
    // farther past white, where a single channel can overflow the camera shoulder.
    if (color) {
      color = color.add(emission);
      if (!o.prelit && (o.emissionNode || o.emissive)) {
        const original = mist(reflected().add(s.emission));
        color = color.min(original.max(1));
      }
    } else color = mist(reflected().add(s.emission));
    return vec4(color.mul(rgb(o.trim ?? [1, 1, 1])), map ? map.a : 1);
  })();
  material.colorNode = surfaceColor();
  return { material, setLight };
}
