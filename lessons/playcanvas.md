# Lessons: the PlayCanvas engine

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

### PlayCanvas only

PlayCanvas is the one engine that brings its own splat renderer. The camera is shared (the track, the phone's two
passes, its constants); how splats are sorted, filtered and blended is PlayCanvas's own, so its picture is close to
the other two's but not the same (`[pc-match]`).

- **[pc-sort] PlayCanvas's GPU sort does not repeat, and its CPU sort answers a frame late.** Feasibility test,
  2026-11-13; adapter, 2026-11-17.
  - Seen: with the WebGPU compute sort, the same frame came out differently from run to run (splats at equal depth
    change places). With the CPU sort in a worker, a frame drawn in one tick showed the previous pose's order (149 of
    149 frames differed from the settled frame, the lowest at 46.8 dB), and PlayCanvas skips the sort altogether for
    a move under 1 mm.
  - Rule: `GSPLAT_RENDERER_RASTER_CPU_SORT` with radial sorting. For every frame: set the manager's `sortNeeded`,
    tick once to send the sort, wait for the worker's answer without drawing, tick again to take it and draw, and
    keep the frame only if the order on the GPU was sorted for exactly this camera (no job in flight, nothing
    pending, `lastSortCameraPos` and `lastSortCameraFwd` equal to the camera's). While a frame waits, the splats are
    drawn into a 16 px target: only the last tick's picture is kept. Count the frames that gave up; the count must be
    zero.
  - Checked: extra ticks at the same pose change nothing (0, 1 and 2 extra: the same frames); the whole walk drawn
    again in a shuffled order gave 1905 of 1905 identical frames (`pc-render.mts --recheck`); with the wait cut to
    zero rounds the render was refused. That scan has no view-dependent color, so the same was done on one that has
    (2M splats, SH degree 3; a 60-frame orbit with moves of 0.2° and of 3°): 60 of 60 frames identical in a shuffled
    order, and the same frames with 2 extra ticks.
  - *Enforced: the page (`src/pc/app.ts`); `pc-render.mts` refuses the file; preflight (the code and the last
    render's log).*
- **[pc-settings] Turn off everything that makes a frame depend on the frames before it.**
  - Rule: the "large" data format (the compact one quantizes positions and colors); `colorUpdateAngle` and
    `colorUpdateDistance` 0 (view-dependent color is baked into a work buffer and by default refreshed only after
    about 10° of camera travel); no splat budget, no foveation, no stochastic transparency; a plain PLY (no level of
    detail); the frame clock driven by the page, never by `requestAnimationFrame`.
  - *Enforced: preflight (the code, and the settings the last render reported).*
- **[pc-gamma] Tone mapping off, and splats blend gamma-encoded.**
  - A camera with `TONEMAP_NONE` and `GAMMA_SRGB` that renders into a non-sRGB target leaves splat colors as the scan
    stores them, so they blend in gamma space as they were trained (what Spark does in its sRGB working space). Any
    tone curve changes every color of the scan.
  - PlayCanvas's CameraFrame (its post effects) is different: it decodes splats to linear light and blends there,
    which looks washed out. For `--dof post` the adapter overrides the splat shader's output step to keep the colors
    gamma-encoded and stops CameraFrame's last step from encoding them again.
  - *Enforced: preflight.*
- **[pc-webgl2] Render with WebGL2, so the phone's shaders stay one copy.**
  - The feasibility test ran on WebGPU. The sensor and image-processing passes are GLSL (`src/camera-sim.ts`); on
    WebGPU PlayCanvas takes WGSL, so they would have to be ported by hand into a second copy that can drift, and
    render targets are the other way up, which the rolling shutter and the grain depend on.
  - Measured on the test's 150 frames (plain 1080p, no phone passes): WebGL2 drew all 150 identically in a shuffled
    order, at 53 ms a frame against WebGPU's 40 ms.
  - Rule: `deviceTypes: [DEVICETYPE_WEBGL2]`. The shared fragment shaders run as they are but for one line: their own
    output declaration is swapped for PlayCanvas's, and the page stops if that line is ever missing. If WebGPU is
    needed one day: headless shell 157 needs `--disable-dawn-features=use_dxc`, and the WGSL ports must be proved
    against the GLSL by rendering the same frames on both devices.
  - *Enforced: the page (stops on another device); preflight (the last render's log).*
- **[pc-white] A scan can hold colors above white; decide where they stop.** Scan 3.
  - Seen: the bright window washed out until its glazing bars disappeared; highlights were 4.7 levels brighter than
    in the Spark engines.
  - Cause: 8.1% of this scan's splats have a color channel above 1.0 (up to 6.7). Spark packs each splat's base
    color into 8 bits between 0 and 1 (`setPackedSplat`, its default encoding) and so drops that when it loads the
    scan. (Not in every Spark render: `[glow-key]` measured captures' own whites above white in the reference render
    of a portal film. This scan has no view-dependent color and the walk uses Spark's default splats.)
    PlayCanvas's large format keeps it, and in a half-float reference render the picture stays above white. The
    phone's passes then treat it as brighter than white: the resampling spreads it over thin dark detail and the
    highlight curve lifts it. The glow adds the least (about an eighth of the effect, measured with the glow off).
  - Rule: the reference render stops at white, as a display shows it: one full-screen pass with a MIN blend (no
    second target). `--over-white keep` leaves the values in.
  - What remains is a real difference between the engines: PlayCanvas blends the scan's true colors and clamps the
    picture; Spark clamps every splat first. Highlights stay 3.0 levels brighter in PlayCanvas facing the window
    (1.9 over the whole walk), and most where the window is out of focus: its blur spreads the light above white, so
    it blooms into a white shape (up to +7 levels) where Spark still shows the glazing bars. Clamping each splat in
    PlayCanvas too (`--debug-opts splatWhite=true`) closes it to 0.3 levels and shows the cause; it is a diagnostic,
    not a delivery setting, unless a film has to cut between engines.
  - *Enforced: habit (compare the engines in meter mode before judging color).*
- **[pc-radius] PlayCanvas caps a splat's on-screen radius at 1024 px, whatever the render size.**
  - The cap is a constant in its splat shader. In pixels of the reference render the shared rule
    (`512 * width / 1920`, `[pixel-radius]`) is 512 px at 1080p, 1024 at 4K, 1638 at 6K and 2048 at 8K: PlayCanvas's
    constant is exactly right at 4K, looser below and too tight above.
  - Measured on close-ups of a wall and of a table (9 poses, magenta behind the splats): at 4K the fixed cap and the
    scaled one gave the same frames, byte for byte. At 6K the fixed cap changed up to 18% of a frame's pixels and
    see-through pixels rose from 0.015% to 0.10% of the frame; at 8K up to 33% and 0.29%. Against the 1080p frame of
    the same pose the worst close-up fell from 50.5 dB to 44.8 dB at 6K and to 40.4 dB at 8K. On this scan that is a
    wall thinning, not a gaping hole, and it stayed above the 36 dB delivery limit; a scan with larger near splats
    will fare worse.
  - Rule: the adapter replaces the constant with a uniform set to `512 * width / 1920`. With it, see-through pixels
    stay at the 1080p level at every size (0.015%) and the close-ups hold 40 to 52 dB against 1080p.
  - At 1080p this is tighter than PlayCanvas's own cap (512 px against 1024), a choice made so that every size clips
    the same splats. On the walk's own frames it changed nothing measurable (34.42 dB against Spark with it, 34.43 dB
    with PlayCanvas's own); in the closest lean-in, 0.3 m from a table, 9.7% of the pixels moved by more than 2
    levels (9 at most). `--cap stock` gives PlayCanvas's own.
  - *Enforced: preflight (`[pc-radius]`); the shader edit throws if PlayCanvas's line is gone; `vidqa --ref`.*
- **[pc-dof] Depth of field goes into PlayCanvas's splat shader; its post-process one is a different look.**
  - PlayCanvas has no depth of field per splat. The adapter adds the shared camera's to its splat shader: each
    splat's 2D covariance grows by the blur for its depth (`[dof]`, with the sharp zone of `[focus-band]`) and its
    opacity falls by sqrt(det before / det after), so blurred splats still composite in sort order.
  - PlayCanvas's own depth of field (CameraFrame, `--dof post`) blurs the finished picture by its depth. It needs
    `sceneDepthWrite` for splats to write a depth at all, and the override in `[pc-gamma]`. It is sharp across a
    range around the focus distance, then blurs in a straight line with depth up to one largest radius, so it cannot
    blur near things more than far ones as a lens does. It is made for radii of 2 to 10; the walk's lens asks for up
    to about 40 px at the reference size, where its sampling pattern shows, so the adapter stops it at 10.
  - Measured on a 4 s focus pull (0.7 m to 4.2 m and back), lossless, against Spark: per splat 33.2 dB (36.5 dB with
    the diagnostic of `[pc-white]`: the gap is the out-of-focus window, not the blur); post-process 22.3 dB. In the
    post-process frames a near object stays sharp while focus is far, and the room beyond the focus smears at its
    edges.
  - Rule: `--dof splat` for every film (the default); `--dof post` only to show the difference.
  - *Enforced: `pc_render.py` (the default); habit.*
- **[pc-places] Sort visible portal splats where the shader draws them.** The adapter draws two captures joined
  by one starter ring. The track sets each place's transform and selects the lens's place at the crossing.
  Drawing the far layer first and clipping by fragment depth lets a nearer column cover both disc and rim.
  - Supply the drawn centers for the peel and sparks on every frame. Keep a fully faded peel at its captured
    sort key so its continuing fall cannot stretch the depth range or bounds. Wait for every sorter to finish
    the current pose and center update before keeping the frame.
  - On a street-to-interior walk the opening disc measured 28.75 dB pooled luma PSNR against Spark over frames
    15 through 51. The earlier test using captured centers measured 15.47 dB. The peel streaks crossed the
    opening in both engines. The PlayCanvas rim looked slightly whiter.
  - At 1920x1080 in final mode, all 1,810 frames repeated in shuffled order, and frame 75 matched alone in a
    new process. The run took 0.464 s/frame with zero unsettled frames. The 320x180 meter pass supplied
    exposure measurements for the whole walk.
  - Seven final-mode poses at 3840x2160, 6144x3456 and 7680x4320 settled on every frame. The 4K opening
    and open frames measured 33.82 and 33.02 dB over the whole image against Spark. Frame 75 at 8K
    repeated in a fresh process. The 4K final took 0.727 s/frame. Every sort settled, all 1,810 frames
    matched in shuffled order, and frame 75 matched alone.
  - Use per-splat depth of field. Preflight refuses additional places or links, custom ring looks, sky files,
    graphics, effects, other depth-of-field modes and sizes above 7680x4320 in a portal film. Other scans and
    faster approaches to updating the sort keys remain unmeasured.
  - *Enforced by the page, the render driver and preflight.*
- **[pc-sky] A place's sky file is drawn with its capture, as the Spark engines draw it.** 2026-11-24, a street
  scan with a separate sky file (10.9M splats, and 21k in the sky dome kilometers out).
  - A page that drew the capture alone left a black hole wherever the street was open to the sky: luma PSNR against
    the Remotion frames was 16-32 dB on six 1080p final-mode frames of the walk (the more open sky, the lower;
    about 18 dB on another machine's whole walk). With the sky drawn it was 31-33 dB on the same frames.
  - How: the sky file is a second unified splat set with the capture's own transform. Spark gives the sky nothing
    of its own (no exposure, opacity or layer: `src/phone.ts`), so neither does this page. Unified, both are sorted
    as one set, take the same per-splat depth of field and radius cap, and each frame waits for that one sort; every
    sort settled, a frame rendered alone matched its frame in a 240-frame run (SHA-256), and the pop test passed.
    The dome stretches the sort's distance range by kilometers, and its 16-bit keys (logarithmic in distance) grow
    coarser, so splats at almost the same distance can swap: in the lower 40% of the frame, where there is no sky,
    0.02-0.04% of the pixels changed by more than 12 levels, at thin edges (poles, branches), and nothing that can
    be seen.
  - The driver serves the sky by the name the track gives it, from this project's `public/`, and stops if it is
    missing. A track without a sky file renders byte for byte as before.
  - Rule: a scan that came with a sky file gets it in every project made from it, whatever the engine
    (`tools/addplace.py --sky`; `new_scan.py` links only the capture), or the sky is black. A PlayCanvas project
    with a sky file needs the adapter's `src/pc/app.ts` and `scripts/pc-render.mts` from this date on: an older
    copy stops on the track.
  - *Enforced: the page and the driver; preflight (`[pc-sky]`: fails a project whose page or driver does not draw
    the sky file, and warns when the last render did not).*
- **[pc-fx] Sort moving effect splats and procedural clouds where the shader draws them.** 2026-12-02, a street scan
  (10.9M splats).
  - The adapter draws all six effect kinds (`dissolve`, `scan`, `night` with color pick, stars and sky backdrop,
    `snow` with settling, haze and flakes, `unroll`, and `ripple`) in one-place films from the shared per-splat GLSL,
    sky backdrop (`FX_SKY_QUAD_FRAG`) and float32 CPU center evaluators in `src/fxMath.ts`, plus the shared bloom
    passes (`src/portalMath.ts`). Capture splats load in PLY vertex order (`reorder: false`) so index-hashed motes and
    twists match Spark; procedural flakes and stars pack per-resource indices across RGB in base-256; and the corner
    shader overrides both scale and quaternion rotation so `unroll` twists and `snow` upward normals match Spark.
  - CPU sorting (`src/pc/fx-sort.ts`): only active moving capture effects (`dissolve`, `unroll`, `ripple`) and active
    procedural clouds push updated centers to the sort worker, with `visibleOnly` keeping faded-out splats at their
    captured or seed key so invisible trajectories cannot inflate bounds. When moving effects end, captured/seed keys
    are restored once so non-moving effects (`scan`, `night`, `snow` settle) and idle frames add no capture sort work.
  - Verified against GPU transform feedback (`scripts/fxmath-check.mts`): 104,125 visible splats (max `4.52e-5 m`
    local; `night-stars` at `r = 400 m`: `2.52e-2 m` tangential, `1.56e-4 m` radial) and 20,375 dead/invisible splats
    (max `4.53e-5 m` local; `night-stars` `2.52e-2 m` / `1.63e-4 m`); 20,384 CPU-skipped splats (`20,375` GPU alpha 0,
    max `2.80e-8 < 1/255`, confirmed by a negative control mutating one GLSL fade).
  - Measured against Remotion on the street scan (six-effect walk, 1080p): 19 frames covering all six effects plus an
    idle frame measured 27.36 to 46.91 dB luma PSNR (median 32.13 dB, against 29.04 to 30.06 dB / median 29.38 dB on
    the same bare scan). All 19 frames settled (`0.368 s/frame`), repeated 19/19 in shuffled `--recheck`, and isolated
    single frames (`unroll` mid, `dissolve` full) matched the multi-frame run byte for byte. Visual differences match
    the renderers' baseline gap: dissolved and unrolled mote edges look slightly denser (`[pc-match]`) and sunlit
    highlights slightly brighter (`[pc-white]`).
  - Idle frame (`f765`): vs `noGlow=true` measured 58.25 dB (`13.8%` pixels > 0, max 7 levels at the starter
    `glowKey: 1.05`, `[glow-key]`); `noGlow=true` vs `noFx=true` measured 54.32 dB (`0.79%` pixels > 2 levels, max 45)
    because active effects preserve PLY order (`reorder: false`) instead of Morton reordering, changing tie-breaking
    within 16-bit radial sort buckets. Films without effects remained byte-identical to earlier baselines (5/5).
  - Also proved on the same scan: 4 active 4K (`3840x2160`) frames (`unroll`, `dissolve`, `night` with stars, `snow`
    with flakes) measured 34.15 to 46.59 dB against Remotion (`0.747 s/frame`), settled and repeated 4/4 in shuffled
    `--recheck` with stars and flakes matching at 1:1; `--dof off` (3 active frames) repeated 3/3 in shuffled order;
    a separate sky file (`FX_ON_SKY` night and snow, 3 frames) darkened and snowed with the capture and repeated 3/3;
    a 779-frame `320x180` `--mode meter --debug-opts noFx=true` pass (`0.126 s/frame`, keeping the daytime sky
    backdrop) agreed with the walk's exposure curve within 0.027 stops mean / 0.082 max (WB within 0.0054); and a 3 s
    90-frame `dissolve` clip (`0.509 s/frame`, every sort settled) passed `shotqa.py` with 0 pops.
  - Limits and untested scope: one-place films with `--dof splat` or `--dof off` up to 7680x4320. Both `fx-scope.ts`
    and preflight (`scripts/pc-fx-check.mts`) refuse effects in a multi-place or portal film, effects combined with
    graphics inside the scan (`src/gfxItems.ts`), `--dof post`, sizes above 7680x4320, `place !== 0` and unknown kinds.
    Untested: 6K and 8K effects, whole-walk effects renders, and other scans.
  - *Enforced: `src/pc/fx-scope.ts`, `src/pc/app.ts`, `scripts/pc-render.mts`, `scripts/pc-fx-check.mts`,
    `scripts/fxmath-check.mts`, and preflight.*
- **[pc-gfx] Graphics inside the scan: unlit, opaque, depth-writing meshes, built from the core's plan.** 2026-12-01,
  a street scan.
  - `src/pc/gfxPc.ts` and `src/pc/gfxTickerPc.ts` build all six kinds of `src/gfxItems.ts` as PlayCanvas meshes
    (canvas-text textures, route ribbon shader, LED ticker shader), from the same `src/gfxPlan.ts` (places, sizes,
    every moment of the animation) and `src/gfxLook.ts` (the painted look) as the Spark engines. PlayCanvas draws
    opaque meshes first and the splats after them with the depth test on and no depth write, so a splat in front
    covers an item and one behind it is hidden, as in `[gfx-depth]`.
  - The shaders are unlit and write colors raw (no gamma, no tone mapping), so the items pass the phone's passes as
    the splats do. In `--dof post` they also write the items' linear depth for CameraFrame. An earlier test with a
    stock material saw an item's colors shift in that mode; with these shaders they stay within a few levels of the
    default mode, as the scan's do, and the items blur with the scan by their depth. In `--dof splat` (the default)
    the items stay sharp, as in the Spark engines (`[gfx-look]`, still open).
  - Measured on a street scan at 1080p with a route, a label on a rod, a label on a post, a dimension, a sign, a
    title and an LED ticker, against Remotion with the same items and walk (the five regular frames, two power-on
    flicker frames, a mid-band flicker frame, and the frame where `export-gfx.mts` reported the ticker's letters as
    smallest): same place, size, text, hiding by columns, animation, scroll column, module flicker state and dead or
    weak LEDs, seen side by side at 1:1. Across the visible frames the ticker region matched at 30.9 to 43.5 dB
    (lit-LED pixel IoU 0.96 to 0.999); on the other kinds, 33 to 36 dB in the area they cover, where the bare scan
    alone differs more (26 to 31 dB). Under PlayCanvas's default `--over-white clamp`, bright orange LED cores (which
    exceed 1.0 in red before the phone passes) read about 2 to 4 levels dimmer in red than Remotion (38.1 dB on lit
    LEDs at the closest frame); with `--over-white keep` they matched Remotion to 66.3 dB (0.00 mean RGB difference).
    The route ribbon came out about 2 levels brighter on average and letter edges differ by their anti-aliasing.
    The ticker's sub-pixel filtered average (`[gfx-led]`, mipmapped message texture) was checked separately on three
    finer-pitch bars spanning 0.53 to 1.48 px per LED (`k` from 0.45 to 1.00): 35.9 to 38.1 dB, IoU 0.987, mean
    difference under 0.6 levels against Remotion. A 3 s 1080p clip covering power-on and scrolling passed `shotqa.py`
    (0 pops), and every frame of the power-on was inspected individually with no unexpected flash.
  - Also checked on the same street scan against Remotion:
    - At 4K (`3840×2160`) and 8K (`7680×4320`, frames 150 and 330, six items plus the ticker and the three
      fine-pitch bars): items region 38.8 dB at 4K (bare scan there 32.3–33.6 dB) and 39.8–40.2 dB at 8K (bare scan
      36.0–36.2 dB); 1:1 text edges 83.9 dB (4K) and 86.9 dB (8K), 55 mm LED cells 58.5 dB (4K) and 61.4 dB (8K, lit
      IoU 0.9998), fine-pitch bars alone 39.3–48.9 dB (4K) and 39.6–48.2 dB (8K) with smooth sub-pixel averaging.
      Differences: on the finest bars the lit LEDs overlap less than at 1080p (IoU 0.93–0.95 against 0.987), and
      the brightest LED cores lose a little red under the default `--over-white clamp`, as at 1080p.
    - Metering pass (`--mode meter`, 320×180, 779 frames) and `tools/exposure.py`: with a large bright white panel in
      view, both engines shifted EV by up to 0.31–0.32 stops (peaking at the same frame) and agreed to 0.021 stops
      mean / 0.047 stops max (WB within 0.0017), matching the no-items agreement (0.019 stops mean / 0.068 stops max,
      WB within 0.0021); inside the panel the meter frames matched at 38.7–43.8 dB. Difference: at 320×180 the scan
      around the items differs from Remotion's far more than at 1080p (about 19 dB on lossless stills; likely the
      splats under 2 px that PlayCanvas drops, `[pc-match]`, untested); the exposure and white balance still agree.
    - `textured: false` (the five regular frames): flat plates and vector-sharp text in both engines, 33.3–36.8 dB in
      the items region (bare scan there 26.3–28.8 dB).
    - `until` (a label ending at 8.0 s and the ticker at 11.0 s; frames before, at and after each end): visible one
      frame before, cleanly gone at and after the end time in both engines (34.5–36.4 dB in the remaining items
      region vs 27.2–28.9 dB bare scan; 0 px residual in the removed label's box and at most 1 level from bloom in the
      ticker's box).
  - With no items, and with items and `noGfx=true`, the five frames are byte-identical to the adapter's frames
    from before the modules existed, in both depth-of-field modes (`[gfx-idle]`). The same active ticker power-on
    frame rendered alone twice, in a contiguous run, and in shuffled `--recheck` (11/11 in `--dof splat`, 8/8 in
    `--dof post`) was byte-identical (`[pure-time]`).
  - Untested: see-through or glowing parts.
  - Rule: build a PlayCanvas item from `gfxPlan.ts` and `gfxLook.ts`, never from a copy of them; opaque, writing
    depth, cut-outs by discard, colors raw; LEDs do not take `light`, housing and rods do. After changing
    `src/pc/gfxPc.ts` or `src/pc/gfxTickerPc.ts`, render the stills against a Remotion project with the same items,
    and the no-items stills against the frames from before. The ticker's font, message cells and power-on timing live
    in `src/gfxPlan.ts` (shared by both renderers, after an earlier copy of the font lost a pixel in J that a message
    without a J missed); only the LED shader is kept in both `src/gfxTicker.ts` and `src/pc/gfxTickerPc.ts` (different
    GLSL dialects): change both shaders together.
  - *Enforced: `src/pc/gfxPc.ts` and `src/pc/gfxTickerPc.ts` (no blending; unknown kinds stop the page); habit (the stills).*
- **[pc-gpu] The headless Chrome must be given the hardware GPU.**
  - Rule: launch with `--enable-gpu --ignore-gpu-blocklist --use-gl=angle` (and `--use-angle=d3d11` on Windows). The
    page reads its WebGL renderer when it starts and stops if it is software; a render forced onto SwiftShader
    stopped with the reason in the log and left no file.
  - *Enforced: the page; `pc-render.mts`; preflight (the last render's log).*
- **[pc-pin] Pin PlayCanvas and puppeteer to exact versions.**
  - PlayCanvas is the renderer: an update can change the picture. The adapter also edits four lines of its splat
    shader and reads its sort state (`gsplatDirector`, `sortNeeded`, the sorter's `jobsInFlight` and
    `pendingSorted`), none of which is a public interface. Puppeteer downloads the headless Chrome it was tested with
    (headless shell 157 for puppeteer 25.18.1), so pinning it pins the browser.
  - Rule: exact versions in `package.json` (playcanvas 2.24.1 as tested). Every shader edit and every private field
    is checked when the page starts and stops the render if it is gone. After changing a version, repeat the checks
    in `adapters/README.md` ("Proving an adapter").
  - *Enforced: preflight (fails on a range, or an installed version that is not the pinned one); the page.*
- **[pc-transport] Hand frames from the page to Node over a WebSocket.**
  - Seen: 0.65 s per 1080p frame although drawing took 34 ms and the read-back 19 ms. Sending the 8 MB frame with
    `fetch` took 212 ms, and each `page.evaluate` call that asked for a frame another 380 ms.
  - Rule: the page draws the whole track itself and sends each frame over a WebSocket (a line of JSON, then the
    bytes), waiting for the driver's "ok" before the next so frames cannot pile up. 0.12 s per frame with it.
  - *Enforced: habit.*
- **[pc-match] How close PlayCanvas comes to the Spark engines.** 2026-11-17, one scan (3.3M splats, SH0), a 63.5 s
  walk with depth of field and center autofocus, 1920×1080.
  - Lossless frames against Remotion's, all 1905, final mode: luma PSNR median 35.5 dB, lowest 30.8, highest
    40.4. Framing offset 0.00 px (median; never more than 0.08 px in any frame). Shifted by one frame either way:
    22.2 dB, and worse than aligned on all 1905 frames. Mean color difference R +0.6, G +0.2, B +0.3 levels; luma
    +0.2 (between -0.3 and +1.2 over the walk); highlights +1.9 levels on average, and up to +7.3 where a bright
    window is out of focus.
  - The same against the encoded Remotion master (both H.264, CRF 12): median 36.6 dB, lowest 32.1; one frame
    off: 23.6 dB. Aligned was the best of the three on 1894 of 1905 frames; the other 11 are in standing moments,
    where an encode cannot tell neighboring frames apart. (The encodes soften the fine detail the renderers disagree
    on, so this reads a little higher than the lossless figure. `[hf-match]`'s 46 dB was two encodes of one picture.)
  - Renderer against renderer (meter mode: no exposure, sharpening or grain; 120 frames): every 10th frame of the
    whole walk: median 37.1 dB, lowest 32.1, luma +0.2, highlights +1.9. A 120-frame stretch facing the window: 34.4 dB,
    luma +0.6, highlights +3.0. The same stretch with each splat clamped at white as Spark does (the diagnostic of
    `[pc-white]`): 36.2 dB, luma -0.1, highlights +0.3; with the opacity cut matched too: 36.4 dB. Without depth of
    field: 33.5 dB, so the per-splat depth of field agrees with Spark's at least as well as the renderers themselves do.
  - Repeatable: two full renders were the same file, byte for byte; a third as PNG frames and a fourth drawn in a
    shuffled order gave the same 1905 frames by SHA-256. No sort failed to settle in any of them.
  - Exposure and white balance: the walk runs at fixed exposure, so they were tested on a track that swings
    ±0.5 stops and drifts the white balance. Both engines moved by the same amount (mean color within 0.7 level of
    each other) and compared as closely as at fixed exposure (33.7 dB against 33.4 dB, final mode).
  - Where the difference is, in the order it shows: highlights (`[pc-white]`); fine detail and thin edges, because
    PlayCanvas widens every splat by the same 0.3 px² low-pass as Spark but does not lower its opacity to
    compensate (Spark always does), ends each splat at a Gaussian that is shifted to reach zero at its edge, and
    drops splats smaller than 2 px (`minPixelSize`); heavily blurred foregrounds, where PlayCanvas cuts splats below
    1/255 opacity and Spark below 0.5/255. None of these was adjusted.
  - Rule: PlayCanvas is not checked against the others pixel for pixel, and `[hf-match]`'s pass mark does not apply.
    The camera is checked exactly (framing offset, frame alignment); the picture is reported.
  - *Enforced: habit (`adapters/README.md`, "Proving an adapter").*
- **[pc-speed] Time per frame.** Same scan, final mode, one browser, on a large workstation GPU of which other idle
  jobs held half; re-measure on yours.
  - 1080p: 0.12 s per frame (1905 frames in 227 s; 41 ms of each is the sort and the draw, 20 ms the read-back,
    the rest transport and encode). The Spark engines take the same with one worker (`[hf-workers]`). 4K: 0.43 s per
    frame (1905 frames in 821 s). Single frames at 6K took about 1.2 s and at 8K about 1.9 s. The scan loads in 2 s.
  - *Enforced: habit.*
