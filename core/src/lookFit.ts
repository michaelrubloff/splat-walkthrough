import { WEATHER_FIELDS } from "./weatherFields.ts";
import { FX_HOLD, heldStart } from "./fxHold.ts";
import { checkSet, MAX_LOOK_EFFECTS, MAX_LOOK_SIZE, quoted, type Fit, type FittedLook, type Look, type LookOptions, type Moment, type Point, type When } from "./look.ts";
import { FIELD_CLASS } from "./lookFields.ts";
import { PATTERN_RAMP, PATTERN_RANGES } from "./morphlab/defaults.ts";
import type { Anchor, Background, Cue, FxCue } from "./room.ts";

export type { FittedLook, LookOptions } from "./look.ts";
export const DEFAULT_WHEN: When = "held";

type XZ = { x: number; z: number };
type World = XZ & { y: number };
export type WalkFacts = {
  duration: number; far: number; places: { name: string; sky: boolean; skyNear?: number; skyUnknown?: string; lensOut: number }[];
  lens(t: number): World; gaze(t: number): World; focusAt(t: number): number; placeAt(t: number): number;
  atPlace(place: number, u: number, v: number, y: number): World;
  floorIn(place: number, x: number, z: number, onMissing?: () => void): number;
  anchorTime(a: Anchor, offset: number): number;
  route: XZ; direction: XZ;
  background?: Background | null; // the film's own backdrop, without this or any other look; undefined when not known
};

const round = (x: number, digits = 3) => Number(x.toFixed(digits)) + 0; // normalize negative zero
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

// An ordinary name reads as it is, so the suggested command can be copied.
const momentName = (name: string) => /^[A-Za-z0-9_.-]{1,60}$/.test(name) ? name : quoted(name);

export function walkView(walk: WalkFacts): number {
  const samples = Array.from({ length: Math.ceil(walk.duration * 10) }, (_, i) => walk.focusAt(i / 10)).sort((a, b) => a - b);
  const mid = Math.floor(samples.length / 2);
  return samples.length % 2 ? samples[mid] : (samples[mid - 1] + samples[mid]) / 2;
}

// Solve the two horizontal columns of atPlace. A direction uses the same inverse without the translation.
function roomFrame(walk: WalkFacts, place: number) {
  const o = walk.atPlace(place, 0, 0, 0), a = walk.atPlace(place, 1, 0, 0), b = walk.atPlace(place, 0, 1, 0);
  const ax = a.x - o.x, az = a.z - o.z, bx = b.x - o.x, bz = b.z - o.z;
  const det = ax * bz - az * bx;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) throw new Error(`Place ${place} needs two independent room axes`);
  const uv = (x: number, z: number) => [(x * bz - z * bx) / det, (z * ax - x * az) / det];
  return {
    point(p: World): Point {
      const [u, v] = uv(p.x - o.x, p.z - o.z);
      return [round(u), round(v), round(p.y - o.y)];
    },
    dir(d: XZ) {
      const [u, v] = uv(d.x, d.z);
      const length = Math.hypot(u, v);
      if (!length) throw new Error("The route needs a horizontal direction");
      return [round(u / length, 4), round(v / length, 4)];
    },
  };
}

/** The largest star dome in front of the far plane and of the sky file's dome. Undefined when nobody knows where that is. */
function starRadius(far: number, place: WalkFacts["places"][number]) {
  if (place.sky && place.skyNear === undefined) return undefined;
  const dome = place.sky ? place.skyNear! - place.lensOut : Infinity;
  // The far plane may be touched. The opaque dome must be strictly farther away.
  const limit = Math.min(far / 1.02, dome, MAX_LOOK_SIZE);
  const radius = Math.floor(limit * 1000) / 1000;
  return radius >= dome || radius * 1.02 > far ? round(radius - 0.001) : radius;
}

/**
 * A night's sky is drawn for the whole film: `day` until night falls. Day must be what the film already shows there.
 * The renderer clears to a flat color in whole steps of 255 and does not darken it below the horizon (`dayFlat`).
 */
function filmBackdrop(bg: Background | null): { day: [number[], number[]]; dayFlat?: true } {
  if (!bg) return { day: [[0, 0, 0], [0, 0, 0]] };
  if ("sky" in bg) return { day: [[...bg.sky.top], [...bg.sky.low]] };
  const rgb = bg.color.map(v => Math.round(clamp(v, 0, 1) * 255) / 255);
  return { day: [rgb, [...rgb]], dayFlat: true };
}

function scaled(key: string, value: number, factor: number, kind: string) {
  if (kind === "fog") return round(clamp(value * factor, WEATHER_FIELDS.reach.min, WEATHER_FIELDS.reach.max));
  const setting = key.split(".")[1] as keyof typeof PATTERN_RANGES;
  const min = key === "speed" ? 0.01 : key === "depth" || key === "zone" ? 0.5
    : key === "reach" && kind !== "dissolve" ? 1 : key === "lead" ? 0 : 0.1;
  const [lo, hi] = key.startsWith("settings.") ? PATTERN_RANGES[setting] : [min, MAX_LOOK_SIZE];
  const fitted = clamp(value * factor, lo, hi);
  return fitted === value ? value : round(fitted);
}

function offset(cue: Cue, start: number): Cue {
  if (!start) return cue;
  return typeof cue === "number" ? round(cue + start) : { a: cue.a, o: round(cue.o + start) };
}

export function fitLook(look: Look, fit: Fit = {}, walk: WalkFacts, opts: LookOptions = {}): FittedLook {
  const { id, name } = look;
  const when = opts.when ?? fit.when ?? DEFAULT_WHEN;
  const moments = { ...fit.moments, ...opts.moments };
  const report: string[] = [], unset: string[] = [], cues: FxCue[] = [];
  const moment = (m: Moment): Cue => {
    if (typeof m === "number" || "a" in m) return m;
    if ("share" in m) return round(m.share * walk.duration);
    const value = moments[m.moment];
    if (!Number.isFinite(value)) throw new Error(`Look ${id}: unknown moment ${momentName(m.moment)}. Supply --moment ${momentName(m.moment)}=<seconds>`);
    return value;
  };
  const at = when === "held" ? 0 : moment(when.at);
  const until = when !== "held" && when.until !== undefined ? moment(when.until) : undefined;
  const seconds = (c: Cue) => typeof c === "number" ? c : walk.anchorTime(c.a, c.o);
  const t = seconds(at);
  if (!Number.isFinite(t)) throw new Error(`Look ${id}: at needs a valid stop on this walk`);
  if (until !== undefined && !(seconds(until) > t)) throw new Error(`Look ${id}: until must be a valid moment after at`);
  const focus = walk.focusAt(t);
  const view = walkView({ ...walk, focusAt: s => s === t ? focus : walk.focusAt(s) });
  if (!Number.isFinite(view) || view <= 0) throw new Error(`Look ${id}: the walk needs a positive focus distance`);
  const factor = clamp(view / look.view, 0.25, 4);
  report.push(`View ${round(view)} m. Scale lengths by ${round(factor)}.`);
  const lens = walk.lens(t), gaze = walk.gaze(t);
  const along = (d: number) => ({ x: lens.x + gaze.x * d, y: lens.y + gaze.y * d, z: lens.z + gaze.z * d });
  // As far as sizes are scaled: beyond it an effect would be out of the walk's reach.
  const reach = Math.min(focus, view * 4), ahead = along(reach);
  const set = fit.set ?? {};
  checkSet(set, `Look ${id}.set`, look.effects);
  const places = fit.places === "all" ? walk.places.map((_, i) => i) : [walk.placeAt(t)];
  if (when !== "held") report.push(`Start at ${round(t)} s.`);
  else if (walk.places.length === 1) report.push("Hold steady effects for the whole film.");
  else if (fit.places === "all") report.push("Hold steady effects in all places unless an entry specifies a place.");
  else report.push(`Hold steady effects in ${walk.places[places[0]].name} only by default. Set "places": "all" in the fit to include the others.`);

  if (when !== "held" && look.background !== undefined) {
    report.push("The look's background is on for the whole film, also before the look starts. Only a night sky can fade in.");
  }

  look.effects.forEach((effect, i) => {
    const prefix = `effects.${i}.`;
    const label = `Look ${id} effects[${i}]`;
    const overrides = Object.entries(set).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v] as const);
    const explicit = set[prefix + "place"];
    const index = typeof explicit === "string" ? walk.places.findIndex(p => p.name === explicit) : Number(explicit);
    for (const place of explicit === undefined ? places : [index]) {
      if (cues.length >= MAX_LOOK_EFFECTS) throw new Error(`${label}: use at most ${MAX_LOOK_EFFECTS} entries across all places`);
      const info = walk.places[place];
      if (!info) throw new Error(`${label}: unknown place ${quoted(explicit)}. Choose ${walk.places.map(p => p.name).join(", ")}`);
      const say = (line: string) => report.push(`${label} (${info.name}): ${line}`);
      const frame = roomFrame(walk, place);
      const { start = 0, ...style } = structuredClone(effect);
      const kind = effect.kind;
      const rule = FX_HOLD[kind];
      const cue: Record<string, unknown> = { ...style, place };
      const overridden = (k: string) => overrides.some(([key]) => key === k || k.startsWith(key + "."));
      // Set values are in this film's units. They also decide where, and how far before zero, to start.
      for (const [key, value] of overrides) {
        const [root, child] = key.split(".");
        if (child) Object.assign(cue[root] ??= {}, { [child]: value });
        else cue[root] = value;
        say(`Use ${key} = ${quoted(value)} from the fit.`);
      }
      if (!overridden("place")) say(`Use place ${place}.`);
      if (kind === "pattern" && typeof cue.place === "string") throw new Error(`${label}: pattern.place needs a numeric index`);
      if ("colors" in cue && "colours" in cue) throw new Error(`${label}: choose one spelling for colors`);
      for (const [key, cls] of Object.entries(FIELD_CLASS[kind])) {
        if (cls !== "sized" || overridden(key)) continue;
        const [root, child] = key.split(".");
        const obj = child ? cue[root] as Record<string, unknown> | undefined : cue;
        const field = child ?? root;
        const value = obj?.[field];
        if (!obj || typeof value !== "number") continue;
        obj[field] = scaled(key, value, factor, kind);
        say(`Fit ${key} to ${obj[field]}.`);
      }
      if (!overridden("at")) {
        if (when === "held") {
          cue.at = rule.type === "steady" ? round(heldStart(Number(cue[rule.rise] ?? PATTERN_RAMP))) : 0;
          say(rule.type === "steady" ? `Hold ${kind} from ${cue.at} s.` : rule.sentence);
        } else {
          cue.at = offset(at, start);
          say(`Start ${kind} at ${round(seconds(cue.at as Cue))} s.`);
        }
      }
      const end = rule.type === "steady" ? rule.cueEnd : kind === "dissolve" ? "back" : undefined;
      if (until !== undefined && end && !overridden(end)) {
        cue[end] = until;
        say(`Begin ${end} at ${round(seconds(until))} s.`);
      } else if (until !== undefined && !end) say(`${kind} passes once and has no until field.`);

      if ("from" in effect && !overridden("from")) {
        const useSubject = fit.subject && (effect.from === "ahead" || effect.from === "floor");
        let point = ahead;
        if (reach < focus && !useSubject && (effect.from === "ahead" || effect.from === "floor")) {
          say(`The lens focuses ${round(focus)} m away here, beyond this walk's reach. Use a point ${round(reach)} m ahead instead.`);
        }
        if (useSubject || effect.from === "ahead") {
          const aim = useSubject ? walk.atPlace(place, ...fit.subject!) : ahead;
          let mapped = true;
          const under = (p: World) => walk.floorIn(place, p.x, p.z, () => { mapped = false; });
          const deep = round(under(aim) - aim.y);
          const floor = mapped ? "the floor" : "the floor's 0 m datum (there is no floor map here)";
          if (deep > 0 && useSubject) say(`The subject is ${deep} m below ${floor}. Check its height.`);
          else if (deep > 0 && gaze.y < 0 && lens.y > under(aim)) {
            // Go back along the gaze to the ground, so that the effect stays where the lens looks.
            point = along((lens.y - under(aim)) / -gaze.y);
            point.y = under(point);
            say(`The point ahead is ${deep} m below ${floor}. It is moved to where the lens sees the ground.`);
          } else if (deep > 0) say(`The point ahead is ${deep} m below ${floor}, and so is the lens. Check the floor map.`);
        }
        if (effect.from === "lens") point = lens;
        if (effect.from === "route") point = { x: walk.route.x, z: walk.route.z, y: lens.y };
        if (effect.from === "floor" && !useSubject) {
          const y = walk.floorIn(place, ahead.x, ahead.z, () =>
            say("No floor map height here. Use 0 m above this place's floor datum."));
          point = { ...ahead, y };
        }
        cue.from = useSubject ? fit.subject : frame.point(point);
        say(`Use ${useSubject ? "the subject" : effect.from} at [${cue.from}].`);
      }
      if ("dir" in effect && !overridden("dir")) {
        const useGaze = effect.dir === "gaze" && Math.hypot(gaze.x, gaze.z) > 1e-8;
        cue.dir = frame.dir(useGaze ? gaze : walk.direction);
        say(`Use ${useGaze ? "gaze" : "route"} direction [${cue.dir}].`);
      }
      if (kind === "night") {
        if (cue.sky && info.sky && !overrides.some(([key]) => key.startsWith("sky"))) {
          delete cue.sky;
          say("Leave out the night backdrop because this place has a sky file.");
        }
        if (cue.sky) for (const key of ["day", "night"]) {
          if (!(key in (cue.sky as object))) throw new Error(`${label}: sky.${key} needs two RGB colors`);
        }
        if (cue.sky && walk.background !== undefined && !overridden("sky.day")) {
          cue.sky = { ...cue.sky as object, ...filmBackdrop(walk.background) };
          if (when !== "held") say("Fade from the film's own backdrop, so the sky does not change before night falls.");
        }
        if (cue.stars && !("count" in (cue.stars as object))) throw new Error(`${label}: stars need a count`);
        if (cue.stars && !overridden("stars.radius")) {
          const radius = starRadius(walk.far, info);
          if (radius === undefined) {
            delete cue.stars;
            say(`Leave out stars: ${info.skyUnknown ?? "nobody has recorded how far out the sky file's dome is"}, and the dome would hide stars behind it. ` +
              'Give src/scene.json "skyNear", or set stars.radius in the fit.');
          } else if (radius < 10) {
            delete cue.stars;
            say("Leave out stars because a dome of at least 10 m cannot fit.");
          } else {
            Object.assign(cue.stars, { radius });
            say(`Set the star radius to ${radius} m` + (info.sky ? `, in front of the sky dome, which begins ${info.skyNear} m out.` : "."));
          }
        }
        const pick = cue.pick as Record<string, unknown> | undefined;
        if (Array.isArray(cue.picks)) {
          // The portable style has already been scaled. Per-lamp overrides are in the film's meters.
          cue.picks = cue.picks.map(lamp => ({ ...pick, ...lamp }));
          delete cue.pick;
        } else if (pick && (!pick.rgb || !pick.at)) {
          delete cue.pick;
          unset.push(`effects.${i}.pick`);
          say("Leave the pick off until the fit supplies pick.rgb and pick.at.");
        }
      }
      cues.push(cue as FxCue);
    }
  });
  return { id, name, cues, held: when === "held", report, unset,
    ...(look.glow !== undefined && { glow: look.glow }),
    ...(look.background !== undefined && { background: look.background }) };
}
