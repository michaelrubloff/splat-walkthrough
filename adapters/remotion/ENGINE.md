# Engine: Remotion

This project renders with Remotion (React compositions in headless Chrome). The adapter is thin: the picture is the
shared phone camera (`src/phone.ts`), and each frame's inputs come from the shared sampler (`src/track.ts`) run live
on the walker model. `TOOLS.md` lists the shared code and tools.

## The adapter's files

```
remotion.config.ts     1 tab, GPU WebGL (ANGLE), BT.709 for every render ([colorspace], [concurrency])
src/index.ts, Root.tsx Remotion's entry
src/Composition.tsx    compositions: Walkthrough (1080p), Walkthrough4K/6K/8K, Meter, Preview, Brand, Brand4K, Survey
src/Walkthrough.tsx    joins Remotion's frame clock to the phone camera: frame number, delayRender holds, the scan's URL;
                       builds the graphics inside the scan (src/gfxItems.ts, TOOLS.md) when the project has any
src/Survey.tsx         plain scouting stills from src/generated/survey.json
src/Brand.tsx          the branding layer (title, lower third, end card) with alpha, from src/brand.json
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
    python -I tools/prio.py -- npx remotion render Walkthrough out/<name>_master_v<N>.mp4 --props=tools/props_noaudio.json --codec=h264 --crf=12 --image-format=png
    npx remotion still Walkthrough out/f<frame>.png --frame=<frame> --props=<props.json> # a 1080p final still
    npx remotion render Survey tools/out/sv --sequence                                  # scouting views (tools/mkviews.py)
    npx remotion render Meter tools/out/meter.mp4                                       # metering pass for tools/exposure.py
    npx remotion render Brand out/<name>_brand_v<N>.mov --codec=prores --prores-profile=4444 --pixel-format=yuva444p10le --image-format=png
    python -I tools/youtube4k.py --res 4K --version v<N>            # renders Walkthrough4K natively + current mix and subs

- Debug renders take a props file: copy `tools/props_noaudio.json` and add, for example,
  `"debug": { "maxSh": 0 }`, `{ "clear": 16711935 }` (magenta) or `{ "ply": "tinted.ply" }`. The `ply` file must
  be inside `public/`. `"shots": [{ "f": 120 }, { "f": 300, "pupilMm": 0 }]` renders chosen frames as test stills,
  in any order. `{ "noGlow": true }` renders a film without its bloom (a portal's embers, an effect's light:
  `[glow-key]`), `{ "noFx": true }` without its effects, `{ "noGfx": true }` without its graphics inside the scan,
  and `{ "sortTries": 0 }` forces an unsettled sort to test `[rm-sort]`. `"allowSoftwareGpu": true` (top-level or
  inside `debug`) lets the page draw on a software WebGL renderer on purpose (`[rm-gpu]`). The `Meter` composition
  has `noFx` built in (`[fx-meter]`).
- A `--sequence` output folder must not have a dot in its name: Remotion takes `out/key_1.5` for a file.
- Every splat composition (`Walkthrough`, `Walkthrough4K`/`6K`/`8K`, `Preview`, `Meter`, `Survey`) stops before
  loading the scan if headless Chrome gets a software WebGL renderer (`[rm-gpu]`), and stops on any frame whose
  splat sort does not settle (`[rm-sort]`), in every film. Pass `--log=verbose` to see the `[splat] gl renderer:`
  line in Remotion's CLI output.
- A film of several places (`TOOLS.md`): every tab loads every place. Two captures of 16M splats in all rendered with
  3 tabs (2589 frames at 1080p in 6 min); three of 25M were rendered with `--concurrency=1` (about 0.4 s per 1080p
  frame; 3 tabs were not tried). The `Survey` composition
  shows one place at a time (`tools/mkviews.py --place`).
- `remotion.config.ts` sets 1 tab, because every tab loads the whole scan into GPU memory. On a card with room, raise
  `Config.setConcurrency` there (it then covers every render, `tools/youtube4k.py` included) or pass
  `--concurrency=<n>` to one render. The frames are the same whatever the count; 3 tabs was the fastest on a
  workstation card `[concurrency]`.
- Remotion bundles everything in `public/`: keep test files out of it before a full render.
