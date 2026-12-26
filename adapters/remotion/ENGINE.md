# Engine: Remotion

This project renders with Remotion (React compositions in headless Chrome). The adapter is thin: the picture is the
shared phone camera (`src/phone.ts`), and each frame's inputs come from the shared sampler (`src/track.ts`) run live
on the walker model. Radix draws the splats on WebGPU. If the browser uses WebGL2, Radix waits for an exact sort
before drawing each frame. `TOOLS.md` lists the shared code and tools.

## The adapter's files

```
remotion.config.ts     1 tab, ANGLE for OpenGL, BT.709 for every render ([colorspace], [concurrency])
src/index.ts, Root.tsx Remotion's entry
src/Composition.tsx    compositions: Walkthrough (1080p), Walkthrough4K/6K/8K, Meter, Preview, Brand, Brand4K, Survey
src/Walkthrough.tsx    joins Remotion's frame clock to the phone camera: frame number, delayRender holds, the scan's URL;
                       builds the graphics inside the scan (src/gfxItems.ts, TOOLS.md) when the project has any
src/Survey.tsx         plain scouting stills from src/generated/survey.json
src/Brand.tsx          the branding layer (title, lower third, end card) with alpha, from src/brand.json; its two fonts
                       are in src/fonts/, so it renders without a network
tools/props_noaudio.json   final mode without audio: every review render and master uses it
tools/youtube4k.py     native 4K/6K/8K render + branding layer + YouTube encodes
```

`SHAPE` in `src/blocking.ts` sizes Walkthrough, Preview, Meter and each Brand composition. Survey uses its own
960×540 scouting view. For a 9:16 film, Walkthrough and Brand are 1080×1920, and their 4K versions are
2160×3840. The upright 4K walk passed the 1080p reference check. In the packaged files, some animated
letter edges on the opening title and end card fell below 36 dB. Inspect those crops separately. The square and 4:5 delivery checks cover 1080×1080 and 1080×1350.

## Commands (run in the project folder; 30 fps; masters are BT.709 through `remotion.config.ts`)

    python -I tools/prio.py -- npx remotion render Preview tools/out/pv.mp4 --codec=h264 --crf=20                  # draft: route check only
    python -I tools/vsheet.py tools/out/pv.mp4 tools/out/pv.png 1.0 0 <seconds>         # contact sheet, 1 s step
    python -I tools/prio.py -- npx remotion render Walkthrough out/<name>_master_v<N>.mp4 --props=tools/props_noaudio.json --codec=h264 --crf=12 --image-format=png   # 1080p final master
    npx remotion still Walkthrough out/f<frame>.png --frame=<frame> --props=<props.json> # a 1080p final still
    npx remotion render Survey tools/out/sv --sequence                                  # scouting views (tools/mkviews.py)
    npx remotion render Meter tools/out/meter.mp4                                       # metering pass for tools/exposure.py
    npx remotion render Brand out/<name>_brand_v<N>.mov --codec=prores --prores-profile=4444 --pixel-format=yuva444p10le --image-format=png
    python -I tools/youtube4k.py --res 4K --version v<N>            # renders Walkthrough4K natively + current mix and subs

- Debug renders take a props file: copy `tools/props_noaudio.json` and add, for example,
  `"debug": { "maxSh": 0 }`, `{ "clear": 16711935 }` (magenta) or `{ "ply": "tinted.ply" }`. The `ply` file must
  be inside `public/`. `"shots": [{ "f": 120 }, { "f": 300, "pupilMm": 0 }]` renders chosen frames as test stills,
  in any order. `{ "noGlow": true }` renders a film without its bloom (a portal's embers, an effect's light:
  `[glow-key]`), `{ "noFx": true }` without its effects, and `{ "noGfx": true }` without its graphics inside the scan.
  For a lighting check, set `debug.pieceLight` to an object with the fitted label's `name`, RGB `color` (three
  channels from 0 to 1), `radius` in meters and numeric `power`. The label face emits that color and lights
  nearby splats as it appears. Enable `GFX.fit` for the label.
  A screen's playback check: `"debug": { "screenTest": { "name": "pattern", "tOn": 2 } }` plays the frames in
  `public/screens/pattern/` (`tools/screenframes.py`; `--test-clip` makes a numbered test pattern) on a plain quad
  0.35 m in front of the lens from film time 2 s; add `at`, `normal` and `w` to stand it in the scan instead. Each
  frame's picture loads under that frame's `delayRender`.
  `"allowSoftwareGpu": true` (top-level or inside `debug`) allows a diagnostic render on a software GPU
  (`[rm-gpu]`). The `Meter` composition has `noFx` built in (`[fx-meter]`).
- A `--sequence` output folder must not have a dot in its name: Remotion takes `out/key_1.5` for a file.
- Every splat composition (`Walkthrough`, `Walkthrough4K`/`6K`/`8K`, `Preview`, `Meter`, `Survey`) checks the GPU
  before loading the scan and stops on a software GPU by default. Pass `--log=verbose` to see the backend,
  software flag and adapter on the `[splat] gpu:` line.
- A film of several places (`TOOLS.md`): every tab loads every place. With the earlier Spark renderer, two
  captures totaling 16M splats rendered with 3 tabs (2589 frames at 1080p in 6 min). Three totaling 25M
  rendered with `--concurrency=1` (about 0.4 s per 1080p frame). The `Survey` composition shows one place
  at a time (`tools/mkviews.py --place`).
- `remotion.config.ts` sets 1 tab, because every tab loads the whole scan into GPU memory. On a card with room, raise
  `Config.setConcurrency` there (it then covers every render, `tools/youtube4k.py` included) or pass
  `--concurrency=<n>` to one render. The frames are the same whatever the count. In the Spark test, 3 tabs
  was fastest on the workstation card `[concurrency]`.
- Remotion bundles everything in `public/`: keep test files out of it before a full render.

## Render a look

Run these from the project folder. The first example reads `src/looks/blue.json` and prints the commands without running them.

    python -I tools/render_look.py blue --choice preview --dry-run
    python -I tools/render_look.py blue --choice final --held
    python -I tools/render_look.py blue --choice 4k --at beat --moment beat=4
    python -I tools/render_look.py ../looks/blue.json --at 4 --out out/blue-sample.mp4

With no timing flags the project fit and `DEFAULT_WHEN` decide when the look starts. A single `--moment beat=4`
starts at that beat. Use `--at 4` for seconds. The command defaults to final and renders the silent walk.
Remotion reads resolved effects and background from a temporary props file. Meter uses `debug.noFx`.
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
