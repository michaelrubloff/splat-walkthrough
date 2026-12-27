# Diagnose: what the reviewer says → what to run

## Index: read this, then only the rows you need
This file is long; do not read it whole. Find the topic, then search the file for the reviewer's words or a row's
first words with your agent's search tool or `grep -n -i "<words>" <skill>/diagnose.md` (in PowerShell
`Select-String "<words>" <skill>/diagnose.md`), and read those rows and any procedure they name.

| Topic | Rows that start with |
|---|---|
| Holes, blotches, bright or dark patches | "a hole of splats", "hot white blotch", "a bright patch", "a dark gap"; the procedure "Baked reflections" below the table |
| Focus and depth of field | "out of focus", "missing focus", "the surround is sharp", "depth of field isn't strong enough", "hide that poorly captured area" |
| Height, turns and stops | "short", "too fast side to side", "abruptly comes to a halt", "the walker floats or sinks", "plain walking fails the lurch check" |
| The route and what it shows | "not intentional", "moving laterally", "boring", "looks down too soon" |
| Branding, versions | "did you do any research for the branding", "did you offset the start?" |
| Sound and voice | "water drop", "sandpaper", "dead space", "an accent", "a word misheard", "I didn't notice the sound change" |
| Subtitles, color, delivery | "red fringe", "colors off", "warm highlights blown", "end cut off" |
| The capture and people in it | "text on a sign is garbled", "a person is visible", "a dark shape that might be a person" |
| Effects | "the sky glows", "Radix embers", "the night looks gray", "what an effect moves", "an effect looks like", "snow, sparks or motes", "the build stops with", "something shows before an effect starts" |
| Portals and rings | "a flash, a jump or a black frame", "the ring or its sparks differ", "burns out", "lamps, sky or white type glow", "not creative-looking enough" |
| Graphics inside the scan | "an arrow, route, paint, dimension or title" |
| Nothing matches | "When nothing matches", below the table |

Before anything else:
- Ask, or work out, which file the reviewer watched: the share copy, the 1080p or the 4K. A problem seen only in the
  4K points to the renderer, not the data.
- Convert their times to frames (30 fps: frame = seconds × 30). Look ±15 frames around them, because times given
  by eye are approximate.

Then run the row's first test; change nothing until it has run. Each fix becomes a new version (`[versions]`). Each row
reads: what the reviewer says | first test | usual cause | fix | tag. Look a tag up in `lessons.md`; read only that lesson.

| The reviewer says | First test | Usual cause | Fix | Tag |
|---|---|---|---|---|
| "a hole of splats", a see-through patch, only in 4K/6K/8K | `vidqa.py <hi-res> --ref <1080p master>`, then look at the dip frames | the splat's on-screen radius cap | scale it with the short side using `maxSplatRadius(width, height)` | `[pixel-radius]` |
| "hot white blotch", "is that a hole?", on a glossy finish, glass, polished stone or wood | the two debug renders below | a baked reflection | the procedure below | `[reflections]` |
| a bright patch that disappears with `maxSh: 0` | stills from several angles: does it slide across the surface as the camera moves? | a view-dependent highlight, often a real specular reflection | usually leave it (it is physically plausible). If it's too hot, scale down `f_rest_*` on its contributors only (untried) | `[reflections]` |
| a dark gap that turns magenta with `clear: 0xff00ff` | the magenta render | a real hole: that area wasn't reconstructed | change the path so the camera doesn't look there, or passes quickly (filling it with new splats is untried) | `[distance]` |
| "out of focus", "soft" | Was it the Preview comp? If not, check the view distance with `qa.py` | the 360p preview, or the camera inside the near limit | send 1080p final; move the stop back | `[review-1080]` `[distance]` |
| "short", "sub five foot", "child's height" | `node scripts/camheight.mts` | lens median below 1.6 m | `EYE_HEIGHT 1.70` / `PHONE_DROP 0.06` | `[height]` |
| "too fast side to side", "pans too quick" | `tools/turncheck.py <timeline> <approved timeline>` | turns tuned to ~50°/s | the film's `TURN_PEAK_DEG` in `src/blocking.ts` at 30°/s, never `src/motion.ts`; re-block holds and dwells; let the video run longer | `[turn-speed]` |
| "abruptly comes to a halt", "robotic" at a stop or lean | `turncheck.py` (lens acceleration) and the picture motion around the stop | the old clamped speed loop; dolly-fast leans | ease-out braking (`BRAKE_S`); leans 1.4–1.5 s | `[stops]` |
| "missing focus", "nothing is in focus", "the object isn't sharp" (with depth of field) | `tools/focuscheck.py --band <PHONE.focusBand>` (`src/track.ts`) | focus on subject points, switching mid-turn | center autofocus (`afdepth.py`) | `[focus]` |
| "the surround is sharp but the object isn't", "focus could be deeper on the picture" | stills at the times given | a physical lens's ±10% sharp zone | `PHONE.focusBand` 0.2 in `src/track.ts` (`FOCUS_BAND` in the oldest `src/Walkthrough.tsx` projects) | `[focus-band]` |
| "depth of field isn't strong enough" | stills at 3 pupil sizes, close-up and far | a fixed pupil (blur ∝ D/f) | pupil 40 mm per meter of focus, 35–130 mm | `[dof-strength]` |
| "hide that poorly captured area in bokeh" | stills with the boost at 2–3 strengths | the capture's limit | a per-look pupil boost (160 mm on a sign) | `[dof-strength]` |
| "not intentional", "robotic", "drone-like" | contact sheet of the stops | an unmotivated route | re-block around subjects | `[intent]` |
| "moving laterally", "small field of view", "turn around to show the entirety of the space" | contact sheet of the whole walk: how many seconds show the whole space, how many track along rows or walls | a route along the edge; a 64° lens; no turn round until the end | route through the middle; a full turn mid-route; a 90° lens | `[showcase-views]` `[lens]` |
| "did you do any research for the branding or logo?" | compare titles and end card with the place's or organization's own site (logo, colors, fonts) | a placeholder | rebuild on their brand system; ask for vector logos | `[brand-research]` |
| "boring" at a counter or table | stills at the stop | looking down at a plain surface | stay at eye level | `[eye-level]` |
| "looks down too soon", "hold on it longer", "turns away too early" | `turncheck.py` (each look's start and hold); find the `LOOKS` key in `src/blocking.ts` that starts that turn | a gaze key that starts too early or too late | move that key's `o` (seconds from its anchor `a`) and keep the film's length, so the diff against the last approved master stays local; check with `turncheck.py <timeline> <approved timeline>` that no other hold got shorter. If `src/blocking.ts` has no `RANDOM_DRAWS` line (an older film), compare the `steps=` that `node scripts/export-timeline.mts` prints before and after the edit: if it changed, the whole film shifts slightly and the diff cannot be local, so try another `o` that keeps the count, else tell the user and judge with `turncheck.py` and stills. Only if there is no room, lengthen the stop's `dwell`, and diff only the part before the change (`stages/5-fixes.md` step 2) | `[intent]` `[eye-level]` `[turn-speed]` |
| "did you offset the start?", "the start looks different" | `vidqa --ref` against the approved master, frames 0–60 | rarely an offset; usually holes or a changed setting | depends on the cause | `[pixel-radius]` |
| "water drop", "ringing", "metal" steps | `stepcheck.py` | too few undamped modes | dense, damped modes or noise contact | `[steps-pitchless]` |
| "sandpaper" | `audio.py --stems` | scuff or rustle too loud | scuff off, rustle −26 dB | `[sandpaper]` |
| "dead space" between lines | `mixcheck.py` | voice with no bed under it | duck the bed under the voice | `[dead-air]` |
| an accent on one line | `accent.py` on that line vs the approved lines | the context text | retake that line without context | `[accent]` |
| a word misheard or mispronounced | Whisper / `vocheck` | pronunciation | respell or rephrase | `[whisper]` |
| red fringe on the subtitles | `subred.py`; check on YouTube | 4:2:0 chroma bleed | paler yellow, if it shows on YouTube | `[subs-fringe]` |
| colors off, reds or greens shifted | `vidqa` tags; was the master rendered in BT.709? | BT.601 render | `setColorSpace("bt709")` | `[colorspace]` |
| warm highlights blown, exposure pumping | `clipcheck.py` | auto-exposure on an HDR-merged capture | fixed exposure | `[exposure]` |
| end cut off, last tap missing, last frame missing | `vidqa` (silence runs, frame count) | sidechain tail, or short audio | `apad` and trim | `[sidechain-tail]` `[audio-length]` |
| text on a sign is garbled | stills at 1–2 m | the capture's limit | don't dwell on it | `[garbled-text]` |
| a flash, a jump or a black frame as a portal opens or at the step through it | `popcheck.py <master>`, then stills of the frames it names | the wrong place for that frame, or an unsettled sort in an older Spark project | run `node scripts/portalcheck.mts` and compare the frame rendered alone with the same frame in a range | `[portal-through]` `[pure-time]` |
| "the sky glows", "the windows bloom" in a film with effects | a still with every effect idle, with and without `debug.noGlow` | the glow's key is below the capture's own whites | raise `FX_LOOK.glowKey` until the two match | `[glow-key]` |
| Radix embers stay pale even when you turn up their gain | check `extSplats` in `src/scene.json` | the default 8-bit splats clip highlights at white before glow | keep the setting for a film approved with packed splats, or set `"extSplats": true` for an above-white glow and compare the same still | `[glow-key]` |
| "the night looks gray", "washed out"; "the snow isn't cold" | was the exposure metered with the effects in? | the metering render drew the effects | meter with `debug.noFx`, then re-render | `[fx-meter]` |
| what an effect moves "steps", "crawls" or "shimmers" in an older Spark project | that project's own `node scripts/fxcheck.mts` warns beyond 32 m from the origin | 16-bit splat positions far from the world's origin | `"extSplats": true` in `src/scene.json` | `[fx-precision]` |
| an effect looks like "static", "confetti", "noise" | stills at three moments | each splat scattered by its own random numbers | move the place as one thing | `[fx-coherent]` |
| snow, sparks or motes "come in from one side", "like a curtain" | a still half-way through the effect's start | one hash used for a splat's place and for its timing | give each its own hash | `[fx-hash]` |
| the build stops with "EFFECTS[n] ... is not a moment of this walk" | the cue's `at` / `back` / `dawn` / `melt` | it is keyed to a stop the walk does not have | fix the stop's number | `[fx-cue-check]` |
| something shows before an effect starts, or lingers after | a still there with and without `debug.noFx` | an effect not idle outside its seconds | fix the block's window | `[fx-idle]` |
| the ring or its sparks differ between two renders, or jump | the same frame rendered alone and inside a run | something that depends on the previous frame | make it a function of the frame's time and the portal's clock | `[pure-time]` |
| "burns out": the frame goes white near the ring | stills of the nearest pass; how far is the route from the rim? | bright points close to the lens and far out of focus, stacked edge-on | pass at 1.5 m or more from the rim | `[glow-near]` |
| lamps, sky or white type glow that should not | a frame with no ring lit, with and without `debug.noGlow` | the capture's own whites are above the glow's key | raise `glowKey`, and `emberGain` with it | `[glow-key]` |
| "not creative-looking enough", "looks like an overlay", "generic" | stills of what is seen through the ring and of what the film ends on | a bare disc; a view of nothing in particular | build the effect from splats; look at things a stranger recognizes; walk round the back | `story.md` 11–12 |
| "I didn't notice the sound change" when the walker steps through | `bedcheck.py` (the largest change in any octave at each crossing), then `audio.py`'s table for which layer is on top | an effect louder than both places' beds, or two beds that differ only in level | effect under the beds; the beds differ in spectrum | `[place-sound]` |
| a person is visible who should not be | locate them in 3D (two clean views), project them into every frame, and crop at full size where they come closest | a look or a turn that sweeps past where they stand | turn round by the other side; move the stop | `[frozen-people]` |
| a dark shape that might be a person | views of the spot from two other angles and from above; then hide splats in distance slabs along the sight line to see what it is made of | often not a person: metalwork, a post or a shadow seen end-on | identify it before reporting it; if it is a person, the row above | `[frozen-people]` |
| the walker floats or sinks on a street or a ramp | `node scripts/camheight.mts` (lens height above the floor underfoot, over time) | sloping ground treated as level | `floorplane.py` for that place | `[place-survey]` |
| plain walking fails the lurch check at about 1 m/s or more | `turncheck.py` (it prints the reading with and without the step average) | a speed change plus the step's own surge, not a lurch; or a stop approached too fast | between stops the measure is step-averaged; slow the last leg before a stop | `[lurch-step]` |
| an arrow, route, paint, dimension or title inside the scan: its place, aim, size, words or light | not a fault to diagnose: `guide-graphics.md` step 4; `node scripts/gfx-add.mts --fields <kind>` names the fields | a field of that piece (`note<N>-<kind>`, or `at<N>-<kind>` when placed with `--at`) | `node scripts/gfx-add.mts --set <piece>.<field>=<value>`, or `node scripts/gfx-add.mts --stills-only` after a direct edit; keep the piece where the user pinned it unless the note moves it; Stage 5's new version, diff and share copy still apply | `guide-graphics.md` step 4 |

When nothing matches, debug it systematically (superpowers:systematic-debugging, if you have it):
1. Reproduce at the exact frame, in a 1080p final still.
2. Isolate with debug props: `maxSh`, `clear` and `ply`.
3. Then fix.
Afterward, at the retro (`stages/6-retro.md`), write the case as a lesson in `lessons/my-lessons.md`. Only where
`projects.local.md` has the line `maintainer: yes`: add it to this table, to the topic's file in `lessons/` and to
its line in `lessons.md`.

## Baked reflections: the procedure (scan 2, v8)

The debug props are on `Walkthrough`: `debug: { maxSh?, clear?, ply? }`. Pass them in a props file (see the
project's `ENGINE.md`). The tools `blotch.py`, `patchsplats.py` and `reflections.py` come with every project (`core/tools`):
- `blotch.py <frame> x0,y0,x1,y1 [master]` and `patchsplats.py <frame> x0,y0,x1,y1 [master]` take a box in
  960×540 coordinates. Always pass your current master explicitly.
- The "patch list" is simply every `tools/out/patches/patch_<frame>_<x0>.npz` file. `reflections.py` rebuilds
  the clean PLY from the original and all of them. Keep the patches of earlier fixes (deleting them undoes those
  fixes), and remove only test or mistaken ones.
- `blotch.whitish()` (pixels) and `reflections.whitish()` (splat colors) define "reflection-colored". Both
  were tuned on white highlights over a dark glossy surface. A firelight reflection on wood may be orange, so adjust both
  to the blotch you see.

1. **Find the frames and boxes.**
   - Render 1080p final stills at the reported times (frame = seconds × fps).
   - Overlay a grid and read off a pixel box in 960×540 coordinates. Keep the box tight to the blotch: a wide
     box picks up nearby highlights.
2. **Run two debug renders of those frames:**
   - `debug: { maxSh: 0 }` (base color only). If the blotch is still there, it is not view-dependent.
   - `debug: { clear: 0xff00ff }`. If the blotch stays white, it is opaque splats, not a hole.
3. **Depth profile:** `python -I tools/blotch.py <frame> x0,y0,x1,y1`. A baked reflection shows as whitish
   splats on, and 0.2–1.8 m behind, a thin, partly transparent surface (40–60% coverage).
4. **Collect the contributors.** Run `python -I tools/patchsplats.py <frame> x0,y0,x1,y1 <master>` for about 6
   views across each shot.
   - Choosing the views: step through the shot's frames (`tools/out/timeline.json` has the camera per frame) and
     take about 6 spread from the first frame the blotch is visible to the last, including the most oblique.
     Read the box off a still for each one.
   - It computes front-to-back blend weights in 3×3-pixel cells. It keeps the white splats that actually
     contribute (weight > 0.01), plus the surface color from the non-white splats at the same pixels.
   - It saves `tools/out/patches/*.npz`.
   - Don't select by distance from the surface plane: the white splats sit behind it.
   - Don't test visibility with point-projected splats: thin surfaces never register as opaque.
5. **Recolor:** `python -I tools/reflections.py --write`.
   - It takes the union of all the patches.
   - Their DC color becomes the median of the per-view surface colors, with
     `f_dc = (c − 0.5) / 0.28209479`, and every `f_rest_*` is zeroed.
   - It writes `<ply>_clean.ply` next to the original. Delete the `public/scene.ply` link and hard-link the clean
     file in its place. Never write into `public/scene.ply` itself: it is the original `[ply-copy]`.
   - Don't delete the splats (black shows through). Don't use neighbor colors (they are reflections too).
   - Optional check before writing (untried): copy the PLY into `public/tinted.ply` with the selected splats'
     DC set to pure red, and render the stills with `debug: { ply: "tinted.ply" }`.
6. **Verify.**
   - Re-render the stills and look at them.
   - Render a full new master, then diff it against the previous master with the patched shots declared:
         python -I <skill>/tools/vidqa.py out/<name>_master_v<N+1>.mp4 --ref out/<name>_master_v<N>.mp4 --expect 39-58,59-67 --psnr-min 40 --no-audio-ok
     It passes when every frame outside `--expect` stays at 40 dB or better, and it warns if a declared range
     didn't change. Scan 2, v8 against v7 with `--expect 39-58,59-67`: outside those shots, 673 frames were
     identical and the rest stayed at 41.3 dB or better (PASS).
   - Send the 1080p share copy for approval. Then the 4K, with `vidqa --ref` against the new 1080p master.

**Glass with things behind it (untested; scan 2's surface was opaque).** Behind a glass front, the splats
"behind the surface" include real objects with white edges of their own. Keep only the whitish splats beyond the
back of whatever stands behind the glass, or the ones that are not on an object. Confirm with the red-tint render before writing.
