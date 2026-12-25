# Engine: PlayCanvas

This project renders with the PlayCanvas engine (MIT), which is its own splat renderer: it replaces Spark, so this is
the one engine whose picture is not the other two's pixel for pixel (`[pc-match]` has the measured differences). What
it shares with them is the camera: the track (`tools/out/track.json`), the phone's sensor and image-processing passes
(`src/camera-sim.ts`, the same shader text) and the phone's constants. `TOOLS.md` lists the shared code and tools.

## The adapter's files

```
src/pc/app.ts           the page: PlayCanvas's splat renderer set up so a frame depends only on its number (CPU sort,
                        a forced sort and a wait per frame: [pc-sort]), the capture and its sky file ([pc-sky]), the
                        reference render, the two phone passes, the read-back. Stops on a software GPU ([pc-gpu])
src/pc/splat-shader.ts  the two edits to PlayCanvas's splat shader: depth of field per splat ([pc-dof]) and a splat
                        radius cap that grows with the output width ([pc-radius]). Each throws if its stock line is gone
src/pc/portal-scope.ts  checks the film, ring look, resolution and depth-of-field mode
src/pc/portal-scene.ts  loads the two captures into layers and applies their placement and the frame's portal state
src/pc/portal-shader.ts edits the splat shader for the disc, peel, sparks and surface light using src/portalMath.ts
src/pc/portal-sort.ts   updates the sort keys and bounds and returns the allocation version the page waits for
src/pc/portal-glow.ts   extracts and blurs the bright ring, then adds its glow before the white clamp
src/pc/fx-scope.ts      checks one-place effects scope, resolution, depth-of-field mode and portal/graphics guards
src/pc/fx-scene.ts      loads the capture in PLY order, procedural stars/snowflakes, sky backdrop and shared bloom
src/pc/fx-shader.ts     edits the splat shader for capture, sky-file and procedural effects using src/fxMath.ts
src/pc/fx-sort.ts       updates CPU sort keys and bounds for moving capture effects and active procedural clouds
src/pc/phone-values.ts  the phone's derived numbers (reference view, pass uniforms, aperture, radius cap): the same
                        formulas as src/phone.ts, which is Spark code and is not loaded here
src/pc/gfxPc.ts         the graphics inside the scan (src/gfxItems.ts) as opaque, depth-writing PlayCanvas meshes, built
                        from the core's src/gfxPlan.ts and src/gfxLook.ts ([pc-gfx])
src/pc/gfxTickerPc.ts   the LED ticker for src/pc/gfxPc.ts: per-LED cells, module power-on with flicker, dead and weak
                        LEDs, seams, housing and the sub-pixel filtered average ([gfx-led])
scripts/pc-render.mts   builds the page (tools/out/playcanvas/), serves it with the scan, its sky and the track,
                        drives a headless Chrome, receives the frames, encodes and checks them
scripts/pc-portal-check.mts  preflight's live check against src/pc/portal-scope.ts
scripts/pc-fx-check.mts      preflight's live check against src/pc/fx-scope.ts
scripts/portalmath-check.mts GPU vs CPU center check for src/portalMath.ts
scripts/fxmath-check.mts     GPU vs CPU center and visibility check for src/fxMath.ts
tools/pc_render.py      export the track, then scripts/pc-render.mts: the only way renders are made
.puppeteerrc.cjs        puppeteer downloads only the headless Chrome it is pinned to
```

`src/phone.ts`, `src/portalFx.ts` and `src/fxlib.ts` (the three.js + Spark renderer and its wrappers over
`src/portalMath.ts` and `src/fxMath.ts`), `src/gfx.ts` and `src/gfxTicker.ts` (the Spark engines' graphics) come with
the core and are not used here; `tsconfig.json` leaves them out.

The track takes its shape and lens from `src/blocking.ts`. Use a named size such as `--res 4K` to keep that
shape. At 9:16 the default master is 1080×1920 and 4K is 2160×3840. A 15-frame upright 4K clip measured
35.39 dB against its 1080p reference. The same frames measured 33.90 dB in widescreen. Inspect the worst
crops when the 36 dB check fails.
Square and 4:5 framing were checked with one still each.

## Commands (run in the project folder; 30 fps; masters are BT.709)

    python -I tools/pc_render.py --out tools/out/pv.mp4 --res preview --mode meter --crf 20       # draft: route check only
    python -I tools/vsheet.py tools/out/pv.mp4 tools/out/pv.png 1.0 0 <seconds>                # contact sheet, 1 s step
    python -I tools/pc_render.py --out out/<name>_master_v<N>.mp4                               # 1080p final master (CRF 12)
    python -I tools/pc_render.py --out out/f<frame> --frames <frame>-<frame> --png              # a 1080p final still
    python -I tools/pc_render.py --out out/<name>_shot.mp4 --frames 345-464                     # a stretch of the walk
    python -I tools/pc_render.py --out tools/out/meter.mp4 --res meter --mode meter             # metering pass for tools/exposure.py
                                                                                                # a film with effects: add --debug-opts noFx=true
    python -I tools/pc_render.py --out out/<name>_v<N>_master_4k.mp4 --res 4K --crf 10  # one-place 4K master (use --res 6K or --res 8K for larger tiers)

- Depth of field: `--dof splat` (the default) is the shared camera's, per splat and in sort order. `--dof post` is
  PlayCanvas's own post-process depth of field (CameraFrame): a different look, for comparison only `[pc-dof]`.
  `--dof off` renders everything sharp.
- Diagnostics: `--debug-opts clear=16711935` (magenta behind the splats), `minAlpha=<n>`, `splatWhite=true`,
  `noGfx=true` (without its graphics inside the scan), `noFx=true` (without effects, keeping a night's daytime sky
  backdrop), `noGlow=true` (without bloom); several with commas. `--cap stock` gives PlayCanvas's fixed
  1024 px splat cap `[pc-radius]`; `--over-white keep` leaves colors above white in the reference render
  `[pc-white]`.
- Another project's walk, without touching that project (for example a Remotion project's, to compare the engines):

      node scripts/export-track.mts --from <project folder> --out tools/out/track_other.json
      python -I tools/pc_render.py --out out/other.mp4 --track tools/out/track_other.json

  The track carries the lens, look and place transforms. Link each named capture in this project's `public/`
  under its track filename. For a single place with a sky file, link the sky there too (`tools/addplace.py --sky`).
  A missing file stops the render.
- `scripts/pc-render.mts` refuses to keep a render that ran on a software GPU, drew a frame before its splat sort had
  settled, or has a different number of frames than the track. The log is `tools/out/pc_render.log`; every frame's
  SHA-256 is in `tools/out/pc_frames.sha256` (two renders of one walk give the same list: `[pc-match]`).
- One browser renders the whole film; there is no `--workers` yet.

## Rules for this engine (the skill's `lessons/playcanvas.md`, the `[pc-…]` tags)

- Render only through `tools/pc_render.py`. It exports the track again `[engine-track]`, and the driver holds the
  render to its checks.
- `playcanvas` and `puppeteer` are pinned to exact versions in `package.json` `[pc-pin]`: PlayCanvas is the renderer,
  and the adapter edits its splat shader and reads its sort state, neither of which is a public interface. After
  changing either version, run the checks in the skill's `adapters/README.md` ("Proving an adapter").
- The page renders with WebGL2, not WebGPU `[pc-webgl2]`, with the CPU sort, the "large" data format, tone mapping
  off and `colorUpdateAngle` 0 `[pc-sort]` `[pc-settings]` `[pc-gamma]`. Preflight checks each of these in the code and
  in the last render's log.
- Expect this engine's picture to differ a little from the other two `[pc-match]`. Compare engines on lossless frames
  in meter mode; never adjust a setting to make a comparison pass.
- In a one-place film a sky file (`"sky"` in `src/scene.json`, from `tools/addplace.py --sky`) is drawn with the capture, as the Spark
  engines draw it: a second splat set with the same transform, sorted with the capture as one set, with the same
  depth of field `[pc-sky]`. A street scan that comes with a sky file needs it linked here too, or the sky is black.
- Graphics inside a single scan (SKILL.md "Graphics inside the scan"; experimental): `src/gfxItems.ts` as in the other
  engines, drawn by `src/pc/gfxPc.ts` and `src/pc/gfxTickerPc.ts` `[pc-gfx]`. All six kinds (signs, labels on a rod or
  post, dimensions, titles, routes and LED tickers) were proved against Remotion on one street scan (at 1080p, 4K and
  8K, with `textured: true` and `false`, `until`, and `--mode meter` with `tools/exposure.py`): same place, size,
  text, hiding, animation, power-on flicker, dead LEDs and sub-pixel filtered average; a frame alone equals the same
  frame of a run; no items (or `noGfx=true`) gives the frames of before, byte for byte. `scripts/export-gfx.mts` and
  `tools/gfxcover.py` work here as in the other engines. In `--dof splat` the items stay sharp, as in the Spark
  engines; `--dof post` blurs them with the scan by their depth, colors unchanged. Untested: see-through or glowing
  parts.

## Films of two places

Use two captures, one link with the starter ring look, and `--dof splat`. The page uses the track's place and
ring state at each frame, including the crossing. The final render supports up to 7680x4320. The usual
320-pixel-wide `--mode meter` pass feeds `tools/exposure.py`.

Run `node scripts/portalcheck.mts` to check the crossing. Pass the planned `--width`, `--height` and `--dof`
to preflight when checking a nondefault render. Preflight refuses extra places or links, custom ring looks,
sky files, graphics, effects, other depth-of-field modes and sizes above the limit. When changing the portal
equations, run `node scripts/portalmath-check.mts` in the installed project to compare the shader and CPU centers.

On the 1,810-frame reference walk the 1080p render took 0.464 s/frame. Every frame repeated in shuffled order.
The opening disc measured 28.75 dB against Spark, with a slightly whiter rim. Seven final-mode poses at 7680x4320 measured 29.89 to 35.33 dB over the
whole frame. Frame 75 repeated alone in a fresh process. The full 4K final took 0.727 s/frame
and all 1,810 frames repeated in shuffled order. See `[pc-places]` for the method.

## Effects in one-place films

One-place films (with or without a sky file) support all six effect kinds in `src/blocking.ts` (`dissolve`, `scan`,
`night` with color pick, stars and sky backdrop, `snow` with settling, haze and falling flakes, `unroll`, and
`ripple`) and `FX_LOOK` (`glow`, `glowKey`) using `--dof splat` or `--dof off`, up to 7680x4320. For the metering
pass run `--res meter --mode meter --debug-opts noFx=true` (which keeps a night item's daytime sky backdrop).

Run `node scripts/fxcheck.mts` and preflight (passing `--dof`, `--width` and `--height` for nondefault renders).
Preflight and the page refuse effects in a multi-place or portal film, effects combined with graphics inside the scan
(`src/gfxItems.ts`), `--dof post`, sizes above 7680x4320, `place !== 0` and unknown kinds (`[pc-fx]`). When changing
`src/fxMath.ts`, run `node scripts/fxmath-check.mts` in the installed project to verify GPU vs CPU centers and
visibility rules.

Proved against Remotion on one street scan (10.9M splats): 19 frames covering all six effects at 1080p measured
27.36 to 46.91 dB (median 32.13 dB, against 29.38 dB on the bare scan), repeated 19/19 in shuffled order and matched
isolated single frames; 4 active 4K frames measured 34.15 to 46.59 dB and repeated 4/4 in shuffled order; `--dof off`
(3 frames) and a separate sky PLY (`night` and `snow`, 3 frames) repeated in shuffled order; a 779-frame `noFx=true`
metering pass agreed with the walk's exposure curve within 0.027 stops mean (0.082 max); a 3 s `dissolve` clip
passed `shotqa.py` with 0 pops; and films without effects matched earlier baselines byte for byte. Untested: 6K and 8K
effects, whole-walk effects renders, and other scans. See `[pc-fx]` for details.

## Not in this adapter yet

- PlayCanvas draws a flat `BACKGROUND.color`. Use the Remotion or HyperFrames engine for `BACKGROUND.sky`.
- **Survey views** (Stage 1 scouting stills from `tools/mkviews.py`) and **the branding layer**: no PlayCanvas page
  for them. `tools/mixvo.py --brand` takes any ProRes 4444 layer of the film's length.
- **YouTube packaging** (`youtube4k.py`): render the high-res master with the command above; the encode with the
  mix and subtitles is not scripted here.
- **Several browsers at once** (`--workers`), an alternative scan for A/B tests (`debug.ply`), and `maxSh` (PlayCanvas
  bakes view-dependent color into its work buffer; there is no switch for the spherical-harmonics degree).
- **WebGPU.** The page would need the two phone shaders in WGSL, a second copy that could drift from the core's.

## Render a look

Run these from the project folder. The first example reads `src/looks/blue.json` and prints the commands without running them.

    python -I tools/render_look.py blue --choice preview --dry-run
    python -I tools/render_look.py blue --choice final --held
    python -I tools/render_look.py blue --choice 4k --at beat --moment beat=4
    python -I tools/render_look.py ../looks/blue.json --at 4 --out out/blue-sample.mp4

With no timing flags the project fit and `DEFAULT_WHEN` decide when the look starts. A single `--moment beat=4`
starts at that beat. Use `--at 4` for seconds. The command defaults to final and renders the silent walk.
The command exports a fitted track and passes it to `tools/pc_render.py --track`. Meter uses `--debug-opts noFx=true`.
PlayCanvas accepts one place without in-scan graphics or pattern effects. The resolver checks support before export.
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
