/** Project look I/O. Keep the engine's fitting and resolution path free of Node dependencies. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { FX_SAVE, fxDefGlows } from "../src/fxMath.ts";
import { fxFor, RESOLVED_GFX, sameBackground, type FxFilm } from "../src/fxState.ts";
import { checkLookId, readLook, readLooks, type Fit, type FittedLook, type LookOptions, type Moment } from "../src/look.ts";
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
  const fitted: FittedLook = look ? fitLook(look, fit, lookWalk(), opts)
    : { id, name: "Without a look", cues: [], report: [], unset: [], held: false };
  const used = timing(fit, opts);
  if (cli) for (const name of Object.keys(opts.moments ?? {})) {
    if (!look || !Object.hasOwn(used.moments, name)) {
      throw new Error(`Look ${id}: unused --moment ${name}. ${look ? `Use --at ${name} or remove the assignment.` : "Remove the assignment."}`);
    }
  }
  if (cli && !look && opts.when) throw new Error("Look none removes the look. Omit --held and --at.");
  const film = fxFor(look ? fitted : "none", settings?.applied);
  const failures: string[] = [];
  checkFx(film, (status, message) => {
    if (status === "FAIL") failures.push(message);
    if (status === "WARN") film.report.push(message);
  });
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
