# Changelog

What each version of the skill changed, newest first, and anything you have to do after updating. Versions are git
tags (`v1.0.0`): `git describe --tags` in the skill folder says which one you have, and `git checkout v1.0.0` goes
back to one. A film keeps the code it was made with, in its own project folder, so updating the skill never changes
a film that already exists.

To update: `git pull` in the skill folder. Your own lessons and project record are in files this repository never
ships (`lessons/my-lessons.md`, `my-projects.md`, `projects.local.md`), so they do not conflict.

## 1.5.0 (start on the timeline, Timeline Studio, and looks from a reference picture)

**After updating.** Existing films keep their own code. To update a project, run
`python -I tools/engine_sync.py <project>` and then `python -I tools/deps.py install <project>` from the
skill folder. Use `--dry-run` on the first command to check which files it would replace. Save a copy
of `src/Brand.tsx` first if you customized it. If the project has earlier capture records for a PLY
over 8 MiB, run `python -I tools/capture.py check` and then
`python -I tools/capture.py pairs` in the project. The check now reads the whole file and keeps the
recorded placement.

**Not tested on macOS or Linux.** This work has run only on Windows.

**Start on the timeline**

- On the first walkthrough prompt the assistant now opens [Review](review/README.md#start-on-the-timeline)
  before the survey. You can scrub the example route and pin notes while the assistant checks the scan.
  Say “survey first” for the earlier order or “no browser” to skip the window. For scripts, omit
  `--timeline` from `tools/new_scan.py`.
- For projects created with `--timeline` that still have the starter scene, the timeline tab tries to find the floor and
  turn the preview upright. It checks all six axis directions and can use one of several levels
  or a nearby patch of sloping ground. Editing the walk or linking a sky keeps the provisional notice, with the
  picture badge and speeds hidden. You can scrub and pin frame notes while you wait for the survey.
  Reloading retries a failed estimate. The estimate leaves the project's calibration alone.
  Old notes still jump to their frames, with spot markers hidden in the provisional view.
  The assistant receives the image with a provisional label on stills from this view.
  Once the survey changes the scene, the usual controls return. Older projects and projects
  created without `--timeline` keep the picture badge, speeds, glide figures and spot picking
  even when reopened on the timeline with the original scene and walk.
- Render shows a neutral memory estimate while calibration is unconfirmed. Preview failures
  use the warning color even on a measured walk. A ready walk shows in green again.
- If the device stops while opening at 4K, Review retries at 1080p. If the device stops on the
  final attempt or while viewing, Review hides the last picture and tells you to reload the page.
- You can reopen an existing walk with `node review/review.mts timeline <project>`. If the browser stays
  closed, open the printed link. The assistant can continue the survey without the window.
- In the Review brief you can check which views have been inspected, mark where to stand and confirm
  what to look at. After the survey, **Plan walk** measures a route through one room on one level.
  Plan walk respects your chosen lens height and gives the range for an out-of-bounds height.
  If the floor steps up or down, it explains that the assistant can lay out the route by hand.
  When no draft passes, Review lists the three most common reasons and counts the others.
  The details show why each candidate failed.
- In Review you can attach a direction to a frame, loop or point in the scan, save it as a draft and
  send it to a connected assistant. You can compare the result with the original frame in the same tab.

**Timeline Studio**

- On a measured walk through one room on one level, open [Studio](review/README.md#timeline-studio)
  to move a stop on the map, aim the camera and change the pace. Check the measured path before accepting it.
- Short map drags keep the current frame. When moving a stop leaves too little time for the
  camera to settle, Studio can offer a checked hold adjustment just as it does for a change of aim.
- In **Cuts** you can save versions, protect the camera over a frame range and compare two endings.
  **Direct** understands a limited set of requests for changes to timing, gaze and warmth.
- In **Finish** you can rebuild focus, meter exposure and save framing for each shape. Render a range
  or a full draft and check the decoded file. Keep the drawing tab open until it finishes.
- Studio keeps typed Route values and unsaved framing through refreshes. If another tab changes the
  same framing, Finish shows the saved values after a conflict. Unlock the camera before saving a new
  project shape. A lost graphics device stops a draft even on the last frame. Finish keeps the
  failure message visible. If Finish cannot save the record of a completed draft or exposure
  measurement, it explains why and gives the file location for a finished movie. The list
  shows the finished result with “record unsaved” for the rest of the Review session.
  Repeating the same draft in that session reuses the verified movie.

**Looks and objects**

- You can match a reference picture with `python -I tools/reflook.py <picture> --still <png> --id <id>`.
  Use `--base` to keep an existing look and `--refine` with matched frames to correct the grade up to twice.
- In `src/blocking.ts` you can use the `grade` effect to adjust shadows, midtones and highlights separately.
  The two Radix adapters draw the grade and `tools/save_splat.py` can save it into a scan. Fitted paint,
  metal and reflections follow the grade. Lamps and screens in fitted graphics keep their emitted light.
  A grade after a night effect can dim lamps picked by that effect.
- In a night cue in `src/blocking.ts` you can limit one lamp with `pick.radius` in meters or fade up to
  eight lights together with `picks`. Where selections overlap, the strongest light wins.
  A single pick still defaults to red. A grade followed by night keeps fitted paint channels at or above zero.
- Run [`review/scripts/look-sheet.mts`](review/README.md#one-window-for-several-looks) to compare saved
  looks at the same frames and check that switching back gives the same pictures. The [tutorial](tutorial/README.md)
  now shows how to compare snow and night on one walk.
- On a single-place Radix walk you can try [sheltered snow and deeper tire tracks](review/WEATHER.md)
  in Review. Comparing sheltered snow requires a loaded air map. Rain, wet surfaces and directional warmth require WebGPU depth.
- In [Repaint](review/REPAINT.md) you can test a color from several survey angles, protect details such
  as signs and rails, and save a moving-camera look for one measured object without changing the scan.
- In `GFX` in `src/gfxItems.ts` you can set `darkWear: true` to make grime and rust more visible on dark
  fitted signs, labels, blades, pylons and boards.

**Survey and camera work**

- The [survey guide](stages/1-survey.md) covers Z-up scans, wall seeds and when to record
  inspections. Leveling a Z-up scan keeps the plan stable across repeated fits.
- You can export a [private inspection](core/TOOLS.md#inspect-a-selection) with `tools/inspection.py`
  to check an object's dimensions and bounds from several views. The report omits capture photographs.
- In an aligned single-place project, `tools/captureviews.py tracks` and `tools/captureviews.py sheet`
  let you compare camera views with local photos. Check alignment and permissions before using a photo.
- In [Doorway](guide-portals.md#doorway-in-review) you can preview a ring and landing on a two-place
  Radix walk and export a preset. For a compatible surveyed glide, `review/scripts/doorway.mts` can build
  a separate draft with fresh focus. Glass and Ripple are preview only. Saving a preset keeps entries
  from other tabs and skips unreadable entries without deleting them.
- With the [3D companion](blender/README.md) you can open a camera path from
  `node review/review.mts exchange export <project>` and return edits for a dry run. Load the scan separately.

**Rendering and checks**

- Only when `src/scene.json` still has a TODO does **Render** warn that the calibration is unconfirmed and
  sizes and speeds in the film may be wrong. You can still start the render.
- Review's **Render** and Studio's **Finish** now show the free graphics memory and the estimated need
  when memory looks low. The job starts with a warning. A busy reservation or an unmet
  `SPLAT_GPU_MIN_FREE_MIB` limit still stops the job. An empty limit uses the automatic estimate.
  A required minimum above the card's capacity stops the wait immediately.
- Walk planning ignores invalid point coordinates and accepts requested durations up to 120 seconds.
  Preflight and the camera check use the chosen walking lens height. Without a chosen height,
  the `--no-node` check still accepts a nominal walking lens height of 1.60 m or higher.
- You can try parallel scan loading with `node scripts/hf-build.mts --scan-workers 4`. The readers are
  shared across places. Omit the option to keep the existing loader.
- You can check for a reduced preview scan with `tools/preflight.py` before rendering. Both preflight
  and Review refuse a marked preview copy for a film render.
- In Review you can preview arrows whose `"kind"` key is quoted in `src/gfxItems.ts`. Review now
  includes the camera motion those arrows need.
- On Windows you can use `node review/review.mts pack` from a drive alias that points to the same
  project directory. You can also interrupt `tools/gfxstills.py` and have it stop its child processes.
- You can run `tools/parity.py run --offline` with matching local packages and a local browser.
  An incomplete comparison now reports the missing frames and exits with status 2.

## 1.4.0 (weather and snow built into the scan, objects, a clip factory, and a first tutorial)

**After updating.** A film keeps the code it was made with. To give an existing project this version, run
`python -I tools/engine_sync.py <project>`, then `python -I tools/deps.py install <project>` (in place of
`npm install`). It replaces `src/Brand.tsx`: keep a copy if you rebuilt it. For effect sounds, also add the two
lines named under "A film's effects can be heard" to `src/blocking.ts` by hand. The first time the review window
opens each project afterwards it decodes the scan once more, so that open is slower.

**Not tested on a Mac.** Nothing in this version was run on macOS. Entries that say so below are the ones most
likely to matter there; `MAC.md` has the tests to run on your own machine.

**Weather, snow and light in the scan**

- New effect `fog`: distance fog and low mist that follows the ground, on Radix with WebGPU, for films of one place without graphics. Run `tools/airmap.py` after exporting the track so the air knows the ground and the roofs. Under a roof the distance fog is 60 % thinner by default, and low mist is not changed. The review window's inspector sets the fog's amounts, distances and fade times live.
- Build snow with footprints and tire tracks on a one-place walk. After exporting the timeline, run `python -I tools/snowbuild.py`. Add `--install` after checking the map. Use `--under` to override the depth under shelter.
- Where the scan has no ground, built snow has a hole. Close to the lens, the edges of a tire track look pale until the snow is about halfway up. Checked on one open street and one enclosed station.
- Remotion and HyperFrames draw a place's `added` splat files. The `builtSnow` cue raises and melts the installed layer. See `guide-effects.md`.
- Open streets take snow between parked cars and facades. The builder compares open edges with tall walls. Unsure roofs and open patches enclosed by interiors stay bare. Use `--full` for a courtyard. Confirm each labeled region on `map.png` or correct its U,V bounds with `--dry` or `--full` before installing. Snow tapers at the edges. Rebuild after route changes. `fxcheck` warns about mismatches on new builds.
- Metering follows snow growth and melt. Meter again after changing the snow. Snow keeps its depth over painted graphics. Survey views and fixed light probes omit added files.
- Two new graphics inside the scan (experimental, Radix on WebGPU): string lights (`festoon`) between two notes and a
  `lantern` overhead or on a wall bracket, three designs each. They sway, light the scan, and can hang dark from the first
  frame and come on when you say (`on`). `gfx-add` measures that each end of a string holds on something, picks a sag a
  walker passes under, and says what is in the way (`tools/spanclear.py`). See `guide-graphics-dressing.md`.
- A film whose only graphics are arrows, screens, string lights or lanterns loads no font.
- A film's effects can be heard. `SOUNDS = [{ on: "effects" }]` in `src/blocking.ts` gives each effect its kind's own sound, on the effect's clock; entries can change the level, pick a sound, silence one effect or add a sound with no effect (`guide-effects.md`, "Sound"). The sounds are synthesized as the final mix is made and `public/ambience.wav` is not changed. A film without the line mixes exactly as before. For an existing project: run `tools/engine_sync.py`, then add `import type { SoundCue } from "./sound.ts";` and `export const SOUNDS: SoundCue[] = [];` to its `src/blocking.ts` by hand.
- `mixbed.py` and `mixvo.py` take `--sound-only`: they write `public/mix.wav` and stop, so a mix can be heard before there is a master.
- Save a look as a splat: `tools/save_splat.py --time <seconds> [--look <id|file>]` writes the film's effects at one moment into a new PLY, or an SPZ with `--format spz`. It lists what cannot be saved (stars, sky, haze, falling snow, glow, graphics, the camera's own look), never changes the original scan and runs on the CPU. `new_scan.py --from <project> --scan <saved.ply>` keeps the film's survey and sky for it, and names the effects to remove from the new film so that none is applied twice `[save-splat]`. A PlayCanvas project can only list what would be saved. Run `tools/engine_sync.py` to give an existing project this command.
- `guide-graphics-showpieces.md` describes the coming showpieces (a word gathered from the scan's own splats, projected light, birds, points of light). `gfx-add` does not add them yet and says so. Projects now ignore `public/logos/`, and preflight fails a film whose logo is not git-ignored.

**Objects in a place**

- `tools/objects.py` keeps an optional inventory of the objects in a scanned place: named by you or the agent, measured from the scan, and checked again after a rescan or a calibration change. It also suggests objects, but misses most of them: it found 14 of 52 listed by hand on the two real scans that were also used to tune it, and many suggestions are not objects. Mark the rest in the Survey views (`TOOLS.md`). Run `tools/engine_sync.py` to give an existing project this tool.
- `tools/objects.py export` writes the objects of a place as a CSV table, JSON and a USD scene with one named box per object, in `out/objects/`. It takes only the objects the user confirmed. `--all` makes a draft with every object and its status. People are left out unless marked `mayAppear`, and no earlier export is overwritten.

**Starting a film, and new ways to use one**

- A film can start from a compressed PLY, SPZ, SOG (`.sog` or its `meta.json`), `.splat`, `.ksplat`, LCC or LCC2 scan. `new_scan.py --scan <file>` converts it to a standard PLY beside the project and links that; `--ply` still works. The scan itself is never changed, and a second film reuses the converted file `[scan-formats]`. A plain PLY is linked as before, with no conversion and no download.
- The first scan that needs converting downloads the converter, `splat-transform` 3.13.1. It takes about 250 MB in `~/splat-engines` (`SPLAT_ENGINES` moves it), once per machine.
- These formats store rounded values, so some quality is lost. Use the original PLY if you have it. On Queensboro Plaza (10,911,308 splats), converting a 273 MB SPZ v4 produced a 2.58 GB PLY.
- SPZ v4, SOG, compressed PLY and `.splat` passed CPU survey checks on Queensboro Plaza. `.ksplat`, LCC and LCC2 remain untested on real captures. Check the first survey views closely.
- LCC and LCC2 scans hold several levels of detail. The tools list them and take the finest one that suits the graphics card; `--lod <n>` picks another (0 is the finest). A sky stored in the scan is linked with it.
- `tools/addplace.py` takes the same formats for a second place or a sky. Run `tools/engine_sync.py` to give an existing project this version.
- A film made with `--from` on the same linked scan also shares the review window's saved decoded scan, if there is one, so its first open is fast.
- A second film made with `new_scan.py --from` on the same scan now keeps the source film's sky file and further places: each is hard-linked into its `public/`. A file that is missing in the source is named in a warning, and the project is still made.
- New: a [tutorial](tutorial/README.md) on Queensboro Plaza. `node tutorial/start.mjs --scan <file>` makes a practice film and opens the review window. It needs Node and the downloaded scan, no Python or ffmpeg. The start page and the snow level are open; `--list` shows which levels your copy can do.
- New: `node review/review.mts pack <project> --out <folder> --credit "<text>" --license "<text>"` writes a folder that shows a film in a browser with its looks and no editing. `node serve.mjs` in that folder opens it on this computer. Nothing is uploaded. Films with graphics, portals, built snow or several places are refused for now. In a browser test on a graphics card, the page drew the film and switched to the Blue night look with no console errors.
- New `factory/`: many short vertical, portrait or square clips from one surveyed scan (HyperFrames). Approve a camera move once per scan and shape, combine it with looks, and let a queue render the clips with nobody at the computer. The queue renders only scans on a private list that the owner fills. See `factory/README.md`. Films that do not use it are unchanged.
- New `tools/previewscan.py` writes a reduced copy of a big scan (3 million splats by default) for looking at it on a small computer. It works on the CPU. Renders always use the whole scan. The review window cannot open the copy yet. `tools/clean.py --caches` removes it. Untested on a Mac.
- Experimental: `tools/capture.py` reads the cameras a scan was made from (a COLMAP model, fisheye lenses included), checks that they lie on the scan, and lists the render camera that shows the same view as each chosen photo. It makes no renders yet. Projects without the capture's photos and poses are not affected.
- `review/review.mts exchange export` writes a film's walk, cameras, stops and timeline to `review/out/exchange.json` for a 3D editor such as Blender, and `exchange import` takes changed numbers back in: a dry run that lists each change by default, `--apply` to write. It builds the changed film in a copy first and refuses one that does not build, keeps the earlier files in `review/out/exchange-before/`, and an open review window shows the write as a step it can undo. There is no Blender add-on yet; see `review/README.md`.

**The review window**

- The review window shows a scan's first picture before its view-dependent color (reflections and sheen) has loaded. The badge reads `sharpening` until the full picture is drawn, which is the same picture as before. Stills, notes and captures wait for it. This applies to Radix projects on WebGPU, to scans with at least 64 MiB of view-dependent color whose decoded copy is already saved, and to films without fitted graphics. Everything else opens as before, and renders are not affected. `?firstpicture=0` in the address waits for the whole scan.
- Existing projects get this from `tools/engine_sync.py`. The first open of a project with the new engine files decodes its scan once more and saves the copy again.
- `review/scripts/measure-speed.mts` times drawing and opening in running review windows, and `review/scripts/check-first-picture.mts` checks that both ways of opening draw identical pixels.
- `review/review.mts compare <project>` opens a live page with two versions of a film side by side, such as clear against snow, and a divider to drag. Existing projects need `python tools/engine_sync.py` first.
- The review window decodes a PLY scan on several cores and loads a film's scans at the same time. A 7.4 GB, 30 M-splat scan opens in about 13 s instead of 45 s; a 10.9 M-splat one in about 6 s instead of 14 s (measured on one 24-core machine). The decoded scan is identical. Projects get it once their engine files are updated (`tools/engine_sync.py`); older projects load as before. `?workers=0` in the address turns it off.
- The review window saves a decoded copy of each PLY scan after the first frame so later opens load faster: about 7 s instead of 13 s for a 30 M-splat scan, and about 4 s instead of 6 s for a 10.9 M-splat one (measured on one 24-core machine). The copy is in the project's `review/out/scan-cache/` and is replaced when the scan or the decoder changes. It uses about 2.9 GB of disk for a 30 M-splat scan with full color detail. Use `?cache=0` for one window or start the server with `--no-scan-cache` to turn it off.
- The review window keeps the decoded scan when it reloads after a change to a project's engine code, so the window is back in a few seconds instead of loading the scan again. The address you open now holds the window in a frame; the browser's own reload still loads the scan fresh, and `/app` is the window on its own.
- The review window's saved decoded scan now follows the exact Radix build, not only its version number. The first open of each project after this update decodes the scan once more.
- The review window starts Spark projects at 1080p, as it does Radix ones, instead of a 640 x 360 preview. `--res preview` still starts them small.
- The render panel names graphics cards of other makers on Windows, with their total memory. It marks a render as tight when its graphics part needs over two thirds of memory that the graphics chip shares with the system.
- The review window no longer shows a "no such file or directory" error now and then when an agent or an editor saves
  a film file by writing a temporary copy and renaming it.
- The review window skips temporary files during outside saves, so Undo goes straight to the previous edit.
- Connected review-note sessions start from the request instructions. Survey setup and explicit view inspection can be tracked with `survey_status.py`; `fixplan.py` plans a fix's comparison without running it or overwriting masters.
- An agent's edit made straight after its own undo, value edit or timing edit is no longer refused now and then as a conflict: the window answers such a write once the rebuilt film is ready. After deleting a list entry an agent still has to read the film again. The check against a file changed by you or another program is unchanged.

**Placing and checking graphics**

- `gfx-add` now says whether each piece touches the wall, ceiling or ground it is fixed to: the gap in meters, rods and feet that reach nothing, and how far a piece overhangs its support `[gfx-contact]`. It also warns when lettering is sharp in the middle but soft at one end. These lines are advice: they never move a piece or change the exit code.
- When it renders stills, `gfx-add` also writes `tools/out/gfx/placement.jpg` from the same pictures: each piece's outline over the frame, an enlarged crop, and a cut through the splats with the gap marked. `sheet.jpg` is unchanged. Run `tools/engine_sync.py` to give an existing project this version.
- Renders and the review window draw titles and graphics without a network: Archivo and Source Sans 3 now ship with each project in `src/fonts/` (94 KB, SIL Open Font License). Another family named in `GFX.fonts` or loaded in `src/Brand.tsx` still needs the network. An existing project fetches its fonts as before until you run `python -I tools/engine_sync.py <project>`, which also replaces `src/Brand.tsx`, as it always has: keep a copy if you rebuilt it. In a synced film, graphics in a weight other than Archivo 800 or Source Sans 3 500 (Archivo 700, for example) now take it from the variable file, so letter edges may move by a fraction of a pixel.
- `gfx-add --stills-only` now runs `export-gfx` and `gfxcover` before rendering stills, prints the full check report, and exits 1 on `FAIL` without rewriting `src/gfxItems.ts` or saved sizes.
- First-write sizing in `gfx-add`: unposted labels use the walk floor on uneven or uncaptured ground instead of stopping (switching such a label to a post or placard later requires rerunning with measured ground or `--ground`); pylons shrink capitals down to 24 px where read (at least 0.10 m) to fit 1.4 m (drafting from `--set` lines/arrows and offering a new fit on rebuild without changing a saved size) and narrow rows whose font measures wider than planned; hung boards pick the largest scale within 3 m when capitals still reach 24 px. Saved entries keep their dimensions on rebuild.
- `gfx-add`'s focus check now holds blur radius under 4 % of capital height (down from 10 %; still a warning), and picks the sharpest finished, in-frame, clear frame for each upright piece's done tile and self-lit pair.
- When a probe sees too little of a local white, fitted pieces use the place's measured color correction. `gfx-light` reports the scale or says when the sheet color was used unchanged.
- Fitted pieces limit each color channel's gain to within 25% of the luminance gain to reduce color casts. `gfx-light` reports when the limit applies.
- Pylon drawing fixes: `parkTimber` post grain now runs vertically along the post (finger boards keep horizontal grain), and `transitEnamel`'s rule under the color band stays inside the inset border.

**Renders, installs and disk space**

- Engines are installed once per machine and shared. `new_scan.py --install` now puts the packages in `~/splat-engines` (once per engine and version, with Remotion's headless browser) and fills the project's `node_modules` with links to them, so a second project of an engine installs in about a second and adds no copy: a Remotion project used to cost 0.75 GB. Rendered frames are byte for byte the same as with a project's own install, in all three engines `[shared-engine]`. `--install-local` keeps a project's own packages. For an existing project: `python -I tools/deps.py install <project> --replace` shares it and deletes its copy; `deps.py status` and `deps.py prune` show and tidy the store. After `engine_sync.py`, run `deps.py install <project>` instead of `npm install`. Measured on Windows; not yet run on macOS or Linux: `tools/deps_test.py <scan> --out <folder>` is the test for that machine (`MAC.md`, "A test for the shared engine installs on your Mac").
- `tools/clean.py <project>` (or `--under <folder>` for every project below it) lists what a project can make again and what makes it: `node_modules`, image sequences in `out/` and `tools/out/`, caches (the splat cache, the bundle cache, the HyperFrames and PlayCanvas page builds, the review window's saved scan) and draft renders. It deletes only with `--apply` and a named category, and never the scan, a master, the voice or the review notes `[project-disk]`. The retro now ends by offering it.
- Projects now share the Python tools' decoded splats in `~/splat-cache` (override with `SPLAT_CACHE`).
  Run `tools/engine_sync.py` to update an existing project's tools. Old local arrays stay until you choose
  `clean.py <project> --caches --apply`. Preview inactive project caches with
  `tools/clean.py --under <folder> --caches --older-than 30` and shared captures with
  `tools/clean.py --shared-caches --older-than 30`. Add `--apply` to delete the listed items.
- `deps.py install` and `prune` lock the store while linking or removing an engine. Other projects can still
  install packages while a new engine is being built.
- Radix is updated to release 0.0.2, which rejects cut-off gzip SPZ files and fixes a texture error on WebGL2 in Chrome. The first time the review window opens a scan after the update it decodes it again, so that open is slower. Existing projects keep their pinned Radix until you run `python -I tools/engine_sync.py <project>` and then `python -I tools/deps.py install <project>`.
- `engine_sync.py` removes unchanged copies of the old Radix archive. Updated and fresh projects share an engine install even when the project keeps extra files in `vendor/`.
- HyperFrames renders of more than one frame no longer stop after the first frame on a machine without WebGPU
  ("capture_disk stalled ... stuck at 1") `[hf-timers]`. Run `tools/engine_sync.py` to update an existing project.
- HyperFrames now prints the last 15 log lines and returns the render's exit code on failure. Render, setup and preflight tools escape characters the console cannot display.
- `export-look` and `export-track` no longer refuse a good `--out` now and then on Windows with "Choose --out outside the input file". Run `tools/engine_sync.py` to update an existing project.
- On a Mac or Linux, renders started from the review window now use the Python that setup installed; they asked for `python`, which a Mac does not have. A window started from a desktop app on a Mac also finds Homebrew's `ffmpeg` and `node`. Untested on a Mac.
- The computer no longer goes to sleep by itself during a render, on Windows and macOS (untested on a Mac). Closing a laptop's lid still puts it to sleep. `ENGINE.md` now shows how to start a detached render on each system. Run `tools/engine_sync.py` to update an existing project.
- `tools/engine_sync.py` keeps a project's `AF_MAX_M` in `src/motion.ts` (the focus range `tools/depthgrid.py` asks you to set); it used to reset it to 30 without saying so, which could leave a synced film soft. It warns when that value and the depth grid's range disagree, and a sync it has to refuse now changes nothing.

**For contributors**

- For contributors: `tools/parity.py` renders a set of test films with a base and a branch and compares every frame byte for byte, with the review window's frames, keys and frame times. `tools/gpulock.py` lets one GPU job run at a time on a machine. See `CONTRIBUTING.md`, "The render check".
- For contributors: `tools/parity.py` writes its report, marked NOT COMPLETE, as soon as a run starts, so a run that is killed before its first comparison leaves one too. Two all-black or empty pictures now count as failed and not as identical (a film can name frames that are meant to be black), and so does a review window key that is missing on both sides. Only `compileKey` and `walkKey` would then be noted as "not compared"; every version this check can open has all six keys.
- PlayCanvas graphics proof sheets batch sparse frames within each graphics state. Original film-frame inputs and requested output order are preserved. GPU pixel parity and throughput have not been measured.
- HyperFrames and PlayCanvas accept opt-in render profiles; Radix graphics report per-piece construction, lighting-probe and animation timings. `profile_report.py` separates first and warm samples. These diagnostics do not establish end-to-end runtime or token savings.

## 1.3.0 (signage in the scan, timeline edits your agent carries out, and a shorter SKILL.md)

- Lightbox signs and blades have brighter backlit faces, and digital pylons show bright type and running chevrons on a mid-blue screen. All three accept a lamp color and cast an additive edge glow and stronger spill. The self-lit still check switches off the named piece's light while keeping its hardware in view.
- Fitted pieces warn once per unusable local white and stop with a place-sheet correction if the place white itself has an unusable gain. The focus check reports when no depth fits its printed precision. Both gfx-add and direct screen extraction add `/public/screens/` to an older project's `.gitignore` before writing footage.
- When a sign, board or screen has nothing to hang from at its pin, gfx-add reports the nearest measured spot under a ceiling or beam within 10 m, with room coordinates, distance and direction.
- Timing edits keep the piece's geometry and measure its new reading distance. If it calls for a visibly different size, gfx-add gives the `--set` values to apply it. When you apply the focus check's suggested times, the report explains that it kept the geometry used to verify that window. Changing a board's design refits its grid and scale. Signs and screens keep their saved dimensions across design changes.
- Neon signs default to pink glass, red-orange bare tubes and blue LED flex. Each has a hot core and a colored halo that adds light over bright surfaces. Unlit tubes show pale gray. Set `color` to choose your own hue. Darker colors cast less light onto the scan.
- gfx-add checks for half a second of consecutive sharp, clear lettering. It reports usable camera depths and capital heights, suggests verified timing edits, and identifies lettering drawn after depth-of-field blur. Dead LEDs on an edgeLit blade dim the etching above them while keeping the letter visible.
- Under `flicker` (horror) a `lightbox` sign stays lit: one live tube fails and stutters, the rest hold, and its light dips by that tube's share only; a dead tube still shows under `deadBulbs`. A `classic` sign drawn without fitting now wears under `grime`, `rust` or `neglected`: the shader's wear field is multiplied onto its face.
- A hung `board` wider than 3 m stays as built and warns, naming its width and the `--set` of `cols` or `scale` that narrows it.
- gfx-add's check judges a piece's capitals on the frames it is read clear of the scan, as its reading distance is (export-gfx writes them per frame); with no such frame, on every frame it is read, as before.
- A saved `sign`, `screen` or `board` rebuilt by `--set` keeps the size it was first written with: the 2.1 m limits, a board's columns and a disc wall's rows are fitted only when the entry is first written (saved as `sized` in pieces.json), and a rebuild only warns.
- A `board` from a note with no `cols` widens to fit its longest line (to 128 columns), so "UPTOWN 2 MIN" fits a dot board; a hung `discWall` takes as many rows as keep it 2.1 m over the floor, at least its lettering's, never reaching below the floor.
- A hung `sign` or `screen` keeps its bottom at least 2.1 m over the floor, like a hung board: a sign grows to read no lower than that, a screen narrows to fit, and either warns where its own size still hangs lower.
- gfx-add sizes a piece's lettering from the farthest moment it is seen finished, whole, from its front and with nothing in the scan in front of it (gfxcover tests the piece before it is written, `--projection`); the done and self-lit stills show it at the first such moment. A piece hidden whenever it is finished keeps the note's camera, as before.
- `grime`, `rust` and `neglected` are soft weathering at edges, bottoms and drips (at most 30 % darker, oxide brown), not decals; `deadBulbs` now leaves at least one dead in any bank of three or more, so banks of 3 and 4 look different from before.
- Wear is decided per mesh: a plate keeps grime and rust beside a round part (a rod, a bolt, a bulb) that shares its
  material, so under a wear theme marquees, blades, pylon steel, board cases, neon backings and the `foldedMetal` and
  `chevronEdge` arrows now show them; tubes, bulbs and rods stay clean.
- `sign` gains the `lightbox` and `enamel` designs and comes from a note: hung from a ceiling or beam; pin the note under it.
- `label` gains the `callout` and `placard` designs and comes from a note: beside an object; pin the note on the object.
- `ticker` gains the `fullColor` and `newsCrawl` designs and comes from two notes: a scrolling LED band between them.
- New `neon` graphic (`glassTube`, `ledFlex`, `bareTube`): words or a shape in wall tubes.
- New `board` graphic (`flipDot`, `splitFlap`, `discWall`): flips to its words; on the wall if pinned on one, else hung.
- New `blade` graphic (`enamelShop`, `lightbox`, `wroughtIron`, `edgeLit`): a sign on a bracket out from a wall.
- New `pylon` graphic (`transitEnamel`, `parkTimber`, `glassSteel`, `digital`): a totem rising from the ground.
- New `marquee` graphic (`theater`, `carnival`, `cagedIndustrial`): bulb letters on a wall that come on, then chase.
- New `screen` graphic (`ledWall`, `bezel`, `crtStack`): the user's clip or picture, frame-exact, on a wall or hung; it lights the scan.
- The new signage kinds and designs draw with Radix on WebGPU in Remotion or HyperFrames only; the classic `sign`,
  `label` and `ticker` still draw in every engine.
- A sign, a board or a screen hangs from what is overhead up to 6 m above the floor at its note (a note clicked on the floor under a ceiling or a deck); `tools/vclear.py --profile` prints the whole height profile the helper reads.
- `gfx-add.mts` sizes lettering (sign, label, blade, board, pylon, marquee) to read from the farthest point it is seen finished and whole on the walk, and warns when a kind's largest size is still too small. A board grows by `scale`, and hung, no lower than 2.1 m over the floor (it warns when it hangs lower at its own size); a
  split-flap board has a row for each line.
- A board pinned where the walk never comes within 6 m (across a platform or a plaza) flips at its t0 and says so; its
  6 m wake would never happen and stopped the film.
- A ticker pinned on two faces of a corner stays at its pins and warns that it cuts into the corner, with the
  distance and the `--set` of `from` and `to` that stand its housing 0.08 m clear of each face.
- Wall pieces use `tools/wallat.py` to measure the wall at the note's point. Pin the note on the wall itself; a piece wider than the flat wall warns and stays where it was pinned. Wall pieces stand at least 0.08 m off the wall.
- `tools/wallat.py` puts `at` on the wall's own splats: a pipe, a lamp or a sign in front of the wall no longer pulls a
  piece 0.2 to 0.45 m off it. It warns when something stands more than 0.05 m out (`clutter` in its JSON), and names
  splats behind the wall (a recess, a window) as behind it. When the splats it kept for the wall stand more than
  0.05 m off their fitted plane (a rough wall, a column's curve, or a conduit, a ledge or a frame close to it), it
  warns that `at` is on their front. `gfx-add` passes wallat's own warnings on as the piece's, once each.
- A film draws at most 8 piece lights; more merge, closest first, and the report names them. Two lights out of each
  other's reach do not merge into a line across the gap: the one that reaches further keeps its light.
- Lit pieces light the scan near them as lights do: the scan's color is multiplied in linear light by the piece's
  irradiance over the place's own, falling with distance (a line light along long pieces) and ending where it falls to
  2 %. Before, it was added to the stored color out to 2 to 7 m, which washed out whole frames (a lightbox) or lifted
  everything evenly. `--debug-opts noSpill=true` renders without it. A piece's shadow no longer dims its own light, and
  a `lightStrip` inscription lights the floor along it a little instead of a pool 2 m round one point.
- Paint from a note reads across the walk toward the walker (it read along the walk, so a `straight` glyph pointed
  to the walker's left): `straight` points ahead, `right` and `left` to the walker's right and left. `gfx-add` measures
  the floor as wide as the words across the walk; lettering longer along the walk than its strip warns with both
  lengths and the capitals that fit, and is not resized. A `--set` that makes the words wider than that floor (a
  larger `cap`, longer `lines`) warns with both widths and the `roadsurface.py` run that measures it again.
- `gfx-add` stopped on uneven ground round a note (a stair head) without a way on; it now offers the walk's floor
  there as `--ground`. A floor piece (arrow, route, paint, dimension, title, pylon) whose measured ground agrees but
  lies over 0.3 m from its pin (stray splats under stairs) also stops, offering `--ground <the pin's height>`.
- `gfx-add` refuses a flag the piece's kind does not take (`--mount` on a title, `--to-note` on an arrow, `--ground` on
  a wall piece or a ticker), as it did `--post` and `--src`; an `--at` piece without `--t0` warns that it starts at 0 s.
- `gfx-add --set` refuses a value of another type than the field's (a word where the field takes a list, a number or
  a point), naming the type, before anything is written.
- With no `--design`, `gfx-add` picks a design the engine draws (a route at a station is `ribbon` on PlayCanvas) and
  names the one that suits the place best.
- `gfx-add` passes roadsurface's warnings on as the piece's, with the `--half` and `--slab` it ran; a lane cut short at
  a level change is a warning. A board or screen note with no point offers `--at <u,v> ... --mount hang` in place of
  the note.
- `gfx-add`'s report checks the capitals of neon, blade, marquee and ticker words too, and how near the walk passes
  every upright piece (a board and a screen too); it prints its checks before the stills render, and a piece never
  wholly in frame reads `never wholly in frame`. The tiles go to `tools/gfxstills.py` in `tools/out/gfx/tiles.json`
  (`--tiles-file`). The light check is taken where a ground piece is in view, and a pair that changes nothing is not
  spent: the next run checks it again.
- Every fitted piece's `flicker` now dips to 0.24 of its steady light (it was 0.44), and `drained` keeps 0.4 of a
  color's saturation (it was 0.6). A flickering `digital` pylon's screen dims with its light, at film time, in the
  same phase and by the same factor.
- A lightbox's face (`sign`, `blade`) is drawn at most 1.3 times the local white, so it no longer blows out to white
  with a bloom over its lettering.
- `gfx-add` fails a piece that is never wholly in frame from its front once finished (a plate seen only from behind
  counted as in frame), and its done tile shows the piece where it first is in frame. A neon's tubes and a marquee's
  bulbs count from either side. A view wake (`wake: { inView: true }`) counts a piece seen from either side, as
  before; only the helper's checks and the reading distance count its front.
- Fitted pieces take the light of the nearest measured white within 20 m. Run `tools/placesheet.py` again on an existing project to record `measured.whites`; without it pieces render as before. `debug.whitePlate` checks the calibration.
- Theme words act on signage (`flicker`, `deadBulbs`, `neglected`, `festive` and the rest); the table is in `guide-graphics-reference.md`.
- `tools/screenframes.py` turns a clip into numbered frames under the project's git-ignored `public/screens/`, resampled to the film's frame rate, so a screen's frame depends on film time alone.
- The neon letters use the Hershey stroke font; its notice is in `NOTICE`.
- The review window takes timeline edits: drop Library items as drafts, drag blocks, then press Submit and tell your agent "do my notes". Claude Code, Codex and Antigravity connect through a bundled MCP server (setup in `review/README.md`), and Undo covers the agent too.
- `guide-graphics.md` is now the short path for adding Library pieces with `node scripts/gfx-add.mts` and `tools/gfxstills.py`; the full reference moved to `guide-graphics-reference.md`.
- The review Library groups Graphics under **Arrows and paths** and **Signage**. Search by family, design name, ID or material.
- Graphics accept a `design` ID. `rankDesigns` suggests designs from the place sheet and theme treatments.
- Graphics can take a `seed` to repeat the same wear and variation across items or projects.
- On upgrade, `tools/engine_sync.py` keeps authored graphics and lists any missing `project`, `theme` and
  `place` fields. Copy their imports and values from the starter's `core/src/gfxItems.ts` to enable project
  seeds, scene themes and the place sheet in the existing film.
- Theme words in `src/scene.json` give fitted graphics treatments such as frost, rust or flickering lights. Each item can override them with `treat`.
- The place sheet (`src/place.json`) records the character of the scan. `tools/placesheet.py` measures its palette, brightness, color temperature and light direction. A side agent fills in descriptions from scouting stills.
- A graphic's `wake` can delay its entrance until the camera comes within a measured distance or brings it into view.
- A graphic can start a companion ripple or dissolve at its anchor, timed to its animation or to a film second.
- Radix on WebGPU fits pieces to the scan's occlusion and depth of field. Use `GFX.fit` to fit the original designs too.
- Fitted surfaces reflect the light at their position and follow nightfall and snow. The `lightTube` arrow and
  `lightStrip` paint light nearby splats. Solid pieces cast contact shadows.
- Routes can draw raised chevrons (`chevronLane`), a sequence of floor lights (`lightPath`) or a worn painted lane (`paintedLane`). The default is `ribbon`.
- The `paint` graphic pours lettering and directional glyphs onto the ground as thermoplastic, spray stencil, inlaid lights or chalk.
- `tools/roadsurface.py` measures the ground and light under paint, cuts out covers and grates, and flags uncertain detections for confirmation.
- The `arrow` graphic drops into view and points toward a room position or the next waypoint in folded metal, light tube or chevron-edge designs.
- Preflight and PlayCanvas name graphics that require Radix. A WebGL2 fallback names the fitted item that needs WebGPU.
- Radix supports 66 displacement pattern IDs and 70 morph masks from Morph Lab by VibrantNebula (MIT).
  The review Library groups modes by family with searchable names, IDs, thumbnails and pasteable examples.
  The developer stills tool can photograph every mode with one load of the project captures.
- Two Morph Lab effects no longer jump in one frame. The volumetric kaleidoscope's extra copies fade in and out with the cue's ramp instead of appearing whole on its first frame, and a morph's edge (and its `fire` or `plasma` tint) fades out over the last fifth of the sweep instead of switching off at the end. Full strength is unchanged.
- The Radix review window uses a smaller reference image for faster 4K playback and redraws paused frames with the project's full settings.
- Radix is updated to commit f8a3c62, which adds app-defined splat projections. The engine now draws splats through its own projection instead of a private Radix setting; pictures are unchanged. Existing projects keep their pinned Radix until you run `python -I tools/engine_sync.py <project>` and `npm install` in the project.
- `SKILL.md` is now a short core (about a third of its old size) that every session reads: the gates, what to read when,
  the working habits and the rules that don't bend. Each stage's steps moved word for word to `stages/0-setup.md` ..
  `stages/6-retro.md`, glide and background to `guide-glide.md` and `guide-background.md`; the render commands are in each
  project's `ENGINE.md` and `TOOLS.md`. Every section heading other files refer to is still in `SKILL.md`.
- `diagnose.md` starts with an index (its first 30 lines): fix sessions read it, search the file for the reviewer's
  words and read only those rows, instead of the whole file.
- `node scripts/gfx-add.mts` runs the tools with the Python that `tools/setup.py` installed (the `venv:` line in
  `projects.local.md`; `--python <path>` overrides it) and stops before writing anything if that Python lacks numpy,
  scipy or Pillow. A second free-placed (`--at`) piece no longer replaces the first, and a film of several places is
  refused before any piece is written.
- The high-res `--version` gate names `youtube4k.py` (HyperFrames and PlayCanvas put `v<N>` in the `--out` name).
  Stage 5 sends a fix that changes the walk back to Stage 2's checks, and says what the diff can cover when a fix
  changes the film's length; `tools/vidqa.py --ref` no longer stops with an error when the two lengths differ.
  `diagnose.md`'s index works in PowerShell and has rows for graphics and gaze-timing notes, and a case it lacks
  goes to `lessons/my-lessons.md` at the retro.
- New films (`RANDOM_DRAWS = "per-event"` in `src/blocking.ts`) draw each step's, pivot's and hand correction's random
  values from the event itself, so a later fix to the walk or a gaze moves the camera only around the fix. Films made
  before keep their motion. Adding the line to an older film changes its motion once, so do that as a version of its
  own, never inside a fix.
- A request held by an agent session that has ended (a resumed or restarted agent) goes to the next session that takes or closes it, with its earlier edits, so one undo still reverts the whole request; the MCP server checks out as it exits, so the handover is at once. A note reopened from the page gets a new undo step when its agent closes it again.

## 1.2.0 (the review window chooses its size and previews other shapes)

- The Radix review window can switch between 720p, 1080p and 4K during playback and preview four frame shapes. Choose **Use this shape** to save the framing for renders.
- The review Render panel uses times and GPU memory measured on Radix (WebGPU) for Radix projects; old Spark projects keep their figures. The 4K disk estimate now assumes 240 Mbit/s, as measured, instead of 120. GPU memory is sampled every 500 ms instead of every 2 s, so a short peak is not missed.
- Every entry in the review window's Library has a picture (ten new ones, rendered on Radix).
- `tools/new_scan.py --from <project>` keeps the scan's calibration (room transform, autofocus, floor maps, exposure, survey viewpoints) when the new project uses the same scan. With a different scan it writes the neutral placeholders as before and warns what to redo.
- The review window's local server tells browsers that no other site may show it inside a frame (`frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN`).

## 1.1.0 (the engine moves to Radix on WebGPU)

- New Remotion and HyperFrames projects draw with Radix on WebGPU. Review playback shows fully sorted frames, and browsers without WebGPU wait for each sort on WebGL2. Large binary PLY scans load in chunks. The PlayCanvas adapter is unchanged. Existing Spark projects still render and open in review. To upgrade one, run `python -I tools/engine_sync.py <project>`, then `npm install` in the project.

- Review window, **Render** button: starts the engine's own preview, 1080p final or native 4K render from the window. Each choice shows its frame size, the file it will write, the expected time, the GPU memory, system memory and disk it needs, and a verdict for this computer (ready, tight, not enough, could not check). The window frees its copy of the scan first, shows progress and time left, and can cancel. Times come from renders already timed on the computer (`review/out/render-history.json`) and from a rule of thumb before that. On an 8.6 million splat Spark scan, an 879-frame preview estimated at 1 to 7 minutes took 2 min 50 s, and its GPU memory estimated at 1.2 GB peaked at 1.4 GB. See `review/README.md` ("Render").
- Review window, **Library** tab: a reference of every effect, graphic inside the scan, portal, way of moving and background the skill has, with settings, defaults read from the code, an example to paste and where the open film uses each one. A project's own timeline rows (`src/reviewMarks.ts`) are listed under "This film". It places nothing and writes no file. See `review/README.md` ("Library").
- Review window: the top bar shows the film's aspect ratio and the size of its final render next to the size the window draws at.
- Film background (`BACKGROUND` in `src/blocking.ts`): flat RGB color (`{ color: [r, g, b] }`) or zenith-to-horizon sky gradient (`{ sky: { top, low } }`) drawn behind empty scan areas (`null` = black), checked by `scripts/fxcheck.mts` (channels 0 to 1, no overlap with a `night` effect's `sky`). Remotion and HyperFrames draw both kinds; PlayCanvas draws flat colors only. The review window flips swatches, custom colors and skies without reloading (`B` flips the last two), saves back to `src/blocking.ts` with **Use for this film**, and pins a `background:` note with **Note it**. See `SKILL.md` ("The background") and `[background]`.
- Glide mode (`MOVE = "glide"` and `GLIDE = { speed, height, ease }` in `src/blocking.ts`): constant-speed camera motion at a fixed height above a smoothed floor, with zero roll, pass-through middle waypoints, no footsteps in `tools/audio.py`, a check (`node scripts/glidecheck.mts`), and display in the review window header and timeline. See `SKILL.md` ("Glide: one constant speed") and `[glide]`.
- Review window: an interactive browser preview for any project's walk, timeline, sound, live reload and pinned notes (`node <skill>/review/review.mts <project>`). Install its packages with `tools/setup.py --review` and check status with `tools/check_env.py`; see `review/README.md`. Measured on a 5 million splat scan: 30 frames a second at 640x360, a paused frame equal to its render, and a walk change shown in about 0.6 s (`lessons/engines.md`, `[review-window]`).

## 1.0.0 (first public release)

- Three engines: Remotion, HyperFrames and PlayCanvas, on Windows and macOS.
- Output shapes: widescreen 16:9 (default), vertical 9:16, square 1:1 and 4:5. `README.md`, "Shape and size", says
  what was checked for each.
- A route check before the first 1080p render: the agent sends a contact sheet and a small draft clip, so you can
  correct the route before the slower render.
- The processes for portals, effects and graphics inside the scan are in `guide-portals.md`, `guide-effects.md` and
  `guide-graphics.md`, read only by films that use them.
- Your own lessons and project record go into `lessons/my-lessons.md` and `my-projects.md`.

**If you used a copy from before this release:**
- The text and the code now use US spelling. In a project's `src/scene.json`, a portal's height is `"center"`; the
  older `"centre"` is still read.
- Lessons a retro added to `lessons/<topic>.md` or `lessons.md` in your copy may conflict when you pull. Move them
  to `lessons/my-lessons.md` (the agent can do it: "move my own lessons to my-lessons.md, then pull").
