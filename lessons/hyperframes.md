# Lessons: the HyperFrames engine

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

### HyperFrames only

The sort retries below apply to older projects that draw with Spark. Current HyperFrames projects wait for Radix to
finish each frame through the seek event's promise. See `adapters/hyperframes/ENGINE.md`. The page's real timers
(`[hf-timers]`) are needed by both.

- **[hf-timers] HyperFrames freezes the page's timers and clock during a render; a sort that reads the GPU needs real ones.**
  Feasibility test, 2026-11-13.
  - Seen: the render hung; the wait for the splat sort never returned.
  - Cause: during a render `setTimeout` and `setInterval` fire only when film time moves on, and
    `performance.now()` returns film time. three.js polls the GPU for Spark's depth read-back with `setTimeout`, so a
    frame that waits for its sort waits for the next seek, and the seek waits for the frame. Frames are also not
    drawn in time order (each worker starts somewhere in the film), and Spark puts off a sort that seems to come
    before its last one, by a timer for the difference.
  - Radix on WebGL2 does the same (24 Dec 2026): it polls for its sort keys with `setTimeout`. The first frame is
    drawn before the timers freeze, so one still rendered and a longer render stopped with "capture_disk stalled:
    no progress for 60000ms (stuck at 1)". WebGPU sorts on the GPU and uses no timer.
  - Rule: before anything loads, give the page back `window.__HF_VIRTUAL_TIME__.originalSetTimeout`,
    `originalClearTimeout`, `originalSetInterval` and `originalClearInterval`. With Spark, also set `spark.lastSortTime = 0` before
    every update (`beforeSortUpdate` in `src/phone.ts`). Draw each frame from its seek time alone: no timer and
    no `requestAnimationFrame` as a clock.
  - *Enforced: `src/hf/app.ts`, `core/test/hfTimers.test.mts`; preflight (it warns for a Radix project without the
    timers, and fails a Spark one).*
- **[hf-gpu] `--start` / `--end` render on a software GPU without saying so.** Feasibility test; confirmed 2026-11-17.
  - With `--browser-gpu --start 0 --end 0.5`, HyperFrames 0.9.41 printed "GPU: browser GPU (forced)" and the page
    still got SwiftShader, a software renderer: not what any master was checked on.
  - Rule: always `--browser-gpu`, never `--start`/`--end`. To render part of a walk, export a shorter track
    (`hf_render.py --frames a-b`). The page reads its WebGL renderer when it starts and stops if it is software: the
    ranged render and a `--no-browser-gpu` render both failed within 10 s, with the reason in the log.
  - *Enforced: the page (`src/hf/app.ts`); `hf_render.py`; preflight (the flags in every script that calls
    `hyperframes render`, and the renderer named in the last render's log).*
- **[hf-sort] Count the frames whose sort did not settle; the count must be zero.**
  - The shared sort wait gives up after 60 tries and draws the frame anyway. That is the one place a render can go
    wrong without a sign, and stop being repeatable.
  - Rule: `waitSorted` reports how it went and the engine counts the misses; `hf_render.py` refuses the file if any
    frame missed. In three full-length renders (5715 frames) none did.
  - *Enforced: `hf_render.py`. (Remotion stops on the unsettled frame too: `[rm-sort]`.)*
- **[hf-telemetry] Turn HyperFrames' telemetry off for every command.**
  - Rule: `HYPERFRAMES_NO_TELEMETRY=1` (and `DO_NOT_TRACK=1`), `HYPERFRAMES_NO_UPDATE_CHECK=1` and
    `HYPERFRAMES_SKIP_SKILLS=1` in the environment of every `hyperframes` call, so nothing about a project leaves
    the machine and nothing is checked or installed in the middle of a render. `hf_render.py` sets them; set
    them yourself for `hyperframes lint`, `doctor` or `snapshot`.
  - *Enforced: preflight (every script that calls `hyperframes render`).*
- **[hf-pin] Pin HyperFrames to an exact version.**
  - The adapter holds a frame until it is drawn through `__HF_VIRTUAL_TIME__`, the `hf-seek` event's `waitUntil` and
    `window.__hf.buildReady`. The last two are in HyperFrames' own notes for 3D pages; the first is not a documented
    interface.
  - Rule: an exact version in `package.json` (0.9.41 as tested). After changing it, repeat the checks in
    `adapters/README.md` ("Proving an adapter") before trusting a render. `hyperframes lint` wants a
    `window.__timelines` registry even in a page with no GSAP timeline; the generated page declares an empty one.
  - *Enforced: preflight (warns on a version range).*
- **[hf-track] The page draws the track, not the walk.**
  - The composition bundles `tools/out/track.json`. Change the walk, the focus or the exposure, and the page draws the
    old one until the track is exported again.
  - Rule: `hf_render.py` exports the track before every render (unless it is given another project's track). The
    track carries the pose checksum that `afdepth.json` has. The page stops on a seek that does not land on a frame of
    the track, and the script refuses a video whose frame count is not the track's.
  - *Enforced: `hf_render.py`; preflight (the checksum against the timeline); the page.*
- **[hf-match] HyperFrames and Remotion draw the same picture, pixel for pixel.** 2026-11-17, on one scan (3.3M splats, SH0).
  - Lossless frames, the same walk in both engines. A 15.4 s test walk (depth of field, a turn, a tilt, a lean):
    every PNG frame identical in every pixel: 461 frames at 1080p final, 461 preview frames, 30 metering frames,
    4 frames at 4K, 2 each at 6K and 8K, and a debug still. A 63.5 s walk with center autofocus, all 1905 frames:
    1904 identical in every pixel, and in the other (frame 594) one value of one pixel one level apart (blue 125 in
    Remotion, 126 in HyperFrames, at x 203, y 922).
  - That one value is not the engines. It repeats: Remotion gives 125 with 1 tab or 3, HyperFrames 126 with 1 worker
    or 3, with its own Chrome (headless shell 152) or Remotion's (158). The cause is where the walker model runs:
    Remotion evaluates it inside Chrome, the track is exported by Node, and the two do not produce the very same
    doubles (98,784 of the walk's 139,065 camera numbers differed, by 1.9e-14 at most; the two Chromes agreed with each
    other on all of them). Once in this walk that was enough to round one color value the other way.
  - Encoded, the whole 63.5 s walk (1905 frames) against its Remotion master, both H.264 at CRF 12: luma PSNR
    median 46.31 dB, lowest frame 43.99 dB. Shifted by one frame either way: median 24.0 dB, and worse than aligned
    on every frame (frames moving under 1 px: 46.8 dB aligned, 39.0 shifted; faster frames: 46.1 and 21.7).
  - Those 46 dB are the two encodes, not the engines: the master against lossless HyperFrames frames measured
    46.3 dB, HyperFrames' own video against the same frames 47.0 dB, and the lowest frame (a fast pan) is also the
    lowest in the master's own encode.
  - Repeatable: two full-length renders were the same file byte for byte, and so was a third with 3 workers.
  - Rule: compare engines on lossless frames (`hf_render.py --png`, `remotion render --sequence
    --image-format=png`). Two encoded videos can only show that nothing is worse than the encodes; when that is all
    there is, report the lowest frames and the one-frame shift by how fast the picture moves.
  - *Enforced: habit (`adapters/README.md`, "Proving an adapter").*
  - Effects travel in the track too (`fx`, and each frame's clock). Fifteen effect frames at 1080p final, covering
    all six kinds and the effects' own glow, were identical in every pixel in both engines (2026-11-19).
- **[hf-workers] Time per frame, and what PNG frames cost.** Same scan, 1080p final, on a large workstation GPU of
  which other idle jobs held half; re-measure on yours.
  - Video: 0.122 s per frame with 1 worker (1905 frames in 233 s), 0.055 s with 3 (104 s). Remotion with 3 tabs and
    PNG frames took 227 s for the same walk. Each worker is its own Chrome holding the whole scan `[concurrency]`.
  - `--png` frames take 0.52–0.57 s each with 1 worker: use them for stills and exact comparisons, not for masters.
  - *Enforced: habit.*
- **[hf-browser] HyperFrames brings its own Chrome and keeps state outside the project.**
  - On its first render it downloaded chrome-headless-shell 152 (270 MB) into the user's cache
    (`~/.cache/hyperframes/chrome`) and rendered with that, although `hyperframes browser path` named the system
    Chrome. It also keeps a history of the composition's small files in `~/.cache/hyperframes/history` (the bundled
    page with its track; the scan is not copied) and writes `.hyperframes/` state with absolute paths into the
    composition folder.
  - Rule: say which Chrome rendered when you report a comparison (`hf_render.py --browser <file>` pins one). The
    generated `hyperframes/` folder stays out of git; the project's `.gitignore` covers it.
  - *Enforced: `.gitignore`; habit.*
