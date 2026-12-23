# Engine adapters

A project made by `tools/new_scan.py` is the shared core (`core/`) with one adapter from this folder laid over it.
The core decides what the film looks and sounds like. An adapter only decides how frames get drawn on a clock,
captured and encoded.

| Adapter | Engine | Status |
|---|---|---|
| `remotion/` | Remotion (React compositions in headless Chrome) | complete; the default |
| `hyperframes/` | HyperFrames (HTML compositions in headless Chrome) | walk at any size, preview, metering, stills; gaps in its `ENGINE.md` |
| `playcanvas/` | PlayCanvas (its own splat renderer, in headless Chrome) | single-place walk at any size, graphics, one-place effects (`dissolve`, `scan`, `night`, `snow`, `unroll`, `ripple`, proved through 4K, metering with `noFx=true`), and preview. Two places joined by one starter ring support a 4K final walk, stills up to 7680x4320 and metering at 320x180. See `[pc-match]`, `[pc-places]` and `[pc-fx]` for measured differences and limits |

## What the core gives an adapter

| Core file | What an adapter uses it for |
|---|---|
| `src/track.ts` | `frameInputs(frame, motion, cam, exposure, filmAt, withClock)`: everything one frame needs (stabilized pose at mid-readout, the 16 raw orientations for rolling shutter and motion blur, focus, pupil, exposure; in a film with portals, which place the lens is in and how far open the ring is). `PHONE`: the phone's constants. The `Track` and `FilmDef` types |
| `src/fxState.ts` | for a film with effects: `FX` (each effect in world points and seconds) and `FX_CLOCK` (true: pass it to `frameInputs` so each frame carries the film's clock). `FX` is undefined for a film with none. A track-driven engine gets the same from the track's `fx` and each frame's `t` |
| `src/portalState.ts` | for a film of several places: `FILM` (the places' files and matrices, the portals, their clocks and look) and `FILM_AT` (the state sampler for `frameInputs`). `FILM` is also present for a sky file, a custom far plane or float splats. Only portals need `FILM_AT`. A track-driven engine gets the same from the track's `film` and each frame's `film` |
| `src/portalMath.ts` | Portal shader functions, the CPU center evaluator used for sorting, and glow settings |
| `src/fxMath.ts` | Effect shader functions (`dissolve`, `scan`, `night`, `snow`, `unroll`, `ripple`, sky backdrop), float32 CPU center evaluators for a CPU sorter, and `scripts/fxmath-check.mts` to verify GPU/CPU agreement |
| `scripts/export-track.mts` | writes `tools/out/track.json`: `frameInputs` for every frame, the constants, and the capture → world transform (as scale/rotation, and as a quaternion and a 4×4 matrix for engines that are not three.js) |
| `src/phone.ts` | Remotion and HyperFrames use `getEngine` and `renderFrame(engine, inputs, mode)` to draw with Radix. This file handles the per-frame sort, depth of field with the sharp zone and the two phone passes. |
| `src/camera-sim.ts` | the sensor and ISP shaders (GLSL ES 3.00) |
| `tools/`, the other `scripts/` | survey, checks, sound, voice, subtitles, mix, share copy: none of them knows the engine. They read `tools/out/timeline.json` and the finished video |

## What an adapter must do

1. **Turn the engine's clock into a frame number** and draw that frame with the core: either bundle `src/motion.ts`
   and call `frameInputs` live (Remotion), or read `tools/out/track.json` (HyperFrames). Never re-derive the camera.
2. **Hold the capture until the frame is on the canvas.** Wait for `renderFrame` to finish. Remotion uses
   `delayRender` and HyperFrames uses `waitUntil`. Radix sorts each frame on WebGPU. On WebGL2 it waits
   for the exact sort before drawing.
3. **Serve the scan** (the project's `public/scene.ply` hard link, or another link to the same file) and pass the
   scene transform and the phone's constants to `getEngine`. For a film of several places, serve every file the
   film names and pass `film` and `fileUrl` as well; `renderFrame` then draws the places and portals by itself.
   For a film with effects pass `fx` too (`src/fxState.ts` `FX`, or the track's); an adapter with its own renderer
   either implements the shared `src/fxMath.ts` equations and CPU sort centers (PlayCanvas, for one-place films:
   `[pc-fx]`) or stops on any track or scope it does not support.
4. **Encode BT.709** and write it into the H.264 stream (`[colorspace]`, `[tags]`).
5. **Fail loudly**: a software GPU, a sort that never settled, or a frame count that differs from the
   track must stop the render, not produce a file.
6. **Bring its checks**: a block in `tools/preflight.py` for what code can verify, and tagged lessons in its own
   file, `lessons/<engine>.md`, each with its line in the `lessons.md` index.
7. **Keep to its own paths**, so the core stays the same in every project: adapter files are listed in its
   `ENGINE.md`. `new_scan.py` copies `core/` first and the adapter second.

## Proving an adapter

The picture of a new adapter is checked against an existing one, on a walk with depth of field, turns and stops:

1. a few seconds with strong depth of field first (a short track: `export-track.mts --frames a-b`);
2. the whole walk, compared frame by frame with the other engine's master: per-frame luma PSNR, the worst frames and
   not only the median (`[dips-not-mean]`);
3. the same comparison shifted by one frame either way, reported separately for moving and standing stretches (while
   the camera stands, neighboring frames differ only in grain, so a shift costs little there);
4. two renders of the same walk compared byte for byte, and one with several workers;
5. the count of sorts that did not settle (it must be zero).

`[hf-match]` in `lessons/hyperframes.md` has the numbers the HyperFrames adapter reached (lossless frames identical, but for one
color value in 1905 frames that traces to the camera numbers being computed in Node for one engine and in Chrome for
the other). A change to the core that is not meant to
change the picture is proved the other way round: the same frames before and after, compared exactly (`[same-frames]`).

A proof needs a project per engine and often per variant. Make them with `new_scan.py --install`, so they share
one install, write frames to one folder per run and reuse its name on a rerun, and when the numbers and a few stills
are recorded, delete the scaffolds: `python -I tools/clean.py --under <proof folder>` lists what they hold
(`[project-disk]`).

## The PlayCanvas adapter: an engine with its own renderer

Remotion and HyperFrames share the same Radix page in `src/phone.ts`. Each supplies its own clock and capture.
PlayCanvas draws the splats itself, so `adapters/playcanvas` brings its own page, capture and encode. It shares
the parts of the core that describe the film independently of how the splats are drawn.

**Shared with the other engines**
- `tools/out/track.json`: poses, raw orientations, focus, pupil, exposure, the phone's constants and the scene
  transform (PlayCanvas shares three.js's conventions: right-handed, +Y up, the camera looks down −Z).
- `src/camera-sim.ts`: the sensor and image-processing shaders, as they are. The page renders with WebGL2 so the same
  GLSL runs (`[pc-webgl2]`); one line, the shaders' own output declaration, is swapped for PlayCanvas's.
- every tool that reads the timeline or a finished video.

**The adapter's own** (`adapters/playcanvas/ENGINE.md`)
- the splat renderer's set-up, and the wait that makes a frame depend only on its number (`[pc-sort]`,
  `[pc-settings]`);
- depth of field per splat and the radius cap, as edits to PlayCanvas's splat shader (`[pc-dof]`, `[pc-radius]`);
- the capture (frames over a WebSocket, `[pc-transport]`) and the encode (H.264, CRF, BT.709 in the stream);
- the graphics inside the scan as PlayCanvas meshes, from the core's `src/gfxPlan.ts` and `src/gfxLook.ts` (`[pc-gfx]`);
- one-place effects from `src/fxMath.ts` (`src/pc/fx-scope.ts`, `fx-scene.ts`, `fx-shader.ts`, `fx-sort.ts`, `[pc-fx]`).

**Repeated from `src/phone.ts`, and still to move into the core.** `src/pc/phone-values.ts` holds the reference
view, the two passes' uniform values, the aperture formula and the radius cap as pure functions. `src/phone.ts` has
the same formulas inline, so today they exist twice. The next step is one engine-neutral core file that both import;
it changes `src/phone.ts`, so it needs the `[same-frames]` proof for Remotion and HyperFrames.

**Proving it** is not the pixel comparison above: two splat renderers do not draw the same picture. What is exact is
the camera, so that is what is checked exactly; the picture is measured and reported (`[pc-match]`):
1. framing offset in pixels against another engine's lossless frames (phase correlation; it should be 0.0);
2. frame alignment: the same comparison one frame early and one frame late must be clearly worse on every frame;
3. two renders of the same walk compared frame by frame (SHA-256), and once more in a shuffled order
   (`pc-render.mts --recheck`); the count of sorts that did not settle (zero);
4. the picture, in meter mode so that grain and sharpening do not hide it: luma PSNR, mean color difference,
   highlights. Find the cause of each difference with one switch at a time (`--over-white`, `--dof off`,
   `--debug-opts`), and report it. Never adjust a renderer setting to make this comparison pass;
5. close-ups at 6K and 8K with magenta behind the splats, against the same poses at 1080p (`[pc-radius]`).

**Two places joined by one starter ring.** The page serves each capture under the filename in the track and
uses its matrix to place it in the scene. The far layer draws first. Fragment depth cuts the disc so nearby
geometry can hide the opening and rim. The splat shader applies the peel, sparks and surface light. A
half-float bright pass and blurs add the glow before the white clamp.

The CPU sorter uses the shared portal evaluator for the drawn centers of visible splats and sparks. A fully
faded peel keeps its captured key, which keeps its continued fall out of the sort bounds. Each layer must
finish sorting the current centers at the current pose before the driver can keep the frame.

The adapter accepts per-splat depth of field in final and meter modes up to 7680x4320. Preflight refuses
additional places or links, custom ring looks, sky files, graphics, effects and other depth-of-field modes in
portal films. All 1,810 frames of the 1080p test repeated in shuffled order. The opening-disc comparison with
Spark measured 28.75 dB over 37 frames. The PlayCanvas rim looked slightly whiter (`[pc-places]`). Seven final-mode poses settled at
3840x2160, 6144x3456 and 7680x4320. The isolated 8K open frame matched the pose run. All 1,810 frames of the 4K final walk repeated
in shuffled order.

## The next engine

A fourth engine is one of two kinds. If it can host a three.js page, it is a clock and a capture around
`src/phone.ts`: follow `adapters/hyperframes`. If it brings its own splat renderer, follow `adapters/playcanvas`:
share the track and the two pass shaders, repeat nothing else, and find out first whether its sort repeats, whether
it keeps colors above white, how it caps a splat's size, and whether depth of field can go into its splat shader.
