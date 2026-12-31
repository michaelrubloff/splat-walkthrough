import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { appendGrade, fileVersion } from "./filmEdit.mts";
import { studioFile } from "./studioLock.mts";
import type { FilmDoc, Vec3 } from "./film-types.ts";

type Range = [number, number];
type Lock = { lo: number; hi: number };
type Grade = { kind: "grade"; at: number; amount: number };
type Change = Grade | { kind: "hold"; index: number; dwell: number; keep: boolean }
  | { kind: "look"; index: number; target: string; offset: number; duration: number };
type Choice = { name: string; edit: Change[]; from: number; delta: number; warnings: string[] };
const tick = (n: number) => Math.round(n * 1000) / 1000;

const metadata = z.object({
  versions: z.array(z.object({ id: z.string(), name: z.string() })),
  lock: z.object({ lo: z.int().nonnegative(), hi: z.int().nonnegative() }).nullish(),
});

function summary(root: string) {
  const path = join(root, studioFile);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return { versions: [], lock: null };
  try {
    if (stat.isFile() && fileVersion(root, studioFile)) return metadata.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch { /* Keep the request readable when the local project needs recovery. */ }
  return { versions: [], lock: null, unavailable: true };
}

/** Generic positional edits don't run the measured camera transaction. */
export function guardCameraLock(root: string, action: "edit" | "undo") {
  const info = summary(root);
  if ("unavailable" in info) throw new Error("Check review/studio.json before changing the camera.");
  if (info.lock) {
    const hint = action === "undo" ? "Open Cuts to undo a verified edit or release the lock."
      : "Use Route to check this change against the lock or release it under Cuts.";
    throw Object.assign(Error("Camera frames " + info.lock.lo + "–" + info.lock.hi + " are locked. " + hint), { status: 409 });
  }
}

// Explicit allow-list. Never serialize a project snapshot, draft row, request list or note.
export function directionContext(root: string, film: FilmDoc, frame: number, range?: Range | null, pin?: Vec3 | null) {
  const { fps, frames, rows } = film.timeline;
  const [lo, hi] = range ?? [frame, frame];
  const cues = rows.flatMap(row => row.kind !== "segments" || !["walk", "looks", "effects", "graphics", "leans", "portals"].includes(row.id)
    ? [] : row.segments.filter(s => s.draftId === undefined && s.t0 <= hi / fps && s.t1 >= lo / fps)
      .map(({ label, t0, t1 }) => ({ row: row.id, label, t0, t1 })));
  return {
    ...summary(root), frame, range: range ?? null, pin: pin ?? null, fps, frames, cues,
    subjects: film.subjects.map(({ name, x, y, z }) => ({ name, x, y, z })),
    sources: film.sourceVersions, engine: film.project.engine, move: film.move,
    checks: film.stale, walkKey: film.walkKey,
  };
}

function gradeProblem(film: FilmDoc) {
  if (film.project.engine === "playcanvas") return "This engine cannot add a warm grade.";
  if (film.track.fx?.items.some(it => it.kind === "grade" && !("draft" in it))) {
    return "This cut already has a grade. Adjust its strength in the inspector.";
  }
}

// Invoked by the camera transaction, including for a combined turn and warmth edit.
export function gradeEdit(source: string, film: FilmDoc, edit: Grade): string {
  const problem = gradeProblem(film);
  if (problem) throw Error(problem);
  if (!Number.isFinite(edit.at) || edit.at < 0 || edit.at >= (film.timeline.frames - 1) / film.timeline.fps ||
      !Number.isFinite(edit.amount) || edit.amount <= 0 || edit.amount > 1) {
    throw Error("Choose a grade strength above 0 through 100% and a time before the last frame.");
  }
  return appendGrade(source, edit.at, edit.amount);
}

const input = z.object({
  text: z.string().trim().min(1).max(4000), frame: z.int().nonnegative(),
  range: z.tuple([z.int().nonnegative(), z.int().nonnegative()]).nullish(),
  point: z.tuple([z.number(), z.number(), z.number()]).nullish(),
  target: z.string().max(256).optional(), base: z.string().optional(),
});

type Proposal = {
  context: ReturnType<typeof directionContext>; text: string; base?: string;
  choices: Choice[]; question?: string; targets?: string[]; lock?: Lock; undo?: boolean;
};

const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const seconds = (match: RegExpMatchArray | null, fallback: number) => {
  if (!match) return fallback;
  const n = match[1];
  return n === "half" ? 0.5 : words.includes(n) ? words.indexOf(n) : Number(n);
};
const duration = /(\d+(?:\.\d+)?|half|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:s|secs?|seconds?)\b/i;

function matches(text: string, names: string[]) {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const line = " " + norm(text) + " ";
  const full = names.filter(n => norm(n) && line.includes(" " + norm(n) + " "));
  // Only accept a short noun if it identifies exactly one subject.
  return full.length ? full : names.filter(n => norm(n).split(" ").some(key =>
    key.length > 2 && !["the", "and", "for", "one", "two"].includes(key) && line.includes(" " + key + " ")));
}

/** Small offline vocabulary. No provider, request queue, file writes or arbitrary code execution. */
export async function propose(root: string, film: FilmDoc, body: unknown): Promise<Proposal> {
  const result = input.safeParse(body);
  if (!result.success) {
    const field = result.error.issues[0].path[0];
    throw Error(field === "text" ? "Enter a direction of 1 to 4000 characters." : `Check the ${String(field ?? "direction")} and try again.`);
  }
  const { text, frame, range, point, target, base } = result.data;
  const { fps, frames, rows } = film.timeline;
  if (frame >= frames || (range && (range[0] > range[1] || range[1] >= frames))) {
    throw Error("The selection changed. Check the playhead and loop.");
  }
  const context = directionContext(root, film, frame, range, point);
  const p: Proposal = { context, text, base, choices: [] };
  const ask = (question: string): Proposal => ({ ...p, choices: [], question });
  const line = text.toLowerCase();
  // Recognize pace before "slow" can soften a turn or "at" can target a gaze.
  if (/\b(slower|faster|slow\s+down|speed\s+up|pace|speed|slow(?:ly)?)\b/.test(line))
    return ask("Direct can change turns, holds and warmth, and you can set walking speed in Route → Time → Set pace.");
  if (/^@/.test(line)) return ask("Use @ in the timeline bar to open the Library.");
  if (/\b(don't|don’t|do not|never|without)\b/.test(line)) return ask("Describe just the change to make. Use Lock to protect a range.");
  if (/\b(undo|revert|take back)\b/.test(line)) return { ...p, undo: true };
  const lock = line.match(/\b(first|last|opening|ending)\s*(\d+(?:\.\d+)?|half|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:s|secs?|seconds?)\b/);
  if (lock && /\b(keep|leave|preserve|unchanged|lock|protect)\b/.test(line)) {
    const n = Math.round(seconds(lock[0].match(duration), 0) * fps);
    if (n < 1 || n > frames) return ask("How many seconds should be protected within this cut?");
    const end = /last|ending/.test(lock[1]);
    return { ...p, lock: end ? { lo: frames - n, hi: frames - 1 } : { lo: 0, hi: n - 1 } };
  }
  const two = /\b(two|2|both)\s+(different\s+)?(endings?|versions?|alternatives?|cuts?|options?|takes?)\b/.test(line);
  const earlier = /\b(earlier|sooner|advance)\b/.test(line);
  const gentle = /\b(gentler?|soften|ease|easier|smoother?)\b/.test(line);
  const light = /\b(lights?|lighting|lamps?|fixtures?)\b/.test(line);
  const warm = /\bwarm(?:th|er)?\b/.test(line) && (!light || /\b(grade|color|picture)\b/.test(line));
  const hold = !two && !earlier && /\b(hold|pause|stay|linger|wait)\b/.test(line);
  const aim = /\b(turn(?:ing)?|look(?:ing)?|face|aim|point|pan)\b/.test(line);
  const look = two || aim;
  if (!look && !warm && !hold) {
    return ask(light ? "Lighting changes need a fixture. Would a warm color grade work instead?"
      : "Try an earlier turn, a longer hold, a warmer picture or two endings.");
  }
  if (film.move !== "walk" || (film.track.film?.places.length ?? 1) > 1) return ask("Choose a measured single-room walk.");
  const row = (id: string) => {
    const r = rows.find(r => r.id === id);
    return r?.kind === "segments" ? r.segments.filter(s => s.draftId === undefined) : [];
  };
  const t = frame / fps;
  const stops = row("walk").filter(s => /^stop \d+$/.test(s.label));
  const stop = stops.findIndex(s => s.t0 <= t && t < s.t1);
  const stopIndices = film.route.waypoints.flatMap((wp, i) => wp.dwell !== undefined ? [i] : []);
  const turns = row("looks").filter(s => s.ref?.list === "LOOKS" && s.ref.index > 0 && s.anchor);
  const names = context.subjects.map(s => s.name);
  const candidates = target ? names.filter(n => n === target) : matches(line, names);
  const explicit = /\b(?:at|toward[s]?|face|to)\s+(?:the\s+|that\s+)?(?!turn\b|look\b|start\b)\w+/.test(line);
  const ending = two || /\b(ending|final|last)\b/.test(line);
  const current = ending ? turns.at(-1) : turns.find(s => t >= s.t0 && t <= s.t1)
    ?? turns.find(s => s.t0 >= t) ?? turns.at(-1);
  const named = candidates.length === 1 ? candidates[0] : undefined;
  const turn = named && current?.label !== named
    ? turns.find(s => s.label === named && s.t1 >= t) ?? current : current;
  const subject = named ?? turn?.label;
  if (look && !two && !earlier && !gentle && !named && !explicit && !target && !duration.test(line))
    return ask("Describe the turn, a confirmed subject, a longer hold or a warmer picture.");
  if (look && (!subject || !names.includes(subject) || (!named && (candidates.length > 1 || explicit || !!target)))) {
    if (!names.length) return ask("Confirm the gaze target in the walk brief first.");
    return { ...ask("Which confirmed subject should the camera face?"), targets: names };
  }
  if (look && (!turn || turn.ref?.list !== "LOOKS" || !turn.anchor)) return ask("Add a timed turn in the camera editor first.");
  if (hold && (stop < 0 || stopIndices[stop] === undefined)) return ask("Which stop should last longer? Move the playhead to its pause.");
  const until = frames / fps;
  const lockEnd = context.lock?.lo === 0 ? (context.lock.hi + 1) / fps : 0;
  const forSeconds = seconds(line.match(duration), 1);
  const unsupported = /\b(?:exposure|focus|blur|zoom|lens|panorama|crop|framing|music|sound|audio|mute|titles?|fog|weather|sky|people|remove|retouch)\b/.test(line);
  if (unsupported) return ask("Direct can change turn timing, confirmed gaze targets, holds and picture warmth.");
  for (const variant of two ? [0, 1] : [0]) {
    const soften = two ? variant === 1 : gentle;
    const early = two ? variant === 0 : earlier;
    const grade = two ? variant === 1 && warm : warm;
    const name = two ? variant === 0 ? "Early turn" : grade ? "Gentle warmth" : "Gentle turn"
      : hold ? "Longer hold" : early ? "Earlier turn" : look ? "Revised turn" : "Warm picture";
    const warnings: string[] = [], edit: Change[] = [];
    let start = until, delta = 0;
    if (light) warnings.push("Scene lights stay unchanged. A grade adjusts picture color.");
    if (/\bopening\b/.test(line) && !lockEnd) warnings.push("Opening protection is off. Lock the opening in Cuts to verify unchanged camera samples.");
    if (hold) {
      const index = stopIndices[stop];
      delta = forSeconds;
      edit.push({ kind: "hold", index, dwell: tick(film.route.waypoints[index].dwell! + delta), keep: false });
      start = Math.min(start, stops[stop].t1);
      // Lengthening an arrival-keyed pause leaves the next gaze fixed unless it
      // moves too. Departure-keyed cues already follow the longer hold.
      if (!look) for (const gaze of turns) {
        if (gaze.t0 < t || gaze.ref?.list !== "LOOKS" || gaze.anchor?.a[0] !== "arr" || gaze.anchor.a[1] !== stop) continue;
        start = Math.min(start, gaze.t0);
        edit.push({ kind: "look", index: gaze.ref.index, target: gaze.label, offset: tick(gaze.anchor.o + delta), duration: tick(gaze.t1 - gaze.t0) });
      }
      warnings.push("Extends the stop and cut. Review later cue times and pins.");
    }
    if (look && turn?.ref?.list === "LOOKS" && turn.anchor && subject) {
      const anchor = turn.t0 - turn.anchor.o;
      const length = turn.t1 - turn.t0;
      const lead = /\b(?:over|in|for)\s+/.test(line) ? 0.75 : seconds(line.match(duration), 0.75);
      // Prefer an onset inside the loop if the previous onset was also inside.
      const lower = range && range[0] / fps < turn.t0 ? range[0] / fps : 0;
      const offset = early ? Math.max(0, Math.ceil((Math.max(lockEnd, lower) - anchor) * 1000) / 1000,
        turn.anchor.o - lead) : turn.anchor.o;
      // Preserve the measured settling interval after the final turn.
      const desired = /\b(?:over|in|for)\s+/.test(line) && !two ? seconds(line.match(duration), length)
        : soften ? Math.min(length + 0.6, until - anchor - offset - 1.26) : length;
      if (desired <= 0) return ask("The protected opening leaves no time for this turn. Shorten it or extend the cut.");
      if (early && offset >= turn.anchor.o) warnings.push("The turn already starts at the first available moment.");
      if (soften && desired <= length) warnings.push("The remaining time limits the turn. Review the proposed duration.");
      const arrive = anchor + offset;
      start = Math.min(start, turn.t0, arrive);
      edit.push({ kind: "look", index: turn.ref.index, target: subject, offset: tick(offset), duration: tick(desired) });
      if (arrive + desired > until) warnings.push("The turn extends past the current ending.");
    }
    if (grade) {
      const problem = gradeProblem(film);
      if (problem) warnings.push(problem);
      else {
        const at = tick(Math.max(lockEnd, two ? turn?.t0 ?? 0 : 0, range ? range[0] / fps : Math.max(0, t - 0.7)));
        if (at >= until - 1 / fps) return ask("Pick an earlier moment for the grade to fade in.");
        edit.push({ kind: "grade", at, amount: 0.7 });
        start = Math.min(start, at);
      }
    }
    if (range && (start * fps < range[0] || range[1] !== frames - 1)) warnings.push("This change reaches outside the selected span.");
    if (!edit.length) return ask(warnings[0] ?? "Choose a different direction.");
    p.choices.push({ name, edit, from: Math.max(0, Math.min(frames - 1, Math.floor(start * fps))), delta, warnings });
  }
  return p;
}
