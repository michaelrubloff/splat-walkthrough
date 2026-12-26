/**
 * The film's sounds, resolved: src/blocking.ts SOUNDS put on the film's clock, for tools/effectsound.py. Only
 * scripts/export-timeline.mts imports this, and only for a film whose SOUNDS has entries.
 */
import * as BLOCKING from "./blocking.ts";
import { EFFECTS } from "./blocking.ts";
import { FX_HOLD } from "./fxHold.ts";
import { FX, FX_LABELS } from "./fxState.ts";
import { DURATION_IN_FRAMES, FPS, anchorTime } from "./motion.ts";
import { PLACES, placeIndex } from "./places.ts";
import { filmStateAt } from "./portalState.ts";
import type { Anchor } from "./room.ts";
import { EFFECT_SOUNDS, MAX_SOUNDS, STEADY, type EffectSound, type SoundCue, type SoundDoc, type SoundItem, type SoundName } from "./sound.ts";
import { FX_NEVER, type FxItem } from "./track.ts";

export type SoundFilm = {
  fps: number;
  frames: number; // the walk's: the end card comes after them
  items: FxItem[];
  labels: string[];
  authored: number; // the first this many items are EFFECTS; the rest belong to graphics, and are not heard
  anchorTime: (a: Anchor, o: number) => number;
  placeIndex: (place: number | string) => number;
  places?: number[]; // the place the lens is in at each frame; only in a film of several
};

type Rule = Extract<SoundCue, { on: unknown }> & { nth?: number; sound?: SoundName | "none"; offset?: number };
const FIELDS = { effects: ["on", "gain"], kind: ["on", "nth", "sound", "gain", "offset"], free: ["at", "sound", "lasts", "gain", "place"] };
const ms = (t: number) => +t.toFixed(4) + 0; // Node versions differ in the last digit of a walk's times
const LONGEST_S = 1e4; // far past any film; tools/effectsound.py refuses times over 1e5
const FADE_S = 1; // a steady sound of its own, with no effect to follow

export function resolveSounds(cues: SoundCue[], film: SoundFilm): { doc: SoundDoc; notes: string[] } {
  if (!Array.isArray(cues)) throw new Error("src/blocking.ts SOUNDS must be a list");
  const notes: string[] = [];
  const out: SoundItem[] = [];
  const end = film.frames / film.fps;

  /** When the lens is in one of these places; undefined in a film of one place. */
  const staysIn = (places: number[]) => {
    if (!film.places) return undefined;
    const stays: [number, number | null][] = [];
    film.places.forEach((p, f) => {
      if (!places.includes(p)) return;
      const last = stays.at(-1);
      const to = f === film.frames - 1 ? null : ms((f + 1) / film.fps);
      if (last && f > 0 && places.includes(film.places![f - 1])) last[1] = to;
      else stays.push([ms(f / film.fps), to]);
    });
    return stays;
  };
  const add = (item: SoundItem, who: string, places?: number[]) => {
    const drop = (why: string) => void notes.push(`${who}: ${item.sound} at ${item.t0.toFixed(2)} s is left out: ${why}`);
    if (item.t1 !== null && item.t1 <= 0) return drop("it comes before the film starts");
    if (item.t0 >= end) return drop("it comes after the walk ends");
    if (item.t1 !== null && item.t1 <= item.t0) return drop("it ends before it starts");
    const stays = places && staysIn(places);
    if (stays) {
      const heard = item.steady
        ? stays.some(([a, b]) => (item.t1 ?? Infinity) > a && item.t0 < (b ?? Infinity))
        : stays.some(([a, b]) => Math.max(0, item.t0) >= a && Math.max(0, item.t0) < (b ?? Infinity));
      if (!heard) return drop("the lens is in another place then");
    }
    out.push({ ...item, ...(stays && { stays }) });
  };

  const rules: { rule: Rule; index: number; used: boolean }[] = [];
  const free: (() => void)[] = [];
  cues.forEach((cue: SoundCue, i) => {
    const fail = (why: string): never => {
      throw new Error(`src/blocking.ts SOUNDS[${i}]: ${why}`);
    };
    if (!cue || typeof cue !== "object" || !("on" in cue || "at" in cue)) return fail("an entry needs on or at");
    const c = cue as Record<string, unknown>;
    const kinds = Object.keys(FX_HOLD);
    const fields = "at" in cue ? FIELDS.free : cue.on === "effects" ? FIELDS.effects : FIELDS.kind;
    if (!("at" in cue) && cue.on !== "effects" && !kinds.includes(cue.on)) fail(`unknown kind ${JSON.stringify(cue.on)} (valid: effects, ${kinds.join(", ")})`);
    for (const key of Object.keys(c)) if (!fields.includes(key)) fail(`unknown field ${key} (valid: ${fields.join(", ")})`);
    for (const [name, min, max] of [["gain", -24, 12], ["offset", -5, 5], ["lasts", 0.1, 600]] as const) {
      const x = c[name];
      if (x !== undefined && !(typeof x === "number" && x >= min && x <= max)) fail(`${name} must be a number from ${min} to ${max}`);
    }
    const names = [...Object.keys(STEADY), ...("at" in cue ? [] : ["none"])];
    if ((c.sound !== undefined || "at" in cue) && !names.includes(c.sound as string)) fail(`unknown sound ${JSON.stringify(c.sound)} (valid: ${names.join(", ")})`);
    if (c.nth !== undefined && !(Number.isInteger(c.nth) && (c.nth as number) >= 0)) fail("nth must be a whole number of 0 or more");
    if (!("at" in cue)) return void rules.push({ rule: cue, index: i, used: false });

    const { at, sound, gain = 0 } = cue;
    const t0 = typeof at === "number" ? at : Array.isArray(at?.a) ? film.anchorTime(at.a, at.o) : NaN;
    if (!Number.isFinite(t0)) fail(`at is not a moment of this walk (${JSON.stringify(at)}): check the stop's number`);
    let place: number | undefined;
    if (cue.place !== undefined) {
      try {
        place = film.placeIndex(cue.place);
      } catch (e) {
        fail((e as Error).message);
      }
    }
    const steady = STEADY[sound], lasts = cue.lasts ?? (steady ? undefined : 2);
    const key = `at#${free.length}`;
    const fade = Math.min(FADE_S, (lasts ?? Infinity) / 3);
    free.push(() => add({ key, from: `SOUNDS[${i}]`, sound, steady, t0: ms(t0), t1: lasts === undefined ? null : ms(t0 + lasts),
      ...(steady && { rise: ms(fade), fall: lasts === undefined ? 0 : ms(fade) }), gain }, `SOUNDS[${i}]`, place === undefined ? undefined : [place]));
  });

  const seen = new Map<string, number>();
  film.items.slice(0, film.authored).forEach((it, i) => {
    const nth = seen.get(it.kind) ?? 0;
    seen.set(it.kind, nth + 1);
    const matches = rules.filter(({ rule: r }) => r.on === "effects" || (r.on === it.kind && (r.nth ?? nth) === nth));
    for (const m of matches) m.used = true;
    const rule = (matches.filter(m => m.rule.on !== "effects").at(-1) ?? matches.at(-1))?.rule;
    if (!rule || rule.sound === "none") return;
    const from = film.labels[i], who = `${from} (${it.kind})`;
    const row = EFFECT_SOUNDS[it.kind] as ((it: FxItem) => EffectSound) | undefined;
    if (!row) return void notes.push(`${who}: this kind has no sound yet`);
    const { sound: usual, seconds: takes, limits: [least, most] = [0, Infinity], undo } = row(it);
    const sound = rule.sound ?? usual, { gain = 0, offset = 0 } = rule;
    const long = (s: number) => Math.min(STEADY[sound] ? LONGEST_S : most, Math.max(least, s));
    const seconds = long(takes), leaves = undo ? long(undo.seconds) : 0;
    const places = it.kind === "morph" ? [it.place, it.to] : [it.place];
    const t0 = it.t0 + offset, back = undo && undo.t < FX_NEVER ? undo.t + offset : undefined;
    const base = { from, gain }, key = `${it.kind}#${nth}`;
    if (STEADY[sound]) {
      // as long as the effect: until it is undone, or for the time it takes to pass
      const fall = back !== undefined ? leaves : undo ? 0 : seconds / 3;
      const t1 = back !== undefined ? ms(back + fall) : undo ? null : ms(t0 + seconds);
      return add({ key: `${key}:start`, ...base, sound, steady: true, t0: ms(t0), t1, rise: ms(undo ? seconds : seconds / 3), fall: ms(fall) }, who, places);
    }
    // An effect already on at the first frame is not seen coming, whatever the offset; one that is seen may be heard from before it.
    const pass = (part: string, name: SoundName, began: number, t: number, s: number) => {
      if (ms(began) < 0) return void notes.push(`${who}: ${name} at ${t.toFixed(2)} s is left out: it comes before the film starts`);
      add({ key: `${key}:${part}`, ...base, sound: name, steady: false, t0: ms(t), t1: ms(t + s) }, who, places);
    };
    pass("start", sound, it.t0, t0, seconds);
    if (back !== undefined) pass("back", "arrive", undo!.t, back, leaves);
  });
  for (const { rule, index, used } of rules) {
    if (!used) notes.push(`SOUNDS[${index}] (${rule.on}${rule.nth === undefined ? "" : ` nth ${rule.nth}`}): the film has no such effect`);
  }
  for (const play of free) play();
  if (out.length > MAX_SOUNDS) throw new Error(`src/blocking.ts SOUNDS: ${out.length} sounds; a film can have ${MAX_SOUNDS}`);
  // the listed order and the field order are the file's
  const cuesOut = out.map(({ key, from, sound, steady, t0, t1, rise, fall, gain, stays }) =>
    ({ key, from, sound, steady, t0, t1, ...(steady && { rise, fall }), gain, ...(stays && { stays }) }));
  return { doc: { format: "splat-walkthrough-sound", version: 1, fps: film.fps, frames: film.frames, cues: cuesOut }, notes };
}

export const filmSounds = () => {
  const { SOUNDS = [] }: { SOUNDS?: SoundCue[] } = BLOCKING;
  return resolveSounds(SOUNDS, {
    fps: FPS, frames: DURATION_IN_FRAMES, items: FX?.items ?? [], labels: FX_LABELS, authored: EFFECTS.length, anchorTime, placeIndex,
    ...(PLACES.length > 1 && { places: Array.from({ length: DURATION_IN_FRAMES }, (_, f) => filmStateAt(f / FPS).place) }),
  });
};
