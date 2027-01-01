// Run with: node scripts/export-track.mts
// Writes tools/out/track.json: the engine-neutral camera track (src/track.ts). Per frame: the stabilized camera at
// mid-readout, the raw orientations for rolling shutter and motion blur, focus, pupil and exposure; plus the phone's
// constants and the capture -> world transform. Engines that do not bundle src/motion.ts render from this file.
// Re-run it after every change to the walk, focus or exposure (the render scripts of those engines do).
//
//   --out <file>            default tools/out/track.json
//   --look <id|file|none>   check and export a fitted look to tools/out/track.<id>.json
//   --held | --at <s|name> [--until <s>]   override the fit's timing
//   --moment <name>=<s>     supply a named moment (repeatable)
//   --exposure <file>       read a separate metering result
//   --from <project>        export another project's walk without touching it (its src/motion.ts, src/scene.json and
//                           src/generated/exposure.json are read in place). A project made before the core/adapter
//                           split keeps the phone's constants in src/Walkthrough.tsx: they are read from there.
//   --set name=value        override a phone constant (src/track.ts PhoneCam), e.g. --set sharpen=1.0
//   --frames <a>-<b>        export only these frames (short test renders); numbering stays the walk's
//   --expect-frames <n>     fail unless the walk has exactly n frames
//   --require-autofocus     fail if focus falls back to subject points (a stale src/generated/afdepth.json)
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as THREE from "three";
import { QTAB } from "../src/camera-sim.ts";
import type { Background } from "../src/room.ts";
import { frameHFov, parseLensMode, parseShape, shapeSize, type LensMode, type Shape } from "../src/shape.ts";
import { PHONE, frameInputs, tabWindow, type Exposure, type FilmDef, type FilmState, type FxDef, type Motion, type PhoneCam, type SceneFrame, type Track } from "../src/track.ts";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const sets = args.flatMap((a, i) => (a === "--set" ? [args[i + 1]] : []));
const source = opt("--look");
if (args.includes("--look") && args.includes("--from")) throw new Error("--look cannot be combined with --from");
if (args.includes("--look") && !source) throw new Error("--look needs an id, a JSON file, or none");
if (!source && args.some(a => ["--held", "--at", "--until", "--moment"].includes(a))) throw new Error("Look timing needs --look");
// A foreign walk must never load this project's blocking or generated files.
async function loadLook(id: string) {
  try {
    const files = await import("./lookFiles.mts");
    return { files, look: files.lookFromArgs(id, args, true) };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND") {
      console.error("This project has an older engine. Run python tools/engine_sync.py before using --look.");
    } else {
      console.error(error instanceof Error ? error.message : error);
    }
    process.exit(1);
  }
}
const { files, look } = source ? await loadLook(source) : { files: undefined, look: undefined };
const out = resolve(opt("--out") ?? (look ? `tools/out/track.${look.id}.json` : "tools/out/track.json"));
const here = resolve(import.meta.dirname, "..");
const from = resolve(opt("--from") ?? here);
const foreign = from !== here;
const url = (rel: string) => pathToFileURL(resolve(from, rel)).href;
const json = (rel: string) => JSON.parse(readFileSync(resolve(from, rel), "utf8").replace(/^﻿/, ""));

const motion = (await import(url("src/motion.ts"))) as Motion & {
  DURATION_IN_FRAMES: number;
  FOCUS_SOURCE?: string;
};
const scene = json("src/scene.json") as SceneFrame;
// a film of several places and portals (src/portalState.ts): its definition, and its state for each frame
const film = (existsSync(resolve(from, "src/portalState.ts")) ? await import(url("src/portalState.ts")) : {}) as {
  FILM?: FilmDef;
  FILM_AT?: (t: number) => FilmState;
};
// the film's effects (src/fxState.ts), resolved to the world and the film's clock; a project made before effects
// existed has no such file and no effects
const fx = (existsSync(resolve(from, "src/fxState.ts")) ? await import(url("src/fxState.ts")) : {}) as { FX?: FxDef };
const effects = look ? look.fx : fx.FX;
const exposure = opt("--exposure");
if (args.includes("--exposure") && !exposure) throw new Error("--exposure needs a file");
const expo = look?.exposure ?? (exposure ? json(resolve(exposure)) :
  existsSync(resolve(from, "src/generated/exposure.json")) ? json("src/generated/exposure.json") : {}) as Exposure;

// the phone's constants and output shape: this project's src/track.ts + src/blocking.ts, or the source project's
let cam: PhoneCam;
let camFrom: string;
let shape: Shape = "16:9";
let lensMode: LensMode = "diagonal";
let lensFov: number;
let background: Background | undefined;
if (existsSync(resolve(from, "src/track.ts"))) {
  const t = foreign ? ((await import(url("src/track.ts"))) as { PHONE: typeof PHONE }) : { PHONE };
  const b = (await import(url("src/blocking.ts"))) as { LENS_HFOV: number; SHAPE?: unknown; LENS_MODE?: unknown; BACKGROUND?: Background | null };
  background = b.BACKGROUND ?? undefined;
  shape = parseShape(b.SHAPE);
  lensMode = parseLensMode(b.LENS_MODE);
  lensFov = b.LENS_HFOV;
  const [sw, sh] = shapeSize(shape, "1080p");
  cam = { ...t.PHONE, hFov: frameHFov(lensFov, sw, sh, lensMode) };
  camFrom = "src/track.ts and src/blocking.ts";
} else {
  // older layout: `const NAME = <number expression>;` in src/Walkthrough.tsx
  const src = readFileSync(resolve(from, "src/Walkthrough.tsx"), "utf8");
  const names: Record<keyof PhoneCam, string> = {
    hFov: "H_FOV", readout: "READOUT", exposure: "EXPOSURE", rsCorrection: "RS_CORRECTION", k1: "K1", ca: "CA",
    bloom: "BLOOM", sharpen: "SHARPEN", shading: "SHADING", noise: "NOISE", supersample: "SUPERSAMPLE",
    overscanDeg: "OVERSCAN_DEG", focusBand: "FOCUS_BAND",
  };
  const read = (name: string) => {
    const m = src.match(new RegExp(`^const ${name} = ([0-9.eE+\\-*/ ()]+);`, "m"));
    if (!m) throw new Error(`${from}/src/Walkthrough.tsx: no numeric "const ${name} = ..." (pass --set)`);
    return Number(new Function(`return (${m[1]});`)());
  };
  cam = Object.fromEntries(Object.entries(names).map(([k, n]) => [k, read(n)])) as PhoneCam;
  lensFov = cam.hFov;
  camFrom = "src/Walkthrough.tsx (older layout)";
}
const size = shapeSize(shape, "1080p");
for (const s of sets) {
  const [k, v] = s.split("=");
  if (!(k in cam) || !Number.isFinite(Number(v))) throw new Error(`--set ${s}: not a phone constant with a number`);
  (cam as Record<string, number>)[k] = Number(v);
}

const total = motion.DURATION_IN_FRAMES;
const expectFrames = opt("--expect-frames");
if (expectFrames && Number(expectFrames) !== total) throw new Error(`the walk has ${total} frames, expected ${expectFrames}`);
const focusSource = motion.FOCUS_SOURCE ?? "unknown (the motion model does not say)";
if (args.includes("--require-autofocus") && !focusSource.startsWith("center autofocus")) {
  throw new Error(`focus is not center autofocus: ${focusSource}`);
}
const [f0, f1] = (opt("--frames") ?? `0-${total - 1}`).split("-").map(Number);
if (!(f0 >= 0 && f1 >= f0 && f1 < total)) throw new Error(`--frames ${f0}-${f1}: the walk has frames 0-${total - 1}`);

// the same pose checksum src/generated/afdepth.json carries (preflight compares it with the timeline)
let poseSum = 0;
for (let f = 0; f < total; f++) {
  const p = motion.camPositionAt(f / motion.FPS);
  poseSum += p.x + p.y + p.z;
}

const euler = new THREE.Euler(scene.rot[0] + (scene.flipX ? Math.PI : 0), scene.rot[1], scene.rot[2], "XYZ");
const quat = new THREE.Quaternion().setFromEuler(euler);
const position: [number, number, number] = [0, -scene.floor, 0];
const matrix = new THREE.Matrix4().compose(new THREE.Vector3(...position), quat, new THREE.Vector3().setScalar(scene.scale));
const [t0, t1] = tabWindow(cam);

const track: Track = {
  format: "splat-walkthrough-track",
  version: 1,
  source: foreign ? `another project's walk (--from), constants from ${camFrom}` : "this project",
  conventions:
    "Right-handed, +Y up, meters, lowest floor at y = 0. The camera looks down its local -Z; quaternions are [x, y, z, w]. " +
    "pos/quat: the stabilized camera at mid-readout. qTab: raw orientations relative to quat over [qTab.t0, qTab.t1] s " +
    "from the frame's start (16 x [x, y, z, w]).",
  fps: motion.FPS,
  frameCount: f1 - f0 + 1,
  shape,
  size,
  lensFov,
  lensMode,
  checksum: Math.round(poseSum * 100) / 100,
  focusSource,
  camera: cam,
  qTab: { count: QTAB, t0, t1 },
  scene: {
    scale: scene.scale,
    flipX: scene.flipX,
    rot: scene.rot,
    floor: scene.floor,
    position,
    quat: [quat.x, quat.y, quat.z, quat.w],
    matrix: matrix.toArray(),
  },
  film: film.FILM, // undefined (and so left out) for a film of one capture
  fx: effects, // undefined (and so left out) for a film with no effects
  ...(look?.repaint && { repaint: look.repaint }),
  ...(look && { look: { id: look.id, hash: look.lookHash } }),
  background: look ? look.background ?? undefined : background,
  frames: Array.from({ length: f1 - f0 + 1 }, (_, i) => frameInputs(f0 + i, motion, cam, expo, film.FILM_AT, !!effects)),
};
if (files && look && source) {
  files.writeLookOutput(out, track, source);
  for (const line of look.report) console.log(line);
}
else {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(track));
}
console.log(
  `track: frames ${f0}-${f1} of ${total} (${(track.frameCount / track.fps).toFixed(2)} s at ${track.fps} fps), ` +
    `shape ${shape} (${size[0]}x${size[1]}), lens ${Number(cam.hFov.toFixed(2))} deg (LENS_HFOV ${lensFov}, ${lensMode}), ` +
    `sharpen ${cam.sharpen}, checksum ${track.checksum}`,
);
console.log(`constants: ${camFrom}${sets.length ? `, overridden: ${sets.join(" ")}` : ""}`);
console.log(`focus: ${focusSource}`);
if (effects) console.log(`effects: ${effects.items.map((it) => `${it.kind} at ${it.t0.toFixed(2)} s`).join(", ")}`);
if (film.FILM) {
  console.log(
    `film: ${film.FILM.places.map((p) => `${p.name} (${p.files.join(", ")})`).join(" -> ")}, ${film.FILM.portals.length} portal(s)` +
      (foreign ? "; the places' files must be in this project's public/ under the same names" : ""),
  );
}
