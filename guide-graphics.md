# Graphics inside the scan (experimental; all three engines)

Part of the splat-walkthrough process. `SKILL.md` has the stages, "Working habits" and the rules this file
refers to; read this file only when the film needs it.

A sign, a label, a measurement, a title, a route or an LED ticker can stand IN the place instead of lying on top of the video: it
holds its spot as the walker moves, real things in the scan pass in front of it, and the phone's lens, exposure and
motion blur treat it like everything else. Remotion and HyperFrames draw these items with Radix.
In the earlier tests on two scans with Spark, the same items matched across both adapters to within
3 levels in a few hundred pixels. The `playcanvas` engine draws all six kinds from the same item file:
on one street scan, a route, two labels, a dimension, a sign, a title
and an LED ticker stood in the same place at the same size, with the same text, hiding, animation, power-on flicker
and dead LEDs as in Remotion (`[pc-gfx]`). Not for films of several places. A film with no
items renders exactly as it always did, in every engine (`[gfx-idle]`).

| Kind | What it is | It needs |
|---|---|---|
| `sign` | a plate hung on two rods from a structure overhead; it swings down and its letters rise | the top edge's center, a size, the text, the height it hangs from |
| `label` | a plate pinned to a real object by a rod, or standing on its own post | the plate's center and size, one or two lines, and the anchor point on the object (or the ground height for a post) |
| `dimension` | a banded pole from the ground to a measured height, and a plate that counts up to the value | a point, the ground and the top measured there, a caption |
| `title` | large letters standing on the ground, rising out of it one by one | a point, the ground height, the lines, the capital height |
| `route` | a ribbon laid on the ground along a line, drawing itself out and ending in an arrow | the line's two ends and the ground measured under it |
| `ticker` | an LED band along a structure, its message scrolling in dot-matrix letters; it powers on module by module | its two ends, its height, the message (with optional colored bullets) |

- **When:** after the walk is approved (Stage 2). The items ride on the approved motion; they never change it.
- **Ask first** what each one should say. Every name and every number on screen comes from the user or from a
  measurement in the scan; never name a thing from how it looks (`[gfx-facts]`).
- **The steps for each item:**
  1. Find the anchor in stills of the approved walk, and its place in the room frame: the README's Scene notes
     first, then `tools/locate.py`, the survey views and `tools/pick.py` for what they do not give.
  2. Measure it: `python -I tools/vclear.py <u> <v>` prints the ground and the underside of what is overhead at a
     point (measure two or three points on the same structure; they should agree to a few centimeters);
     `python -I tools/routeground.py U0,V0 U1,V1 --write` measures the ground under a route's line.
  3. Add the item to `src/gfxItems.ts` (`items`). `src/gfxPlan.ts` says what every field is; `EXAMPLE` in
     `gfxItems.ts` shows two items to copy from. Places are `u, v` in the room frame and `y` in meters above the
     floor; `t0` is the second of the film at which the item starts to draw itself; `faceToward` is where the walker
     stands while it reads.
  4. `node scripts/export-gfx.mts`: when each item draws, when it is wholly in frame, and how tall its capitals are
     on a 1080p frame (18 px is the least that reads). Then `python -I tools/gfxcover.py`: when something in the
     scan is in front of it. A column passing in front is the point of the exercise; text covered while it is meant
     to be read is not.
  5. Look at stills (1080p final: `debug.shots` in Remotion, `--frames <f>-<f> --png` in HyperFrames and
     PlayCanvas) while it draws, when it has finished, and where `gfxcover.py` says something is in front. Compare
     one with `noGfx` (`"noGfx": true` in the props, or `--debug-opts noGfx=true`) to judge the light: set `light` in
     `gfxItems.ts` so a plate is no brighter than real surfaces beside it (`[gfx-look]`).
  6. Before the full render, the two-still test (Working habits). Then send a preview (the usual 1080p render,
     checked with `tools/shotqa.py`) and take notes: "lower", "larger text", "bring it in later". Update `STATE.md`.
     Change the numbers, run step 4 again, look again.
- **A ticker** is the one to reach for when the user wants something that looks like it belongs to the place: a
  real display, not a caption. Only where it hangs is measured (two ends just clear of what it runs behind or under,
  and a height under the structure: `tools/vclear.py`); the message, the bullets' colors and the LED color are the
  user's. It is a long band, so `export-gfx.mts` counts it as in frame when a third of its length is, and judges
  its letters where they are nearest (`[gfx-led]`).
- **The look.** `textured: true` (the default) paints each plate with grain, uneven shading, a folded edge and
  screws, and softens its text a little, so it reads as an object in the place. Colors come from `src/brand.json`.
  The fonts are Google Fonts families named in `gfxItems.ts` (use the brand's); the graphics load them themselves,
  the same way in every engine, and the render stops rather than draw a fallback (`[gfx-font]`).
- **Every render:** the pop check as usual (`tools/shotqa.py` runs it); one frame rendered alone must be the frame
  of the full run (`[pure-time]`).
- **Depth of field.** In the default mode of every engine the depth of field blurs the scan, not the items
  (`[gfx-look]`). PlayCanvas's `--dof post` blurs them with the scan by their depth, and their colors stay the same.
- **What it does not do yet:** films of several places; sound for the items; autofocus on an item (focus reads the
  capture as it is). The metering pass sees the items: after adding a large bright one, run the exposure step again.
  Untested in `playcanvas`: see-through or glowing parts.

## Place sheet

`src/place.json` holds what the place looks like, so graphics and pieces placed in the scan can match its colors, light
and character. It has two parts: `measured` (from the scan itself) and the descriptive fields (`name`, `location`,
`era`, `setting`, `materials`, `mood`, from a side agent looking at scouting stills).

- **Measured part:** run `python -I tools/placesheet.py [--place <name|index>]` from the project folder. It reads the
  opaque splats and writes `measured` into `src/place.json` (`palette` of six `#rrggbb` colors most common first,
  `brightness` 0..1, gray-world `kelvin` rounded to 100, and `keyLight` as a unit `[x, y, z]` vector rounded to 0.01 or
  `null` when up-facing and side-facing splats do not differ clearly in brightness), keeping every other field. If
  `src/place.json` is missing, it creates `{ "name": "", "measured": { ... } }`.
- **Survey stills:** `src/generated/survey.json` holds the survey camera views written by `tools/mkviews.py` (for
  example `python -I tools/mkviews.py uvpano <U,V>` for 8 views), not image files. Produce the stills before launching
  the side agent:
  - Remotion: `npx remotion render Survey tools/out/sv --sequence` writes one image per view of
    `src/generated/survey.json` into `tools/out/sv/` (in view order). Skip this if `tools/out/sv/` already holds the
    rendered stills for the current `src/generated/survey.json`.
  - HyperFrames / PlayCanvas (no `Survey` composition yet): render six to eight stills spread across the space into
    `tools/out/sv/` with `python -I tools/hf_render.py --out tools/out/sv/f<frame> --frames <frame>-<frame> --png` or
    `python -I tools/pc_render.py --out tools/out/sv/f<frame> --frames <frame>-<frame> --png`.
  Pick six to eight image files from `tools/out/sv/` that cover the views in `src/generated/survey.json` and pass their
  paths, the place's name (if known), and `README.md` ("Scene notes") to a side agent.
- **Descriptive part (side agent's brief, copy verbatim):**

  > Look at the six to eight rendered survey stills in `tools/out/sv/` (corresponding to the views listed in `src/generated/survey.json`), plus the place's name (if given) and the user's notes in `README.md` under "Scene notes".
  > Return ONLY a JSON object with these fields:
  > - `name` (string: the place's name if given in the prompt or "Scene notes", otherwise `""`)
  > - `location` (string: city, region or general location only if stated in the notes; omit if unknown)
  > - `era` (string: architectural or stylistic era visible in the place, e.g. `"1930s"`, `"contemporary"`)
  > - `setting` (string: kind of place, e.g. `"indoor gallery"`, `"covered street arcade"`, `"courtyard"`)
  > - `materials` (array of up to six short strings naming the dominant visible materials)
  > - `mood` (one-line string describing the light and atmosphere)
  >
  > Rules:
  > - Never name a business, person, or brand from how it looks (`[gfx-facts]`): use only names explicitly given by the user or in "Scene notes".
  > - Do not include `measured` (the Python tool writes that field).
  > - Keep the survey stills in your own context; return ONLY the JSON object, with no prose around it.

- **Merge:** write the returned JSON fields into `src/place.json`, keeping `measured` intact (either run
  `tools/placesheet.py` after merging, or merge into the file `tools/placesheet.py` already wrote).
