/** Version 1. Validate without normalizing: a fit must be able to restore exact authored values. */
import { checkRepaint, type Repaint } from "./repaint.ts";
import { WEATHER_FIELDS, type WeatherField } from "./weatherFields.ts";
import { MAX_NIGHT_PICKS } from "./track.ts";
import { FIELD_CLASS } from "./lookFields.ts";
import { PATTERN_RANGES } from "./morphlab/defaults.ts";
import { PATTERN_MODES, REVEAL_FIELDS } from "./morphlab/modes.ts";
import type { Background, Cue, FxCue } from "./room.ts";

export type Point = [number, number, number];
export type Moment = Cue | { share: number } | { moment: string };
export type When = "held" | { at: Moment; until?: Moment };
export type LookOptions = { when?: When; moments?: Record<string, number> };
export type Fit = LookOptions & { places?: "first" | "all"; subject?: Point; set?: Record<string, unknown> };
type Snapshot = { background: Background | null; glow: number };
export type Applied = { id: string; before: Snapshot; wrote: Snapshot };
export type LooksFile = {
  format: "splat-walkthrough-looks"; version: 1; fits: Record<string, Fit>; applied?: Applied;
};

type Kind = Exclude<FxCue["kind"], "morph">;
type Night = Extract<FxCue, { kind: "night" }>;
type Style<C> = C extends FxCue ? Omit<C, "at" | "back" | "dawn" | "melt" | "clear" | "place" | "look" | "from" | "dir" | "stars" | "pick" | "picks">
  & { start?: number }
  & ("from" extends keyof C ? { from: "lens" | "ahead" | "floor" | "route" } : unknown)
  & ("dir" extends keyof C ? { dir: "gaze" | "route" } : unknown)
  & (C extends Night ? { stars?: { count: number }; pick?: Pick<NonNullable<Night["pick"]>, "tol" | "lit" | "gain" | "reach"> } : unknown)
  : never;
export type LookEffect = Style<Extract<FxCue, { kind: Kind }>>;
export type Look = {
  format: "splat-walkthrough-look"; version: 1; id: string; name: string; note?: string; view: number;
  background?: Background | null; glow?: number; effects: LookEffect[]; repaint?: Repaint[];
};
export type FittedLook = {
  id: string; name: string; cues: FxCue[]; background?: Background | null; glow?: number;
  held: boolean; report: string[]; unset: string[];
};

type Obj = Record<string, unknown>;

export const MAX_LOOK_NAME = 100;
export const MAX_LOOK_NOTE = 1000;

/** A value from a file, for a message: quoted, on one line and cut. Look files are shared, and agents read the messages. */
export function quoted(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  const safe = text.replace(/[\u007f-\u00a0\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g,
    c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (safe.length <= 60) return safe;
  return safe.slice(0, 57) + "..." + (safe.startsWith('"') ? '"' : "");
}
/** A key from a file, for a path in a message. An ordinary field name reads as it is. */
const keyName = (key: string) => /^[A-Za-z0-9_.-]{1,60}$/.test(key) ? key : quoted(key);
function fail(path: string, why: string): never {
  throw new Error(`${path}: ${why}`);
}
function object(value: unknown, path: string, allowed?: string[]): Obj {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(path, "expected an object");
  if (allowed) for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(`${path}.${keyName(key)}`, `unknown field. Allowed fields are ${allowed.join(", ")}`);
  }
  return value as Obj;
}
function number(value: unknown, path: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    fail(path, "expected a finite number" + (min > -Infinity ? ` of at least ${min}` : "") + (max < Infinity ? ` up to ${max}` : ""));
  }
  return value;
}
function string(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim()) fail(path, "expected a nonempty string");
  if (value.length > MAX_LOOK_NAME) fail(path, `use at most ${MAX_LOOK_NAME} characters`);
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)) fail(path, "use one line of plain text");
  return value;
}
function choice(value: unknown, path: string, allowed: string[]) {
  if (typeof value !== "string" || !allowed.includes(value)) fail(path, `unknown value ${quoted(value)}. Choose ${allowed.join(", ")}`);
}
function vector(value: unknown, path: string, length = 3, min = -Infinity, max = Infinity) {
  if (!Array.isArray(value) || value.length !== length) fail(path, `expected ${length} numbers`);
  for (let i = 0; i < length; i++) number(value[i], `${path}[${i}]`, min, max);
}
function background(value: unknown, path: string) {
  if (value === null) return;
  const bg = object(value, path, ["color", "sky"]);
  if ("color" in bg && "sky" in bg) fail(path, "choose color or sky");
  if ("color" in bg) return vector(bg.color, path + ".color", 3, 0, 1);
  const sky = object(bg.sky, path + ".sky", ["top", "low"]);
  for (const k of ["top", "low"]) vector(sky[k], `${path}.sky.${k}`, 3, 0, 1);
}
function time(value: unknown, path: string, named: boolean) {
  if (typeof value === "number") return number(value, path);
  const entry = object(value, path);
  if (named && "moment" in entry) {
    object(entry, path, ["moment"]);
    return string(entry.moment, path + ".moment");
  }
  if (named && "share" in entry) {
    object(entry, path, ["share"]);
    return number(entry.share, path + ".share", 0, 1);
  }
  object(entry, path, ["a", "o"]);
  const a = entry.a;
  if (!Array.isArray(a) || a.length !== 2 || !Number.isInteger(a[1]) || a[1] < 0) fail(path + ".a", "expected [arr or dep, stop index]");
  choice(a[0], path + ".a[0]", ["arr", "dep"]);
  number(entry.o, path + ".o");
}

const kinds = Object.keys(FIELD_CLASS).filter((k): k is Kind => k !== "morph");
const rawFields = (kind: Kind) => Object.keys(FIELD_CLASS[kind]).filter(k => k !== "kind" && k !== "look");
const allFields = [...new Set(kinds.flatMap(rawFields))];
const roots = (fields: string[]) => [...new Set(fields.map(f => f.split(".")[0]))];
const required: Record<Kind, string[]> = {
  dissolve: ["from", "speed", "reach"], scan: ["from", "dir", "speed", "depth"], night: ["fall"], snow: ["grow"], fog: [], builtSnow: ["grow"], grade: [],
  unroll: ["from", "dir", "speed"], ripple: ["from", "speed", "amp", "wave", "life"], pattern: ["from", "mode"],
};

// Portable look limits also apply to overrides, before fitting. Authored film cues retain their existing rules.
export const MAX_LOOK_SIZE = 10_000;
export const MAX_LOOK_EFFECTS = 64;
const MAX_PARTICLES_PER_EFFECT = 100_000;

function count(value: unknown, path: string, min: number, max: number) {
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max) {
    fail(path, `expected a whole number from ${min} to ${max}`);
  }
}

function field(key: string, value: unknown, path: string, raw: boolean) {
  if (key.startsWith("settings.")) {
    const setting = key.slice("settings.".length) as keyof typeof PATTERN_RANGES;
    if (Object.hasOwn(PATTERN_RANGES, setting)) {
      const [min, max] = PATTERN_RANGES[setting];
      if (setting === "instanceCount" || setting === "emitterCount" || setting === "symmetry") {
        return count(value, path, min, max);
      }
      return number(value, path, min, max);
    }
  }
  switch (key) {
    case "flakes": return count(value, path, 0, MAX_PARTICLES_PER_EFFECT);
    case "stars.count": return count(value, path, 1, MAX_PARTICLES_PER_EFFECT);
    case "stars.radius": return number(value, path, 10, MAX_LOOK_SIZE);
    case "pick.radius": return number(value, path, 0.01, MAX_LOOK_SIZE);
    case "reach": case "speed": case "depth": case "zone": case "lead": case "wave": case "amp":
    case "pick.reach": case "pick.half": return number(value, path, 0, MAX_LOOK_SIZE);
    case "above": case "pick.above": return number(value, path, -MAX_LOOK_SIZE, MAX_LOOK_SIZE);
    case "from": return raw ? vector(value, path) : choice(value, path, ["lens", "ahead", "floor", "route"]);
    case "dir": return raw ? vector(value, path, 2) : choice(value, path, ["gaze", "route"]);
    case "at": case "back": case "dawn": case "clear": case "melt": return time(value, path, false);
    case "place":
      if (typeof value === "string") return string(value, path);
      if (!Number.isInteger(value) || Number(value) < 0) fail(path, "expected a place name or index");
      return;
    case "tone": {
      vector(value, path, 9, 0, 1);
      const tone = value as number[], k = tone.findIndex((v, i) => i > 0 && v < tone[i - 1]);
      if (k > 0) fail(`${path}[${k}]`, "a tone curve may not fall");
      return;
    }
    case "shadows": case "mids": case "highlights": return vector(value, path, 3, -0.5, 0.5);
    case "rain": case "wet": case "sun": case "shelter":
    case "amount": return number(value, path, 0, 1);
    case "saturation": return number(value, path, 0, 2);
    case "pick.at": return vector(value, path);
    case "color": return vector(value, path, 3, 0, 1);
    case "box": return vector(value, path, 3, 1, MAX_LOOK_SIZE);
    case "pick.facing": return vector(value, path, 2);
    case "pick.rgb": case "pick.lit": return vector(value, path, 3, 0);
    case "sky.day": case "sky.night": case "colors": case "colours":
      if (!Array.isArray(value) || value.length !== 2) fail(path, "expected two RGB colors");
      vector(value[0], path + "[0]", 3, 0);
      vector(value[1], path + "[1]", 3, 0);
      return;
    case "mode": return choice(value, path, Object.keys(PATTERN_MODES));
    case "settings.pattern": return choice(value, path, Object.keys(REVEAL_FIELDS));
    case "sky.dayFlat":
      if (typeof value !== "boolean") fail(path, "expected true or false");
      return;
    case "settings.axis": return choice(value, path, ["x", "y", "z", "xyz"]);
    case "settings.debugField": case "settings.debugTint": case "settings.mirrorAlternateInstances":
      if (typeof value !== "boolean") fail(path, "expected true or false");
      return;
    default: return number(value, path, key === "start" ? 0 : -Infinity);
  }
}

function group(key: string, value: unknown, path: string, fields: string[], raw: boolean, kind?: Kind) {
  // A fit can be read before its look. Allow the full fog range until we know whether this is a grade.
  if (!kind && key === "amount") return number(value, path, 0, WEATHER_FIELDS.amount.max);
  if (kind === "fog" && Object.hasOwn(WEATHER_FIELDS, key) && !["at", "clear", "color"].includes(key)) {
    const { min, max } = WEATHER_FIELDS[key as WeatherField];
    return number(value, path, min, max);
  }
  if (key === "picks") {
    if (!Array.isArray(value) || !value.length || value.length > MAX_NIGHT_PICKS) {
      fail(path, `expected 1 to ${MAX_NIGHT_PICKS} night picks`);
    }
    for (const [i, pick] of value.entries()) group("pick", pick, `${path}[${i}]`, fields, true, "night");
    return;
  }
  if (fields.includes(key)) return field(key, value, path, raw);
  const children = fields.filter(k => k.startsWith(key + ".")).map(k => k.split(".")[1]);
  const obj = object(value, path, children);
  const needed = key === "sky" ? ["day", "night"] : key === "stars" ? raw ? ["count", "radius"] : ["count"]
    : key === "pick" && raw ? ["rgb", "at"] : [];
  for (const k of needed) if (!(k in obj)) fail(path + "." + k, "required field");
  for (const [k, v] of Object.entries(obj)) field(key + "." + k, v, path + "." + k, raw);
}

export const isLookId = (value: unknown): value is string =>
  typeof value === "string" && value !== "none" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
export function checkLookId(value: unknown, path: string): string {
  if (value === "none") fail(path, 'The id "none" is reserved for removing a look. Choose a different id.');
  if (!isLookId(value)) {
    fail(path, `invalid id ${quoted(value)}. Use 1-64 lowercase letters, digits or dashes, starting with a letter or digit`);
  }
  return value;
}
function header(data: Obj, path: string, format: string) {
  if (data.format !== format) fail(path + ".format", `expected ${format}`);
  if (data.version !== 1) fail(path + ".version", `unsupported version ${quoted(data.version)}. Expected 1`);
}

export function readLook(raw: unknown, name: string): Look {
  const path = "Look " + name;
  const look = object(raw, path, ["format", "version", "id", "name", "note", "view", "glow", "background", "effects", "repaint"]);
  header(look, path, "splat-walkthrough-look");
  const id = checkLookId(look.id, path + ".id");
  if (id !== name.split(/[\\/]/).pop()!.replace(/\.json$/, "")) fail(path + ".id", `${id} must match the file name`);
  string(look.name, path + ".name");
  if ("note" in look) {
    if (typeof look.note !== "string") fail(path + ".note", "expected text");
    if (look.note.length > MAX_LOOK_NOTE) fail(path + ".note", `use at most ${MAX_LOOK_NOTE} characters`);
  }
  if (number(look.view, path + ".view", 0, MAX_LOOK_SIZE) <= 0) fail(path + ".view", "expected a positive distance in meters");
  if ("glow" in look) number(look.glow, path + ".glow", 0);
  if ("background" in look) background(look.background, path + ".background");
  if ("repaint" in look) {
    if (!Array.isArray(look.repaint) || look.repaint.length > 1) fail(path + ".repaint", "use one verified selection");
    for (const item of look.repaint) {
      try { checkRepaint(item); }
      catch (error) { fail(path + ".repaint", String(error)); }
    }
  }
  if (!Array.isArray(look.effects)) fail(path + ".effects", "expected an array");
  if (look.effects.length > MAX_LOOK_EFFECTS) fail(path + ".effects", `use at most ${MAX_LOOK_EFFECTS} entries`);
  for (const [i, item] of look.effects.entries()) {
    const p = `${path}.effects[${i}]`;
    const e = object(item, p);
    choice(e.kind, p + ".kind", kinds);
    const kind = e.kind as Kind;
    const fields = ["start", ...Object.entries(FIELD_CLASS[kind])
      .filter(([k, c]) => c !== "fact" || k === "from" || k === "dir").map(([k]) => k)];
    object(e, p, roots(fields));
    if ("colors" in e && "colours" in e) fail(p, "use only colors");
    if ("sky" in e && "background" in look) fail(p, "background cannot be set beside a night sky");
    for (const k of required[kind]) if (!(k in e)) fail(p + "." + k, "required field");
    for (const [k, v] of Object.entries(e)) if (k !== "kind") group(k, v, p + "." + k, fields, false, kind);
    if (kind === "fog" && e.amount === 0 && e.low === 0) fail(p, "amount and low cannot both be zero");
  }
  return raw as Look;
}

// looks.json can be read before a look is available. Check membership again against its actual entry when fitting.
export function checkSet(value: unknown, path: string, effects?: LookEffect[]) {
  const set = object(value, path);
  for (const [key, v] of Object.entries(set)) {
    const match = /^effects\.(0|[1-9]\d*)\.(.+)$/.exec(key);
    const p = path + "." + keyName(key);
    if (!match) fail(p, "expected effects.<index>.<field>");
    const [, index, k] = match;
    if ((k === "pick" || k.startsWith("pick.")) && Object.hasOwn(set, `effects.${index}.picks`)) {
      fail(p, "choose either pick or picks");
    }
    const entry = effects?.[Number(index)];
    if (effects && !entry) fail(p, `no such entry in a look with ${effects.length} effects`);
    const fields = entry ? rawFields(entry.kind) : allFields;
    if (!fields.includes(k) && !roots(fields).includes(k)) fail(p, `allowed fields are ${fields.join(", ")}`);
    if (k.includes(".") && key.slice(0, key.lastIndexOf(".")) in set) fail(p, "set the whole object or its fields separately");
    group(k, v, p, fields, true, entry?.kind);
  }
}

function looksHeader(raw: unknown): Obj {
  const data = object(raw, "looks.json", ["format", "version", "fits", "applied"]);
  header(data, "looks.json", "splat-walkthrough-looks");
  return data;
}

/** What the film's current look replaced. It does not depend on any fit, so a mistake in one cannot hide it. */
export function readApplied(raw: unknown): Applied | undefined {
  const data = looksHeader(raw);
  if (!("applied" in data)) return undefined;
  const a = object(data.applied, "applied", ["id", "before", "wrote"]);
  const id = checkLookId(a.id, "applied.id");
  for (const key of ["before", "wrote"]) {
    const path = `${id}.applied.${key}`;
    const snapshot = object(a[key], path, ["background", "glow"]);
    background(snapshot.background, path + ".background");
    number(snapshot.glow, path + ".glow", 0);
  }
  return data.applied as Applied;
}

/** One look's fit, checked by itself: a mistake in another look's fit does not matter here. */
export function readFit(raw: unknown, id: string): Fit {
  const fits = object(looksHeader(raw).fits, "looks.json.fits");
  if (!Object.hasOwn(fits, id)) return {};
  const p = "looks.json.fits." + checkLookId(id, "fits");
  const fit = object(fits[id], p, ["when", "moments", "subject", "places", "set"]);
  if ("when" in fit && fit.when !== "held") {
    const when = object(fit.when, p + ".when", ["at", "until"]);
    time(when.at, p + ".when.at", true);
    if ("until" in when) time(when.until, p + ".when.until", true);
  }
  if ("moments" in fit) for (const [k, v] of Object.entries(object(fit.moments, p + ".moments"))) {
    string(k, p + ".moments");
    number(v, `${p}.moments.${keyName(k)}`);
  }
  if ("subject" in fit) vector(fit.subject, p + ".subject");
  if ("places" in fit) choice(fit.places, p + ".places", ["first", "all"]);
  if ("set" in fit) checkSet(fit.set, p + ".set");
  return fit as Fit;
}

/** The whole file, strictly. */
export function readLooks(raw: unknown): LooksFile {
  const data = looksHeader(raw);
  readApplied(raw);
  for (const id of Object.keys(object(data.fits, "looks.json.fits"))) readFit(raw, checkLookId(id, "fits"));
  return raw as LooksFile;
}
