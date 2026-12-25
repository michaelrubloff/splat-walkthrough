/**
 * The exchange file: a film's walk, looks and timing as plain numbers for another program (a 3D editor), and back.
 * Only `fields` comes back, and only numbers: no text of the file ever reaches the project's source.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Exchange, ExchangeChange, ExchangeField, ExchangePlan, FieldRef, ImportResult } from "./exchange-types.ts";
import type { FilmDoc, Segment, StopTie } from "./film-types.ts";
import { buildFilm, renameWithRetry } from "./film.mts";
import { applyEdit, applyToSources, EditConflictError, EditRefusedError, readLiteral } from "./filmEdit.mts";
import type { EditOp, FilmFile, FilmSources, WalkOp } from "./filmEdit-types.ts";
import { oneLineError, runExportChild } from "./watch.mts";

const FILES = ["src/blocking.ts", "src/gfxItems.ts", "src/scene.json"] as const;
const MAX_BYTES = 32 * 1024 * 1024;
const BUILD_TIMEOUT_MS = 120_000;
const CONVENTIONS =
  "Right-handed, +Y up, meters, seconds, lowest floor at y = 0. Room frame: (x, z) = C + u*A + v*N. " +
  "The camera looks down its local -Z with +Y up; quaternions are [x, y, z, w]; matrices are column-major. " +
  "Only fields come back: change a field's value and put the value it had in base.";

const r6 = (x: number): number => Math.round(x * 1e6) / 1e6 + 0;
const ms = (x: number): number => Math.round(x * 1000) / 1000 + 0;
const parseJson = (text: string): unknown => JSON.parse(text.replace(/^\uFEFF/, ""));
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const keyOf = (ref: FieldRef, path: (string | number)[]): string =>
  JSON.stringify([ref.list, "index" in ref ? ref.index : null, "name" in ref ? ref.name : null, path]);
/** Less than half a step is the noise of a program that keeps positions in 32 bits. */
const isNoise = (f: ExchangeField): boolean => typeof f.base === "number" && f.value !== null && Math.abs(f.value - f.base) <= 0.0005;
const nameOf = (ref: FieldRef, path: (string | number)[]): string => {
  const name = "name" in ref ? (/^[\w$]+$/.test(ref.name) ? ref.name : JSON.stringify(ref.name)) : "";
  return `${ref.list}${"index" in ref ? `[${ref.index}]` : ""}${name ? ` ${name}` : ""} ${path.join(".")}`;
};

// ------------------------------------------------------------------ export --

/** The film's sources, and the versions `buildFilm` gives the same bytes. */
const readSources = (root: string) => {
  const sources: FilmSources = {};
  const versions: Partial<Record<FilmFile, string>> = {};
  for (const file of FILES) {
    const path = join(root, file);
    const bytes = existsSync(path) ? readFileSync(path) : undefined;
    versions[file] = bytes ? createHash("sha256").update(bytes).digest("hex") : "";
    if (bytes) sources[file] = bytes.toString("utf8");
  }
  return { sources, versions };
};

export const toExchange = (film: FilmDoc, sources: FilmSources): Exchange => {
  const fields: ExchangeField[] = [];
  const at = new Map<string, number>(); // keyOf -> index in fields
  const glide = film.move === "glide";
  const waypoints = film.route.waypoints;

  /** Lists a number. `value` is what the running film uses, undefined when the film does not say. */
  const add = (ref: FieldRef, path: (string | number)[], unit: ExchangeField["unit"], value: number | null | undefined, closed?: string): void => {
    const written = readLiteral(sources, ref, path);
    const shown = value !== undefined ? value : "value" in written ? written.value : null;
    if (value === undefined && shown === null) return;
    const why =
      closed ??
      ("why" in written ? written.why
        : value === undefined ? "The film does not play this entry, so its time cannot be checked."
        : written.value !== value ? "The film uses another number than the one written in the source." : undefined);
    at.set(keyOf(ref, path), fields.length);
    fields.push({ ref, path, value: shown, unit, edit: why === undefined, ...(why !== undefined ? { why } : {}) });
  };
  const addNumbers = (ref: FieldRef, values: Record<string, unknown>, keys: string[], unit: (key: string) => ExchangeField["unit"]): void => {
    for (const key of keys) if (typeof values[key] === "number") add(ref, [key], unit(key), values[key]);
  };
  /** A time that is a number on the clock, or an offset `o` from a stop. `tie` is what the timeline says about it. */
  const addTime = (ref: FieldRef, path: (string | number)[], clock: unknown, tie: StopTie | null | undefined, closed?: string): void => {
    if (typeof clock === "number") add(ref, path, "s", clock, closed);
    else add(ref, [...path, "o"], "s", tie?.o, closed);
  };

  const segments: Segment[] = film.timeline.rows.flatMap((r) => (r.kind === "segments" ? r.segments : [])).filter((s) => s.draftId === undefined);
  const segment = (list: string, index: number, more: (s: Segment) => boolean = () => true): Segment | undefined =>
    segments.find((s) => s.ref?.list === list && "index" in s.ref && s.ref.index === index && more(s));

  waypoints.forEach((p, index) => {
    const ref = { list: "PATH" as const, index };
    const ends = index === 0 || index === waypoints.length - 1;
    add(ref, ["u"], "m", p.u);
    add(ref, ["v"], "m", p.v);
    if (p.dwell !== undefined) add(ref, ["dwell"], "s", p.dwell, glide && !ends ? "A glide does not stop on the way, so this is not used." : undefined);
    add(ref, ["speed"], "m/s", p.speed ?? null,
      glide ? "A glide has one speed for the whole route, so this is not used." : index === 0 ? "No leg arrives at the first waypoint, so this is not used." : undefined);
  });
  for (const s of film.subjects) for (const key of ["u", "v", "y"] as const) add({ list: "SUBJ", name: s.name }, [key], "m", s[key]);

  const values = film.values;
  values?.looks.forEach((v, index) => addNumbers({ list: "LOOKS", index }, v, ["o", "dur"], () => "s"));
  values?.leans.forEach((v, index) =>
    addNumbers({ list: "LEANS", index }, v, ["o", "fwd", "side", "down", "inDur", "hold", "outDur"], (k) => (k === "fwd" || k === "side" || k === "down" ? "m" : "s")));
  values?.effects.forEach((v, index) => {
    const s = segment("EFFECTS", index);
    addTime({ list: "EFFECTS", index }, ["at"], v.at, s?.anchor);
    addTime({ list: "EFFECTS", index }, ["back"], v.back, s?.endAnchor);
  });
  values?.portals.forEach((v, index) => {
    const ref = { list: "PORTAL_KEYS" as const, index };
    addTime(ref, ["ignite"], v.ignite, segment("PORTAL_KEYS", index, (s) => s.label === "ring opens")?.anchor);
    addNumbers(ref, v, ["openS"], () => "s");
    addTime(ref, ["close"], v.close,
      segment("PORTAL_KEYS", index, (s) => s.label === "open")?.endAnchor ?? segment("PORTAL_KEYS", index, (s) => s.label === "shuts")?.anchor);
    addNumbers(ref, v, ["closeS"], () => "s");
  });
  values?.graphics.forEach((v, index) => {
    const ref = { list: "GFX" as const, index, name: String(v.name) };
    const wake = v.wake !== undefined || segment("GFX", index, (s) => s.fxIndex === undefined)?.wake;
    const closed = wake ? "This graphic wakes when the walker comes near, so its times are not set here." : undefined;
    for (const key of ["t0", "until"]) if (typeof v[key] === "number") add(ref, [key], "s", v[key], closed);
    values.graphicFx[index]?.forEach((c, k) => {
      const s = segment("GFX", index, (x) => x.fxIndex === k);
      const owned = "This effect belongs to a graphic. Change it in the review window.";
      addTime(ref, ["fx", k, "at"], c.at, s?.anchor, owned);
      addTime(ref, ["fx", k, "back"], c.back, s?.endAnchor, owned);
    });
  });

  /** The fields that a strip's start and stored end are written in: what a drag in the window changes (retime.ts). */
  const edges = (s: Segment): { start: number | null; end: number | null } => {
    const ref = s.ref;
    if (!ref || ref.list === "SCENE") return { start: null, end: null };
    const find = (path: (string | number)[] | null): number | null =>
      path === null ? null : (at.get(keyOf(ref, path)) ?? at.get(keyOf(ref, [...path, "o"])) ?? null);
    if (ref.list === "LOOKS" || ref.list === "LEANS") return { start: find(["o"]), end: null };
    if (ref.list === "PORTAL_KEYS") {
      return { start: find(s.label === "ring opens" ? ["ignite"] : s.label === "shuts" ? ["close"] : null), end: find(s.label === "open" ? ["close"] : null) };
    }
    const base = s.fxIndex !== undefined ? ["fx", s.fxIndex] : [];
    if (ref.list === "GFX" && s.fxIndex === undefined) return { start: find(["t0"]), end: find(["until"]) };
    return { start: find([...base, "at"]), end: s.label === "dissolve" || s.label === "pattern" ? find([...base, "back"]) : null };
  };
  const rows: Exchange["rows"] = [];
  for (const row of film.timeline.rows) {
    if (row.kind === "graph") continue;
    const entries = row.kind === "marks"
      ? row.marks.map((m) => ({ label: m.label, t0: r6(m.t), t1: r6(m.t), start: null, end: null }))
      : row.segments.filter((s) => s.draftId === undefined).map((s) => ({ label: s.label, t0: r6(s.t0), t1: r6(s.t1), ...edges(s) }));
    if (entries.length > 0) rows.push({ id: row.id, label: row.label, entries });
  }

  const nearest = <P,>(list: P[], xz: (p: P) => [number, number], x: number, z: number): number => {
    let best = -1;
    let d = Infinity;
    list.forEach((p, i) => {
      const [px, pz] = xz(p);
      const e = (px - x) ** 2 + (pz - z) ** 2;
      if (e < d) [best, d] = [i, e];
    });
    return best;
  };
  // For display only: the nearest footfall's floor, or in a glide the lens less its height.
  const floorY = (p: { u: number; v: number; x: number; z: number }): number => {
    const step = film.steps[nearest(film.steps, (s) => [s.x, s.z], p.x, p.z)];
    if (step) return step.y;
    const frame = film.track.frames[nearest(film.perFrame, (f) => [f.u, f.v], p.u, p.v)];
    return frame && film.glide ? frame.pos[1] - film.glide.height : 0;
  };
  let stop = 0;
  const { track } = film;
  const places = track.film?.places ?? [];
  const walk = film.timeline.rows.find((r) => r.id === "walk");
  return {
    format: "splat-walkthrough-exchange",
    version: 1,
    conventions: CONVENTIONS,
    project: { name: film.project.name, engine: film.project.engine },
    film: { fps: film.timeline.fps, frames: film.timeline.frames, durationS: r6(film.timeline.durationS), move: film.move, size: track.size ?? [1920, 1080], hFovDeg: r6(track.camera.hFov) },
    room: film.room,
    scan: { file: places[0]?.files[0] ?? "scene.ply", matrix: track.scene.matrix.map(r6) },
    ...(places.length > 1 ? { places: places.map((p) => p.name) } : {}),
    waypoints: waypoints.map((p, index) => ({
      index, x: r6(p.x), z: r6(p.z), floorY: r6(floorY(p)),
      stop: p.dwell !== undefined || (glide && (index === 0 || index === waypoints.length - 1)) ? stop++ : null,
    })),
    subjects: film.subjects.map((s) => ({ name: s.name, x: r6(s.x), y: r6(s.y), z: r6(s.z) })),
    stops: walk?.kind === "segments" ? walk.segments.filter((s) => /^stop \d+$/.test(s.label)).map((s) => ({ arr: r6(s.t0), dep: r6(s.t1) })) : [],
    camera: { pos: track.frames.map((f) => f.pos.map(r6)), quat: track.frames.map((f) => f.quat.map(r6)) },
    rows,
    fields,
  };
};

/** One line per top-level key, and one per item of the lists a person may want to read. */
export const formatExchange = (doc: Exchange): string => {
  const lines = Object.entries(doc).map(([key, value]) => {
    const list = Array.isArray(value) && value.length > 0 && typeof value[0] === "object";
    return `${JSON.stringify(key)}: ${list ? `[\n${value.map((v) => `  ${JSON.stringify(v)}`).join(",\n")}\n ]` : JSON.stringify(value)}`;
  });
  return `{\n ${lines.join(",\n ")}\n}\n`;
};

const outFileProblem = (file: string, doc: Exchange): string | null => {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  const foreign = `${file} is not an exchange file this tool can read, so it is kept. Give another name with --out.`;
  let old: unknown;
  try {
    if (stat.size > MAX_BYTES) return foreign;
    old = parseJson(readFileSync(file, "utf8"));
  } catch {
    return foreign;
  }
  if (!isObject(old) || old.format !== doc.format || old.version !== doc.version || !Array.isArray(old.fields) || old.fields.some((f) => badField(f) !== null)) return foreign;
  const now = new Map(doc.fields.map((f) => [keyOf(f.ref, f.path), f.value]));
  const open = (old.fields as ExchangeField[]).find((f) =>
    f.base !== undefined && !(f.value !== null && (isNoise(f) || now.get(keyOf(f.ref, f.path)) === ms(f.value))));
  return open
    ? `${file} holds a change that is not in the film: ${nameOf(open.ref, open.path)}. Import it first, move the file away, or give another name with --out.`
    : null;
};

/**
 * Builds the exchange of a project. Never replaces another kind of file, or an exchange file with a change that the film
 * does not have yet. Imports the project's modules, so call it at most once per process (buildFilm).
 */
export const writeExchange = async (projectDir: string, outFile?: string): Promise<{ file: string; doc: Exchange }> => {
  const root = resolve(projectDir);
  const film = await buildFilm(root);
  const { sources, versions } = readSources(root);
  if (!film.sourceVersions) throw new Error("A film file is linked from outside the project, so it cannot be exchanged.");
  for (const file of FILES) {
    if (film.sourceVersions[file] !== versions[file]) throw new Error(`${file} changed during the export. Run it again.`);
  }
  const doc = toExchange(film, sources);
  const file = resolve(outFile ?? join(root, "review", "out", "exchange.json"));
  const problem = outFileProblem(file, doc);
  if (problem) throw new Error(problem);
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temp, formatExchange(doc), { flag: "wx" });
    renameWithRetry(temp, file);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
  return { file, doc };
};

// ------------------------------------------------------------------ import --

const PATHS: Record<FieldRef["list"], RegExp> = {
  PATH: /^(u|v|dwell|speed)$/,
  SUBJ: /^(u|v|y)$/,
  LOOKS: /^(o|dur)$/,
  LEANS: /^(o|fwd|side|down|inDur|hold|outDur)$/,
  EFFECTS: /^(at|back)(\.o)?$/,
  PORTAL_KEYS: /^((ignite|close)(\.o)?|openS|closeS)$/,
  GFX: /^(t0|until|fx\.\d+\.(at|back)(\.o)?)$/,
};
const TOP_KEYS = ["format", "version", "conventions", "project", "film", "room", "scan", "places", "waypoints", "subjects", "stops", "camera", "rows", "fields"];
const FIELD_KEYS = ["ref", "path", "value", "unit", "edit", "why", "base"];
const LENGTHS = ["dwell", "dur", "hold", "outDur"];
const ABOVE_0 = ["speed", "inDur", "openS", "closeS"]; // the film divides by these
const MAX_M = 10_000;
const MAX_S = 3600;

const quoted = (v: unknown): string => (JSON.stringify(v) ?? "nothing").slice(0, 80);
const extraKey = (o: Record<string, unknown>, known: string[]): string | undefined => Object.keys(o).find((k) => !known.includes(k));

/** The one-line reason a returned field is not one, or null. */
const badField = (f: unknown): string | null => {
  if (!isObject(f)) return "is not an object";
  const extra = extraKey(f, FIELD_KEYS);
  if (extra !== undefined) return `has an unknown key ${quoted(extra)}`;
  const { ref, path } = f;
  if (!isObject(ref) || typeof ref.list !== "string" || !Object.hasOwn(PATHS, ref.list)) return "names an unknown list";
  const keys = ref.list === "SUBJ" ? ["list", "name"] : ref.list === "GFX" ? ["list", "index", "name"] : ["list", "index"];
  if (Object.keys(ref).length !== keys.length || extraKey(ref, keys) !== undefined) return "has a ref with other keys than its list has";
  if ("index" in ref && !(Number.isInteger(ref.index) && (ref.index as number) >= 0)) return "has an index that is not a whole number";
  if ("name" in ref && typeof ref.name !== "string") return "has a name that is not text";
  if (!Array.isArray(path) || !path.every((p) => typeof p === "string" || Number.isInteger(p)) || !PATHS[ref.list as FieldRef["list"]].test(path.join("."))) {
    return "names an unknown number";
  }
  for (const key of ["value", "base"]) {
    if (!(key in f) && key === "base") continue;
    if (f[key] !== null && !(typeof f[key] === "number" && Number.isFinite(f[key]))) return `has a ${key} that is not a number`;
  }
  return null;
};

const limitOf = (path: (string | number)[], unit: ExchangeField["unit"], value: number): string | null => {
  const key = String(path.at(-1));
  if (ABOVE_0.includes(key) && value <= 0) return "must be above 0";
  if (LENGTHS.includes(key) && value < 0) return "must be 0 or more";
  if (unit === "m" && Math.abs(value) > MAX_M) return `must be within ${MAX_M} m`;
  if (unit !== "m" && Math.abs(value) > MAX_S) return `must be within ${MAX_S}`;
  return null;
};

/** What a returned file would change in the film as it is now. Pure. */
export const planImport = (current: Exchange, returned: unknown): ExchangePlan => {
  const plan: ExchangePlan = { changes: [], conflicts: [], refusals: [], ignored: [] };
  const { refusals, conflicts, changes, ignored } = plan;
  if (!isObject(returned) || returned.format !== "splat-walkthrough-exchange") return refusals.push("This is not an exchange file."), plan;
  if (returned.version !== 1) return refusals.push(`This exchange file has version ${quoted(returned.version)}; this tool reads version 1.`), plan;
  const extra = extraKey(returned, TOP_KEYS);
  if (extra !== undefined) return refusals.push(`The file has an unknown key ${quoted(extra)}.`), plan;
  if (!Array.isArray(returned.fields)) return refusals.push("The file has no list of fields."), plan;
  const now = new Map(current.fields.map((f) => [keyOf(f.ref, f.path), f]));
  const seen = new Set<string>();
  for (const [i, raw] of returned.fields.entries()) {
    const bad = badField(raw);
    if (bad) { refusals.push(`Field ${i} ${bad}.`); continue; }
    const f = raw as ExchangeField;
    const key = keyOf(f.ref, f.path);
    const name = nameOf(f.ref, f.path);
    if (seen.has(key)) { refusals.push(`${name} is in the file twice.`); continue; }
    seen.add(key);
    const mine = now.get(key);
    if (!mine) { conflicts.push(`${name} is not in the film any more.`); continue; }
    if (f.base === undefined) {
      if (f.value !== mine.value) ignored.push(`${name} is ${mine.value} in the film and ${f.value} in the file, with no base`);
      continue;
    }
    if (f.value === null) {
      if (f.base !== null) refusals.push(`${name} has no value. An import cannot remove a number.`);
      continue;
    }
    if (isNoise(f)) continue;
    const to = ms(f.value);
    if (f.base !== mine.value) { conflicts.push(`${name} was ${f.base} when the file was made and is ${mine.value} now.`); continue; }
    if (!mine.edit) { refusals.push(`${name} cannot be changed here: ${mine.why}`); continue; }
    const limit = limitOf(f.path, mine.unit, to);
    if (limit) { refusals.push(`${name} ${limit}, not ${to}.`); continue; }
    if (to !== mine.value) changes.push({ ref: mine.ref, path: mine.path, from: mine.value, to, line: `${name} ${mine.value ?? "unset"} -> ${to}` });
  }
  for (const [key, f] of now) if (!seen.has(key)) conflicts.push(`${nameOf(f.ref, f.path)} is in the film and not in the file.`);
  const after = (ref: FieldRef, path: string[]) => {
    const key = keyOf(ref, path);
    return changes.find((c) => keyOf(c.ref, c.path) === key)?.to ?? now.get(key)?.value;
  };
  for (const c of changes) {
    if (c.ref.list !== "GFX") continue;
    const [t0, until] = [after(c.ref, ["t0"]), after(c.ref, ["until"])];
    if (typeof t0 === "number" && typeof until === "number" && until <= t0) refusals.push(`${nameOf(c.ref, ["until"])} must be after t0 (${until} and ${t0}).`);
  }
  if (refusals.length > 0 || conflicts.length > 0) plan.changes = [];
  return plan;
};

const opOf = (c: ExchangeChange): EditOp | WalkOp => ({ op: "set", ref: c.ref, path: c.path, value: c.to }) as EditOp | WalkOp;

/** The editable numbers of the built film that are not what the import asked for: one written number may be used twice. */
const sideEffects = (before: Exchange, after: Exchange, changes: ExchangeChange[]): string[] => {
  const want = new Map(changes.map((c) => [keyOf(c.ref, c.path), c.to]));
  const got = new Map(after.fields.map((f) => [keyOf(f.ref, f.path), f.value]));
  return before.fields.filter((f) => f.edit).flatMap((f) => {
    const key = keyOf(f.ref, f.path);
    const expected = want.get(key) ?? f.value;
    return got.get(key) === expected ? [] : [`${nameOf(f.ref, f.path)} would become ${got.get(key) ?? "unset"}, not ${expected}.`];
  });
};

/**
 * Clocks of the built film that run backward, by entry: what scripts/portalcheck.mts and scripts/fxcheck.mts fail first.
 * Read from the resolved times, since a moved waypoint moves a time that is tied to a stop.
 */
const clockProblems = (film: FilmDoc): Map<string, string> => {
  const out = new Map<string, string>();
  const s = (t: number) => `${t.toFixed(2)} s`;
  film.track.film?.portals.forEach(({ clock, morphOnly }, i) => {
    if (morphOnly) return;
    const open = clock.ignite + clock.openS;
    // The film comes through JSON, where a time that is not a number is null.
    if (!Number.isFinite(clock.ignite) || !Number.isFinite(clock.close)) out.set(`PORTAL_KEYS[${i}]`, `PORTAL_KEYS[${i}] would have no time: the walk does not reach the stop it is tied to.`);
    else if (!(clock.close > open)) out.set(`PORTAL_KEYS[${i}]`, `PORTAL_KEYS[${i}] would start to shut at ${s(clock.close)}, before its ring is open at ${s(open)}.`);
  });
  // The film's own effects come first; the ones after them belong to graphics, whose times are not set here.
  film.track.fx?.items.slice(0, film.values?.effects.length ?? 0).forEach((it, i) => {
    const end = "tBack" in it ? it.tBack : "tDawn" in it ? it.tDawn : "tMelt" in it ? it.tMelt : Infinity;
    if (end <= it.t0) out.set(`EFFECTS[${i}]`, `EFFECTS[${i}] would end at ${s(end)}, not after its start at ${s(it.t0)}.`);
  });
  return out;
};

/**
 * Copies files and folders by content, so that nothing in the copy is a link. (On Windows `cpSync` keeps a linked file in
 * a folder as a link, even with `dereference`, and a write to the copy then lands in the project.)
 */
const copyContent = (from: string, to: string, inside: string[] = []): void => {
  const stat = statSync(from, { throwIfNoEntry: false });
  if (stat?.isFile()) {
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, readFileSync(from), { flag: "wx" });
  } else if (stat?.isDirectory()) {
    const real = realpathSync.native(from);
    if (inside.includes(real)) return; // a folder linked into itself
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) copyContent(join(from, name), join(to, name), [...inside, real]);
  }
};

// The window's export child prints a whole stack, whose first file name hides the project's own message. This one prints
// the message; a syntax error keeps its stack, which starts with the file and line.
const buildCommand = (dir: string) => ({
  command: process.execPath,
  args: ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--input-type=module", "-e",
    `import { writeFilm } from ${JSON.stringify(new URL("./film.mts", import.meta.url).href)};
try { await writeFilm(process.argv[1]); process.exit(0); }
catch (err) { console.error(err instanceof SyntaxError ? err.stack : err instanceof Error ? err.message : String(err)); process.exit(1); }`, dir],
});

/**
 * Bring the changed numbers of a returned file into the project. A dry run unless `apply`. The project is read once,
 * copied to a temporary folder and built there in a child process, before and after the change, so a film that no longer
 * builds is refused and the project itself is written only by `applyEdit`: all of it, or nothing.
 */
export const importExchange = async (
  projectDir: string,
  file: string,
  opts: { apply?: boolean; timeoutMs?: number } = {},
): Promise<ImportResult> => {
  const root = resolve(projectDir);
  const answer = (status: ImportResult["status"], more: Partial<ImportResult> = {}): ImportResult =>
    ({ status, changes: [], conflicts: [], refusals: [], ignored: [], outOfDate: [], ...more });
  const refused = (reason: string, more: Partial<ImportResult> = {}) => answer("refused", { ...more, changes: [], refusals: [reason] });

  const path = resolve(file);
  if (statSync(path).size > MAX_BYTES) return refused("The file is larger than 32 MB.");
  let returned: unknown;
  try {
    returned = parseJson(readFileSync(path, "utf8"));
  } catch {
    return refused("The file is not valid JSON.");
  }

  const copy = mkdtempSync(join(realpathSync.native(tmpdir()), "exchange-"));
  try {
    for (const part of ["src", "scripts", "package.json", join("tools", "out", "timeline.json")]) {
      copyContent(join(root, part), join(copy, part));
    }
    const { sources, versions } = readSources(copy);
    const build = async (from: FilmSources): Promise<{ film: FilmDoc; doc: Exchange }> => {
      try {
        const { film } = await runExportChild(copy, { timeoutMs: opts.timeoutMs ?? BUILD_TIMEOUT_MS, exportCommand: buildCommand });
        return { film, doc: toExchange(film, from) };
      } catch (err) {
        const text = oneLineError(err).replaceAll(`${pathToFileURL(copy).href}/`, "").replaceAll(copy + sep, "");
        throw new Error(text, { cause: err });
      }
    };
    let before: Exchange;
    let oddBefore: Map<string, string>;
    try {
      const built = await build(sources);
      before = built.doc;
      oddBefore = clockProblems(built.film);
    } catch (err) {
      return refused(`The film does not build as it is: ${(err as Error).message}`);
    }
    const plan = planImport(before, returned);
    if (plan.refusals.length > 0) return answer("refused", plan);
    if (plan.conflicts.length > 0) return answer("conflict", plan);
    if (plan.changes.length === 0) return answer("unchanged", plan);

    const ops = plan.changes.map(opOf);
    let next = sources;
    try {
      for (const op of ops) next = applyToSources(next, op).sources;
    } catch (err) {
      if (err instanceof EditRefusedError) return refused(err.message, plan);
      throw err;
    }
    const touched = FILES.filter((f) => next[f] !== sources[f]);
    for (const f of touched) writeFileSync(join(copy, f), next[f]!);
    let after: Awaited<ReturnType<typeof build>>;
    try {
      after = await build(next);
    } catch (err) {
      const tried = plan.changes.slice(0, 5).map((c) => c.line).join(", ");
      const more = plan.changes.length > 5 ? ` and ${plan.changes.length - 5} more` : "";
      return refused(`The film does not build with these changes: ${(err as Error).message} Tried: ${tried}${more}.`, plan);
    }
    const wrong = [
      ...sideEffects(before, after.doc, plan.changes),
      ...[...clockProblems(after.film)].filter(([entry]) => !oddBefore.has(entry)).map(([, line]) => line),
    ];
    if (wrong.length > 0) return answer("refused", { ...plan, changes: [], refusals: wrong });

    const done: Partial<ImportResult> = {
      ...plan,
      film: { durationS: after.doc.film.durationS, was: before.film.durationS, stops: after.doc.stops },
      outOfDate: Object.values(after.film.stale).filter((s): s is string => s !== null),
    };
    if (!opts.apply) return answer("planned", done);
    // Kept for a project whose window is closed: an open window has the change in its history.
    const kept = join(root, "review", "out", "exchange-before");
    mkdirSync(kept, { recursive: true });
    const saved = mkdtempSync(join(kept, `${new Date().toISOString().replace(/[:.]/g, "-")}-`));
    for (const f of touched) writeFileSync(join(saved, `${basename(f)}.before`), sources[f]!, { flag: "wx" });
    try {
      applyEdit(root, ops, versions);
    } catch (err) {
      if (err instanceof EditConflictError) return answer("conflict", { ...plan, changes: [], conflicts: ["The film's files changed during the import. Export again, or run the import again."] });
      if (err instanceof EditRefusedError) return refused(err.message, plan);
      throw err;
    }
    return answer("applied", { ...done, saved });
  } finally {
    rmSync(copy, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
};
