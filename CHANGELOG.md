# Changelog

What each version of the skill changed, newest first, and anything you have to do after updating. Versions are git
tags (`v1.0.0`): `git describe --tags` in the skill folder says which one you have, and `git checkout v1.0.0` goes
back to one. A film keeps the code it was made with, in its own project folder, so updating the skill never changes
a film that already exists.

To update: `git pull` in the skill folder. Your own lessons and project record are in files this repository never
ships (`lessons/my-lessons.md`, `my-projects.md`, `projects.local.md`), so they do not conflict.

## Unreleased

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
