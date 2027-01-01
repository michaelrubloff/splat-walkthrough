import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import type { FilmDoc } from "./film-types.ts";
import { isExampleRoute } from "./page/earlyTimeline.ts";
import { renderPython } from "./renderPython.mts";

type World = [number, number, number];
const roles = ["start", "end", "subject", "reveal"] as const;
export type WalkBrief = {
  brief: string;
  duration?: number;
  shape?: string;
  start?: string;
  end?: string;
  subject?: string;
  reveal?: string;
  starterHash?: string;
  anchors?: Record<string, World>;
  anchorSignature?: string;
};

export type WalkProgress = {
  brief: WalkBrief | null;
  invalidBrief?: boolean;
  unsupported?: boolean;
  version: string;
  canPlan: boolean;
  issue?: string;
  linked: boolean;
  calibrated: boolean;
  scale?: number;
  views: number;
  reviewed: number;
  inspectionComplete: boolean;
  uncertain: number;
  found: number;
  signature?: string;
  missing: string[];
  staleAnchors: boolean;
};

const briefName = "walk-brief.json";
const surveyTool = resolve(import.meta.dirname, "../../core/tools/survey_status.py");
const inventory = promisify(execFile);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const vector = (v: unknown, size: number): v is number[] => Array.isArray(v) && v.length === size && v.every(Number.isFinite);
const names = (b: WalkBrief) => [...new Set(roles.flatMap(r => b[r] ? [b[r]] : []))];

function readBrief(root: string): WalkBrief | null {
  const path = join(root, briefName);
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isFile() || st.size > 256 * 1024) throw Error("Use a regular walk-brief.json under 256 KiB.");
  let b: unknown;
  try { b = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")); }
  catch { throw Error("Check the JSON in walk-brief.json."); }
  if (!record(b) || typeof b.brief !== "string" || !b.brief.trim() || [...b.brief].length > 8192)
    throw Error("Add a brief of up to 8192 characters to walk-brief.json.");
  for (const key of roles) {
    const label = b[key];
    if (label !== undefined && (typeof label !== "string" || !label.trim() || [...label].length > 160))
      throw Error("Use a name of up to 160 characters for " + key + " in walk-brief.json.");
  }
  if (b.duration !== undefined && (typeof b.duration !== "number" || !Number.isFinite(b.duration) || b.duration <= 0))
    throw Error("Use a positive duration in seconds in walk-brief.json.");
  if (b.shape !== undefined && (typeof b.shape !== "string" || !["16:9", "9:16", "1:1", "4:5"].includes(b.shape)))
    throw Error("Check the requested shape in walk-brief.json.");
  if (b.anchors !== undefined && (!record(b.anchors) || !Object.values(b.anchors).every(v => vector(v, 3))))
    throw Error("Each landmark in walk-brief.json needs three world coordinates in metres.");
  return b as WalkBrief;
}

// Match tools/new_scan.py's neutral_scene_json, including both prompts. A real
// room can have identity axes or keep a TODO remark after its survey.
export function isStarterScene(scene: unknown): boolean {
  if (!record(scene)) return false;
  // Capture paths, conversion metadata and an optional sky vary at creation.
  const { ply, source, sky, skyNear, far, ...frame } = scene;
  return typeof ply === "string" && !!ply && isDeepStrictEqual(frame, {
    TODO: "Stage 1 survey: scale from the place's published dimensions, level the floor, fit the room frame",
    scale: 1, flipX: false, rot: [0, 0, 0], floor: 0,
    room: { C: [0, 0], A: [1, 0], N: [0, 1], note: "TODO: say what C is, and where A and N point" },
  });
}

export function hasCalibrationTodo(scene: unknown): boolean {
  return record(scene) && ("TODO" in scene ||
    (record(scene.room) && typeof scene.room.note === "string" && /^\s*TODO\b/i.test(scene.room.note)));
}

// Survey coverage is a separate question from whether the camera coordinates are defined.
export function calibrated(scene: unknown): scene is { scale: number; places?: unknown[]; portals?: unknown[]; added?: unknown[] } {
  if (!record(scene) || hasCalibrationTodo(scene) || typeof scene.scale !== "number" || !Number.isFinite(scene.scale) ||
      scene.scale <= 0 || !Number.isFinite(scene.floor) || !record(scene.room) ||
      (scene.rot !== undefined && !vector(scene.rot, 3))) return false;
  const { C, A, N } = scene.room;
  return vector(C, 2) && vector(A, 2) && vector(N, 2) && Math.abs(Math.hypot(...A) - 1) < 1e-3 &&
    Math.abs(Math.hypot(...N) - 1) < 1e-3 && Math.abs(A[0] * N[0] + A[1] * N[1]) < 1e-3;
}

// Stat captures only. A changed review ledger, brief or calibration invalidates every pending result.
// Include the actual bytes of the small editable inputs even on filesystems with coarse timestamps.
function stamp(root: string): string {
  const h = createHash("sha256").update(realpathSync.native(root));
  const publicDir = join(root, "public");
  const captures = statSync(publicDir, { throwIfNoEntry: false })?.isDirectory()
    ? readdirSync(publicDir).filter(name => /\.ply$/i.test(name)).sort().map(name => "public/" + name) : [];
  for (const name of [...captures, "src/generated/floor.json", "src/generated/floors.json"]) {
    const st = statSync(join(root, name), { bigint: true, throwIfNoEntry: false });
    h.update(JSON.stringify([name, st && [st.dev, st.ino, st.size, st.mtimeNs].map(String)]));
  }
  for (const name of [briefName, "src/scene.json", "src/generated/survey.json", "tools/out/survey-review.json"]) {
    const path = join(root, name);
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (st && (!st.isFile() || st.size > 16 * 1024 * 1024)) throw Error("Check size and type of " + name + ".");
    h.update(name).update(st ? createHash("sha256").update(readFileSync(path)).digest("hex") : "absent");
  }
  return h.digest("hex");
}

const initial = (version: string): WalkProgress => ({
  version, brief: null, canPlan: false, linked: false, calibrated: false, views: 0, reviewed: 0,
  inspectionComplete: false, uncertain: 0, found: 0, missing: [], staleAnchors: false,
});

async function inspect(root: string, version: string): Promise<WalkProgress> {
  const p = initial(version);
  const stop = (issue: string) => ({ ...p, issue });
  p.linked = !!statSync(join(root, "public/scene.ply"), { throwIfNoEntry: false })?.isFile();
  try { p.brief = readBrief(root); }
  catch (e) { return { ...stop((e as Error).message), invalidBrief: true }; }
  if (!p.linked) return stop("Restore the capture link at public/scene.ply.");
  let scene;
  try { scene = JSON.parse(readFileSync(join(root, "src/scene.json"), "utf8").replace(/^\uFEFF/, "")); }
  catch { return stop("Check the calibration file src/scene.json."); }
  if (!calibrated(scene)) return stop("Confirm the scale, floor and room axes in src/scene.json.");
  p.calibrated = true;
  p.scale = scene.scale;
  if (scene.places?.length || scene.portals?.length || scene.added?.length)
    return { ...stop("Plan a single room without portals or added layers. Keep this walk."), unsupported: true };
  if (!p.brief) return stop("Add the brief and the names of the start and end to walk-brief.json.");
  const b = p.brief;
  if (b.duration && b.duration > 120) return stop("Choose up to 120 seconds for the first walk.");
  try {
    const { stdout } = await inventory(renderPython(root, process.platform),
      ["-I", "-B", "-X", "utf8", surveyTool, "--project", root], { windowsHide: true, timeout: 8000 });
    const { survey, signature } = JSON.parse(stdout);
    if (!/^[a-f0-9]{64}$/.test(signature)) throw Error("no signature");
    p.signature = signature;
    p.views = survey.views;
    p.reviewed = survey.reviewed;
    p.uncertain = survey.uncertain.length;
    p.found = Object.keys(survey.people_found).length;
    p.staleAnchors = !!Object.keys(b.anchors ?? {}).length && b.anchorSignature !== signature;
    p.missing = names(b).filter(n => p.staleAnchors || !Object.hasOwn(b.anchors ?? {}, n));
    if (survey.previous_coverage_invalidated) return stop("Scan, calibration or views changed. Recheck scale, inspect the views and confirm pins.");
    if (!p.views) return stop("Prepare survey views with tools/mkviews.py.");
    if (p.uncertain) return stop("Recheck uncertain views and record observations with tools/survey_status.py.");
    if (!survey.inspection_complete) return stop("Inspect the remaining views and record them with tools/survey_status.py.");
    p.inspectionComplete = true;
  } catch {
    return stop("Cannot read survey coverage. Check Python and run tools/survey_status.py in the project.");
  }
  if (!b.start || !b.end) return stop("Name the start and end in walk-brief.json to mark them here.");
  if (p.staleAnchors) return stop("The room or survey changed. Recheck note positions and mark the landmarks again.");
  if (p.missing.length) return stop("Mark “" + p.missing[0] + "” in the preview.");
  p.canPlan = true;
  return p;
}

// Share in-flight inventories across tabs and callers. Recheck after the subprocess so an old
// signature can never authorize a new brief. Transient failures expire even without a file change.
const cache = new Map<string, { version: string; result: Promise<WalkProgress>; until: number }>();
export async function readProgress(root: string): Promise<WalkProgress> {
  try {
    for (let i = 0; i < 3; ++i) {
      const version = stamp(root);
      let entry = cache.get(root);
      if (!entry || entry.version !== version || entry.until < Date.now()) {
        entry = { version, result: inspect(root, version), until: Infinity };
        if (cache.size >= 16) cache.delete(cache.keys().next().value!);
        cache.set(root, entry);
      }
      const status = await entry.result;
      if (stamp(root) !== version) continue;
      if (status.calibrated && status.brief && !status.signature && entry.until === Infinity) entry.until = Date.now() + 5000;
      return structuredClone(status);
    }
    return { ...initial(""), issue: "Survey files are changing. Checking again shortly." };
  } catch (e) {
    cache.delete(root);
    return { ...initial(""), issue: "Check the project files. " + (e as Error).message };
  }
}

const problem = (status: number, message: string) => Object.assign(Error(message), { status });

export async function confirmAnchor(root: string, body: unknown): Promise<WalkProgress> {
  if (!record(body) || typeof body.version !== "string" || typeof body.name !== "string" || !vector(body.world, 3))
    throw problem(400, "Send the current brief version, a landmark name and a world point.");
  const p = await readProgress(root);
  if (p.version !== body.version || !p.brief || !p.inspectionComplete || !p.signature)
    throw problem(409, "The project changed. Check the survey and choose the point again.");
  const b = p.brief;
  if (!names(b).includes(body.name)) throw problem(400, "Choose a landmark from the current brief.");
  const updated = {
    ...b,
    ...(p.staleAnchors ? { previousAnchors: { signature: b.anchorSignature, anchors: b.anchors } } : {}),
    anchors: { ...(!p.staleAnchors && b.anchors), [body.name]: body.world },
    anchorSignature: p.signature,
  };
  const path = join(root, briefName);
  const pending = path + "." + randomUUID() + ".tmp";
  const lock = path + ".lock";
  try { writeFileSync(lock, String(process.pid), { flag: "wx" }); }
  catch { throw problem(409, "Brief busy. Retry after the other writer finishes or check walk-brief.json.lock."); }
  try {
    const json = JSON.stringify(updated, null, 2) + "\n";
    if (Buffer.byteLength(json) > 256 * 1024) throw problem(422, "Reduce the size of walk-brief.json before marking landmarks.");
    writeFileSync(pending, json, { flag: "wx" });
    if (stamp(root) !== p.version) throw problem(409, "The project changed. Choose the point again.");
    renameSync(pending, path);
  } finally {
    try { rmSync(pending, { force: true }); }
    finally { rmSync(lock, { force: true }); }
  }
  return readProgress(root);
}

// One read-only worker per capture/version, shared by simultaneous timeline tabs.
// Never write a pose into the exported film, the project or the survey ledger.
export function previewFloor(root: string, signal?: AbortSignal) {
  let last: { key: string; result: Promise<unknown> } | undefined;
  return (doc: FilmDoc | null) => {
    const stamp = doc?.scanStamps["scene.ply"];
    const version = doc?.sourceVersions?.["src/scene.json"];
    if (signal?.aborted || !doc?.starterScene || !isExampleRoute(doc) || !stamp || !version) return null;
    const key = JSON.stringify([stamp, version]);
    if (last?.key === key) return last.result;
    const result = inventory(renderPython(root, process.platform),
      ["-I", "-B", "-X", "utf8", resolve(import.meta.dirname, "../../tools/preview_floor.py"), String(doc.track.scene.scale)],
      { cwd: root, windowsHide: true, timeout: 20000, maxBuffer: 4096, signal }).then(({ stdout }) => {
        const pose = JSON.parse(stdout);
        if (typeof pose?.reason === "string" && /^[a-z_]{1,32}$/.test(pose.reason)) return { reason: pose.reason };
        const st = statSync(join(root, "public/scene.ply"));
        if (st.size + "-" + st.mtimeMs !== stamp) return { reason: "scan_changed" };
        if (!pose || !vector(pose.rot, 3) || !Number.isFinite(pose.floor) ||
            typeof pose.flipX !== "boolean") return { reason: "invalid_pose" };
        return { stamp, version, pose };
      }).catch(error => ({ reason: error.killed ? "timeout" : "worker_failed" }));
    last = { key, result };
    void result.then(value => {
      if ("reason" in value && last?.result === result) last = undefined;
    });
    return result;
  };
}
