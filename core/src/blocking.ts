/**
 * Blocking: the walk for THIS film. PLACEHOLDER: two waypoints and one look, only to show the format and to let a new
 * fork compile and render. Replace all of it in Stage 2, from the brief and story.md (the promise; whose eyes these
 * are; orient -> explore -> reveal -> resolve). src/motion.ts is the shared walker model (gait, hand, stabilizer,
 * stairs, focus); src/room.ts holds the room frame and the types used here.
 *
 * Room frame (src/scene.json): U along room.A and V along room.N, in meters from room.C. y is absolute world height
 * (the lowest floor is 0), not height above the floor underfoot. Plans: tools/roomplan.py; routes: tools/routefind.py.
 */
import { at, type Background, type FxCue, type FxLook, type Glide, type KeyOf, type Lean, type Move, type PortalKey, type WP } from "./room.ts";
import type { LensMode, Shape } from "./shape.ts";
import type { SoundCue } from "./sound.ts";
import type { PortalLook } from "./track.ts";

// Subjects: the points the walker looks at (U, V, y). Name them after what they are in the room.
export const SUBJ = {
  ahead: at(4.0, 0.0, 1.5), // example: a point 4 m along U, at eye height
};
export type Target = keyof typeof SUBJ | "path" | "pathLow";

// The route (room frame). A waypoint with `dwell` is a stop (seconds standing still); the first and the last are
// stops: record starts at the first and stops at the last. `speed` (m/s) is the walking speed on the leg arriving at
// that waypoint. Find a clear line with tools/routefind.py and keep stops off stairs.
export const PATH: WP[] = [
  { u: 0.0, v: 0.0, dwell: 2.0 }, // 0: record starts, framing the first look
  { u: 2.0, v: 0.0, dwell: 2.0, speed: 0.5 }, // 1: record stops
];

// Gaze keys: at an anchor (["arr" | "dep", stop index]) plus o seconds, start turning toward `target` ("path" = where
// you're walking, "pathLow" = a glance down). The first key is the opening framing (dur 0.01 = already there). The
// model lengthens every turn so it peaks at 30 deg/s or less ([turn-speed]).
export const LOOKS: KeyOf<keyof typeof SUBJ>[] = [
  { a: ["arr", 0], o: 0, target: "ahead", dur: 0.01 }, // record: looking ahead along U
];

// Leaning in for a closer look ([stops]: 1.4 s or more in and out).
export const LEANS: Lean[] = [];

// Extra depth-of-field pupil (mm) while settling on a subject, e.g. to melt a poorly captured background ([dof]).
export const PUPIL_BOOST_MM: Partial<Record<Target, number>> = {};
export const BASE_SPEED = 0.55; // m/s

// How the camera moves (src/room.ts Move). "walk" is the default. In a "glide" the lens rides the route at GLIDE.speed
// with no stops on the way: `speed` on a waypoint and `dwell` on a middle waypoint are not used (the first and last
// dwell hold the camera before it sets off and after it arrives), and there are no footsteps in the sound.
export const MOVE: Move = "walk";
export const GLIDE: Glide = { speed: 0.8, height: 1.5, ease: 0 };

// Output shape (src/shape.ts): "16:9" (widescreen, default), "9:16" (vertical), "1:1" (square), or "4:5".
// Every engine, check, subtitle layout, and branding composition reads this setting.
export const SHAPE: Shape = "16:9";

// The lens: horizontal angle in degrees for a 16:9 frame (64 = a phone's main camera; 80-90 = wide, for small rooms
// or upright corridors). For shapes other than 16:9, LENS_MODE converts this to the frame's horizontal angle
// (src/shape.ts): "diagonal" (default: keeps 16:9's diagonal; 9:16 is the phone turned 90 deg, ~39 x 64 deg at 64),
// "long" (spans max(width, height)), or "horizontal" (keeps LENS_HFOV across the width regardless of height).
export const LENS_HFOV = 64;
export const LENS_MODE: LensMode = "diagonal";

// What is drawn where the scan has nothing (src/room.ts Background). null = black, as every film was before this
// setting. It is part of the picture: meter the exposure again after changing it. A film whose night effect has a
// sky of its own cannot set one (scripts/fxcheck.mts). The review window can flip choices on a frame and save one here.
export const BACKGROUND: Background | null = null;

// How fast a deliberate turn or tilt may peak, degrees per second. Who will watch sets it ([turn-speed]): 30 came from a
// review and suits most; say in the README why a film uses another.
export const TURN_PEAK_DEG = 30;

// Each step, pivot and hand correction draws its random values from itself (src/motion.ts), so a later fix to the walk
// or a gaze moves the camera only around the fix. A film without this line keeps the one sequence it was made with.
export const RANDOM_DRAWS = "per-event";

// ---- A film of several places (SKILL.md "Films of more than one place"; leave both as they are for one capture) ----
// src/scene.json lists the places and the portals that join them. Points of another place are written in THAT
// place's room frame and brought here with atPlace(place, u, v, y) and wpPlace(place, u, v, { speed, dwell })
// (src/room.ts); beforePortal(i, d, s) (src/places.ts) gives points in front of, beside and beyond a ring.
// One clock per portal, in scene.json's order: when its ring ignites and when it starts to shut, each a time in
// seconds or keyed to the walk like a gaze key ({ a: ["arr" | "dep", stop], o: seconds }), and how long opening and
// shutting take. Example: { ignite: { a: ["dep", 0], o: 6.0 }, openS: 2.4, close: { a: ["arr", 1], o: 6.0 }, closeS: 1.3 }
// A morph's via pair uses its mapping only. Leave its clock null if a later ring needs its own slot.
export const PORTAL_KEYS: (PortalKey | null)[] = [];
// PlayCanvas checks the starter values independently in src/pc/portal-scope.ts.
// The rings' look (src/track.ts PortalLook says what each number is; src/portalFx.ts draws it). PLACEHOLDER: a ring
// of sparks in fire colors, enough to see a portal work. It is a starting point, not a house style: tune it for
// the film, and review it as stills before the walk (story.md 11). null = a bare disc.
export const PORTAL_LOOK: PortalLook | null = {
  ring: 11000, // hot points turning on the circle
  sparks: 2400, // sparks thrown off along the turn, each with a trail of `trail` points
  trail: 9,
  haze: 48, // soft blobs behind the ring
  hazeRgb: [1.0, 0.5, 0.1],
  spin: 2.6, // rad/s
  ember: [
    [1.0, 0.93, 0.7], // white-hot
    [1.0, 0.42, 0.05], // mid
    [0.5, 0.06, 0.0], // dying
  ],
  emberGain: 3.2, // ember colors are written this far over white...
  glow: 0.45, // ...and bloom by this much...
  // ...where they are above this key. It must clear the captures' own whites: with no ring lit, a frame has to render
  // the same with debug.noGlow. 1.05 leaked on two captures; raise it, and emberGain with it ([glow-key]).
  glowKey: 1.05,
  light: 1, // the ring's light on nearby surfaces
  lightTint: [
    [1.18, 0.84, 0.52], // lit color = color * this...
    [0.16, 0.05, 0.0], // ...+ this, never above white
  ],
  peel: true, // the splats seen through the opening disc are pulled onto it and burn away
};

// ---- Effects (SKILL.md "Effects: a place turned into something else"; leave EFFECTS empty for a plain film) ----
// Each entry turns the captured place into something else for a while: src/room.ts FxCue lists the kinds and
// every number. Points are [u, v, y] in a place's room frame, y above its floor; moments are seconds or keyed to the
// walk like a gaze key. Examples (the numbers are only a format):
//   { kind: "dissolve", at: { a: ["dep", 0], o: 1.0 }, from: [2.0, 0.0, 5.0], speed: 10, reach: 20, above: 3.0, back: { a: ["arr", 1], o: 0.5 } }
//   { kind: "scan", at: 2.0, from: [0.0, 0.0, 0.0], dir: [1, 0], speed: 12, depth: 14 }
//   { kind: "night", at: 3.0, fall: 2.5, stars: { count: 2500, radius: 400 } }
//   { kind: "builtSnow", at: 0.5, grow: 3 }  // after tools/snowbuild.py --install
//   { kind: "snow", at: 1.0, grow: 4.0 }
//   { kind: "fog", at: 1.0, grow: 3.0, reach: 25 }
//   { kind: "grade", at: 1.0, grow: 2.5, amount: 0.7, saturation: 0.8, shadows: [-0.02, 0.0, 0.06] }
//   { kind: "unroll", at: 0.5, from: [0.0, 0.0, 1.4], dir: [1, 0], speed: 5 }
//   { kind: "ripple", at: { a: ["arr", 1], o: 0.3 }, from: [4.0, 0.0, 0.0], speed: 3.2, amp: 0.2, wave: 2.1, life: 3.4 }
//   { kind: "pattern", mode: "girihDecagon", at: 1, back: 8, ramp: 2, from: [4, 0, 1.5], settings: { frequency: 2.5 } }
//   { kind: "morph", mask: "girihTiles", style: "fire", place: 0, to: 1, via: 0, at: 3, dur: 4, from: [4, 0, 1.5], radius: 20, softness: 0.5 }
// Check them with node scripts/fxcheck.mts, and look at stills before a full render (debug.shots).
export const EFFECTS: FxCue[] = [];
// The glow on what the effects light: its strength, and the key above which a value blooms (1.0 = white). The key
// must clear the capture's own whites, or its sky and windows glow too: with every effect idle, a frame has to render
// the same with debug.noGlow ([glow-key]; tools/plystats.py prints how far a capture's colors go over white).
export const FX_LOOK: FxLook = { glow: 0.5, glowKey: 1.05 };

// ---- Sounds for the effects (guide-effects.md "Sound"; empty = the effects are silent) ----
// Each entry says which effects are heard; src/sound.ts lists the sounds and every setting. The times are the effects'
// own. The final mix (tools/mixbed.py, tools/mixvo.py) adds them to the bed; a portal's ring already has its sound there.
//   { on: "effects" }                                 every effect above, each with its kind's own sound
//   { on: "snow", gain: -3 }                          one kind, 3 dB quieter
//   { on: "ripple", nth: 1, sound: "none" }           the second ripple stays silent
//   { at: { a: ["arr", 1], o: 0.5 }, sound: "wind", lasts: 6 }    a sound with no effect
export const SOUNDS: SoundCue[] = [];
