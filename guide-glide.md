# Glide: one constant speed

Part of the splat-walkthrough process. `SKILL.md` has the stages, "Working habits" and the rules this file
refers to; read this file only when the film needs it.

A glide moves the lens along the route at one steady speed, at a fixed height above a smoothed floor, with zero roll
and no gait, hand wander, tremor, or record taps. Use it only when the film calls for a steady track rather than a
person walking (`story.md` 2).

Set two lines in `src/blocking.ts`:

    export const MOVE: Move = "glide";
    export const GLIDE: Glide = { speed: 0.5, height: 1.5, ease: 0 };

`speed` is meters per second along the lens path, `height` is meters above the smoothed floor, and `ease` is seconds to
ramp up at the start and down at the end (`0` starts and stops at full speed). `BASE_SPEED`, `speed` on any waypoint,
and `dwell` on middle waypoints are not used: the camera passes through middle waypoints at full speed, while the first
and last `dwell` still hold before departure and after arrival. `LOOKS` and `LEANS` still apply (leans move the lens
off the route, and a route that doubles back at a waypoint reverses direction at full speed, so avoid hairpins). In
Stage 3, `tools/audio.py` writes the room bed with no footsteps and no phone taps (skip `stepcheck.py`). After
exporting the timeline, check the glide with `node scripts/glidecheck.mts` (`[glide]`; `preflight.py` runs it too).
