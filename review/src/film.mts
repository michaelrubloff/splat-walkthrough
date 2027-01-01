import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as THREE from "three";
import { liveWeather } from "../../core/src/weatherFields.ts";
import type { LensMode, Shape } from "../../core/src/shape.ts";
import type {
  Exposure,
  FilmDef,
  FilmState,
  FxDef,
  FxItem,
  Motion,
  PhoneCam,
  PortalClock,
  SceneFrame,
  Track,
} from "../../core/src/track.ts";
import { hasBackgroundStatement } from "./blockingEdit.mts";
import { loadDrafts } from "./drafts.mts";
import { calibrated, hasCalibrationTodo, isStarterScene } from "./progress.mts";
import { fileVersion } from "./filmEdit.mts";
import type { Background, DraftPreview, EntryValues, FilmDoc, FilmLook, FilmValues, StopTie } from "./film-types.ts";
import { rowsFromFilm, type TimelineInput } from "./timeline.ts";

type Anchor = ["arr" | "dep", number];
type WP = { u: number; v: number; dwell?: number; speed?: number };
type Lean = {
  a: Anchor;
  o: number;
  fwd: number;
  side?: number;
  down: number;
  inDur: number;
  hold: number;
  outDur: number;
};

type TimelineToolStep = { t: number; foot: -1 | 1; x: number; z: number; y: number };
type TimelineToolStop = { wp: number; arr: number; dep: number };
type TimelineToolLook = { t: number; dur: number; target: string; angDeg?: number }; // dur: the turn the camera model makes (never shorter than the written dur)
type TimelineToolPerFrame = {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  speed: number;
  bx?: number;
  bz?: number;
};
type TimelineToolSubject = { name: string; x: number; y: number; z: number; u: number; v: number };
type TimelineToolOutput = {
  fps: number;
  durationS: number;
  frames: number;
  steps: TimelineToolStep[];
  stops: TimelineToolStop[];
  looks: TimelineToolLook[];
  perFrame: TimelineToolPerFrame[];
  subjects: TimelineToolSubject[];
  glide?: { speed: number; height: number; ease: number };
};

type MotionModule = Motion & {
  DURATION_IN_FRAMES: number;
  FOCUS_SOURCE?: string;
  MOVE?: unknown;
  anchorTime?: (a: Anchor, o: number) => number;
  bodyPlaceAt?: (t: number) => number;
  timelineForTools: () => TimelineToolOutput;
};

type BlockingModule = {
  LENS_HFOV: number;
  SHAPE?: unknown;
  LENS_MODE?: unknown;
  PATH?: WP[];
  LEANS?: Lean[];
  LOOKS?: { a?: unknown; o?: unknown; dur?: unknown }[];
  EFFECTS?: { at?: unknown; back?: unknown; look?: string }[];
  PORTAL_KEYS?: { ignite?: unknown; close?: unknown }[];
  BACKGROUND?: Background | null;
  FX_LOOK?: { glow: number; glowKey: number };
};

type PortalStateModule = {
  FILM?: FilmDef;
  FILM_AT?: (t: number) => FilmState;
  clockOf?: (i: number) => PortalClock;
  crossTime?: (i: number) => number;
};

type FxStateModule = {
  FX?: FxDef;
  FX_WINDOWS?: { kind: string; place: string; from: number; to: number }[];
  resolve?: (cue: Record<string, unknown>, i: number) => FxItem;
};

type GfxItemsModule = {
  GFX?: { items?: { name: string; kind: string; t0: number; until?: number; wake?: unknown; fx?: { back?: unknown }[] }[]; theme?: unknown };
};

type GfxResolveModule = {
  resolveGfx?: <T extends { items: { name: string; kind: string; t0: number }[] }>(
    cfg: T,
    cam: {
      fps: number;
      frames: number;
      frameSize: [number, number];
      hFov: number;
      pose(f: number): { pos: [number, number, number]; quat: [number, number, number, number] };
    },
  ) => T;
};

type ReviewMarksModule = {
  REVIEW_MARKS?: { t: number; label: string; row?: string }[];
  REVIEW_ENGINE_KEY?: unknown;
};

type SceneJson = SceneFrame & {
  room: { C: [number, number]; A: [number, number]; N: [number, number] };
};

/** The numbers, words and flags of an entry, and of an object inside it (`settings`); ties, points and lists are left out. */
const plainValues = (raw: unknown, depth = 0): EntryValues => {
  const out: EntryValues = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" ? Number.isFinite(v) : typeof v === "string" || typeof v === "boolean") out[k] = v as number | string | boolean;
    else if (depth < 1 && v && typeof v === "object" && !Array.isArray(v) && !("a" in v)) {
      const inner = plainValues(v, depth + 1);
      if (Object.keys(inner).length > 0) out[k] = inner;
    }
  }
  return out;
};

export const OLDER_ENGINE_WHY = "older engine: run python tools/engine_sync.py";

/** One line saying why the project's `resolve` refused a cue, without its `src/blocking.ts EFFECTS[i] (kind):` prefix. */
export const draftReason = (err: unknown): string => {
  const raw = err instanceof Error ? err.message : String(err);
  const line = raw.split(/\r?\n/)[0] || "the engine refused it";
  return line.replace(/^src\/blocking\.ts EFFECTS\[\d+\] \([^)]*\): /, "");
};

const TRACK_CONVENTIONS =
  "Right-handed, +Y up, meters, lowest floor at y = 0. The camera looks down its local -Z; quaternions are [x, y, z, w]. " +
  "pos/quat: the stabilized camera at mid-readout. qTab: raw orientations relative to quat over [qTab.t0, qTab.t1] s " +
  "from the frame's start (16 x [x, y, z, w]).";

const SOUND_CANDIDATES = ["mix.wav", "audio.wav", "ambience.wav"] as const;
const RAD_TO_DEG = 180 / Math.PI;

/** A cue time that is keyed to a stop ({ a: ["arr" | "dep", stop], o }), or null for a clock time. */
const tieOf = (x: unknown): StopTie | null => {
  const t = x as { a?: unknown; o?: unknown } | null | undefined;
  if (t && typeof t === "object" && Array.isArray(t.a) && (t.a[0] === "arr" || t.a[0] === "dep") && typeof t.a[1] === "number" && typeof t.o === "number") {
    return { a: [t.a[0], t.a[1]], o: t.o };
  }
  return null;
};

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const fileUrl = (root: string, rel: string): string => pathToFileURL(resolve(root, rel)).href;

const importIfExists = async <T extends object>(root: string, rel: string): Promise<Partial<T>> =>
  existsSync(resolve(root, rel)) ? ((await import(fileUrl(root, rel))) as T) : {};

const detectEngine = (root: string): FilmDoc["project"]["engine"] => {
  if (existsSync(resolve(root, "remotion.config.ts"))) return "remotion";
  if (existsSync(resolve(root, "scripts", "hf-build.mts"))) return "hyperframes";
  if (existsSync(resolve(root, "scripts", "pc-render.mts"))) return "playcanvas";
  return "unknown";
};

const findSound = (root: string): string | null => {
  for (const name of SOUND_CANDIDATES) {
    if (existsSync(resolve(root, "public", name))) return name;
  }
  return null;
};

const parseSrtTime = (h: string, m: string, s: string, ms: string): number =>
  Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;

const parseSrt = (text: string): { t0: number; t1: number; text: string }[] => {
  const cues: { t0: number; t1: number; text: string }[] = [];
  const blocks = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/);
  const timeRe = /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/;
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const idx = lines.findIndex((l) => timeRe.test(l));
    if (idx < 0) continue;
    const m = lines[idx].match(timeRe);
    if (!m) continue;
    const t0 = parseSrtTime(m[1], m[2], m[3], m[4]);
    const t1 = parseSrtTime(m[5], m[6], m[7], m[8]);
    const cueText = lines.slice(idx + 1).join(" ").trim();
    if (cueText) cues.push({ t0, t1, text: cueText });
  }
  return cues;
};

const checkStaleSound = (root: string, durationS: number, stepList: { t: number }[]): string | null => {
  const tlPath = resolve(root, "tools", "out", "timeline.json");
  if (!existsSync(tlPath)) return null;
  try {
    const prev = readJson(tlPath) as { durationS?: unknown; steps?: unknown };
    if (typeof prev.durationS !== "number" || Math.abs(prev.durationS - durationS) > 1e-6) {
      return "sound was built for an earlier walk (tools/out/timeline.json duration differs)";
    }
    const prevSteps = Array.isArray(prev.steps) ? (prev.steps as { t?: unknown }[]) : [];
    if (prevSteps.length !== stepList.length) {
      return "sound was built for an earlier walk (tools/out/timeline.json step count differs)";
    }
    for (let i = 0; i < stepList.length; i++) {
      const pt = prevSteps[i]?.t;
      if (typeof pt !== "number" || Math.abs(pt - stepList[i].t) > 1e-6) {
        return "sound was built for an earlier walk (tools/out/timeline.json step times differ)";
      }
    }
    return null;
  } catch {
    return "sound was built for an earlier walk (tools/out/timeline.json could not be read)";
  }
};

const readLegacyPhoneCam = (root: string): PhoneCam => {
  const src = readFileSync(resolve(root, "src", "Walkthrough.tsx"), "utf8");
  const names: Record<keyof PhoneCam, string> = {
    hFov: "H_FOV",
    readout: "READOUT",
    exposure: "EXPOSURE",
    rsCorrection: "RS_CORRECTION",
    k1: "K1",
    ca: "CA",
    bloom: "BLOOM",
    sharpen: "SHARPEN",
    shading: "SHADING",
    noise: "NOISE",
    supersample: "SUPERSAMPLE",
    overscanDeg: "OVERSCAN_DEG",
    focusBand: "FOCUS_BAND",
  };
  const readConst = (name: string): number => {
    const m = src.match(new RegExp(`^const ${name} = ([0-9.eE+\\-*/ ()]+);`, "m"));
    if (!m) throw new Error(`${root}/src/Walkthrough.tsx: no numeric "const ${name} = ..."`);
    return Number(new Function(`return (${m[1]});`)());
  };
  return Object.fromEntries(Object.entries(names).map(([k, n]) => [k, readConst(n)])) as PhoneCam;
};

export const readProjectPhone = (root: string): { source: string; isRadix: boolean } => {
  const phonePath = resolve(root, "src", "phone.ts");
  const source = existsSync(phonePath) ? readFileSync(phonePath, "utf8") : "";
  return { source, isRadix: /\bENGINE_KIND\s*=\s*["']radix["']/.test(source) };
};

export const detectBackgroundSupport = (root: string): { sky: boolean; background: boolean } => {
  const { source, isRadix } = readProjectPhone(root);
  if (!source.includes("bgSky")) return { sky: false, background: false };
  const skyPath = resolve(root, "src", isRadix ? "glow.tsl.ts" : "fxlib.ts");
  const sky = existsSync(skyPath) && readFileSync(skyPath, "utf8").includes("createSkyQuad");
  if (!sky) return { sky: false, background: false };
  const blockingPath = resolve(root, "src", "blocking.ts");
  const background =
    existsSync(blockingPath) && hasBackgroundStatement(readFileSync(blockingPath, "utf8"));
  return { sky, background };
};

/**
 * Would the project's own engine take this effect cue? A project whose engine has no `resolve` can't say: it is
 * taken, and shows a marker. Runs in a child process (it imports the project's modules).
 */
export const checkDraftCue = async (
  projectDir: string,
  cue: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; reason: string }> => {
  await import("./threeFallback.mts");
  const root = resolve(projectDir);
  if (!existsSync(resolve(root, "src", "fxState.ts"))) return { ok: true };
  const fxState = (await import(fileUrl(root, "src/fxState.ts"))) as FxStateModule;
  if (typeof fxState.resolve !== "function") return { ok: true };
  try {
    fxState.resolve(cue, 0);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: draftReason(err) };
  }
};

/**
 * Build a FilmDoc by importing the project's own modules via file URL.
 * Call at most once per Node process (ES modules are cached by URL).
 */
export const buildFilm = async (projectDir: string): Promise<FilmDoc> => {
  await import("./threeFallback.mts");
  const root = resolve(projectDir);
  // The versions of the film files this export is built from, read first: a file changed meanwhile only makes them older.
  // A film file linked from outside the project has no version (the edit routes refuse it): the field is then left out,
  // and a client bases its edit on GET /api/v1/versions instead. The export itself goes on.
  let sourceVersions: FilmDoc["sourceVersions"];
  try {
    sourceVersions = Object.fromEntries(
      (["src/blocking.ts", "src/gfxItems.ts", "src/scene.json"] as const).map((rel) => [rel, fileVersion(root, rel)]),
    ) as NonNullable<FilmDoc["sourceVersions"]>;
  } catch {
    sourceVersions = undefined;
  }

  const motion = (await import(fileUrl(root, "src/motion.ts"))) as MotionModule;
  const blocking = (await import(fileUrl(root, "src/blocking.ts"))) as BlockingModule;
  const scene = readJson(resolve(root, "src", "scene.json")) as SceneJson;
  const expo = (
    existsSync(resolve(root, "src", "generated", "exposure.json"))
      ? readJson(resolve(root, "src", "generated", "exposure.json"))
      : {}
  ) as Exposure;

  const portalState = await importIfExists<PortalStateModule>(root, "src/portalState.ts");
  const fxState = await importIfExists<FxStateModule>(root, "src/fxState.ts");
  const gfxItems = await importIfExists<GfxItemsModule>(root, "src/gfxItems.ts");
  const gfxResolve = await importIfExists<GfxResolveModule>(root, "src/gfxResolve.ts");
  const reviewMarks = await importIfExists<ReviewMarksModule>(root, "src/reviewMarks.ts");
  const placesMod = await importIfExists<{ PLACES?: { name: string }[] }>(root, "src/places.ts");

  const hasTrack = existsSync(resolve(root, "src", "track.ts"));
  const trackMod = hasTrack
    ? ((await import(fileUrl(root, "src/track.ts"))) as typeof import("../../core/src/track.ts"))
    : await import("../../core/src/track.ts");
  const simMod = existsSync(resolve(root, "src", "camera-sim.ts"))
    ? ((await import(fileUrl(root, "src/camera-sim.ts"))) as { QTAB: number })
    : await import("../../core/src/camera-sim.ts");
  const shapeMod = existsSync(resolve(root, "src", "shape.ts"))
    ? ((await import(fileUrl(root, "src/shape.ts"))) as typeof import("../../core/src/shape.ts"))
    : await import("../../core/src/shape.ts");

  let shape: Shape = "16:9";
  let lensMode: LensMode = "diagonal";
  let lensFov: number;
  let cam: PhoneCam;

  if (hasTrack) {
    shape = shapeMod.parseShape(blocking.SHAPE);
    lensMode = shapeMod.parseLensMode(blocking.LENS_MODE);
    lensFov = blocking.LENS_HFOV;
    const [sw, sh] = shapeMod.shapeSize(shape, "1080p");
    cam = { ...trackMod.PHONE, hFov: shapeMod.frameHFov(lensFov, sw, sh, lensMode) };
  } else {
    cam = readLegacyPhoneCam(root);
    lensFov = cam.hFov;
  }
  const size = shapeMod.shapeSize(shape, "1080p");

  // Open drafts that name an effect or a graphic. They only ever show in this film: the project's files, and every
  // render, never see them. A draft the engine can't take is a marker; the export never fails because of one.
  const openDrafts = (() => {
    try {
      return loadDrafts(root).filter((d) => d.status === "open" && d.item !== null);
    } catch {
      return [];
    }
  })();
  const baseItems: FxItem[] = fxState.FX?.items ?? [];
  const draftItems: (FxItem & { draft: true; draftId: number })[] = [];
  const draftWindows: { kind: string; place: string; from: number; to: number; draftId: number }[] = [];
  const draftPreviews: DraftPreview[] = [];
  const fxLook = blocking.FX_LOOK;
  for (const d of openDrafts) {
    const marker = (why: string): void => void draftPreviews.push({ id: d.id, preview: "marker", why });
    if (d.item?.group === "Graphics") {
      marker("graphic");
    } else if (d.cue === null) {
      continue;
    } else if (d.cue.kind === "morph") {
      marker("morph"); // when a morph plays is decided inside the project's portalState.ts from its own effects
    } else if (typeof fxState.resolve !== "function" || typeof trackMod.fxWindow !== "function" || (!fxState.FX && !fxLook)) {
      marker(OLDER_ENGINE_WHY);
    } else {
      try {
        const item = fxState.resolve(d.cue, baseItems.length + draftItems.length);
        const [a, b] = trackMod.fxWindow(item);
        draftItems.push({ ...item, draft: true, draftId: d.id });
        draftWindows.push({
          kind: item.kind,
          place: placesMod.PLACES?.[item.place]?.name ?? "",
          from: a,
          to: b,
          draftId: d.id,
        });
        draftPreviews.push({ id: d.id, preview: "playing", why: null });
      } catch (err) {
        marker(draftReason(err));
      }
    }
  }
  const fxDef: FxDef | undefined =
    draftItems.length === 0
      ? fxState.FX
      : {
          ...(fxState.FX ?? { glow: fxLook!.glow, glowKey: fxLook!.glowKey }),
          items: [...baseItems, ...draftItems],
        };

  const total = motion.DURATION_IN_FRAMES;
  const focus = motion.FOCUS_SOURCE ?? "unknown (the motion model does not say)";
  const origin = resolve(root, ".forked_from");
  const creation = existsSync(origin) ? readFileSync(origin, "utf8").split(/\r?\n/) : [];
  // The practice film uses its subject points until someone measures focus for it.
  const practice = focus.startsWith("subject points: afdepth.json is stale (frames 0 vs ") &&
    creation.includes("tutorial: queensboro-tutorial");
  const focusSource = practice ? "subject points (tutorial)" : focus;

  let poseSum = 0;
  for (let f = 0; f < total; f++) {
    const p = motion.camPositionAt(f / motion.FPS);
    poseSum += p.x + p.y + p.z;
  }

  const euler = new THREE.Euler(scene.rot[0] + (scene.flipX ? Math.PI : 0), scene.rot[1], scene.rot[2], "XYZ");
  const quat = new THREE.Quaternion().setFromEuler(euler);
  const position: [number, number, number] = [0, -scene.floor, 0];
  const matrix = new THREE.Matrix4().compose(
    new THREE.Vector3(...position),
    quat,
    new THREE.Vector3().setScalar(scene.scale),
  );
  const [t0, t1] = trackMod.tabWindow(cam);

  const move: "walk" | "glide" = motion.MOVE === "glide" ? "glide" : "walk";
  const background: Background | null = blocking.BACKGROUND ?? null;

  const folder = resolve(root, "src/looks");
  const ids = statSync(folder, { throwIfNoEntry: false })?.isDirectory()
    ? readdirSync(folder).filter(f => f.endsWith(".json") && f !== "looks.json").sort().map(f => f.slice(0, -5))
    : undefined;
  if (ids && !ids.includes("none")) {
    let applied = blocking.EFFECTS?.some(c => c.look !== undefined);
    // A background-only look has no marked cues. Leave validation to the project's resolver.
    const config = resolve(folder, "looks.json");
    if (!applied && existsSync(config)) {
      try { applied = !!(readJson(config) as { applied?: unknown })?.applied; }
      catch { /* A malformed fit is reported per look. */ }
    }
    if (applied) ids.push("none");
  }
  const track: Track = {
    format: "splat-walkthrough-track",
    version: 1,
    source: "this project",
    conventions: TRACK_CONVENTIONS,
    fps: motion.FPS,
    frameCount: total,
    shape,
    size,
    lensFov,
    lensMode,
    checksum: Math.round(poseSum * 100) / 100,
    focusSource,
    camera: cam,
    qTab: { count: simMod.QTAB, t0, t1 },
    scene: {
      scale: scene.scale,
      flipX: scene.flipX,
      rot: scene.rot,
      floor: scene.floor,
      position,
      quat: [quat.x, quat.y, quat.z, quat.w],
      matrix: matrix.toArray(),
    },
    ...(portalState.FILM !== undefined ? { film: portalState.FILM } : {}),
    ...(fxDef !== undefined ? { fx: fxDef } : {}),
    ...(hasTrack && background !== null ? { background } : {}),
    frames: Array.from({ length: total }, (_, i) =>
      trackMod.frameInputs(i, motion, cam, expo, portalState.FILM_AT, !!fxDef || !!ids?.length),
    ),
  };

  const looks: FilmLook[] = [];
  for (const id of ids ?? []) {
    try {
      if (!existsSync(resolve(root, "scripts/lookFiles.mts"))) throw Error(OLDER_ENGINE_WHY);
      const files: typeof import("../../core/scripts/lookFiles.mts") = await import(fileUrl(root, "scripts/lookFiles.mts"));
      if (id === "none" && existsSync(resolve(folder, "none.json"))) throw Error("Rename none.json. The id none is reserved.");
      const result = files.resolveLook(id === "none" ? id : resolve(folder, id + ".json"));
      const { name, note, cues, background, report, engines } = result;
      const fx = !draftItems.length ? result.fx : {
        ...(result.fx ?? fxDef!), items: [...(result.fx?.items ?? []), ...draftItems],
      };
      looks.push({ id, name, note, cues, background, report, engines, fx, fxWindows: fx?.items.map(trackMod.fxWindow!),
        fxKey: fxKeyOf({ ...track, fx, repaint: result.repaint }),
        repaintKey: result.repaintKey ?? null, ...(result.repaint && { repaint: result.repaint }), problem: null });
    } catch (error) {
      looks.push({ id, name: id, cues: [], background: null, report: [], fxKey: "", repaintKey: null,
        problem: error instanceof Error ? error.message : String(error) });
    }
  }

  const pkgPath = resolve(root, "package.json");
  const pkg = existsSync(pkgPath) ? (readJson(pkgPath) as { name?: unknown }) : {};
  const projectName = typeof pkg.name === "string" && pkg.name ? pkg.name : basename(root);

  const bgSupport = detectBackgroundSupport(root);

  const room = {
    C: [scene.room.C[0], scene.room.C[1]] as [number, number],
    A: [scene.room.A[0], scene.room.A[1]] as [number, number],
    N: [scene.room.N[0], scene.room.N[1]] as [number, number],
  };
  const det = room.A[0] * room.N[1] - room.N[0] * room.A[1];
  const worldToRoom = (x: number, z: number): [number, number] => {
    const dx = x - room.C[0];
    const dz = z - room.C[1];
    return [
      (dx * room.N[1] - dz * room.N[0]) / det,
      (room.A[0] * dz - room.A[1] * dx) / det,
    ];
  };

  const tl = motion.timelineForTools();

  const perFrame = tl.perFrame.map((pf, idx) => {
    const bx = pf.bx ?? pf.x;
    const bz = pf.bz ?? pf.z;
    const [u, v] = worldToRoom(bx, bz);
    const place =
      track.frames[idx]?.film?.place ??
      (typeof motion.bodyPlaceAt === "function" ? motion.bodyPlaceAt(pf.t) : 0);
    return {
      speed: pf.speed,
      u,
      v,
      yawDeg: pf.yaw * RAD_TO_DEG,
      pitchDeg: pf.pitch * RAD_TO_DEG,
      place,
    };
  });

  const waypoints = (blocking.PATH ?? []).map((p) => {
    const x = room.C[0] + p.u * room.A[0] + p.v * room.N[0];
    const z = room.C[1] + p.u * room.A[1] + p.v * room.N[1];
    return {
      u: p.u,
      v: p.v,
      x,
      z,
      ...(p.dwell !== undefined ? { dwell: p.dwell } : {}),
      ...(p.speed !== undefined ? { speed: p.speed } : {}),
    };
  });

  const subjects = tl.subjects.map((s) => ({
    name: s.name,
    x: s.x,
    y: s.y,
    z: s.z,
    u: s.u,
    v: s.v,
  }));

  const steps = tl.steps.map((s) => ({
    t: s.t,
    x: s.x,
    y: s.y,
    z: s.z,
    foot: s.foot,
  }));

  const leans =
    typeof motion.anchorTime === "function"
      ? (blocking.LEANS ?? []).map((l, k) => {
          const lt0 = motion.anchorTime!(l.a, l.o);
          const lt1 = lt0 + l.inDur + l.hold + l.outDur;
          const parts = ["lean"];
          if (l.fwd) parts.push(`fwd ${l.fwd}`);
          if (l.side) parts.push(`side ${l.side}`);
          if (l.down) parts.push(`down ${l.down}`);
          return { t0: lt0, t1: lt1, label: parts.join(" "), ref: { list: "LEANS" as const, index: k }, anchor: tieOf(l) };
        })
      : [];

  // FX_WINDOWS lists EFFECTS first, then the graphics' companion cues in graphic order, then the graphics that are
  // themselves made of splats (kind "formation", which names its graphic) (core/src/fxState.ts).
  const blockEffects = blocking.EFFECTS ?? [];
  // a stored end (`back`): its tie (null = a clock time) and the time it resolves to
  const endOf = (x: unknown): { endAnchor?: StopTie | null; endAt?: number } => {
    const tie = tieOf(x);
    if (tie) {
      const stop = tl.stops[tie.a[1]];
      return stop ? { endAnchor: tie, endAt: stop[tie.a[0]] + tie.o } : {};
    }
    return typeof x === "number" && Number.isFinite(x) ? { endAnchor: null, endAt: x } : {};
  };
  const companions: { gfx: number; fx: number }[] = [];
  (gfxItems.GFX?.items ?? []).forEach((it, gi) => (it.fx ?? []).forEach((_, fi) => companions.push({ gfx: gi, fx: fi })));
  const effects = (fxState.FX_WINDOWS ?? []).map((w, i) => {
    const base = { kind: w.kind, place: w.place, from: w.from, to: w.to };
    if (i < blockEffects.length) {
      return { ...base, ref: { list: "EFFECTS" as const, index: i }, anchor: tieOf(blockEffects[i].at), ...endOf(blockEffects[i].back) };
    }
    const formed = fxState.FX?.items[i];
    if (formed?.kind === "formation") {
      const index = (gfxItems.GFX?.items ?? []).findIndex((it) => it.name === formed.name);
      const it = gfxItems.GFX?.items?.[index];
      return { ...base, detail: formed.name, ...(it && { ref: { list: "GFX" as const, index, name: it.name }, anchor: null, ...endOf(it.until), ...(it.wake ? { wake: true } : {}) }) };
    }
    const c = companions[i - blockEffects.length];
    const owner = c ? gfxItems.GFX?.items?.[c.gfx] : undefined;
    if (!c || !owner) return base;
    return { ...base, ref: { list: "GFX" as const, index: c.gfx, name: owner.name }, anchor: null, fxIndex: c.fx, ...endOf(owner.fx?.[c.fx]?.back) };
  });

  for (const w of draftWindows) {
    effects.push({ kind: w.kind, place: w.place, from: Math.max(0, w.from), to: Math.min(motion.DURATION_IN_FRAMES / motion.FPS, w.to), draftId: w.draftId } as (typeof effects)[number]);
  }

  const portals: TimelineInput["portals"] = [];
  if (
    portalState.FILM &&
    typeof portalState.clockOf === "function" &&
    typeof portalState.crossTime === "function"
  ) {
    for (let i = 0; i < portalState.FILM.portals.length; i++) {
      if (portalState.FILM.portals[i].morphOnly) continue;
      const c = portalState.clockOf(i);
      const ct = portalState.crossTime(i);
      portals.push({
        ignite: c.ignite,
        openS: c.openS,
        close: c.close,
        closeS: c.closeS,
        cross: Number.isFinite(ct) ? ct : null,
        ref: { list: "PORTAL_KEYS" as const, index: i },
        igniteAnchor: tieOf(blocking.PORTAL_KEYS?.[i]?.ignite),
        closeAnchor: tieOf(blocking.PORTAL_KEYS?.[i]?.close),
      });
    }
  }

  const rawGfx = gfxItems.GFX;
  const resolvedGfx =
    rawGfx?.items?.length && typeof gfxResolve.resolveGfx === "function"
      ? gfxResolve.resolveGfx({ ...rawGfx, items: rawGfx.items }, {
          fps: track.fps,
          frames: track.frames.length,
          frameSize: size,
          hFov: cam.hFov,
          pose: (f) => ({ pos: track.frames[f].pos, quat: track.frames[f].quat }),
        })
      : rawGfx;
  // resolveGfx drops `wake`, so it is read from the raw items (same order).
  const graphics = (resolvedGfx?.items ?? []).map((it, gi) => ({
    name: it.name,
    kind: it.kind,
    t0: it.t0,
    ...(typeof it.until === "number" ? { until: it.until } : {}),
    ...(rawGfx?.items?.[gi]?.wake ? { wake: true } : {}),
    ref: { list: "GFX" as const, index: gi, name: it.name },
  }));

  const folderSrtPath = resolve(root, "out", `${basename(root)}_vo.srt`);
  const pkgSrtPath = resolve(root, "out", `${projectName}_vo.srt`);
  const srtPath = existsSync(folderSrtPath)
    ? folderSrtPath
    : existsSync(pkgSrtPath)
      ? pkgSrtPath
      : null;
  const voice = srtPath ? parseSrt(readFileSync(srtPath, "utf8")) : [];

  const marks = (Array.isArray(reviewMarks.REVIEW_MARKS) ? reviewMarks.REVIEW_MARKS : []).map((m) => ({
    t: m.t,
    label: m.label,
    ...(m.row !== undefined ? { row: m.row } : {}),
  }));

  const rows = rowsFromFilm({
    fps: tl.fps,
    frames: tl.frames,
    durationS: tl.durationS,
    move,
    stops: tl.stops,
    looks: tl.looks.map((l, k) => {
      const key = blocking.LOOKS?.[k];
      // the model lengthens a turn to keep it under the film's turn speed: the block shows that length, and says so
      const asked = typeof key?.dur === "number" ? key.dur : 0;
      const detail =
        l.dur > asked + 0.005
          ? `turns ${Math.round(Math.abs(l.angDeg ?? 0))} deg in ${Math.round(l.dur * 100) / 100} s (written ${Math.round(asked * 100) / 100} s; the camera model keeps turns under the film's turn speed)`
          : undefined;
      return {
        t: l.t,
        dur: l.dur,
        target: l.target,
        ...(detail !== undefined && (l.angDeg ?? 0) !== 0 ? { detail } : {}),
        ...(key ? { ref: { list: "LOOKS" as const, index: k }, anchor: tieOf(key) } : {}),
      };
    }),
    leans,
    effects,
    portals,
    graphics,
    speed: tl.perFrame.map((f) => f.speed),
    steps: tl.steps.map((s) => ({ t: s.t })),
    voice,
    marks,
  });

  const staleFocus = practice || focusSource.startsWith("center autofocus") ? null : focusSource;
  const staleExposure =
    Array.isArray(expo.ev) && expo.ev.length > 0 && expo.ev.length !== total
      ? `exposure.json has ${expo.ev.length} frames, walk has ${total}`
      : null;
  const staleSound = checkStaleSound(root, tl.durationS, steps);

  const engineKey = engineKeyOf(track, reviewMarks.REVIEW_ENGINE_KEY);
  const compileKey = compileKeyOf(track, reviewMarks.REVIEW_ENGINE_KEY);
  const scans = new Set(["scene.ply", ...(track.film?.places.flatMap(place => place.files) ?? [])]);
  const scanStamps: Record<string, string> = {};
  for (const name of scans) {
    const stat = statSync(resolve(root, "public", name), { throwIfNoEntry: false });
    if (stat?.isFile()) scanStamps[name] = `${stat.size}-${stat.mtimeMs}`;
  }

  const glide =
    move === "glide" && tl.glide
      ? { speed: tl.glide.speed, height: tl.glide.height, ease: tl.glide.ease }
      : undefined;

  const gfxRaw = gfxItems.GFX?.items ?? [];
  let sceneTheme: unknown = gfxItems.GFX?.theme;
  if (typeof sceneTheme !== "string") {
    try {
      sceneTheme = (readJson(resolve(root, "src", "scene.json")) as { theme?: unknown }).theme;
    } catch {
      sceneTheme = undefined;
    }
  }
  const filmValues: FilmValues = {
    effects: (blocking.EFFECTS ?? []).map((c) => plainValues(c)),
    graphics: gfxRaw.map((g) => {
      const { fx: _fx, ...rest } = plainValues(g);
      return rest;
    }),
    graphicFx: gfxRaw.map((g) => (g.fx ?? []).map((c) => plainValues(c))),
    looks: (blocking.LOOKS ?? []).map((c) => plainValues(c)),
    leans: (blocking.LEANS ?? []).map((c) => plainValues(c)),
    portals: (blocking.PORTAL_KEYS ?? []).map((c) => plainValues(c)),
    theme: typeof sceneTheme === "string" ? sceneTheme : null,
  };

  return {
    format: "splat-walkthrough-film",
    calibrated: calibrated(scene),
    calibrationTodo: hasCalibrationTodo(scene),
    starterScene: creation.includes("timeline: 1") && isStarterScene(scene) &&
      (!track.film || (track.film.places.length === 1 && !track.film.portals.length && !track.film.places[0].added?.length)),
    version: 1,
    conventions: `${track.conventions} Room frame: world (x, z) = C + u*A + v*N. Times are seconds on the film's clock; frame = round(t * fps).`,
    project: { name: projectName, engine: detectEngine(root) },
    track,
    move,
    ...(glide !== undefined ? { glide } : {}),
    background,
    supports: { background: bgSupport.background, sky: bgSupport.sky },
    room,
    perFrame,
    route: { curve: "catmull-rom-centripetal", waypoints },
    subjects,
    steps,
    timeline: { fps: tl.fps, frames: tl.frames, durationS: tl.durationS, rows },
    stale: { focus: staleFocus, exposure: staleExposure, sound: staleSound },
    sound: findSound(root),
    engineKey,
    compileKey,
    viewKey: viewKeyOf(track),
    sceneKey: sceneKeyOf(track, reviewMarks.REVIEW_ENGINE_KEY),
    fxKey: fxKeyOf(track),
    ...(ids && { looks }),
    walkKey: walkKeyOf(track),
    scanStamps,
    fxWindows: typeof trackMod.fxWindow === "function" ? track.fx?.items.map(trackMod.fxWindow) : undefined,
    drafts: draftPreviews,
    values: filmValues,
    ...(sourceVersions ? { sourceVersions } : {}),
  };
};

const hash = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const hashKey = (track: FilmDoc["track"], fx: unknown, reviewKey: unknown): string =>
  hash([track.scene, track.camera, track.size, track.film ?? null, fx ?? null, reviewKey ?? null,
    ...(track.repaint ? [track.repaint] : [])]);

export const viewKeyOf = (track: FilmDoc["track"]): string =>
  hash([track.camera, track.size, track.lensMode ?? null, track.lensFov ?? null, track.shape ?? null]);

export const walkKeyOf = (track: FilmDoc["track"]): string =>
  hash([track.fps, track.frames.length, track.frames.map(f => [f.pos, f.quat])]);

export const sceneKeyOf = (track: FilmDoc["track"], reviewKey: unknown): string =>
  hash([track.scene, track.film ?? null, reviewKey ?? null, ...(track.repaint ? [track.repaint] : [])]);

/** Everything the page was built from: a change means the page must reload. */
export const engineKeyOf = (track: FilmDoc["track"], reviewKey: unknown): string => hashKey(track, track.fx, reviewKey);

/**
 * What the project's own engine was compiled from: the engine key with the Morph Lab fields the engine reads through
 * uniforms every frame left out (`setPatternUniforms`, `setMorphUniforms` in core/src/morphlab/uniforms.ts): a
 * pattern's `settings` except `pattern` (the numbers, axis, mirror and debug flags) and a morph's `radius`, `softness` and
 * `style`. The mode, `settings.pattern` (the reveal field is compiled in), mask, timing (`t0`, `ramp`, `back`, `dur`), centre, layout and places stay in the key: they pick
 * the compiled shader, the portal timing or the film's places. A film with no pattern, morph or fog has compileKey === engineKey.
 */
const compiledFx = (fx: FxDef | undefined) => {
  if (!fx || !fx.items.some((it) => it.kind === "pattern" || it.kind === "morph" || it.kind === "fog")) return fx;
  const items = fx.items.map((it) => {
    if (it.kind === "fog") {
      const fixed = { ...it };
      for (const field of liveWeather) Reflect.deleteProperty(fixed, field.key);
      return fixed;
    }
    if (it.kind === "pattern") {
      // settings.pattern picks the reveal field the shader is built with, so it stays in the key
      const { settings, ...rest } = it;
      return { ...rest, settings: { pattern: settings?.pattern } };
    }
    if (it.kind === "morph") {
      const { radius: _radius, softness: _softness, style: _style, ...rest } = it;
      return rest;
    }
    return it;
  });
  return { ...fx, items };
};

export const compileKeyOf = (track: FilmDoc["track"], reviewKey: unknown): string =>
  hashKey(track, compiledFx(track.fx), reviewKey);

export const fxKeyOf = (track: FilmDoc["track"]): string => {
  const fx = compiledFx(track.fx);
  const keyed = (value: unknown) => hash(track.repaint ? [value, track.repaint] : value);
  if (!fx) return keyed(null);
  // The first draft starts with FX_LOOK, whereas the project's FX puts items first.
  const { items: rawItems, ...look } = fx;
  const items = rawItems.map(item => {
    const { draft, draftId, ...effect } = item as typeof item & { draft?: boolean; draftId?: number };
    return effect;
  });
  return keyed({ items, ...look });
};

const sleepBuf = new Int32Array(new SharedArrayBuffer(4));

const sleepSync = (ms: number): void => {
  Atomics.wait(sleepBuf, 0, 0, ms);
};

export const renameWithRetry = (
  from: string,
  to: string,
  opts?: { rename?: (src: string, dest: string) => void; timeoutMs?: number; intervalMs?: number },
): void => {
  const doRename = opts?.rename ?? renameSync;
  const timeoutMs = opts?.timeoutMs ?? 500;
  const intervalMs = opts?.intervalMs ?? 10;
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      doRename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if ((code === "EPERM" || code === "EACCES" || code === "EBUSY") && Date.now() < deadline) {
        sleepSync(intervalMs);
        continue;
      }
      throw err;
    }
  }
};

export const writeFilm = async (
  projectDir: string,
  outFile?: string,
): Promise<{ file: string; ms: number; film: FilmDoc }> => {
  const started = performance.now();
  const root = resolve(projectDir);
  const film = await buildFilm(root);
  const file = resolve(outFile ?? resolve(root, "review", "out", "film.json"));
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(film));
    renameWithRetry(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  const ms = Math.round(performance.now() - started);
  return { file, ms, film };
};
