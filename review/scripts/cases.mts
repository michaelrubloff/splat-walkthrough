import ts from "typescript";
import { hasBackgroundStatement, setBackground } from "../src/blockingEdit.mts";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { fxDefGlows } from "../../core/src/fxMath.ts";
import { fxWindow, type FxItem } from "../../core/src/track.ts";
import type { FilmDoc } from "../src/film-types.ts";
import { cueFromExample, readCatalog } from "../src/library.mts";
import { warmTimes } from "../src/page/liveValues.ts";
import { appendEffect, effectsArray, makeDraft, type Cue } from "./edits.mts";

const checks = ["cases", "pick", "memory", "failure", "legacy", "apply", "looks"] as const;
export const usage = `Usage: node scripts/check-live-effects.mts <project> --port <n> --out <dir>
       [--cases <file.json>] [--checks ${checks.join(",")}] [--legacy-port <n>]
       [--with-looks] [--browser <path>] [--dxc] [--timeout <seconds>]

Use idle throwaway projects served at 1080p. Select checks with a comma-separated list. Ask for looks by name:
a run without --checks leaves it out. --with-looks makes the memory check switch round the project's looks.
The legacy port identifies a second project via /api/v1/hello. Default timeout per phase is 120 s.
Case JSON is an array of {name, setup?, change, frames, expect?}. Frames are indices or "auto".
Edits are {effects: [...]}, {appendLibrary: "night", t: 1}, or {blocking: {find, replace}}.`;

export function parseOptions(args: string[]) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    port: { type: "string" }, "legacy-port": { type: "string" }, out: { type: "string" },
    cases: { type: "string" }, checks: { type: "string" }, browser: { type: "string" },
    "with-looks": { type: "boolean", default: false }, dxc: { type: "boolean", default: false }, timeout: { type: "string", default: "120" },
  } });
  const port = Number(values.port);
  const legacyPort = values["legacy-port"] === undefined ? undefined : Number(values["legacy-port"]);
  const valid = (n: number) => Number.isInteger(n) && n > 0 && n <= 65535;
  const timeout = Number(values.timeout) * 1000;
  const selected = values.checks?.split(",").map(s => z.enum(checks).parse(s.trim())) ?? checks.filter(c => c !== "looks");
  if (positionals.length !== 1 || !positionals[0].trim() || !values.out?.trim() || !valid(port)
    || (legacyPort !== undefined && (!valid(legacyPort) || port === legacyPort))
    || !Number.isInteger(timeout) || timeout < 1 || timeout > 2 ** 31 - 1 || values.cases === "") throw Error(usage);
  return { project: resolve(positionals[0]), port, legacyPort, out: resolve(values.out), checks: [...new Set(selected)],
    withLooks: values["with-looks"], cases: values.cases, browser: values.browser, timeout, dxc: values.dxc };
}

export type Options = ReturnType<typeof parseOptions>;
const name = z.string().trim().min(1);
const cue = z.object({ kind: name }).catchall(z.json());
const edit = z.union([
  z.strictObject({ effects: z.array(cue) }),
  z.strictObject({ appendLibrary: name, t: z.number().nonnegative() }),
  z.strictObject({ blocking: z.strictObject({ find: z.string().min(1), replace: z.string() }) }),
]);
const schema = z.strictObject({
  name, setup: z.array(edit).optional(), change: z.array(edit).min(1),
  frames: z.union([z.literal("auto"), z.array(z.int().nonnegative()).min(1)]),
  expect: z.enum(["swap", "remount", "resize", "reload", "none"]).optional(),
});
type Edit = z.infer<typeof edit>;
export type Case = z.infer<typeof schema> & { skip?: string };

export function parseCases(input: unknown): Case[] {
  const list = z.array(schema).min(1).parse(input);
  if (new Set(list.map(c => c.name)).size !== list.length) throw Error("Duplicate case name");
  return list;
}

export function editSource(source: string, edits: Edit[], film: FilmDoc) {
  for (const e of edits) {
    if ("effects" in e) {
      const { start, end } = effectsArray(source);
      source = source.slice(0, start) + JSON.stringify(e.effects) + source.slice(end);
    } else if ("appendLibrary" in e) {
      source = appendEffect(source, makeDraft(film, e.appendLibrary, e.t).cue!);
    } else {
      const { find, replace } = e.blocking;
      const index = source.indexOf(find);
      if (index < 0 || source.indexOf(find, index + 1) >= 0) throw Error("Expected exactly one occurrence of " + find);
      source = source.slice(0, index) + replace + source.slice(index + find.length);
    }
  }
  return source;
}

export function lookCycle(film: FilmDoc) {
  const ids = (film.looks ?? []).filter(l => !l.problem).map(l => l.id);
  return ids.length === 1 ? [ids[0], null] : ids;
}

/** Why a look cannot be compared on this film, if it cannot: to load it fresh, the check writes it into blocking.ts. */
export function lookSkip(source: string, look: NonNullable<FilmDoc["looks"]>[number]): string | undefined {
  if (look.problem) return look.problem;
  if (look.background && !hasBackgroundStatement(source)) {
    return "The look sets a background and src/blocking.ts has no BACKGROUND line to write it into";
  }
}

export function lookSource(source: string, film: FilmDoc, look: NonNullable<FilmDoc["looks"]>[number]) {
  const { start, end, items } = effectsArray(source);
  const kept = items.filter((_, i) => film.values?.effects[i]?.look === undefined).map(i => source.slice(i.pos, i.end));
  const cues = [...kept, ...look.cues.map(c => JSON.stringify({ ...c, look: look.id }))];
  let next = source.slice(0, start) + "[" + cues.join(",") + "]" + source.slice(end);
  if (hasBackgroundStatement(next) || look.background) next = setBackground(next, look.background);
  if (look.fx && look.fx.glow !== film.track.fx?.glow) {
    const file = ts.createSourceFile("blocking.ts", next, ts.ScriptTarget.Latest);
    for (const stmt of file.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const { name, initializer } of stmt.declarationList.declarations) {
        if (name.getText(file) !== "FX_LOOK" || !initializer) continue;
        const value = `{ ...(${initializer.getText(file)}), glow: ${look.fx.glow} }`;
        return next.slice(0, initializer.getStart(file)) + value + next.slice(initializer.end);
      }
    }
    throw Error("Expected FX_LOOK in src/blocking.ts");
  }
  return next;
}

export function autoFrames(film: FilmDoc) {
  const { track, timeline } = film;
  const frames = new Set([0]);
  for (const window of film.fxWindows ?? track.fx?.items.map(fxWindow) ?? []) {
    const [time] = warmTimes([window], timeline.durationS);
    if (time === undefined) continue;
    // Use the actual mid-readout clock. Rounding seconds * fps can miss a short window.
    let best = -1, distance = Infinity;
    for (const [i, input] of track.frames.entries()) {
      const t = input.t ?? input.film?.t ?? i / timeline.fps;
      const delta = Math.abs(t - time);
      if (t > window[0] && t < window[1] && delta <= distance + 1e-10) {
        best = i;
        distance = delta;
      }
    }
    if (best < 0) throw Error("No frame inside effect window " + window);
    frames.add(best);
  }
  return [...frames];
}

export const dropTime = (film: FilmDoc) => Math.min(1, film.timeline.durationS / 4);

export function defaultCases(film: FilmDoc, source: string): Case[] {
  const t = dropTime(film);
  const result: Case[] = [];
  const effect = (id: string) => cue.parse(makeDraft(film, id, t).cue);
  const snow = effect("snow"), night = effect("night");
  const variant = (name: string, before: typeof night[], after: typeof night[], skip?: string) => {
    result.push({ name, setup: [{ effects: before }], change: [{ effects: after }], frames: "auto", skip });
  };
  variant("no effects", [snow], []);
  for (const entry of readCatalog().filter(e => e.group === "Effects")) {
    const name = "Library " + entry.id;
    if (entry.id === "morph") {
      variant(name, [], [], "Needs a second place");
      continue;
    }
    try {
      variant(name, [], [effect(entry.id)]);
    } catch (err) {
      if (!String(err).includes("point pick")) throw err;
      variant(name, [], [], "Needs a point pick");
    }
    if (entry.id === "pattern") {
      // A separate explicit fixture uses the example's origin, without a simulated click.
      variant("Morph Lab pattern", [], [cue.parse({ ...cueFromExample(entry.example), at: t })]);
    }
  }
  variant("stack night + snow", [], [night, snow]);
  // The glow predicate reads only kind, stars and pick, shared by raw and resolved cues.
  const glows = (item: Cue) => fxDefGlows({ items: [item as FxItem] });
  const on = [night, snow].find(glows), off = [night, snow].find(item => !glows(item));
  if (!on || !off) throw Error("Library needs a glowing and a non-glowing effect");
  variant("glow on", [off], [on]);
  variant("glow off", [on], [off]);
  variant("night with sky", [], [{ ...night, sky: {
    day: [[0.2, 0.5, 1], [0.7, 0.8, 1]], night: [[0, 0, 0.03], [0.05, 0.07, 0.15]],
  } }]);
  variant("remove stack", [night, snow], []);
  const lens = /\bconst\s+LENS_HFOV\s*(?::\s*number\s*)?=\s*(\d+(?:\.\d+)?)\b/.exec(source);
  // An arrow keeps the walk (and blocking.ts) in the page bundle; other graphics remount to rebuild.
  const graphics = film.values?.graphics ?? [];
  const lensExpect = graphics.some(g => g.kind === "arrow") ? "reload" : graphics.length ? "remount" : "resize";
  result.push({ name: "camera LENS_HFOV", frames: "auto", expect: lensExpect,
    change: lens ? [{ blocking: { find: lens[0], replace: lens[0].slice(0, -lens[1].length) + (Number(lens[1]) + 1) } }] : [],
    skip: lens ? undefined : "No numeric LENS_HFOV declaration" });
  return result;
}
