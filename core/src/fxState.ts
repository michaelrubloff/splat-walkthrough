/**
 * The film's effects, resolved: src/blocking.ts EFFECTS says each one in a place's room frame and keyed to the walk;
 * here they become world points and seconds on the film's clock (src/track.ts FxDef), which is all the renderer
 * (src/fxlib.ts, through src/phone.ts) and the camera track know. Everything is a pure function of the walk.
 *
 *   FX          what the renderer needs; undefined for a film with no effects
 *   FX_CLOCK    true when frames must carry the film's clock (src/track.ts frameInputs)
 *   FX_WINDOWS  when each effect is at work, for scripts/fxcheck.mts
 *
 * Runs in Node and in the browser: no DOM, no renderer.
 */
import { WEATHER_FIELDS, validWeatherValue, type WeatherField } from "./weatherFields.ts";
import { EFFECTS, FX_LOOK } from "./blocking.ts";
import * as BLOCKING from "./blocking.ts";
import type { Applied, FittedLook } from "./look.ts";
import type { Background } from "./room.ts";
import { GATHER_DESIGN_IDS, checkFigure, formState, isFormation } from "./formation.ts";
import { itemSeed } from "./gfxDesign.ts";
import { GFX } from "./gfxItems.ts";
import type { GatherItem, GfxConfig, GfxItem } from "./gfxPlan.ts";
import "./kinds/arrowMotion.ts";
import { companionCues, filmCamFromMotion, resolveGfx } from "./gfxResolve.ts";
import * as MOTION from "./motion.ts";
import { DURATION_S, anchorTime } from "./motion.ts";
import { MORPH_DEFAULTS, MORPH_RANGES, PATTERN_DEFAULTS, PATTERN_RAMP, PATTERN_RANGES, TIMELINE_RANGE } from "./morphlab/defaults.ts";
import { MASK_MODES, PATTERN_MODES, REVEAL_FIELDS } from "./morphlab/modes.ts";
import { PLACES, PORTALS, placeIndex } from "./places.ts";
import { gradeShift } from "./fxMath.ts";
import { atPlace, type Cue, type FxCue, type FxLook, type NightPick } from "./room.ts";
import { FX_NEVER, MAX_NIGHT_PICKS, fxWindow, type FxDef, type FxItem } from "./track.ts";

export const RESOLVED_GFX = GFX.items.length ? resolveGfx(GFX, filmCamFromMotion(MOTION)) : GFX;
const COMPANION_CUES = companionCues(RESOLVED_GFX);
const MAX_LOOK_PARTICLES = 500_000;
const LOOK: FxLook = FX_LOOK;
// Lines a film may lack. Read them off this copy, never off the import: Remotion's bundler refuses a film whose
// blocking.ts has no export of a name read as BLOCKING.<name> ([fx-exports], core/test/oldFilm.test.mts).
const LINES: { BACKGROUND?: Background | null; PORTAL_LOOK?: unknown } = BLOCKING;

const NEVER = FX_NEVER;
const when = (c: Cue | undefined) => (c === undefined ? NEVER : typeof c === "number" ? c : anchorTime(c.a, c.o));
const fail = (i: number, c: FxCue, why: string): never => {
  throw new Error(`src/blocking.ts EFFECTS[${i}] (${c.kind}): ${why}`);
};

const styles = { clean: 0, fire: 1, plasma: 2 } as const;

export const resolve = (c: FxCue, i: number): FxItem => {
  if (c.kind === "fog") {
    if (c.place !== undefined && !PLACES.some((p, k) => c.place === k || c.place === p.name)) fail(i, c, "unknown place");
    for (const key of Object.keys(c)) {
      if (!["kind", "place", "look", "rain", "wet", "sun"].includes(key) && !Object.hasOwn(WEATHER_FIELDS, key)) fail(i, c, "unknown field " + key);
      if (Reflect.get(c, key) === null) fail(i, c, key + " cannot be null");
    }
    const checkCue = (key: string, cue: Cue) => {
      if (typeof cue === "number") return;
      if (!cue || !Array.isArray(cue.a) || cue.a.length !== 2 || !["dep", "arr"].includes(cue.a[0]) ||
          !Number.isInteger(cue.a[1]) || !Number.isFinite(cue.o)) fail(i, c, key + " needs seconds or a walk cue");
      for (const part of Object.keys(cue)) if (part !== "a" && part !== "o") fail(i, c, "unknown field " + key + "." + part);
    };
    checkCue("at", c.at);
    if (c.clear !== undefined) checkCue("clear", c.clear);
  }
  const placeNumber = (name: string, k: number) =>
    Number.isInteger(k) && k >= 0 && k < PLACES.length ? k : fail(i, c, `${name} must be an existing place index (got ${k})`);
  const place = c.kind === "morph" || c.kind === "pattern" ? placeNumber("place", c.place ?? 0) : placeIndex(c.place ?? 0);
  const num = (name: string, x: unknown, min = -Infinity, max = Infinity) => {
    if (typeof x === "number" && Number.isFinite(x) && x >= min && x <= max) return x;
    const range = max < Infinity ? ` from ${min} to ${max}` : min > -Infinity ? ` of ${min} or more` : "";
    return fail(i, c, `${name} must be a number${range}`);
  };
  const named = <T>(name: string, id: unknown, table: Record<string, T>): T => {
    if (typeof id !== "string" || !Object.hasOwn(table, id)) return fail(i, c, `unknown ${name} ${JSON.stringify(id)} (valid: ${Object.keys(table).join(", ")})`);
    return table[id];
  };
  const point = (name: string, p: number[] | undefined) => {
    if (!p || p.length !== 3 || !p.every((x) => Number.isFinite(x))) fail(i, c, `${name} must be [u, v, y]`);
    const q = atPlace(place, p![0], p![1], p![2]);
    return [q.x, q.y, q.z];
  };
  const dir = (name: string, d: number[] | undefined) => {
    if (!d || d.length !== 2 || !(Math.hypot(d[0], d[1]) > 1e-9)) fail(i, c, `${name} must be a direction [du, dv]`);
    const a = atPlace(place, 0, 0, 0);
    const b = atPlace(place, d![0], d![1], 0);
    const n = Math.hypot(b.x - a.x, b.z - a.z);
    return [(b.x - a.x) / n, 0, (b.z - a.z) / n];
  };
  const rgb = (name: string, v: number[] | undefined, dflt: number[]) => {
    const x = v ?? dflt;
    if (x.length !== 3 || !x.every((k) => Number.isFinite(k) && k >= 0)) fail(i, c, `${name} must be [r, g, b]`);
    return x;
  };
  const floorY = atPlace(place, 0, 0, 0).y; // the world height of that place's floor datum
  // a moment keyed to a stop the walk does not have is not a number, and nothing downstream would say so
  const moment = (name: string, cue: Cue | undefined) => {
    const t = when(cue);
    if (!Number.isFinite(t)) fail(i, c, `${name} is not a moment of this walk (${JSON.stringify(cue)}): check the stop's number`);
    return t;
  };
  const t0 = moment("at", c.at);
  switch (c.kind) {
    case "dissolve":
      return {
        kind: "dissolve",
        place,
        t0,
        tBack: moment("back", c.back),
        anchor: point("from", c.from),
        speed: num("speed", c.speed, 0.01),
        reach: num("reach", c.reach, 0.1),
        minY: c.above === undefined ? -NEVER : floorY + num("above", c.above),
        edge: num("edge", c.edge ?? 0.7, 0),
      };
    case "scan":
      return {
        kind: "scan",
        place,
        t0,
        from: point("from", c.from),
        dir: dir("dir", c.dir),
        speed: num("speed", c.speed, 0.01),
        reach: num("reach", c.reach ?? 150, 1),
        depth: num("depth", c.depth, 0.5),
        low: rgb("colors[0]", (c.colors ?? c.colours)?.[0], [0.1, 0.85, 1.0]),
        high: rgb("colors[1]", (c.colors ?? c.colours)?.[1], [0.75, 0.35, 1.0]),
      };
    case "night": {
      if (c.picks !== undefined) {
        if (c.pick !== undefined) fail(i, c, "choose either pick or picks");
        if (!Array.isArray(c.picks) || !c.picks.length || c.picks.length > MAX_NIGHT_PICKS) {
          fail(i, c, `expected 1 to ${MAX_NIGHT_PICKS} night picks`);
        }
      }
      const light = (p: NightPick, name: string) => {
        if (name === "pick" && p.rgb === undefined) p = { ...p, rgb: [1, 0, 0] };
        if (!p || !Array.isArray(p.rgb)) fail(i, c, name + ".rgb must be [r, g, b]");
        return {
          rgb: rgb(name + ".rgb", p.rgb, [1, 0, 0]),
          tol: num(name + ".tol", p.tol ?? 0.35, 0.01),
          minY: p.above === undefined ? -NEVER : floorY + num(name + ".above", p.above),
          at: point(name + ".at", p.at),
          normal: p.facing ? dir(name + ".facing", p.facing) : null,
          half: num(name + ".half", p.half ?? 3, 0.05),
          ...(p.radius === undefined ? {} : { radius: num(name + ".radius", p.radius, 0.01) }),
          lit: rgb(name + ".lit", p.lit ?? p.rgb, p.rgb),
          gain: num(name + ".gain", p.gain ?? 3.0, 1.2),
          reach: num(name + ".reach", p.reach ?? 15, 0.1),
        };
      };
      const [pick, ...morePicks] = c.picks
        ? Array.from(c.picks, (p, k) => light(p, `picks[${k}]`))
        : c.pick ? [light(c.pick, "pick")] : [];
      return {
        kind: "night",
        place,
        t0,
        fall: num("fall", c.fall, 0.05),
        tDawn: moment("dawn", c.dawn),
        rise: num("rise", c.rise ?? c.fall, 0.05),
        pick: pick ?? null,
        ...(morePicks.length && { morePicks }),
        stars: c.stars
          ? { count: Math.round(num("stars.count", c.stars.count, 1)), radius: num("stars.radius", c.stars.radius, 10) }
          : null,
        sky: c.sky
          ? {
              day: [rgb("sky.day[0]", c.sky.day?.[0], [0, 0, 0]), rgb("sky.day[1]", c.sky.day?.[1], [0, 0, 0])],
              night: [rgb("sky.night[0]", c.sky.night?.[0], [0, 0, 0]), rgb("sky.night[1]", c.sky.night?.[1], [0, 0, 0])],
              ...(c.sky.dayFlat === true && { dayFlat: true as const }),
            }
          : null,
      };
    }
    case "fog": {
      const field = (key: WeatherField, value: number) => num(key, value, WEATHER_FIELDS[key].min, WEATHER_FIELDS[key].max);
      const grow = field("grow", c.grow ?? 4);
      const amount = field("amount", c.amount ?? 1);
      const low = field("low", c.low ?? 0.5);
      const tClear = moment("clear", c.clear);
      if (!amount && !low) fail(i, c, "amount and low cannot both be zero");
      if (tClear <= t0) fail(i, c, "clear must come after at");
      if (c.color !== undefined && !validWeatherValue(WEATHER_FIELDS.color, c.color)) fail(i, c, "color needs three RGB channels from 0 to 1");
      const axis = dir("U", [1, 0]);
      return {
        kind: "fog", place, t0, grow, tClear, clearS: field("clearS", c.clearS ?? grow),
        amount, low, reach: field("reach", c.reach ?? 60), top: field("top", c.top ?? 1.8),
        drift: field("drift", c.drift ?? 0.25), halo: field("halo", c.halo ?? 0.3),
        ...(c.rain !== undefined && { rain: num("rain", c.rain, 0, 1) }),
        ...(c.wet !== undefined && { wet: num("wet", c.wet, 0, 1) }),
        ...(c.sun !== undefined && { sun: num("sun", c.sun, 0, 1) }),
        ...(c.color && { color: c.color }), ground: floorY, u: [axis[0], axis[2]],
      };
    }
    case "builtSnow":
      return {
        kind: c.kind, place, t0, grow: num("grow", c.grow, 0.05),
        tMelt: moment("melt", c.melt), melt: num("meltS", c.meltS ?? c.grow, 0.05),
      };
    case "snow":
      return {
        kind: "snow",
        place,
        t0,
        grow: num("grow", c.grow, 0.05),
        tMelt: moment("melt", c.melt),
        melt: num("meltS", c.meltS ?? c.grow, 0.05),
        fog: num("fog", c.fog ?? 0.012, 0),
        ...(c.shelter !== undefined && { shelter: num("shelter", c.shelter, 0, 1) }),
        flakes: Math.round(num("flakes", c.flakes ?? 26000, 0)),
        box: ((b) => (b.length === 3 ? b : fail(i, c, "box must be [across, up, across]")))(c.box ?? [26, 12, 26]).map((x, k) => num(`box[${k}]`, x, 1)),
        ground: floorY,
      };
    case "grade": {
      const list = (name: string, v: unknown, n: number, min: number, max: number): number[] =>
        Array.isArray(v) && v.length === n ? v.map((x, k) => num(`${name}[${k}]`, x, min, max)) : fail(i, c, `${name} must be ${n} numbers`);
      const tone = list("tone", c.tone ?? [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1], 9, 0, 1);
      if (tone.some((v, k) => k > 0 && v < tone[k - 1])) fail(i, c, "tone may not fall");
      return {
        kind: "grade",
        place,
        t0,
        grow: num("grow", c.grow ?? 2.5, 0.05),
        tClear: moment("clear", c.clear),
        clearS: num("clearS", c.clearS ?? c.grow ?? 2.5, 0.05),
        amount: num("amount", c.amount ?? 1, 0, 1),
        tone,
        saturation: num("saturation", c.saturation ?? 1, 0, 2),
        shadows: gradeShift(list("shadows", c.shadows ?? [0, 0, 0], 3, -0.5, 0.5)),
        mids: gradeShift(list("mids", c.mids ?? [0, 0, 0], 3, -0.5, 0.5)),
        highlights: gradeShift(list("highlights", c.highlights ?? [0, 0, 0], 3, -0.5, 0.5)),
      };
    }
    case "unroll":
      return {
        kind: "unroll",
        place,
        t0,
        from: point("from", c.from),
        dir: dir("dir", c.dir),
        speed: num("speed", c.speed, 0.01),
        lead: num("lead", c.lead ?? 1.5, 0),
        zone: num("zone", c.zone ?? 11, 0.5),
        twist: num("twist", c.twist ?? 3.0),
        reach: num("reach", c.reach ?? 150, 1),
      };
    case "ripple":
      return {
        kind: "ripple",
        place,
        t0,
        anchor: point("from", c.from),
        speed: num("speed", c.speed, 0.01),
        amp: num("amp", c.amp, 0),
        wave: num("wave", c.wave, 0.05),
        life: num("life", c.life, 0.1),
      };
    case "pattern": {
      const mode = named("mode", c.mode, PATTERN_MODES);
      if (c.settings !== undefined && (!c.settings || typeof c.settings !== "object" || Array.isArray(c.settings))) fail(i, c, "settings must be an object");
      const settings = { ...PATTERN_DEFAULTS, ...c.settings };
      for (const key of Object.keys(c.settings ?? {})) {
        if (!Object.hasOwn(PATTERN_DEFAULTS, key)) fail(i, c, `unknown setting settings.${key}`);
      }
      for (const key of Object.keys(PATTERN_RANGES) as (keyof typeof PATTERN_RANGES)[]) {
        const [min, max] = PATTERN_RANGES[key];
        num(`settings.${key}`, settings[key], min, max);
      }
      if (settings.frequency === 0) fail(i, c, "settings.frequency must be nonzero");
      for (const key of ["emitterCount", "symmetry", "instanceCount"] as const) {
        if (!Number.isInteger(settings[key])) fail(i, c, `settings.${key} must be an integer`);
      }
      if (!["x", "y", "z", "xyz"].includes(settings.axis)) fail(i, c, "settings.axis must be x, y, z or xyz");
      for (const key of ["debugField", "debugTint", "mirrorAlternateInstances"] as const) {
        if (typeof settings[key] !== "boolean") fail(i, c, `settings.${key} must be true or false`);
      }
      named("settings.pattern", settings.pattern, REVEAL_FIELDS);
      return {
        kind: "pattern",
        place,
        t0,
        tBack: moment("back", c.back),
        ramp: num("ramp", c.ramp ?? PATTERN_RAMP, ...TIMELINE_RANGE),
        mode,
        ...(c.mode === "volumetricKaleidoscope" && { layout: c.mode }),
        center: point("from", c.from),
        settings,
      };
    }
    case "morph": {
      const to = placeNumber("to", c.to);
      if (to === place) fail(i, c, "to must be different from the source place");
      const pair = PORTALS[c.via];
      if (!Number.isInteger(c.via) || !pair) fail(i, c, `via must be an existing portal index (got ${c.via})`);
      if (!(pair.from === place && pair.to === to || pair.to === place && pair.from === to)) fail(i, c, `via portal ${c.via} does not join place ${place} and to ${to}`);
      return {
        kind: "morph",
        place,
        to,
        via: c.via,
        t0,
        dur: num("dur", c.dur, ...MORPH_RANGES.dur),
        mask: named("mask", c.mask, MASK_MODES),
        style: named("style", c.style ?? MORPH_DEFAULTS.style, styles),
        center: point("from", c.from),
        radius: num("radius", c.radius ?? MORPH_DEFAULTS.radius, ...MORPH_RANGES.radius),
        softness: num("softness", c.softness ?? MORPH_DEFAULTS.softness, ...MORPH_RANGES.softness),
      };
    }
    default:
      return fail(i, c, `unknown kind ${JSON.stringify((c as { kind: string }).kind)}`);
  }
};

const MAX_FORMATION = 120_000;
type FormationItem = Extract<FxItem, { kind: "formation" }>;
/** The graphics that are made of splats, as effects: each resolved in the first place, where graphics stand. */
export function formationItems(cfg: GfxConfig): FormationItem[] {
  return (cfg.items as (GfxItem | GatherItem)[]).flatMap((it, i): FormationItem[] => {
    if (!isFormation(it)) return [];
    const stop = (why: string): never => { throw new Error(`graphic "${it.name}": ${why}`); };
    const positive = (field: string, x: unknown) => typeof x === "number" && Number.isFinite(x) && x > 0 ? x : stop(`${field} must be a number over 0`);
    const point = (field: string, p: { u: number; v: number; y?: number } | undefined) => {
      const q = [p?.u, p?.v, p?.y ?? 0];
      if (!p || !q.every(x => Number.isFinite(x))) return stop(`${field} must be a point in the room`);
      const { x, y, z } = atPlace(0, p.u, p.v, p.y ?? 0);
      return [x, y, z];
    };
    checkFigure(it.name, it.figure);
    const design = it.design ?? GATHER_DESIGN_IDS[0];
    try { formState(design, 0); } catch (error) { stop((error as Error).message); }
    if (!Number.isFinite(it.t0)) stop("t0 must be a moment of the film, in seconds");
    if (it.until !== undefined && !(Number.isFinite(it.until) && it.until > it.t0)) stop("until must come after t0");
    const count = it.count ?? 24_000;
    if (!Number.isInteger(count) || count < 1 || count > MAX_FORMATION) stop(`count must be a whole number from 1 to ${MAX_FORMATION}`);
    const center = point("at", it.at), toward = point("faceToward", it.faceToward);
    const nx = toward[0] - center[0], nz = toward[2] - center[2], len = Math.hypot(nx, nz);
    if (!(len > 1e-6)) stop("faceToward must be a point away from its own place");
    return [{
      kind: "formation", name: it.name, place: 0, t0: it.t0, until: it.until ?? NEVER, design,
      seed: itemSeed(cfg.project ?? "", it as unknown as GfxItem, i), count, figure: it.figure,
      center, right: [nz / len, 0, -nx / len], w: positive("w", it.w), h: positive("h", it.h),
      source: { center: point("source.at", it.source?.at), radius: positive("source.radius", it.source?.radius) },
      ...(it.keep ? { keep: true as const } : {}),
    }];
  });
}
const FORMATIONS = formationItems(RESOLVED_GFX);

const windowFor = (it: FxItem) => {
  const [a, b] = fxWindow(it);
  return { kind: it.kind, place: PLACES[it.place].name, t0: it.t0, from: Math.max(0, a), to: Math.min(DURATION_S, b), ends: b < NEVER };
};

export type FxFilm = {
  fx?: FxDef; background: Background | null; windows: ReturnType<typeof windowFor>[];
  labels: string[]; authored: number; report: string[];
};

export function sameBackground(a: Background | null, b: Background | null): boolean {
  const colors = (bg: Background | null) => !bg ? null : "color" in bg ? bg.color : [bg.sky.top, bg.sky.low];
  return JSON.stringify(colors(a)) === JSON.stringify(colors(b));
}

/** Resolve the authored list first. Frame morph indices must survive any substitution. */
export function fxFor(look?: FittedLook | "none", applied?: Applied): FxFilm {
  const fitted = look === "none" ? undefined : look;
  const report = [...(fitted?.report ?? [])];
  let background = LINES.BACKGROUND ?? null;
  let glow = LOOK.glow;
  const items: FxItem[] = [];
  const labels: string[] = [];
  let marked = -1;
  EFFECTS.forEach((cue, i) => {
    if (look !== undefined && cue.look !== undefined && marked < 0) marked = i;
    if (marked >= 0 && cue.kind === "morph") {
      throw new Error(`src/blocking.ts: move EFFECTS[${marked}] to the end, after the morph at EFFECTS[${i}]`);
    }
    if (look !== undefined && cue.look !== undefined) return;
    labels.push(`EFFECTS[${i}]`);
    items.push(resolve(cue, i));
  });
  if (look !== undefined && applied) {
    if (sameBackground(background, applied.wrote.background)) background = applied.before.background;
    if (glow === applied.wrote.glow) glow = applied.before.glow;
  }
  if (fitted) {
    if (background && fitted.cues.some(c => c.kind === "night" && c.sky)) {
      background = null;
      report.push(`The look's night sky replaces the film background${fitted.held ? "" : " as night falls"}.`);
    }
    if (fitted.background !== undefined) background = fitted.background;
    glow = fitted.glow ?? glow;
    if (items.some(it => it.kind === "night") && fitted.cues.some(c => c.kind === "night")) {
      report.push("The film and look each have a night effect. They both play.");
    }
    // Count resolved values so implicit flakes and copies in other places also count.
    let particles = 0;
    fitted.cues.forEach((cue, i) => {
      const label = `Look ${fitted.id} effects[${i}]`;
      labels.push(label);
      try {
        const item = resolve(cue, i);
        particles += item.kind === "snow" ? item.flakes : item.kind === "night" ? item.stars?.count ?? 0 : 0;
        if (particles > MAX_LOOK_PARTICLES) throw new Error(`Use at most ${MAX_LOOK_PARTICLES} flakes and stars combined across all places.`);
        items.push(item);
      } catch (err) {
        const why = err instanceof Error ? err.message.replace(/^src\/blocking.ts EFFECTS\[\d+\] /, "") : String(err);
        throw new Error(`${label} ${why}`);
      }
    });
  }
  if (look !== undefined && LINES.PORTAL_LOOK && PORTALS.some(p => !p.morphOnly &&
      !items.some(it => it.kind === "morph" && it.via === p.index))) {
    report.push("The portal ring sets the glow for this film.");
  }
  const authored = items.length;
  COMPANION_CUES.forEach((cue, i) => items.push(resolve(cue, authored + i)));
  labels.push(...RESOLVED_GFX.items.flatMap(it => (it.fx ?? []).map((_, i) => `graphic "${it.name}" fx[${i}]`)));
  // after the companions, so no earlier index moves
  items.push(...FORMATIONS);
  labels.push(...FORMATIONS.map(it => `graphic "${it.name}"`));
  const fx = items.length ? { items, glow, glowKey: LOOK.glowKey } : undefined;
  return { fx, background, windows: items.map(windowFor), labels, authored, report };
}

const film = fxFor();
/** Source label for each resolved effect cue (for scripts/fxcheck.mts). */
export const FX_LABELS: string[] = film.labels;
/** How many effects src/blocking.ts and graphic companions list. */
export const EFFECTS_COUNT = film.windows.length;
/** What the renderer needs to know about the film's effects (src/track.ts FxDef); undefined for a film with none. */
export const FX: FxDef | undefined = film.fx;
/** For src/track.ts frameInputs: only a film with effects has a clock in each frame. */
export const FX_CLOCK = EFFECTS_COUNT > 0;
/** Each effect's kind, place and the seconds it is at work in (clipped to the film), for scripts/fxcheck.mts. */
export const FX_WINDOWS = film.windows;
