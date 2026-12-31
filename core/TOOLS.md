# Tools in this project

This project was made from the splat-walkthrough skill's starter (`tools/new_scan.py`): the shared core listed
here, plus one engine adapter. `ENGINE.md` lists the adapter's files and its render commands. Run everything from the
project folder. Python tools run with `python -I`; the voice tools run with the TTS venv's Python
(`.venv-tts/Scripts/python -I` on Windows, `.venv-tts/bin/python -I` on macOS and Linux). Every tool prints its own
usage at the top of the file. The commands are the same in PowerShell and in a macOS or Linux shell. When copying an
existing project with `tools/new_scan.py --from <project>`, `src/scene.json` and `src/generated/` (`afdepth.json`,
`floor.json`, `floors.json`, `exposure.json`, `survey.json`) are kept if `--ply` is the same scan as the source's
`public/scene.ply`, and reset to neutral placeholders with a warning when the scan differs.
The optional inventory (`src/objects.json` and `src/objects/`) comes along only for the same scan.
`python -I tools/objects.py propose` suggests objects and misses most objects: it found 14 of 52 listed by hand
on the two real scans that were also used to tune it. Mark the rest yourself with Survey outlines, as well as
objects that touch or have several colors. Many suggestions are not objects, so look at each one before naming it.
Use `--offset N` to page through `propose`, `list` or `check`. A positive proposal offset reads
the saved results. Omit it to refresh. A room search takes `--box u0,u1,v0,v1` or adds `,h0,h1`
in meters. The limits restrict the search. The scan supplies all object measurements.

The tool records scan-derived settings and oversized groups in `tools/out/objects/proposals.json`.
A proposal has no score, only warnings about its shape after a `?`: possibly merged, scan edge, or a cut.
They do not say how likely it is to be an object. On the two scans, groups with and without warnings matched
real objects equally rarely. Once named, an object's confidence covers position, face coverage and those warnings.
A single sighting limits it to 0.60, a warning to 0.50. A question mark means review.
Cut estimates give the gap in meters between the remaining edge and a removed surface.

Use `add --batch` with a JSON list. For example, `[{"name":"signal","n":3}]` names a proposal.
Use `{"id":"signal","grow":{"n":[4,5]}}` to add groups to it without changing its id.
A Survey pick takes `view` and a pixel `box` or `outline`, with an optional second pick in `also`.
For example, `{"name":"signal","view":2,"box":[220,100,265,170]}`. Use the same pick fields
inside `grow` or `cut`. Check the cell and size changes. Saved shapes describe sampled surfaces.
After a rescan or a calibration change run `check`. An entry is carried if 80% of its cells are still filled and
its average color, or 80% of its main color, is unchanged. The others are marked `look`, also when their shape
file, scan or place is missing. Measuring again with `grow` or `cut`, or the user's confirmation, clears the mark.
`{"drop":"signal"}` works even before `check`. If another command changed the inventory meanwhile, nothing is
saved: run the command again.
Agent confirmations count for drafts. User confirmations require the user's own words.

`export` writes a spreadsheet (CSV), JSON and a USD scene with one named box per object, in meters. It takes only the
objects the user confirmed. `--all` makes a draft with every object and its status, for you and the user: do not send a
draft to a client. People are left out unless the entry's `mayAppear` is `true`. Each export gets a new version number
and no file is ever overwritten. Read the names, notes, flags and the scale source (`scaleFrom`) in the files before
sending them. The user's yes covers an object's name, position, size, turn and shape, not its note, kind or flags.
The files hold boxes, not exact shapes. Sizes are as good as the scan's scale, and this is not a survey. Positions,
also `room_height_m`, are the middle of the box. Three frames appear in them:
- Scan: the coordinates of the PLY the project reads. `worldFromScan` takes them to the world.
- World: meters, `y` up, the floor at 0. Each place of a film has its own, so each place gets its own USD file.
- Room: `u` and `v` on the floor and the height above it. `worldFromRoom` takes (u, height, v, 1) to the world. In the
  USD, the place's transform does this and each box is placed in the room, with X = u, Y = up and Z = v.

The JSON matrices are lists of rows for column vectors. USD writes the same matrices transposed. Blender shows the boxes
gray until you choose Viewport Shading, Color, Attribute.

## Files you rewrite for each scan

| File | Stage | What it holds |
|---|---|---|
| `src/objects.json`, `src/objects/` | 1 | optional inventory and measured shapes written by `tools/objects.py` |
| `src/scene.json` | 1 | capture → world (scale, flipX, rot, floor) and the room frame (C, A, N, with a note saying what they are); for a film of several places also the other places, the portals, a sky file and the far plane |
| `src/blocking.ts` | 2 | the walk: subjects, route, gaze keys, leans, the move mode (`MOVE`, `GLIDE`), the shape and lens (`SHAPE`, `LENS_HFOV`, `LENS_MODE`), the background (`BACKGROUND`), the turn cap (`TURN_PEAK_DEG`); each portal's clock (`PORTAL_KEYS`) and the rings' look (`PORTAL_LOOK`) |
| `src/brand.json` | 2–3 | titles, lower third, end card, colors and logos, from the real identity of the place or organization |
| `tools/vo.py` (`LINES`) | 3 | the approved script, one line per moment, with its window in seconds |
| `tools/cues.json` | 3 | the subtitle cues for each script line (`\n` = line break, `*...*` = italics) |
| `tools/audio.py` (`SURF`, `HALL`, room tone) | 3 | walking surfaces, acoustics and room tone of this space |
| `tools/audio_places.py` (`PLACES`, `SURF`, `LEVELS`) | 3 | a film of several places only: what each place sounds like, its floor and its room, and the rings' levels (it replaces `audio.py`'s settings; `audio.py` is still the command) |
| `tools/budget.py` (limits) | 2 | the brief's length limit, turnarounds and stairs |
| `tools/depthgrid.py` (`MAXD`, `YMAX`) | 2 | how far and how high the depth grid reaches (the size of the space) |

Everything else is shared code: change it only to fix something every project needs, and then fix it in the skill
too (`core/` for the files below, `adapters/<engine>/` for the ones in `ENGINE.md`).

## Shared code (the same for every engine)

```
src/motion.ts          walker model: route, gait, stairs, gaze, hand, stabilizer (EIS), focus and pupil tracks
src/shape.ts           output sizes, field of view and optical scaling for each shape
src/track.ts           one frame's inputs (frameInputs), the phone's constants (PHONE) and the camera-track format
src/phone.ts           the renderer: Radix splats on WebGPU (WebGL2 fallback), phone sensor + ISP passes, depth of field with a sharp zone
src/camera-sim.ts      the sensor (rolling shutter, motion blur, distortion) and ISP (exposure, sharpening, noise) shaders (and camera-sim.tsl.ts for Radix)
src/glow.tsl.ts        the sky backdrop and keyed half-float bloom pass for Radix
src/plyStream.ts       streaming reader for very large PLY captures;  src/capturePick.ts  grid-indexed ray picking
src/scanStage.ts       uploads a saved scan's view-dependent color in slices after its first picture (review window)
src/room.ts            the room frame and the blocking types;  src/floor.ts  the floor under any point
src/places.ts          a film of several places: each place unfolded into the first one's world through its portal
src/portalState.ts     the portals' state at any time, from the walk alone: ring radius, which place the lens is in
src/portalMath.ts      portal per-splat equations (explicit-input GLSL, float32 CPU center evaluator for a CPU sorter, constants; no three.js or DOM), shared by Radix and PlayCanvas
src/portalFx.ts        what an open portal looks like: the spark ring, the peel, its light, the glow (with portal.tsl.ts)
src/fxMath.ts          effect per-splat equations (explicit-input GLSL, float32 CPU center evaluators for a CPU sorter, constants; no three.js or DOM), shared by Radix and PlayCanvas
src/fxlib.ts           effects: a place dissolved, scanned, at night, under snow, graded, unrolled, rippling; Radix modifiers and generators (with fx.tsl.ts) over src/fxMath.ts
src/fxState.ts         the film's effects (src/blocking.ts EFFECTS) resolved to world points and seconds
src/gfxItems.ts        experimental: this project's graphics inside the scan (signs, labels, a dimension, a title,
                       routes, tickers, paint and arrows). Empty = none. Fitted graphics need Radix on WebGPU
src/gfxPlan.ts         what an item is and every moment of its animation (no three.js, no DOM)
src/gfx.ts, gfxLook.ts, gfxTicker.ts   the items as opaque three.js objects in the Radix scene, their painted
                       look, the ticker's LEDs; they load their own fonts. PlayCanvas draws the original six designs
                       with src/pc/gfxPc.ts and src/pc/gfxTickerPc.ts (its ENGINE.md)
src/generated/         tool outputs: floor.json (floormap.py), afdepth.json (afdepth.py), exposure.json, survey.json,
                       floors.json (the floor maps of the places after the first)
scripts/export-track.mts   -> tools/out/track.json: the engine-neutral camera track (per frame: pose, raw orientations,
                           focus, pupil, exposure). Engines that don't bundle src/motion.ts render from it;
                           --from <project> exports another project's walk without touching it
```

The phone's look (sharpening, grain, distortion, the sharp zone) is `PHONE` in `src/track.ts`; the lens is
`LENS_HFOV` in `src/blocking.ts`. Every engine reads them from there. The diagonal lens mode preserves the reference lens across shapes.
After changing the shape or lens, export the timeline, rerun autofocus and export the timeline again before
rendering. Subtitle layout reads that timeline. Break each cue at phrase boundaries within 28 characters per
line for 9:16, 32 for square and 4:5, or 42 for widescreen. Check label clearance on the mixed picture with
`brandcheck.py`. Give `vidqa.py --ref` the same cut and shape at its approved size.

`src/blocking.ts` must export `TURN_PEAK_DEG`, `PORTAL_KEYS` and `PORTAL_LOOK` even for a film of one place (30, `[]`
and the placeholder look, or `null`), and `EFFECTS` and `FX_LOOK` even for a film with no effects (`[]` and
`{ glow: 0.5, glowKey: 1.05 }`): the bundler refuses a missing export. `BACKGROUND` (`null`, `{ color: [r, g, b] }`, or
`{ sky: { top, low } }`) sets what is drawn behind empty areas for the whole film (`null` = black); `scripts/fxcheck.mts`
checks its channels (0 to 1) and rejects setting it alongside a `night` effect's `sky`. Remotion and HyperFrames draw
both kinds; PlayCanvas draws flat `BACKGROUND.color` only. Meter exposure again after changing `BACKGROUND`.

## After every render: one command

```
tools/shotqa.py <video> [--stills s,s] [--from s] [--to s] [-- <vidqa options>]
```

Runs, in one call, the checks a rendered file gets, and prints one verdict:
- the skill's `vidqa.py`, with the options you give after `--` and nothing added (`-- --no-audio-ok`,
  `-- --max-mib 30 --no-audio-ok`, `-- --ref <approved master> --frames <N>`);
- `tools/popcheck.py` (over `--from`/`--to` if given; a hard cut reads as a pop, so check either side of one);
- `tools/vsheet.py`: a contact sheet, one tile per second, 1600 px wide;
- with `--stills`, a full-size PNG of the frame at each time.

The tools run as they are, with their own thresholds; all they print is shown, every check runs even after one has
failed, and the exit code is 1 if any failed. Images go to `tools/out/shotqa/`. It ends with the list of images you
still have to open: no check judges what is in the picture. It does not cover people frozen in the capture
(`[frozen-people]`: the projection check has no tool yet), sound (`stepcheck.py`, `bedcheck.py`, `mixcheck.py`), or
the checks of the walk made before a render (`qa.py`, `turncheck.py`, `focuscheck.py`).

## Graphics inside the scan (experimental)

All three engines draw the original six designs. Paint, arrow, alternate route designs and fitting need Radix
on WebGPU in Remotion or HyperFrames.

```
src/gfxItems.ts                       the items: places in the room frame (meters), sizes, text, the second each starts
node scripts/gfx-add.mts              add, check and render stills for Library pieces from notes (--fields, --set, --dry-run, --stills-only, --no-stills, --python)
                                      --stills-only runs export-gfx and gfxcover before the stills, prints the full check report, exits 1 on FAIL, and leaves src/gfxItems.ts and saved sizes unchanged
tools/gfxstills.py --tiles-file <f> --out tools/out/gfx/sheet.jpg
                                      render selected frames with graphics on and off (one launch per state). PlayCanvas
                                      batches sparse frames in request order with original film inputs. gfx-add writes
                                      the tiles to tools/out/gfx/tiles.json (--tiles <json> takes them inline).
                                      Use --expect-only for the time estimate without rendering.
                                      --placement tools/out/gfx/placement.json also draws placement.jpg from the same
                                      stills: outline, crop and side cut for each piece (gfx-add passes it).
tools/vclear.py <u> <v> ...           the ground and the underside of what is overhead at points of the room frame
tools/wallat.py U,V,Y --toward U,V    the wall at a clicked point: which way it faces, how wide and how high it is flat
tools/spanclear.py U,V,Y U,V,Y --sag <m>
                                      whether a string of lights holds at both ends, what it meets and the ground under it
tools/routeground.py U0,V0 U1,V1      the ground under a line, for a route item (--write stores it)
tools/placesheet.py                   measure the palette and light in src/place.json before choosing a design
tools/roadsurface.py U0,V0 U1,V1 --name <item>   measure ground height, light and holes for paint or a fitted route
node scripts/export-gfx.mts           when each item draws, when it is in frame, how tall its text is
tools/gfxcover.py                     when something in the scan is in front of an item (coarse: look at stills)
tools/screenframes.py <clip> --name <n> --fps 30   a clip's (or a picture's) frames for a screen: public/screens/<n>/ (git-ignored); --probe: its size only
debug noGfx                           the film without its graphics, to compare a still (ENGINE.md)
debug screenTest                      a plain quad playing public/screens/<name>/ from tOn, to check playback (ENGINE.md)
```

## The capture's own cameras (experimental)

Only for a scan whose photos and COLMAP model (`cameras`, `images`, `points3D`) you still have. Without them nothing
here is needed, and nothing warns.

```
tools/capture.py add <pose folder> --photos <folder>   do the capture's cameras lie on this scan? -> capture/capture.json
tools/capture.py check                                 the same checks again, after the scan or the poses changed
tools/capture.py pairs [--views 8] [--ids a,b]         -> tools/out/capture/pairs.json: for each chosen photo, the render
                                                       camera with the same view. This step makes no renders
tools/captureviews.py tracks [--time <seconds>]         write camera tracks and print local render commands
tools/captureviews.py sheet <batch>                     compare the numbered PNGs with the capture photos
```

`aligned` means that the poses, the lens, the sparse points and the scan agree, within the limits printed beside each
number. It does not establish that each photo is the one used in the solve. The camera checks read only the photo
size and rotation tag. The separate sheet command compares picture content. `ambiguous` means that the capture fits more than one way, as
along a corridor, a row of equal columns, or a room that looks the same after a half turn; compare a picture by eye, then
`pairs --unchecked` writes the views anyway. A small offset is reported and applied only with `--accept-refit`.
A photo's rotation tag is listed with its pair and never applied. After the scan, the poses or the alignment change, the
next run of the tool sets the old `pairs.json` to `unchecked`. A photo may be shown outside
the project only after the user has approved that photo.

For aligned pairs, run `python -I tools/captureviews.py tracks` in a single-place film. The optional `--time`
adds a film view at the nearest frame beside the plain scan. Run the printed HyperFrames or PlayCanvas commands
one at a time at 1600 by 1200. Then run the printed `sheet` command. For binary masks, add `--masks <folder>
--keep white` or `--keep black` to that last command, choosing the color to retain. Use the photo names with
a .png extension. Keep the pictures and reports in the private batch under `tools/out/capture/`.

Check the labeled sheets and checkerboards by eye. The edge score is provisional. Use at least eight views.
Exit 1 means the picture check failed or was incomplete. Exit 2 means an input was refused. The tool checks
the source files and tracks, but cannot establish how the supplied PNGs were rendered. A sheet never approves
a photo or promotes the capture to checked.

## Effects (SKILL.md "Effects: a place turned into something else")

```
src/blocking.ts EFFECTS, FX_LOOK      the film's effects and their glow; src/room.ts FxCue says what every number is
node scripts/fxcheck.mts              checks EFFECTS and BACKGROUND (channels 0 to 1, no overlap with a night sky); preflight runs it
debug.shots                           stills of each effect before a full render (ENGINE.md)
debug.noFx / debug.noGlow             the film without its effects / without its bloom: an idle frame must match both
tools/plystats.py public/scene.ply    how far the capture's colors go over white: the glow's key must clear it
tools/popcheck.py <video>             no flash and no dark frame
```

### Built snow on a one-place Radix walk

```
node scripts/export-timeline.mts
python -I tools/snowbuild.py --tires=-14,5:10,5
```

Omit `--tires` for just footprints. Each pair of points in room meters gives a vehicle centerline.
Repeat for another lane. `--prints none` leaves out footprints. The defaults are `--depth 0.10 --range 25`
in meters. Under 10 cm the crosswalk can show through. Rebuild after changing the walk.

Open `tools/out/snow/map.png`. Confirm or override every roof and enclosed opening before installing.
Match IDs to the printed decisions. Outdoor roofs and open ground connected to the range edge or
the largest outdoor area get snow. Indoor and unsure regions stay dry. Enclosed openings are unsure.
Use `--full` for a courtyard. Leave gaps in the scanned ceiling bare.

Read U,V in meters on the map, a review pin or with `pick.py`. A box may include other ground.
Rebuild with `--full=-5,0:2,6` or `--dry=2,0:7,6` and check again. Repeat as needed.
Dry wins overlaps and can uncover paint. Edges taper over 70 cm. Boxes override `--under` (0 dry shelter,
1 full everywhere, fractions thinner under cover).

Repeat the approved command with `--install`, then run `node scripts/fxcheck.mts`. Installation links
`public/snow.ply` and lists it in `src/scene.json` under `added`. Repeat to refresh. To remove, drop its
filename and cue. The scan and sky stay untouched. Survey views, fixed lighting probes and scan exports
omit added files. Check survey coverage again after installation.

Snow stays up unless `EFFECTS` includes `{ kind: "builtSnow", at: 1, grow: 3, melt: 8 }`.
Times are seconds. Omit `melt` to keep snow. `meltS` defaults to `grow`. Use one cue per place.
Meter again after changes. The noFx meter follows growth and melt. Add `snow` for flakes and haze.
Use Remotion or HyperFrames.

## Check a look or export its track

Put a look in `src/looks/<id>.json` and optional film settings in `src/looks/looks.json`.
You can also pass a path ending in `.json` to try a file in place. Both commands fit the look to the walk
and check it before writing anything.

```
node scripts/export-look.mts blue-night --out tools/out/looks/blue-night.json
node scripts/export-track.mts --look blue-night --held
node scripts/export-track.mts --look blue-night --at 2 --until 7
node scripts/export-track.mts --look blue-night --at beat --moment beat=4
node scripts/export-track.mts --look none
```

The track goes to `tools/out/track.<id>.json` unless you pass `--out`. Use `none` to remove marked effects
for this export. Omit `--look` to export the film as written. Use `--from` only without a look.
Both commands accept `--held` or `--at <seconds|name>` with an optional `--until <seconds>`.
Use `--moment name=seconds` for each named time in `--at` or the fit. Missing names and unused assignments
stop the export. Without a timing override the fit decides. If the fit omits timing, the engine uses
`DEFAULT_WHEN` in `src/lookFit.ts`. A held look starts in the opening place. Set `"places": "all"` in
the fit to include the other places. Passing effects play once. A fitted night sky replaces the film
background: it fades from the film's own backdrop as night falls. A look's `background` is on for the whole film.
Stars are kept in front of a sky file's dome. The distance comes from `skyNear` in `src/scene.json`, or is measured
from the file. Both commands print what they chose. A fault in the film's own effects stops every look except `none`.
A mistake in one look's fit stops only that look.
If the resolved look says `needsMetering`, supply separate exposure data with `--exposure <file>`.
Keep the film's `src/generated/exposure.json` unchanged.
`tools/render_look.py <id|file>` does this for you and renders the video (ENGINE.md, "Render a look").

A look may have up to 64 effects after copying them to places. Use whole counts of at most 100,000 flakes
or stars per entry and 500,000 combined across all places, including defaults. Sizes and view distances
are limited to 10,000 meters and speeds to 10,000 m/s. Pattern settings use `PATTERN_RANGES` in
`src/morphlab/defaults.ts`, including limits of 6 emitters, 6 instances and 12 for symmetry.
A look's name has at most 100 characters and its note 1,000. A look file and `looks.json` have at most 1 MB each.
These limits apply to look files and their fit overrides. The id `none` is reserved for removing a look.

### Fit a look to a reference picture

```
python -I tools/reflook.py <picture> --still a.png --still b.png --id match [--amount 0.7] [--dry-run]
python -I tools/reflook.py <picture> --base night --still a.png --still b.png --id night-match
python -I tools/reflook.py <picture> --still a.png --still b.png --refine night-match --render a1.png --render b1.png
python -I tools/lookstats.py <picture>       brightness, colors, haze, lamps and sky share
```

Choose two or three camera positions. Without a base, use ungraded PNGs of the film. With `--base night`,
render `src/looks/night.json` with `--held` at those positions first. The new look copies the base effects
in order and adds one grade. The base stays intact. If a project overrides the base in `src/looks/looks.json`,
the two ids must resolve to the same base effects. The tool leaves those overrides untouched.

A grade adjusts color. To light lamps, use a night
effect and place the lamps in the project. For settled snow, install the snow layer, meter exposure again
and use stills of the snowy scene. Indoor areas can stay dry.

The tool fits the reference to the rendered surfaces on the CPU. It excludes bright lamps and windows
from dark references and night samples. Inspect `tools/out/reference/<id>/sheet.jpg` and `report.json`.
Render the new look with `--held` at the same positions. To correct differences between the prediction
and the render, repeat the original picture and stills and supply each new PNG in the same order with
`--refine`. The sheet labels the previous renders and the new predictions. Render again after a correction.
Two corrections are available per fit. The original amount is retained.

The tool keeps images local and writes no image into `src/` or `public/`. `--replace` starts a new fit
over an unedited look the tool wrote. `--refine` also requires the original report. PlayCanvas cannot draw a grade.

## Save a look as a splat

`tools/save_splat.py` writes the film's effects, as they stand at one moment, into a new scan that other films and
other splat tools can open. It runs on the CPU, needs no render and never changes the film's own scan `[save-splat]`.

```
python -I tools/save_splat.py --time 12.4 --look blue-night --held --dry-run   what would be saved and what would not
python -I tools/save_splat.py --time 12.4 --look blue-night --held             out/splats/<project>_blue-night_12.4s_v1.ply
python -I tools/save_splat.py --time 12.4                                      the film's own effects, without a look
python -I tools/save_splat.py --time 12.4 --format spz [--keep-ply]            an SPZ in place of the PLY, or beside it
node scripts/save-splat.mts --time 12.4 ...                                    the same without Python: a PLY only
```

`--time` is the moment to save, in seconds of the film. `--held`, `--at`, `--until` and `--moment` say when the look
plays, as above. `--place` picks another place's scan, `--out` another name, and `--keep-all` keeps the splats an
effect hides. A file that exists is never replaced, and nothing is written inside `public/`. `save_splat.py` reads a
relative `--out` or look file from the folder you run it in; `save-splat.mts` must be run in the project.
A PlayCanvas project can only list (`--dry-run`): save from a Remotion or HyperFrames project.
A save that was killed can leave a large `.scan.part-*.ply` in the output folder. Delete it once no save is running.

- **Saved:** dissolve, scan, unroll, ripple, the patterns that move or recolor splats, a night's colors and lit pick,
  and settled snow. A sky file is saved beside the scan when night or snow changes it.
- **Not saved:** stars, the sky behind the scan, falling snow, haze, glow, the background, graphics and their light,
  portal rings, and the camera's lens, blur, exposure and grain. The command lists what it left out. It saves nothing while a
  morph plays, nor a `volumetricKaleidoscope`.
- **A sky file that no saved effect changes** is not saved again: the list says so, and `new_scan.py --from` links the
  film's own.
- **Never apply an effect twice.** `new_scan.py --from` copies `src/blocking.ts` with its `EFFECTS`, and graphics with
  their own effects. Whatever of them was saved is already in the new scan, so remove it from the new film. Both commands
  name what to remove. A look given with `--look` is not in `EFFECTS`, so it needs nothing. Removing a night also removes
  its stars and sky, which a scan cannot hold.
- **A frozen effect cannot be undone** in the new file, and saving a saved file loses a little more. Start from the original.
- **Size:** up to that of the scan, plus its sky. It says so and stops if the disk has no room.
- **Shine:** the scan holds only the view-dependent color it was captured with. Saving dims and tints it with the base
  color. It cannot make a new reflection for a splat that moved or turned, and a sign's light, which the live effect
  judges from each angle, can differ a little.
- **SPZ** rounds values, cuts colors at white and holds positions only up to 2,048 units from the origin. A scan or a
  sky that reaches farther stays a PLY. If the conversion stops or fails, the finished PLY is kept. A film made from an SPZ needs a
  new survey.

Beside the PLY is `<file>.ply.json`, which records the source scan and what was left out. Keep the two together: with them
`new_scan.py --name <name> --scan <file>.ply --from <this project>` keeps this film's survey and floor maps. Exposure
starts fresh, and so does autofocus if splats moved. Until `tools/exposure.py` has run on it, the new film can look
brighter or darker than this one.

## A film of several places

Each place is a capture surveyed on its own. Every survey and planning tool below takes `--place <name|index>` and
then works in that place's own frame, with its own files (`tools/out/clearance_1.npz`, `plan_1.png`,
its entry in `src/generated/floors.json`). Without the flag a tool works on the first place, as in any project.

```
tools/addplace.py <name> <scan> [--sky <sky>]  link another capture into public/ and add it to src/scene.json; takes
                                               the formats of scanin.py, and --lod <n> for an LCC or LCC2 level
tools/addplace.py --sky <sky> [--place <name>] give a place a sky file; raises "far" to reach it, and records how near
                                               its dome comes ("skyNear": a night's stars must be nearer)
tools/floorplane.py U,V U,V [--place ...]      a floor map for evenly sloping ground: one plane fitted along a line
node scripts/portalcheck.mts                   the crossing check: through each ring once, well inside it, fully open;
                                               round a ring clear of its rim (1.5 m if it glows); one ring at a time
                                               (preflight runs it)
tools/popcheck.py <video> [--from s] [--to s]  no flash and no dark frame: one frame's change towering over its neighbors'
```

`node scripts/export-timeline.mts` also writes `tools/out/places.json` (where each place sits in the world, the
portals, and per frame which place the lens is in and how far open the ring is). `qa.py`, `afdepth.py` and
`focuscheck.py` read it and follow the walk through the rings; `roomplan.py --place` draws the part of the walk that
is in that place.

## Stage 1: survey the capture

`python -I tools/survey_status.py` reports setup, calibration and zero-based view coverage in one call.
After looking at views, record them with `--reviewed 0,1 --people clear|found|uncertain --notes "observations"`.
The ledger in `tools/out/survey-review.json` tracks scene and view contents plus file identities, sizes and
modification times for PLYs in `public/`, including sky and other places. Changes invalidate coverage.
It records inspection only. Resolve people permissions in Scene notes and run the pre-send checks.

```
tools/plystats.py <ply>             splat count, bounds, axis histograms (find up and the floor), colors, scales
tools/proj.py <ply> <out.png>       density projections onto the three axis planes
tools/scanin.py                     used by new_scan.py and addplace.py, not run by itself: recognizes a scan and converts
                                    compressed PLY, SPZ, SOG, .splat, .ksplat, LCC and LCC2 to a standard PLY beside the
                                    project. First use downloads splat-transform (about 250 MB, in ~/splat-engines).
                                    .ksplat, LCC and LCC2 are untested on real captures
tools/previewscan.py [--splats n]   a reduced copy of a big scan (at most 3,000,000 splats) in review/out/preview-scans/, for
                                    a small computer. A preview only: nothing renders or measures from it, and the review
                                    window cannot open it yet. --check says whether it is current
tools/scene.py                      scene access and one decoded splat array per capture in ~/splat-cache
tools/floorfit.py [box] [--skip b]  floor plane in the room frame: slope (mm/m) and height, for leveling (scene.json rot)
tools/walls.py h0,h1 U0,V0,U1,V1    wall line fits near seed segments (room frame)
tools/slab.py U|V lo,hi a0,a1       splat histogram across a thin slab, by height band: openings and doorway widths
tools/airmap.py [--track tools/out/track.json]   map ground, cover and air colors after exporting the walk
                                      -> public/air.json and tools/out/airmap.png. Left shows low ground in blue
                                      and high ground in gold. Right shows roofs in dark blue and open air in mint.
                                      The red line traces the walk. Run again after changing the walk or scan.
tools/floormap.py [MIN_N]           floor-height map for stepped floors -> src/generated/floor.json (run before plan.py)
tools/floorplane.py U,V U,V         floor map for evenly sloping ground (a street, a ramp): a plane fitted along the walked line
tools/plan.py [X0,X1,Z0,Z1]         clearance map (obstacles 0.25-2.2 m above the floor under them) -> clearance.npz, plan.png
                                    (a place with a level floor and no floor map needs the box)
tools/mkviews.py ...                scouting views -> src/generated/survey.json, then render them (ENGINE.md, Survey)
tools/sheet.py <dir> <prefix>       contact sheets of the Survey frames
tools/pick.py <view> px,py          what is under a Survey pixel: world, room frame, height, distance
tools/objects.py propose [--box u0,u1,v0,v1[,h0,h1]] [--offset N]  find and rank groups
tools/objects_model.py install [--store folder]  optional NVIDIA trial, about 4 GB download on Windows. Ask before --accept.
tools/objects_model.py status | remove [--apply]  inspect or remove the optional environment
tools/objects_model.py run [--place name] [--at U,V,h] [--words "kiosk, cart"] [--draw renderer]
CPU drawing is the default. It runs offline and scored about the same on both test scans. Inference still needs NVIDIA.
Only --draw renderer opts into Remotion. It needs the network only in a project with older engine files. Legacy --draw auto uses CPU.
Review tools/out/objects/model/card-1.jpg and card-2.jpg. Pink shows the saved cells visible in that view.
The cell count shows visible versus total saved cells. Names are hints.
Accept with [{"m":1,"name":"gate"}].
tools/objects.py add --batch <file>  name groups or mark Survey pixels in JSON. The tool measures each object.
tools/objects.py list [--place <name|index>] [--offset N]  list measured objects and confidence warnings
tools/objects.py find "<words>"     find up to five objects by name, color or proximity
tools/objects.py subject <id>       print a SUBJ line for blocking.ts
tools/objects.py check [--offset N]  show review marks first and report overlap after scan or frame changes
tools/objects.py confirm <id> ... --by agent   confirm for drafts
tools/objects.py confirm <id> ... --by user --said "<their words>"   record user approval
tools/objects.py export [--format csv|json|usda|all] [--all]   the user-confirmed objects as files in out/objects/
tools/roomplan.py <out.png> [tl]    room-aligned plan with the subjects and, optionally, the camera path
tools/summary.py <out> <plan> ...   scouting summary sheet (plan + captioned stills + notes), for a question to the user
```

### Inspect a selection

Run `python -I tools/objects.py list` in the project. Select a measured ID with current Survey cameras and
an intact shape. For example, if you have a bench, use the following command.

```
python -I tools/inspection.py bench --label "Check the bench base" --out out/bench-review
```

Open `out/bench-review/index.html` locally. Turn the bounds off to inspect edges, then compare close-ups and
alternate angles. Coordinates and oriented spans describe the selected splat centers in meters. A voxel
selection can include adjacent material. The sparse CPU survey omits added layers and view-dependent color.
The JSON record contains camera poses, full scan and image hashes, inventory and selection identities.
This version audits standard little-endian float Gaussian PLYs and up to 100,000 selected rows. It uses
a new folder on every export and leaves the inventory and its approval state unchanged.

With one place and private aligned pairs, add `--capture` to list up to three camera indices looking toward
the center. The pair index is zero-based. These candidates still need an occlusion and alignment check in
`captureviews.py`. The option reads local photo metadata. No photograph or file path is included in the report.

## Stage 2: block the walk

With Review open on a trusted single-room project, use
`python -I "<skill>/tools/walk_progress.py" "<project>"` to check the survey and confirmed landmarks.
Add `--plan` once to request the first measured draft. Review runs the skill's `tools/first_walk.py`
against the project's camera model and saves the control and proposed measurements in
`review/out/first-walk.json`. Inspect the brief panel before continuing. The next commands still apply.

```
node scripts/export-timeline.mts    -> tools/out/timeline.json (camera per frame, steps, looks) and tools/subjects.json
                                    and, for a film with SOUNDS, tools/out/sound.json (when each effect is heard)
tools/routefind.py U,V U,V ...      a clear route through the clearance map, as waypoints for src/blocking.ts
tools/stairs.py profile U,V U,V     the floor profile along a line: risers and treads
tools/afdepth.py                    center autofocus depth -> src/generated/afdepth.json (then export the timeline again)
tools/depthgrid.py                  the occupancy grid used by afdepth.py and focuscheck.py
tools/qa.py [min_view]              body clearance, 3D view distance, yaw/pitch rates -> tools/out/qa_path.png
                                    (several places: per place, through the open rings, and it fails on a breach)
tools/turncheck.py [tl] [ref]       turn peaks (<= the film's cap, 30 deg/s unless blocking says otherwise), holds vs the
                                    last approved timeline (versions/<vN>/), and the lens's lurch at stops and between them
tools/focuscheck.py --band 0.2      how soft the frame center is, every frame
node scripts/camheight.mts          lens height above the floor underfoot (median 1.62-1.68 m by default)
                                    With WALK_LENS_HEIGHT set, check within 3 cm of that height.
node scripts/aimcheck.mts           does each look land on its subject
node scripts/glidecheck.mts         on a glide film: checks speed, height, roll, duration, pass-throughs, and zero steps (preflight runs it)
tools/budget.py                     the walk + end card within the brief's limits
tools/trace.py t0 t1                per-frame trace in the room frame;  tools/yawprofile.py  yaw rate every 0.5 s
tools/rotsteps.py <frame>           rotation steps around a frame;  tools/spikecheck.py <frame ...>  rotation/position steps
tools/locate.py t:u ...             which obstacle sits at horizontal frame position u at time t
tools/nearest.py t ...              the nearest obstacle to the phone at time t
tools/probe.py <npz> <pts.json>     clearance at given points
tools/exposure.py <meter.mp4> <out> phone auto-exposure / AWB from the metering render (ENGINE.md) -> src/generated/exposure.json
tools/aeplot.py                     exposure curves and pumping
```

## Stage 3: voice, sound bed and subtitles

```
tools/vo.py                         the script (LINES) and a local Kokoro voice for timing drafts -> public/vo.wav
tools/voices.py [voice ...]         audition Kokoro voices: pitch, rate, Whisper errors
tools/vo_eleven.py audition|synth|try|retake|use   the delivery voice (ElevenLabs; key in the User environment only)
tools/vocheck.py                    Whisper transcript of each line vs the script
tools/accent.py <line> <word> ...   accent proxy: F3 of -er endings (lower = American r)
tools/audio.py [--stems]            the phone-mic sound bed: footsteps, acoustics, room tone -> public/ambience.wav
                                    (several places: it makes what tools/audio_places.py describes, through the
                                    shared engine tools/placesound.py: a bed per place, each ring's sound, the
                                    exchange at each crossing; --stems writes every layer)
tools/floorsurf.py                  floor color under each footstep (choose the surface per step)
tools/stepcheck.py                  footstep centroid, tonality and decay (no "water drop", no "sandpaper");
                                    several places: per surface, and the floors either side of a crossing told apart
tools/bedcheck.py                   the bed's length, silences and level over time; several places: per section, a
                                    whistle scan, and whether each crossing can be heard (stepcheck_places.py and
                                    bedcheck_places.py hold those versions)
tools/subs.py                       subtitles timed from the voice -> tts/subs.ass and out/<project>_vo.srt
tools/mixvo.py --master ... --out ... [--brand ...]   final mix, branding layer, subtitles; three 1080p deliveries
tools/mixbed.py --master ... --out ...   the mix of a film with no voice: the bed to -20 LUFS, a 1080p delivery, a share copy
                                    (both mixes add the effects' sounds of src/blocking.ts SOUNDS; --sound-only writes
                                    public/mix.wav and stops, to hear the sound before there is a master)
tools/effectsound.py [--stems]      the effects' sounds (guide-effects.md "Sound"): the mixes call it; by itself it prints
                                    the cues and writes the sounds alone -> tools/out/fx_layer.wav, fx_stem_*.wav
tools/mixcheck.py                   dead air between voice lines
tools/brandcheck.py v<N>            the lower third stays clear of the subtitles
tools/subred.py <subs.mp4> [clean]  red fringing the subtitles add
tools/bandcmp.py a b lo hi t ...    a frequency band's level in two soundtracks at given times
```

## Stage 4 and after: masters, high-res files and fixes

```
tools/share.py <master> <out>       picture-only share copy under 30 MiB
tools/prio.py -- <command>          runs a render with its processes at above-normal priority on Windows ([win-prio]);
                                    the render scripts use it themselves, a hand-typed Remotion render is prefixed with it.
                                    The computer does not sleep by itself while it runs (Windows and macOS)
tools/ff.py                         shared by the scripts that run ffmpeg and the engines (share, mixvo, mixbed, the
                                    render scripts): no shell in between, so they run on Windows, macOS and Linux.
                                    Which ffmpeg: SPLAT_FFMPEG, else the skill's projects.local.md `ffmpeg:` line,
                                    else (macOS) Homebrew's ffmpeg-full, which has libass, else the PATH's
(ENGINE.md)                         the master render, and the native 4K/6K/8K render for YouTube
tools/shotqa.py <video> [-- ...]    vidqa, the pop check, a contact sheet and stills in one call (see the top)
tools/vsheet.py <video> <out.png>   contact sheet of a video, one tile per step
tools/clipcheck.py <a> [b off]      mean luma and clipped pixels over time
tools/dupes.py, tools/flicker.py    repeated frames; single-frame pops
tools/popcheck.py <video>           a flash or a dropped layer: one frame whose change towers over its neighbors'; dark frames
tools/shift.py, tools/diffviz.py    sub-pixel shift between frames; frame-difference images
tools/magenta.py <png ...>          see-through pixels in debug.clear = 0xff00ff renders
tools/blotch.py, tools/patchsplats.py, tools/reflections.py   baked-reflection repair (the skill's diagnose.md)
```

The skill's own checks run from the skill folder: `preflight.py <project>` before the first render, and `vidqa.py`
on every file before it is sent (`tools/shotqa.py` runs it with the pop check and a contact sheet).

`README.md` has the "Scene notes" the survey wrote, and `STATE.md` what is approved, what is pending and the next
step: a new session reads those two first.

## Planning fix comparisons

Before rendering a fix, run `python -I tools/fixplan.py --before versions/v1/timeline.json --after tools/out/timeline.json --ref out/film_master_v1.mp4 --video out/film_master_v2.mp4 --expect 3-5`.
Include every edit window in `--expect` and add `--legacy-rng` if `src/blocking.ts` lacks `RANDOM_DRAWS`.
It prints a full, prefix or manual plan without running it. Prefix clips use a fresh directory and ffmpeg `-n`.
Master and prefix checks include `--no-audio-ok` because the picture precedes the mix. Check mixed share and
delivery files separately without that flag. Follow the skill's `stages/5-fixes.md` for all delivery gates.

## Profiling render and signage costs

HyperFrames: add `--profile tools/out/profile.json --workers 1` to the normal render command.
PlayCanvas: add `--profile tools/out/profile.json`. The JSON records wall-clock stages, including failures.
Run `python -I tools/profile_report.py tools/out/hf_render.log` (or pc_render.log) for a compact log summary.
HyperFrames separates screen preparation, animation update, rendering and frame intervals; PlayCanvas also reports
build, browser/page load, readback, encoder backpressure and encoder flush. These overlap: never add them together.
HyperFrames enables Radix piece timings with `--profile` or `--debug-opts profileGfx=true`. In Remotion use
`"debug": {"profileGfx": true}` in the props file. The log includes probe wall time
(including GPU/waits), synchronous construction and animation. First and warm samples are distinct. These are not
per-piece GPU draw times. Profiling logs add overhead; use an unprofiled run for throughput comparisons.

## Disk space

From the skill folder, `python -I tools/clean.py <project>` lists what can be made again and how. To delete,
name a category (`--caches`, `--drafts`, `--frames`, `--deps`) and add `--apply`. Projects share engine packages
through links. Each project keeps its own bundle cache in `node_modules/.cache` `[shared-engine]`.

The Python tools share one decoded array per capture in `~/splat-cache`. To put it elsewhere, set `SPLAT_CACHE`
to the same absolute folder for the tools and cleaner. The key uses the decoder version, byte count and SHA-256
of the first and last 4 MiB (all bytes up to 8 MiB). If only the middle of a larger file changes and the size
stays the same, clear the cache before using it again. If the shared folder fails, the tools use `tools/out/`.
Old projects keep their local `splats.npy` and `splats_<k>.npy` behavior until `tools/engine_sync.py` updates them.
Updated tools ignore those unverified files. The project's `--caches` option still offers them for removal.

Preview either kind of cache separately. Add `--apply` after checking the list.

```
python -I tools/clean.py --under <folder> --caches --older-than 30
python -I tools/clean.py --shared-caches --older-than 30
```

The first command checks each local cache by its newest file modification. For decoded entries with a manifest,
both commands use the last recorded open. Omit the age limit to include recent caches. A project's `--all`
leaves the shared cache alone.
