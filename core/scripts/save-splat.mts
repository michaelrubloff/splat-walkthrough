/**
 * Write the film's effects, as they stand at one moment, into a new scan ([save-splat]). The film's own scan is only read.
 *
 *   node scripts/save-splat.mts --time <film seconds> [--look <id|file|none>] [--held | --at <s|name> [--until <s>]]
 *                               [--moment name=<s>] [--place <name|index>] [--out <file.ply>] [--keep-all] [--dry-run]
 *
 *   --time      the moment to save, in seconds of the film
 *   --look      a look of src/looks or a look file; none leaves the film's look out. Without it: the film as it is.
 *               --held, --at, --until and --moment say when the look plays, as for export-look.mts
 *   --place     which place's scan (default: the one the camera is in at that moment)
 *   --out       default out/splats/<project>_<look or film>_<seconds>s_v<N>.ply. A file that exists is never replaced
 *   --keep-all  keep the splats an effect hides; without it the file leaves them out
 *   --dry-run   say what would be saved and what would not, and write nothing
 *
 * Beside the PLY it writes <file>.ply.json: what was saved, from which scan and what was left out. new_scan.py reads it
 * to keep the survey for a film made from the saved scan. Exit code 1 when nothing was saved.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, realpathSync, rmSync, statfsSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fxFor, RESOLVED_GFX } from "../src/fxState.ts";
import { camPositionAt, DURATION_S } from "../src/motion.ts";
import { PLACES } from "../src/places.ts";
import { FILM, placeAt } from "../src/portalState.ts";
import type { FxItem } from "../src/track.ts";
import { lookFromArgs, type ResolvedLook } from "./lookFiles.mts";
import { bakeRows, plyFingerprint, readLayout, type BakeCounts, type PlyLayout } from "./plyRows.mts";
import { splatPlan, type PlanEffect } from "./splatPlan.mts";

export type SaveHost = {
  say?: (line: string) => void; signal?: AbortSignal; onProgress?: (share: number) => void;
  /** Free bytes on the volume of a folder. */
  free?: (folder: string) => number;
};
type Fingerprint = ReturnType<typeof plyFingerprint>;
type Part = { source: string; temp: string; layout: PlyLayout; counts: BakeCounts; from: Fingerprint; file: Fingerprint };

const project = resolve(import.meta.dirname, "..");
const STATES: Record<PlanEffect["state"], string> = {
  saved: "saved", partly: "partly saved", idle: "not playing", elsewhere: "in another place", "left out": "left out",
};
const whole = (n: number) => n.toLocaleString("en-US");
const megabytes = (n: number) => `${(n / 1e6).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
const inside = (folder: string, path: string) => {
  const way = relative(folder, path);
  return !isAbsolute(way) && !/^\.\.(?:[\\/]|$)/.test(way);
};

function options(args: string[]) {
  const own = new Map<string, string>(), look: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    const into = ["--time", "--look", "--place", "--out", "--keep-all", "--dry-run"].includes(key) ? own : undefined;
    if (!into && !["--held", "--at", "--until", "--moment"].includes(key)) {
      throw new Error(`Unknown option ${key}. Use --time, --look, --held, --at, --until, --moment, --place, --out, --keep-all or --dry-run.`);
    }
    if (into?.has(key)) throw new Error(`Use ${key} only once.`);
    if (["--held", "--keep-all", "--dry-run"].includes(key)) {
      if (into) into.set(key, "");
      else look.push(key);
      continue;
    }
    const value = args[++i];
    // A time may be negative on the command line; it is refused by its value.
    if (!value || value.startsWith("--")) throw new Error(`${key} needs a value.`);
    if (into) into.set(key, value);
    else look.push(key, value);
  }
  if (look.length && !own.has("--look")) throw new Error(`${look[0]} says when a look plays, so it needs --look.`);
  const time = Number(own.get("--time")?.trim() || NaN);
  if (!Number.isFinite(time)) throw new Error("--time needs the moment to save, in seconds of the film.");
  if (time < 0 || time > DURATION_S) throw new Error(`--time ${time} is outside the film, which runs from 0 to ${DURATION_S.toFixed(2)} s.`);
  return { own, look, time };
}

function placeOf(value: string | undefined, time: number) {
  if (value === undefined) return PLACES[placeAt(time)];
  const place = PLACES.find(p => p.name === value) ?? (/^\d+$/.test(value) ? PLACES[Number(value)] : undefined);
  return place ?? (() => { throw new Error(`There is no place ${JSON.stringify(value.slice(0, 60))}. The film has ${PLACES.map(p => p.name).join(", ")}.`); })();
}

/** Where a path really is, through any folder link, for a folder that may not exist yet. */
function realFolder(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  return parent === path ? path : join(realFolder(parent), basename(path));
}
const taken = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const beside = (ply: string) => ({ ply, sky: ply.slice(0, -4) + "_sky.ply", record: ply + ".json" });

const stamp = (path: string) => {
  const s = statSync(path, { bigint: true });
  return `${s.size}-${s.mtimeNs}`;
};

export async function saveSplat(args: string[], host: SaveHost = {}): Promise<string | undefined> {
  const say = host.say ?? console.log;
  const { own, look: lookFlags, time } = options(args);
  const source = own.get("--look");
  const look: ResolvedLook | undefined = source === undefined ? undefined : lookFromArgs(source, lookFlags);
  if (look?.repaint) throw Error("Repaint requires a render-time look. Export a view or render the walk instead.");
  const film = look ?? fxFor(), place = placeOf(own.get("--place"), time);
  const rings = FILM?.portals.some(p => !p.morphOnly) ? FILM.look : null;
  const plan = splatPlan({
    fx: film.fx, background: film.background, labels: film.labels, places: PLACES.map(p => p.name),
    sky: place.files.length > 1 + (place.added?.length ?? 0), added: !!place.added?.length,
    graphics: RESOLVED_GFX.items.length, ring: rings,
  }, time, place.index);
  for (const line of look?.report ?? []) say(`Look    ${line}`);
  for (const e of plan.effects) say(`Effect  ${e.kind} (${e.label}): ${STATES[e.state]}. ${e.sentence}`);
  say(`Left out: ${plan.leftOut.join(", ")}.`);
  if (plan.refused.length) throw new Error(`Nothing can be saved at ${time} s. ${plan.refused.join(" ")}`);
  if (!plan.scan.length) throw new Error(`There is no effect to save in ${place.name} at ${time} s.`);

  const pub = realpathSync.native(join(project, "public"));
  const inputs = [{ items: plan.scan, path: join(project, "public", place.files[0]) },
    ...(plan.sky.length ? [{ items: plan.sky, path: join(project, "public", place.files[1]) }] : [])];
  const layouts: PlyLayout[] = [];
  for (const { path } of inputs) layouts.push(await readLayout(path));
  if (layouts[0].saved) say("Note: this scan is already a saved splat. Each save loses a little, so start from the original scan if you have it.");
  const bytes = layouts.reduce((n, l) => n + l.body + l.count * l.stride, 0);

  const wanted = own.get("--out"), label = look ? (look.id === "none" ? "film" : look.id) : "film";
  if (wanted !== undefined && !/[^\\/]\.ply$/i.test(wanted)) throw new Error("--out needs a file name that ends in .ply.");
  const folder = realFolder(wanted === undefined ? join(project, "out/splats") : dirname(resolve(wanted)));
  if (inside(pub, folder)) throw new Error("--out cannot be inside public/, where the film's own scan is.");
  const stem = `${basename(project).replace(/[^A-Za-z0-9_-]+/g, "-")}_${label}_${Number(time.toFixed(3))}s`;
  const names = (n: number) => beside(join(folder, wanted === undefined ? `${stem}_v${n}.ply` : basename(wanted)));
  const free = (n: number) => { const all = names(n); return [all.ply, all.sky, all.record].every(p => !taken(p)); };
  const exists = () => new Error(`${names(1).ply} or a file that belongs to it already exists. Choose another --out: nothing is ever replaced.`);
  if (wanted !== undefined && !free(1)) throw exists();
  if (own.has("--dry-run")) {
    say(`At most ${whole(layouts[0].count)} splats, ${megabytes(bytes)}. Nothing was written.`);
    return;
  }

  mkdirSync(folder, { recursive: true });
  const room = host.free?.(folder) ?? (() => { const s = statfsSync(folder); return s.bavail * s.bsize; })();
  if (room < bytes * 1.05) throw new Error(`Not enough disk space: the save needs up to ${megabytes(bytes * 1.05)} and ${megabytes(room)} is free.`);

  const lens = camPositionAt(time).toArray(), matrix = place.matrix.toArray(), temps: string[] = [], parts: Part[] = [];
  try {
    const { fxKernel } = await import("./fxKernel.mts");
    for (const [i, { items, path }] of inputs.entries()) {
      host.signal?.throwIfAborted();
      const before = stamp(path), from = plyFingerprint(path);
      const kernel = await fxKernel(items, { time, lens, matrix, glowKey: plan.glowKey });
      const id = createHash("sha256").update(JSON.stringify([from, items satisfies FxItem[], time, lens, matrix, plan.glowKey, own.has("--keep-all")])).digest("hex").slice(0, 16);
      const temp = join(folder, `.scan.part-${randomUUID().replaceAll("-", "")}.ply`);
      const input = await open(path, "r");
      try {
        const output = await open(temp, "wx");
        temps.push(temp);
        try {
          const counts = await bakeRows(input, layouts[i], output, { kernel, id, keepAll: own.has("--keep-all"), signal: host.signal, onProgress: i ? undefined : host.onProgress });
          await output.sync();
          parts.push({ source: path, temp, layout: layouts[i], counts, from, file: from });
        } finally { await output.close(); }
      } finally { await input.close(); }
      if (stamp(path) !== before) throw new Error(`The scan changed while it was read (public/${place.files[i]}). Nothing was saved. Try again.`);
      parts[i].file = plyFingerprint(temp);
      if (!i && !parts[0].counts.changed && !parts[0].counts.dropped) throw new Error(`The effects change no splat in ${place.name} at ${time} s, so there is nothing to save.`);
    }
    host.signal?.throwIfAborted();
    const [main, sky] = parts;
    const record = {
      format: "splat-walkthrough-saved-splat", version: 1, project: basename(project),
      source: main.from, file: main.file, ...(sky && { sky: { source: sky.from, file: sky.file } }),
      look: look ? { id: look.id, hash: look.lookHash } : null, time, place: { index: place.index, name: place.name }, lens,
      moved: main.counts.moved, counts: main.counts, effects: plan.effects, leftOut: plan.leftOut,
    };
    for (let n = 1; ; n++) {
      if (!free(n)) {
        if (wanted !== undefined) throw exists();
        continue;
      }
      const all = names(n), made: string[] = [];
      try {
        // A link fails when the name exists, so a file made meanwhile is never replaced.
        linkSync(main.temp, all.ply);
        made.push(all.ply);
        if (sky) {
          linkSync(sky.temp, all.sky);
          made.push(all.sky);
        }
        writeFileSync(all.record, JSON.stringify(record, null, 2) + "\n", { flag: "wx" });
      } catch (error) {
        for (const path of made) unlinkSync(path);
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
        if (wanted !== undefined) throw exists();
        continue;
      }
      const { counts } = main;
      const more = (n: number, text: string) => n ? `, ${whole(n)} ${text}` : "";
      say(`Saved   ${all.ply}`);
      if (sky) say(`Sky     ${all.sky}`);
      say(`Splats  ${whole(counts.read)} -> ${whole(counts.written)} (${whole(counts.dropped)} dropped, ${whole(counts.changed)} changed${more(counts.overWhite, "now over white")}${more(counts.notFinite, "left as they were")})`);
      say(`Size    ${megabytes(main.from.size)} -> ${megabytes(main.file.size)}`);
      if (main.layout.rest) {
        say("Shine   View-dependent color was carried over, dimmed and tinted with the base color. The scan holds only the shine it was captured with, "
          + `so none was invented${counts.moved ? ", and a splat that moved shows its shine as seen in its new place" : ""}.${counts.shineLimited ? ` It was limited on ${whole(counts.shineLimited)} splats.` : ""}`);
      }
      if (counts.overWhite) say("Bright  Colors over white show only in an engine with extSplats on. Others, and SPZ, cut them at white.");
      say("Original unchanged. The effects are fixed in the new file, so start from the original, not from this file, for the next version.");
      // A new film from this file copies src/blocking.ts (new_scan.py --from), so the film's own effects would run again.
      const own = plan.effects.filter(e => /^(?:saved|partly)$/.test(e.state) && !e.label.startsWith("Look ")).map(e => `${e.label} (${e.kind})`);
      if (own.length) say(`Next    A film made from this file with new_scan.py --from copies this film's effects too. Remove ${own.join(", ")} from it (src/blocking.ts, or the graphic's own fx), or they are applied twice.`);
      return all.ply;
    }
  } finally {
    for (const temp of temps) rmSync(temp, { force: true, maxRetries: 5 });
  }
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2), stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"] as const) process.once(name, () => stop.abort(new Error("Stopped. Nothing was saved.")));
  if (args.includes("--help")) {
    console.log("node scripts/save-splat.mts --time <film seconds> [--look <id|file|none>] [--held | --at <s|name> [--until <s>]] [--moment name=<s>]\n"
      + "  [--place <name|index>] [--out <file.ply>] [--keep-all] [--dry-run]\nSee TOOLS.md, \"Save a look as a splat\".");
  } else {
    let shown = 0;
    try {
      await saveSplat(args, { signal: stop.signal, onProgress: share => {
        if (share < 1 && share >= shown + 0.25) console.log(`        ${Math.round((shown = share) * 100)}%`);
      } });
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  }
}
