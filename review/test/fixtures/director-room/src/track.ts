/**
 * The camera track: everything one frame of the phone camera needs, with no engine in it.
 *
 * `frameInputs` samples the walker model (src/motion.ts) for one frame. It is the only place that does, so every
 * engine draws from the same numbers:
 *  - an engine that bundles the motion model calls it live for each frame;
 *  - any other engine reads tools/out/track.json, which scripts/export-track.mts writes by calling it for every
 *    frame. JSON keeps every number exactly, but Node and Chrome do not evaluate the walker model to the very same
 *    doubles (they differed by up to 2e-14 when measured), so the two routes agree to that and not to the bit:
 *    over a 1905-frame walk one color value of one pixel came out one level apart ([hf-match]).
 *
 * Conventions: right-handed, +Y up, meters, the lowest floor at y = 0. The camera looks down its local -Z and
 * quaternions are [x, y, z, w] (three.js). Runs in Node as well as in the browser: no DOM, no renderer.
 */
import type * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import { QTAB } from "./camera-sim.ts";
import { FORMATION_BACK } from "./formation.ts";
import type { Figure } from "./gfxPlan.ts";
import type { Background } from "./room.ts";
import type { PatternSettings } from "./morphlab/defaults.ts";
import type { LensMode, Shape } from "./shape.ts";

// The phone: a 1x main camera at 30 fps with standard stabilization. The field of view is per film (LENS_HFOV in
// src/blocking.ts); the rest is the same in every project unless a capture needs otherwise (say why in the README).
export type PhoneCam = {
  hFov: number; // degrees across, after the stabilizer's crop: 64 = a phone's main camera; 90 = its wide setting
  readout: number; // s, top-to-bottom sensor readout (rolling shutter)
  exposure: number; // s
  rsCorrection: number; // fraction of the rolling shutter the stabilizer removes
  k1: number; // residual barrel distortion
  ca: number; // lateral chromatic aberration
  bloom: number;
  sharpen: number;
  shading: number; // lens-shading residual
  noise: number; // sensor grain at 1080p; scaled with resolution ([res-scale])
  supersample: number; // the reference render's oversampling
  overscanDeg: number; // the reference render's margin for the stabilizer and rolling-shutter warp
  focusBand: number; // the sharp zone: blur starts beyond |d - f| / d = focusBand ([focus-band])
};
export const PHONE: Omit<PhoneCam, "hFov"> = {
  readout: 0.012,
  exposure: 1 / 110, // typical for a daylight interior
  rsCorrection: 0.6,
  k1: 0.035,
  ca: 0.0011,
  bloom: 0.22,
  sharpen: 0.55,
  shading: 0.16,
  noise: 1.5 / 255,
  supersample: 1.3,
  overscanDeg: 7,
  focusBand: 0.2,
};

// What the engine needs from the walker model (src/motion.ts has exactly these).
export type Motion = {
  FPS: number;
  camPositionAt: (t: number) => THREE.Vector3;
  virtQuatAt: (t: number) => THREE.Quaternion; // the stabilized camera the scene is imaged through
  rawQuatAt: (t: number) => THREE.Quaternion; // the physical phone: motion blur and rolling shutter
  focusAt: (t: number) => number;
  pupilAt: (t: number) => number;
};

export type Exposure = { ev?: number[]; wb?: [number, number, number][] }; // src/generated/exposure.json

// ---- films of more than one place (src/places.ts, src/portalState.ts) ----
// A film can join several captures ("places") with portals and walk through them in one take. None of this exists
// for a film of one capture: `film` is then absent from the frame inputs and the track, and the picture is drawn
// exactly as before.

// When a portal's ring ignites, how long it takes to open, when it starts to shut and how long that takes (seconds
// on the film's clock; src/blocking.ts PORTAL_KEYS keys them to the walk).
export type PortalClock = { ignite: number; openS: number; close: number; closeS: number };

// What an open portal looks like (src/portalFx.ts): a ring of sparks made of splats, the near place's own splats
// peeling into the opening, the ring's light on what is near it, and a glow. One look per film, and every number of
// it is the film's: src/blocking.ts PORTAL_LOOK. The shared code holds none. Counts cost splats, not much time.
export type PortalLook = {
  ring: number; // hot points turning on the circle
  sparks: number; // sparks thrown off along the turn
  trail: number; // points in each spark's trail
  haze: number; // soft blobs behind the ring
  hazeRgb: number[];
  spin: number; // rad/s
  ember: [number[], number[], number[]]; // white-hot -> mid -> dying, as RGB
  emberGain: number; // ember colors are written this far above white: the glow's key ([glow-key])
  glow: number; // strength of the embers' bloom; 0 = none
  // What blooms: only values this far above black in the reference render (1.0 = white). It must sit above the
  // brightest thing the captures themselves draw, or their own whites bloom too: tools/plystats.py prints how far
  // each capture's colors go over 1.0, and a frame with no ring lit must render the same with debug.noGlow ([glow-key])
  glowKey: number;
  light: number; // the ring's light on nearby surfaces; 0 = none
  lightTint: [number[], number[]]; // lit color = color * [0] + [1], never above white
  peel: boolean; // the `from` place's splats seen through the opening disc are pulled onto it and burn away
};

// Only explicit Doorway drafts may change the contour. Regular films keep their circular portal passes.
export type Aperture = {
  shape: "Circle" | "Arch" | "Rectangle" | "Custom";
  width: number; height: number; corners: number;
  material: "Fire" | "Energy" | "Seamless" | "Glass" | "Ripple";
  opacity: number;
};

// Everything the renderer needs to know about the film's places and portals. Matrices are 4x4, column-major.
export type FilmDef = {
  aperture?: Aperture;
  far: number; // the camera's far plane, meters (a sky dome is kilometers out)
  extSplats: boolean; // extended-precision splats, for captures hundreds of meters across
  // files are in public/: the capture first, then any sky, then added files. matrix: capture -> world
  places: { name: string; files: string[]; matrix: number[]; added?: string[] }[];
  // matrix: the disc's frame in the world: origin at its center, +Z toward the `from` side, +Y up.
  // ground: the floor's height in that frame (minus the center's height above the floor)
  portals: { from: number; to: number; radius: number; matrix: number[]; ground: number; clock: PortalClock; morphOnly?: boolean }[];
  look: PortalLook | null; // null = a bare disc
};
export function fileKind(place: { files: string[]; added?: string[] }, file: number) {
  return file === 0 ? "capture" : place.added?.includes(place.files[file]) ? "added" : "sky";
}
// One frame's state of the film, a pure function of the frame's time (frames render out of order)
export type FilmState = {
  t: number; // the film's clock at mid-readout, seconds
  place: number; // the place the lens is in
  morph?: number; // EFFECTS index while both ends of this pair share the draw
  portal: number; // the portal whose turn it is: the last one whose ring has begun to ignite (0 before the first)
  radius: number; // that portal's ring radius now, meters (0 = shut)
  planeDist: number; // the lens's signed distance to that portal's plane (> 0 on its `from` side)
};

// ---- effects: a captured place turned into something else (src/fxlib.ts draws them; src/fxState.ts resolves them) ----
// A film with no effects has none of this: `fx` is absent from the engine's options and the track, no frame carries a
// clock, and the picture is drawn exactly as before.
// Every item is in the world (meters, +Y up) and on the film's clock (seconds): src/blocking.ts EFFECTS says the same
// things in a place's room frame, keyed to the walk, and src/fxState.ts turns the one into the other. `place` is the
// place whose capture the effect acts on. A moment of 1e9 is one that does not come.
export const MAX_NIGHT_PICKS = 8; // Each selection generates another shader comparison.
export type NightLight = { rgb: number[]; tol: number; minY: number; at: number[]; normal: number[] | null; half: number; radius?: number; lit: number[]; gain: number; reach: number };
export type FxItem =
  // from `anchor` a front runs out at `speed` m/s to `reach`; what it passes above `minY` becomes motes; from tBack it
  // runs home and the place re-forms. edge: how bright the front's line of motes is
  | { kind: "dissolve"; place: number; t0: number; tBack: number; anchor: number[]; speed: number; reach: number; minY: number; edge: number }
  // a wall of light travels along `dir` from `from` for `reach` meters; for `depth` meters behind it the capture
  // shows as bare points, colored between `low` and `high` by height
  | { kind: "scan"; place: number; t0: number; from: number[]; dir: number[]; speed: number; reach: number; depth: number; low: number[]; high: number[] }
  // day falls to night over `fall` seconds and returns from tDawn over `rise`. pick: what lights up (splats within
  // `tol` of the color `rgb`, above `minY`, and within `half` meters of the plane through `at` with normal `normal`
  // when one is given, inside the optional radius around `at`), in the color `lit`, `gain` times the glow's key, lighting what is within about `reach` meters.
  // stars: a dome of points round the lens. sky: a backdrop for a capture with none, [zenith, horizon] by day and by night
  | {
      kind: "night";
      place: number;
      t0: number;
      fall: number;
      tDawn: number;
      rise: number;
      pick: NightLight | null; // First light also signals glow and save support in existing consumers.
      morePicks?: NightLight[];
      stars: null | { count: number; radius: number };
      sky: null | { day: [number[], number[]]; night: [number[], number[]]; dayFlat?: true };
    }
  | { kind: "fog"; place: number; t0: number; grow: number; tClear: number; clearS: number; amount: number;
      reach: number; low: number; top: number; drift: number; halo: number; rain?: number; wet?: number; sun?: number; color?: number[]; ground: number; u: [number, number] }
  | { kind: "builtSnow"; place: number; t0: number; grow: number; tMelt: number; melt: number }
  // snow: `flakes` points falling in a box (meters: across, up, across) that travels with the lens, and snow settling
  // on what faces up over `grow` seconds, with a haze of `fog` per meter; it goes from tMelt over `melt` seconds.
  // ground: the world height of that place's floor datum
  | { kind: "snow"; place: number; t0: number; grow: number; tMelt: number; melt: number; fog: number; flakes: number; shelter?: number; box: number[]; ground: number }
  // colors move toward a grade over `grow` seconds and back from tClear over clearS: `tone` is nine brightnesses out for
  // brightness in at 0, 1/8 ... 1; the three shifts hold no brightness; src/fxMath.ts gradeFormula is the arithmetic
  | { kind: "grade"; place: number; t0: number; grow: number; tClear: number; clearS: number; amount: number; tone: number[]; saturation: number; shadows: number[]; mids: number[]; highlights: number[] }
  // along `dir` from `from` (a point on the axis the place turns about) everything beyond a front is wrung round the
  // axis by up to `twist` radians, flung outward and thinned to nothing over `zone` meters; the front starts `lead`
  // meters out at t0 and runs away at `speed` m/s until it has passed `reach`
  | { kind: "unroll"; place: number; t0: number; from: number[]; dir: number[]; speed: number; lead: number; zone: number; twist: number; reach: number }
  // rings of waves run out from `anchor` at `speed` m/s: everything rises and falls `amp` meters with wavelength
  // `wave`, and it dies away after `life` seconds
  | { kind: "ripple"; place: number; t0: number; anchor: number[]; speed: number; amp: number; wave: number; life: number }
  // Displace about center with the shader's mode and settings. Progress rises from t0 and falls from tBack,
  // taking ramp seconds in each direction.
  // The volumetric layout instances a capture. It shares shader number zero with the two passthrough modes.
  | { kind: "pattern"; place: number; t0: number; tBack: number; ramp: number; mode: number; layout?: "volumetricKaleidoscope"; center: number[]; settings: PatternSettings }
  // From t0 over dur seconds, reveal place to through portal via. The mask expands about center to radius meters
  // with a softness-meter edge. style: 0 clean, 1 fire, 2 plasma.
  | { kind: "morph"; place: number; to: number; via: number; t0: number; dur: number; mask: number; style: 0 | 1 | 2; center: number[]; radius: number; softness: number }
  // Copies of `count` of the splats within `source` form `figure` in a w x h box about center, `right` being the reader's
  // right. They start at t0 and go home from `until`. It comes from a graphic (src/gfxPlan.ts GatherItem), never from EFFECTS.
  | { kind: "formation"; name: string; place: number; t0: number; until: number; design: string; seed: number; count: number; figure: Figure;
      center: number[]; right: number[]; w: number; h: number; source: { center: number[]; radius: number };
      keep?: true }; // the scan keeps the splats too: copies fly (default: they leave it, and come back)
// glow: the strength of the bloom on what the effects light; glowKey: only values this far above black bloom (1.0 =
// white), so it must sit above the brightest thing the captures themselves draw ([glow-key]). In a film that also has
// portals with a look of their own, that look sets both (PortalLook) and these two are not used.
export type FxDef = { items: FxItem[]; glow: number; glowKey: number };
export const FX_NEVER = 1e9;
/**
 * The seconds an item is at work in. Outside them its shader block copies every splat through exactly as it was, and
 * its own splats (stars, flakes) are not drawn: a frame with every effect idle is the frame of the film without them.
 */
export const fxWindow = (it: FxItem): [number, number] => {
  switch (it.kind) {
    case "dissolve":
      return [it.t0, it.tBack >= FX_NEVER ? FX_NEVER : it.tBack + it.reach / (1.25 * it.speed) + 0.1];
    case "scan":
      return [it.t0, it.t0 + (it.reach + it.depth + 4) / it.speed + 0.6];
    case "night":
      return [it.t0, it.tDawn >= FX_NEVER ? FX_NEVER : it.tDawn + it.rise];
    case "fog":
      return [it.t0, it.tClear >= FX_NEVER ? FX_NEVER : it.tClear + it.clearS];
    case "builtSnow":
    case "snow":
      return [it.t0, it.tMelt >= FX_NEVER ? FX_NEVER : it.tMelt + it.melt];
    case "grade":
      return [it.t0, it.tClear >= FX_NEVER ? FX_NEVER : it.tClear + it.clearS];
    case "unroll":
      // at work before it starts too: the place is not built until the front has passed
      return [-FX_NEVER, it.t0 + (it.reach - it.lead) / it.speed + 1.1];
    case "ripple":
      return [it.t0, it.t0 + it.life + 1.3];
    case "pattern":
      return [it.t0, it.tBack >= FX_NEVER ? FX_NEVER : it.tBack + it.ramp];
    case "morph":
      return [it.t0, it.t0 + it.dur];
    case "formation":
      return [it.t0, it.until >= FX_NEVER ? FX_NEVER : it.until + FORMATION_BACK];
  }
};

export type FrameInputs = {
  frame: number; // walkthrough frame number (it also seeds the grain)
  pos: [number, number, number]; // lens position at mid-readout
  quat: [number, number, number, number]; // stabilized orientation at mid-readout: the reference render's camera
  focus: number; // meters from the lens to what is in focus
  pupilMm: number; // entrance pupil, mm (depth-of-field strength); 0 = none
  // QTAB raw orientations relative to `quat`, evenly spaced over this frame's readout + exposure window (tabWindow):
  // the sensor pass integrates each pixel's exposure through them. Flat [x, y, z, w] x QTAB.
  qTab: number[];
  ev: number; // auto-exposure, in stops
  wb: [number, number, number]; // white-balance gains
  film?: FilmState; // only in a film with portals
  t?: number; // the film's clock at mid-readout, seconds: only in a film with effects
};

// The time span, relative to the frame's start, that qTab covers.
export const tabWindow = (cam: Pick<PhoneCam, "readout" | "exposure">): [number, number] => [
  -cam.exposure / 2 - 0.002,
  cam.readout + cam.exposure / 2 + 0.002,
];

// filmAt: the film's state at a time (src/portalState.ts filmStateAt), for a film with portals only.
// withClock: true for a film with effects (src/fxState.ts FX): each frame then carries the film's clock
export const frameInputs = (
  frame: number,
  m: Motion,
  cam: Pick<PhoneCam, "readout" | "exposure">,
  expo?: Exposure,
  filmAt?: (t: number) => FilmState,
  withClock?: boolean,
): FrameInputs => {
  const t0 = frame / m.FPS;
  const tMid = t0 + cam.readout / 2;
  const qRef = m.virtQuatAt(tMid);
  const p = m.camPositionAt(tMid);
  const focus = m.focusAt(tMid);
  if (!Number.isFinite(focus) || focus <= 0) throw new Error(`frame ${frame}: no valid focus distance (${focus})`);
  const [tabT0, tabT1] = tabWindow(cam);
  const qRefInv = qRef.clone().invert();
  const qTab: number[] = [];
  for (let k = 0; k < QTAB; k++) {
    const tt = tabT0 + ((tabT1 - tabT0) * k) / (QTAB - 1);
    const q = qRefInv.clone().multiply(m.rawQuatAt(t0 + tt));
    qTab.push(q.x, q.y, q.z, q.w);
  }
  return {
    frame,
    pos: [p.x, p.y, p.z],
    quat: [qRef.x, qRef.y, qRef.z, qRef.w],
    focus,
    pupilMm: m.pupilAt(tMid),
    qTab,
    ev: expo?.ev?.[frame] ?? 0,
    wb: expo?.wb?.[frame] ?? [1, 1, 1],
    ...(filmAt ? { film: filmAt(tMid) } : {}),
    ...(withClock ? { t: tMid } : {}),
  };
};

// capture -> world, as src/scene.json gives it (Stage 1)
export type SceneFrame = { scale: number; flipX: boolean; rot: number[]; floor: number };

// tools/out/track.json
export type Track = {
  format: "splat-walkthrough-track";
  version: 1;
  source: string; // which project's walk this is
  conventions: string;
  fps: number;
  frameCount: number;
  shape?: Shape; // output aspect ratio from src/blocking.ts SHAPE (absent in older tracks = "16:9")
  size?: [number, number]; // canonical 1080p [width, height] for this shape (e.g. [1080, 1920] for "9:16")
  lensFov?: number; // src/blocking.ts LENS_HFOV before shape conversion
  lensMode?: LensMode; // src/blocking.ts LENS_MODE ("diagonal" | "long" | "horizontal")
  checksum: number; // sum of the camera's x + y + z over all frames at t = f / fps, as afdepth.json carries it
  focusSource: string;
  camera: PhoneCam;
  qTab: { count: number; t0: number; t1: number }; // seconds relative to each frame's start
  scene: SceneFrame & {
    // the same transform spelled out for engines that are not three.js: world = T(position) * R(quat) * S(scale)
    position: [number, number, number];
    quat: [number, number, number, number];
    matrix: number[]; // 4x4, column-major
  };
  film?: FilmDef; // only in a film with more than one place, a sky file, added files, or a far plane of its own
  fx?: FxDef; // only in a film with effects
  look?: { id: string; hash: string };
  repaint?: import("./repaint.ts").Repaint;
  background?: Background; // only when the film sets one
  frames: FrameInputs[];
};

/** True when a WebGL renderer string names a CPU/software rasterizer rather than a hardware GPU. */
export const isSoftwareWebGl = (renderer: string): boolean =>
  /swiftshader|llvmpipe|software|basic render/i.test(renderer);

export type GpuInfo = { backend: "webgpu" | "webgl2"; adapter: string; software: boolean };

// The pinned three types expose the backend context as unknown.
type GpuCanvasContext = {
  getConfiguration(): {
    device: {
      adapterInfo: { description: string; vendor: string; architecture: string; device: string; isFallbackAdapter?: boolean };
      queue: { onSubmittedWorkDone(): Promise<void> };
    };
  };
};

export const rendererContext = (renderer: WebGPURenderer) =>
  renderer.getContext() as GpuCanvasContext | WebGL2RenderingContext;

export const gpuInfo = (renderer: WebGPURenderer): GpuInfo => {
  const context = rendererContext(renderer);
  if ("getParameter" in context) {
    const { renderer: adapter, software } = webGlRendererInfo(context);
    return { backend: "webgl2", adapter, software };
  }
  const info = context.getConfiguration().device.adapterInfo;
  const adapter = info.description || [info.vendor, info.architecture, info.device].filter(Boolean).join(" ") || "WebGPU";
  return { backend: "webgpu", adapter, software: info.isFallbackAdapter || isSoftwareWebGl(adapter) };
};

export const backendPlan = (gpu: GpuInfo) => gpu.backend === "webgpu" ? "in-frame" : "exact-wait";

export const refTargetSize = (cam: PhoneCam, width: number, height: number) => {
  const x = Math.tan((cam.hFov / 2) * (Math.PI / 180));
  const outTan: [number, number] = [x, (x * height) / width];
  const margin = (cam.overscanDeg * Math.PI) / 180;
  const refTan: [number, number] = [
    Math.tan(Math.atan(x * (1 + cam.k1 + cam.ca)) + margin),
    Math.tan(Math.atan(outTan[1] * (1 + cam.k1 * 0.4)) + margin),
  ];
  const ppu = (width / (2 * x)) * cam.supersample;
  return { refW: Math.round(2 * refTan[0] * ppu), refH: Math.round(2 * refTan[1] * ppu), refTan, outTan };
};

/** Read the WebGL renderer string (unmasked when available) and whether it is a software rasterizer. */
export const webGlRendererInfo = (gl: {
  RENDERER: number;
  getExtension: (name: string) => { UNMASKED_RENDERER_WEBGL: number } | null;
  getParameter: (pname: number) => unknown;
}): { renderer: string; software: boolean } => {
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  return { renderer, software: isSoftwareWebGl(renderer) };
};
