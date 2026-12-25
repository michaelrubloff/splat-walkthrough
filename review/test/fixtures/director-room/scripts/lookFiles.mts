/** Project look I/O. Keep the engine's fitting and resolution path free of Node dependencies. */
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { FX_SAVE, fxDefGlows } from "../src/fxMath.ts";
import { fxFor, RESOLVED_GFX, sameBackground, type FxFilm } from "../src/fxState.ts";
import { checkLookId, readLook, readLooks, type Fit, type FittedLook, type Look, type LookOptions, type Moment } from "../src/look.ts";
import { DEFAULT_WHEN, fitLook } from "../src/lookFit.ts";
import { lookWalk } from "../src/lookWalk.ts";
import { PLACES } from "../src/places.ts";
import type { Exposure, FxItem } from "../src/track.ts";
import { checkFx } from "./fxRules.mts";

export type ResolvedLook = Omit<FittedLook, "background"> & FxFilm & {
  note?: string; lookHash: string; repaintKey: null; needsMetering: boolean;
  needs: ("sky" | "pick" | "floor")[]; engines: ("remotion" | "hyperframes" | "playcanvas")[];
  perPixel: boolean; notSaved: string[]; exposure?: Exposure;
};

const project = resolve(import.meta.dirname, "..");
const folder = resolve(project, "src/looks");
function json(file: string) {
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`Cannot read ${file}: ${error instanceof Error ? error.message : error}`);
  }
}
function digest(value: unknown) {
  const sorted = JSON.stringify(value, (_, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  return createHash("sha256").update(sorted).digest("hex");
}
function timing(fit: Fit, opts: LookOptions) {
  const when = opts.when ?? fit.when ?? DEFAULT_WHEN;
  const values = { ...fit.moments, ...opts.moments };
  const used: Record<string, number> = Object.create(null);
  function include(m?: Moment) {
    if (m && typeof m === "object" && "moment" in m) used[m.moment] = values[m.moment];
  }
  if (when !== "held") {
    include(when.at);
    include(when.until);
  }
  return { when, moments: used };
}

/**
 * Where a sky file's dome begins, in its own units: the 0.1th percentile of its splats' distance from the origin, as
 * tools/addplace.py records it. Undefined for a file that is missing or is not a plain binary PLY.
 */
function domeStart(file: string): number | undefined {
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(65536);
    const text = head.toString("latin1", 0, readSync(fd, head, 0, head.length, 0));
    const end = /end_header\r?\n/.exec(text);
    if (!end || !/^format binary_little_endian /m.test(text)) return;
    const header = text.slice(0, end.index);
    const first = /element vertex (\d+)\r?\n((?:(?!element)[^\n]*\n)*)/.exec(header);
    if (!first || header.indexOf("element ") !== first.index) return;
    const sizes: Record<string, number> = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2,
      int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
    const at: Record<string, number> = {};
    let stride = 0;
    for (const [, type, name] of first[2].matchAll(/^property (\S+) (\S+)/gm)) {
      if (!sizes[type]) return;
      if (/^[xyz]$/.test(name) && sizes[type] === 4 && type.startsWith("float")) at[name] = stride;
      stride += sizes[type];
    }
    const n = Number(first[1]);
    if (!n || Object.keys(at).length !== 3) return;
    const r = new Float64Array(n);
    const chunk = Buffer.alloc(stride * Math.min(n, 65536));
    for (let i = 0, pos = end.index + end[0].length; i < n;) {
      const want = Math.min(chunk.length, (n - i) * stride);
      if (readSync(fd, chunk, 0, want, pos) !== want) return;
      pos += want;
      for (let o = 0; o < want; o += stride) {
        r[i++] = Math.hypot(chunk.readFloatLE(o + at.x), chunk.readFloatLE(o + at.y), chunk.readFloatLE(o + at.z));
      }
    }
    const near = r.sort()[Math.floor((n - 1) * 0.001)];
    return Number.isFinite(near) ? near : undefined;
  } finally {
    closeSync(fd);
  }
}

/** The walk's facts. A sky file with no recorded distance is measured only for a look that puts stars in front of it. */
const domes = new Map<string, number | undefined>();
function walkFor(look: Look, background: FxFilm["background"]) {
  const walk = { ...lookWalk(), background };
  if (!look.effects.some(e => e.kind === "night" && e.stars)) return walk;
  walk.places.forEach((place, i) => {
    if (!place.sky || place.skyNear !== undefined) return;
    const file = resolve(project, "public", PLACES[i].files[1]);
    if (!domes.has(file)) domes.set(file, domeStart(file));
    const near = domes.get(file);
    // The first column of the place's matrix holds its scale.
    if (near !== undefined) place.skyNear = Math.floor(near * Math.hypot(...PLACES[i].matrix.elements.slice(0, 3)));
  });
  return walk;
}

function limitation(item: FxItem) {
  if (item.kind === "pattern") {
    if (item.layout) return FX_SAVE.pattern.volumetric.sentence;
    if (item.mode === 0) return FX_SAVE.pattern.passthrough.sentence;
  }
  if (item.kind === "night" && !item.sky && !item.stars) return;
  const rule = FX_SAVE[item.kind];
  if (rule.save !== "yes") return rule.sentence;
}

export function resolveLook(idOrFile: string, opts: LookOptions = {}): ResolvedLook {
  return resolveChecked(idOrFile, opts, false);
}

// Programmatic callers may share a dictionary across looks. Each explicit CLI assignment must be consumed.
function resolveChecked(idOrFile: string, opts: LookOptions, cli: boolean): ResolvedLook {
  const remove = idOrFile === "none";
  const outside = idOrFile.endsWith(".json");
  const id = remove ? "none" : checkLookId(outside ? basename(idOrFile, ".json") : idOrFile, "look");
  const file = outside ? resolve(idOrFile) : resolve(folder, id + ".json");
  const config = resolve(folder, "looks.json");
  const settings = existsSync(config) ? readLooks(json(config)) : undefined;
  const look = remove ? undefined : readLook(json(file), basename(file));
  const fit = look && settings && Object.hasOwn(settings.fits, id) ? settings.fits[id] : {};
  // The film as it is without any look: what a look fades from, and whose faults are not the look's.
  const plain = fxFor("none", settings?.applied);
  const walk = look && walkFor(look, plain.background);
  const fitted: FittedLook = look && walk ? fitLook(look, fit, walk, opts)
    : { id, name: "Without a look", cues: [], report: [], unset: [], held: false };
  const used = timing(fit, opts);
  if (cli) for (const name of Object.keys(opts.moments ?? {})) {
    if (!look || !Object.hasOwn(used.moments, name)) {
      throw new Error(`Look ${id}: unused --moment ${name}. ${look ? `Use --at ${name} or remove the assignment.` : "Remove the assignment."}`);
    }
  }
  if (cli && !look && opts.when) throw new Error("Look none removes the look. Omit --held and --at.");
  const film = look ? fxFor(fitted, settings?.applied) : plain;
  const faults: string[] = [];
  checkFx(plain, (status, message) => { if (status === "FAIL") faults.push(message); });
  // Taking a look away must always work, so the film's own faults are only reported here.
  if (!look) film.report.push(...faults.map(why => `The film's own effects have a problem: ${why}`));
  else if (faults.length) {
    throw new Error(`The film's own effects have a problem, so no look can be added yet. Fix src/blocking.ts: ${faults.join("\n")}`);
  }
  const failures: string[] = [];
  checkFx(film, (status, message) => {
    if (status === "FAIL" && look) failures.push(message);
    if (status === "WARN") film.report.push(message);
  }, walk && (place => walk.places[place]));
  if (failures.length) throw new Error(`Look ${id}: ${failures.join("\n")}`);

  const items = film.fx?.items ?? [];
  const engines: ResolvedLook["engines"] = ["remotion", "hyperframes"];
  if (PLACES.length === 1 && !RESOLVED_GFX.items.length && !items.some(it => it.kind === "pattern")) engines.push("playcanvas");
  const needs = new Set<ResolvedLook["needs"][number]>();
  for (const e of look?.effects ?? []) {
    if (e.kind === "night" && (e.sky || e.stars)) needs.add("sky");
    if (e.kind === "night" && e.pick) needs.add("pick");
    if (e.kind === "snow" || ("from" in e && e.from === "floor")) needs.add("floor");
  }
  const lost = new Set<string>();
  for (const item of items.slice(film.authored - fitted.cues.length, film.authored)) {
    const reason = limitation(item);
    if (reason) lost.add(reason);
  }
  const glow = !!film.fx && film.fx.glow > 0 && fxDefGlows(film.fx);
  if (glow) lost.add("Glow is drawn per pixel.");
  if (film.background) lost.add("The background is drawn per pixel.");
  const perPixel = glow || !!film.background || items.some(it => it.kind === "night" && it.sky);
  const lookHash = digest(look ? { look, fit, ...used } : { id });
  return {
    ...fitted, ...film, ...(look?.note !== undefined && { note: look.note }), lookHash, repaintKey: null,
    needsMetering: !sameBackground(film.background, fxFor().background),
    needs: [...needs], engines, perPixel, notSaved: [...lost],
  };
}

function readExposure(file: string): Exposure {
  const data = json(resolve(file));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`${file}: expected an exposure object with ev or wb`);
  for (const key of Object.keys(data)) {
    if (key !== "ev" && key !== "wb") throw new Error(`${file}: unknown exposure field ${key}. Use ev or wb`);
    const values = data[key];
    if (!Array.isArray(values)) throw new Error(`${file}: ${key} must be an array`);
    values.forEach((v, i) => {
      if (key === "ev" ? !Number.isFinite(v) : !Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) {
        throw new Error(`${file}: ${key}[${i}] needs ${key === "ev" ? "a finite number" : "three finite gains"}`);
      }
    });
  }
  return data;
}

/** Shared CLI switches. Seconds and moment values must be finite, including when invoked outside a shell. */
export function lookArgs(args: string[], track = false): LookOptions & { exposure?: Exposure } {
  const strings = ["--at", "--until", "--moment", "--exposure", "--out"];
  if (track) strings.push("--look", "--frames", "--set", "--expect-frames");
  const switches = track ? ["--held", "--require-autofocus"] : ["--held"];
  const seen = new Map<string, string>();
  const moments: Record<string, number> = Object.create(null);
  const seconds = (key: string, value: string) => {
    if (!value.trim() || !Number.isFinite(Number(value))) throw new Error(`${key} needs seconds, got ${value}`);
    return Number(value);
  };
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (seen.has(key) && key !== "--moment" && key !== "--set") throw new Error(`Use ${key} only once`);
    if (switches.includes(key)) { seen.set(key, "true"); continue; }
    if (!strings.includes(key)) throw new Error(`Unknown option ${key}. Use ${[...strings, ...switches].join(", ")}`);
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error(`${key} needs a value`);
    seen.set(key, value);
    if (key === "--moment") {
      const pair = /^([^=\s]+)=(.+)$/.exec(value);
      if (!pair || Object.hasOwn(moments, pair[1])) throw new Error(`Use --moment name=seconds once per name, got ${value}`);
      moments[pair[1]] = seconds(key, pair[2]);
    }
  }
  if (seen.has("--held") && seen.has("--at")) throw new Error("Choose --held or --at");
  if (seen.has("--until") && !seen.has("--at")) throw new Error("--until needs --at");
  const opts: LookOptions & { exposure?: Exposure } = { moments };
  if (seen.has("--held")) opts.when = "held";
  if (seen.has("--at")) {
    const start = seen.get("--at")!;
    opts.when = { at: Number.isFinite(Number(start)) ? seconds("--at", start) : { moment: start } };
    if (seen.has("--until")) opts.when.until = seconds("--until", seen.get("--until")!);
  }
  if (seen.has("--exposure")) opts.exposure = readExposure(seen.get("--exposure")!);
  return opts;
}

export function lookFromArgs(source: string, args: string[], track = false): ResolvedLook {
  const { exposure, ...opts } = lookArgs(args, track);
  const look = resolveChecked(source, opts, true);
  if (exposure) look.exposure = exposure;
  return look;
}

export function writeLookOutput(out: string, value: unknown, source: string) {
  const exposure = resolve(project, "src/generated/exposure.json");
  if (resolve(out) === exposure) throw new Error("Choose --out outside src/generated/exposure.json");
  const target = statSync(out, { throwIfNoEntry: false });
  if (target) {
    for (const file of [exposure, resolve(folder, "looks.json"),
      source.endsWith(".json") ? resolve(source) : resolve(folder, source + ".json")]) {
      const input = statSync(file, { throwIfNoEntry: false });
      if (input && input.ino === target.ino && input.dev === target.dev) throw new Error(`Choose --out outside the input file ${file}`);
    }
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(value));
}
