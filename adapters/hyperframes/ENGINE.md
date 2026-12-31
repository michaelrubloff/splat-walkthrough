# Engine: HyperFrames

This project renders with HyperFrames (an HTML composition in headless Chrome, Apache 2.0). The adapter is thin: the
picture is the shared phone camera (`src/phone.ts`, the same file a Remotion project has), and the camera comes from
the shared track (`tools/out/track.json`). Radix sorts the splats on WebGPU for each frame. If the browser uses
WebGL2, it waits for an exact sort before drawing. `TOOLS.md` lists the shared code and tools.

## Loading large scans

Add `--scan-workers 4` to `node scripts/hf-build.mts` to try four parallel PLY readers shared across the film.
The render launcher rebuilds the composition. Pass the same option to `python -I tools/hf_render.py` on each run.
Each browser gets its own pool. Leave `--workers` at one when measuring memory or startup.
The builder accepts 1 through 8 workers and bundles the decoder in `assets/scan-worker.js`. Use a local HTTP
server with byte ranges. If workers cannot start or the server lacks ranges, the engine falls back to streaming.
Higher counts can increase peak memory. Omit the flag and rebuild to return to the original single-stream reader.

## The adapter's files

```
src/hf/app.ts          joins HyperFrames' seek events to the phone camera: time -> track frame, the ready promise,
                       and the check for a hardware GPU ([hf-gpu])
                       builds the graphics inside the scan (src/gfxItems.ts, TOOLS.md) before the first seek
src/hf/track.d.ts      the type of the bundled track
scripts/hf-build.mts   builds hyperframes/: index.html (size, length and frame rate from the track), assets/app.js
                       (the page, bundled with the track) and assets/scene.ply (a hard link to public/scene.ply; a
                       film of several places gets a link for every place's file); assets/fonts/ holds the licenses of
                       the fonts inside app.js: keep it with the folder
tools/hf_render.py     export the track, build, render, check, tag BT.709: the only way renders are made
hyperframes/           generated; never edit it, never commit it (it holds a link to the scan and HyperFrames' state)
```

The track takes its shape and lens from `src/blocking.ts`. Use a named size such as `--res 4K` to keep that
shape. At 9:16 the default master is 1080×1920 and 4K is 2160×3840. The upright 4K comparison used a 15-frame clip. Square and 4:5 framing were checked with one still each.

## Commands (run in the project folder; 30 fps; masters are BT.709)

    python -I tools/hf_render.py --out tools/out/pv.mp4 --res preview --mode meter --crf 20       # draft: route check only
    python -I tools/vsheet.py tools/out/pv.mp4 tools/out/pv.png 1.0 0 <seconds>                # contact sheet, 1 s step
    python -I tools/hf_render.py --out out/<name>_master_v<N>.mp4                               # 1080p final master (CRF 12)
    python -I tools/hf_render.py --out out/f<frame> --frames <frame>-<frame> --png              # a 1080p final still
    python -I tools/hf_render.py --out out/<name>_shot.mp4 --frames 345-464                     # a stretch of the walk
    python -I tools/hf_render.py --out tools/out/meter.mp4 --res meter --mode meter             # metering pass for tools/exposure.py
                                                                  # a film with effects: add --debug-opts noFx=true
    python -I tools/hf_render.py --out out/<name>_v<N>_master_4k.mp4 --res 4K --crf 10  # native 4K master (use --res 6K or --res 8K for larger tiers)

- To test the WebGL2 fallback on a WebGPU machine, use `--debug-opts backend=webgl2` (Remotion props: `"debug": { "backend": "webgl2" }`).
- Diagnostics: `--debug-opts maxSh=0`, `clear=16711935` (magenta behind the splats), `noDof=true`, `minAlpha=<n>`,
  `noGlow=true` (a film without its bloom, `[glow-key]`), `noFx=true` (a film without its effects: add it to the
  metering render, `[fx-meter]`), `noGfx=true` (without its graphics inside the scan); several with commas.
- For diagnostic compositions, the page config accepts `debug.pieceLight` with a fitted label's `name`,
  RGB `color`, `radius` in meters and numeric `power`. The label face emits light onto the nearby scan.
  A debug option whose value parses as JSON passes as JSON, so objects go on the command line too:
  `--debug-opts 'pieceLight={"name":"beam","color":[1,0.8,0.5],"radius":2,"power":3}'`, or the calibration plate
  `--debug-opts 'whitePlate={"at":{"u":1,"v":2,"y":0.1}}'` (guide-graphics-reference.md). In PowerShell 5.1 write each
  `"` inside the JSON as `\"`, or the quotes are stripped and the option is lost (hf-build prints a warning).
- A screen's playback check: `--debug-opts 'screenTest={"name":"pattern","tOn":2}'` plays the frames in
  `public/screens/pattern/` (`tools/screenframes.py`; `--test-clip` makes a numbered test pattern) on a plain quad
  0.35 m in front of the lens from film time 2 s; add `"at"`, `"normal"` and `"w"` to stand it in the scan instead.
  hf-build links `public/screens/` into `hyperframes/assets/screens/`; each frame's picture is loaded inside the seek's
  `waitUntil`, so a frame rendered alone equals the same frame in a run.
- A film with effects (SKILL.md "Effects") renders like any other. The track carries the effects and each frame's
  clock. In the earlier Spark test, fifteen effect stills covering all six kinds matched Remotion's in every pixel.
- A film of several places joined by portals renders like any other: the track carries the places, the portals,
  their clocks and look, and each frame its own state (`[hf-places]`: four stills matched Remotion's in every pixel).
- `--workers <n>` renders with n browsers; each loads the whole scan on the GPU `[concurrency]`. The frames are the
  same whatever the count `[hf-match]`.
- Another project's walk, without touching that project (for example a Remotion project's, to compare the engines):

      node scripts/export-track.mts --from <project folder> --out tools/out/track_other.json
      python -I tools/hf_render.py --out out/other.mp4 --track tools/out/track_other.json

  The track carries that project's lens, look and scene transform. The scan is still this project's
  `public/scene.ply`: it must be the same capture.
- The page waits for Radix to finish each frame before HyperFrames captures it. `tools/hf_render.py` checks
  the hardware GPU report and the frame count. Read `[splat] gpu:` in `tools/out/hf_render.log` for the backend and adapter.

## Rules for this engine (the skill's `lessons/hyperframes.md`, the `[hf-…]` tags)

- Render only through `tools/hf_render.py`. It turns HyperFrames' telemetry off `[hf-telemetry]`, forces the hardware
  GPU and never passes `--start`/`--end` `[hf-gpu]`, and re-exports the track `[hf-track]`.
- `hyperframes` is pinned to an exact version in `package.json` `[hf-pin]`. After changing it, run the checks in the
  skill's `adapters/README.md` ("Proving an adapter") before trusting a render.
- Every frame is drawn from its seek time alone; nothing in the page may use a timer or `requestAnimationFrame` as a
  clock `[hf-timers]`.

## Not in this adapter yet

- **Survey views** (Stage 1 scouting stills from `tools/mkviews.py`): no HyperFrames composition for them.
- **The branding layer** (title, lower third, end card with alpha): `tools/mixvo.py --brand` takes any ProRes 4444
  layer of the film's length, so it can be made as its own HyperFrames composition from `src/brand.json`.
- **YouTube packaging** (`youtube4k.py`): render the high-res master with the command above; the encode with the
  mix and subtitles is not scripted here.
- **An alternative scan for A/B tests** (`debug.ply`) and audio inside the render: the mix is always `tools/mixvo.py`.

## Render a look

Run these from the project folder. The first example reads `src/looks/blue.json` and prints the commands without running them.

    python -I tools/render_look.py blue --choice preview --dry-run
    python -I tools/render_look.py blue --choice final --held
    python -I tools/render_look.py blue --choice 4k --at beat --moment beat=4
    python -I tools/render_look.py ../looks/blue.json --at 4 --out out/blue-sample.mp4

With no timing flags the project fit and `DEFAULT_WHEN` decide when the look starts. A single `--moment beat=4`
starts at that beat. Use `--at 4` for seconds. The command defaults to final and renders the silent walk.
The command exports a fitted track and passes it to `tools/hf_render.py --track`. Meter uses `--debug-opts noFx=true`.
A changed background needs one metering pass, cached in `tools/out/looks/<id>.exposure.json` until the walk,
background or scan stamps change. The film's `src/generated/exposure.json` stays untouched. Dry runs show the
conditional metering steps because deciding whether they apply requires running the project resolver.

Each look numbers its outputs separately. Preview uses `review/out/<project>_<id>_preview_v<N>.mp4`,
final uses `out/<project>_<id>_master_v<N>.mp4` and 4K uses `out/<project>_<id>_v<N>_master_4k.mp4`.
Choose a new `.mp4` for `--out`. The command refuses existing outputs.

The command runs in the foreground until the video is done, prints the engine's own output and returns its exit status
if a step fails. Start a long render detached from the terminal or agent session, as with the film's own render command.
From the project folder, with the program and its arguments in place of `<program>` and `<arguments>`:

    Start-Process <program> '<arguments>' -WindowStyle Hidden -RedirectStandardOutput tools/out/render.log -RedirectStandardError tools/out/render.err.log   # Windows, PowerShell
    nohup <program> <arguments> > tools/out/render.log 2>&1 &                            # macOS and Linux
