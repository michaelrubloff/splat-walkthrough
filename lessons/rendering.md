# Lessons: rendering, color and capture artifacts

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

## Rendering and color

- **[colorspace] Remotion 4 renders untagged BT.601 by default.**
  - Every delivery before it was found was BT.601 data labeled BT.709. That gives a slight shift, mostly in
    saturated reds and greens.
  - Rule: put `Config.setColorSpace("bt709")` in `remotion.config.ts`, or pass `--color-space=bt709` on
    every render.
  - *Enforced: preflight; `vidqa` checks the tags.*
- **[tags] ffmpeg 9 ignores `-color_primaries` / `-color_trc` for libx264 here.**
  - Rule: write BT.709 into the SPS with
    `-bsf:v h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0`.
    `share.py`, `mixvo.py` and `youtube*.py` do this.
  - *Enforced: `vidqa`.*
- **[pixel-radius] Spark clamps each splat at 512 px on screen.** Scan 2, 4K.
  - The 4K had see-through holes in close-ups ("a hole of splats") that the 1080p did not. They were in three
    close passes (at 0 s, 12–14 s and 50 s).
  - Rule: scale `maxPixelRadius` with the short side. On Radix, `maxSplatRadius(width, height)` applies the same `512 * min(width, height) / 1080` cap.
  - *Enforced: preflight; `vidqa --ref` finds the dips.*
- **[dips-not-mean] Compare high-res renders frame by frame.**
  - An average PSNR of 36.8 dB hid those holes.
  - Rule: scale both videos to a 540 px short side in the same shape and look at the worst frames. The fixed 4K had a median of
    40.6 dB and a minimum of 36.3 dB against the 1080p.
  - *Enforced: `vidqa --ref`, which fails any frame below 36 dB.*
- **[concurrency] One Chrome tab by default; more only where the GPU has room.** Every tab loads the whole scan into
  GPU memory, so the starter sets 1 (`remotion.config.ts`; `--workers 1` for HyperFrames). Measured at 4K with more
  tabs on a large workstation GPU; re-measure on yours:
  - 0.58 s/frame with 1 tab, 0.41 with 2, 0.38 with 3. It is GPU-bound beyond 3.
  - Frames are bit-identical whatever the tab count. Each tab loads the scene (about 20–25 s for 10M splats),
    and 10M SH3 splats × 3 tabs fit in the GPU's memory.
  - 84 s at 4K takes about 15 min. Scan 1 (6M splats), at 1 tab: 4K 16 min, 6K 35 min, 8K 70 min.
  - A film of several places holds every place in every tab, and sorts two of them per frame while a ring is open.
    Two captures of 16M splats in all, 3 tabs, with half the GPU in use by other jobs: 2589 frames at 1080p in
    6 min (4K: 14 min), and no sort failed to settle (in such a film that stops the render). Three captures of 25M
    were rendered with 1 tab, at about 0.4 s per 1080p frame; 3 tabs were not tried.
  - *Enforced: preflight (warns).*
- **[res-scale] Image effects scale with resolution.** Scan 1.
  - Use the short side divided by 1080 for optical scaling. Above 1080p, grain grows with the square root of that
    factor and bloom moves by its base-two logarithm in mip levels. Rotating the phone keeps both values and
    the splat radius cap the same.
  - Capture detail tops out around 4K: 6K and 8K add smoothness, not detail.
  - *Enforced: a project tool (`camera-sim.ts`).*
- **[shape-lens] Choose the lens before blocking an upright walk.**
  - Keeping the widescreen horizontal angle on a narrow frame takes in much more sky and floor. The default
    `LENS_MODE = "diagonal"` keeps the diagonal field of view. A 64° widescreen lens gives a 9:16 frame about
    39° across and 64° tall. If the user asks to see more on either side, try `LENS_HFOV = 80` in the same pose.
  - `long` holds the angle along the longer side. `horizontal` holds it across the width. Review the subject,
    frame edges and room for captions in the final shape before approving the motion.
  - *Check with a 1080p still and the exported track's horizontal field of view.*
- **[exposure] Phone auto-exposure (AE) fights HDR-merged captures.** Scan 2 v4.
  - The AE pushed up to +0.6 EV on dark views with bright metallic detail and blew its highlights: 11% of the frame
    warm-clipped, against 0.2% at fixed exposure.
  - An HDR-merged capture is already balanced, so run it at fixed exposure. If AE is wanted, cap it at about
    +0.15 EV and protect warm highlights.
  - Scan 1, which is not HDR-merged, used AE without trouble.
  - *Enforced: a project tool (`clipcheck.py`).*

## Capture artifacts

- **[reflections] Hot white blotches on glossy surfaces are baked reflections.** Scan 2 v8.
  - The reviewer saw a "hot white blotch" on a glossy surface and asked: "Is that a view dependent effect or is
    that a hole in the model?"
  - It was neither. Training had stored the reflection of the lights as whitish splats on the thin glossy
    surface, and 0.2–1.8 m behind it, as a virtual image.
  - Rule: recolor exactly the splats that blend into the blotch. The procedure is in `diagnose.md`.
  - Failed attempts:
    - Deleting the splats let black show through and left a gray haze.
    - Recoloring from neighboring splats turned the patch the wrong color, because the neighbors were
      reflections too.
    - Selecting splats by their distance from the surface plane missed the ones behind it.
  - *Enforced: habit. See the blotch sweep in the backlog.*
- **[ply-copy] Never edit the original PLY.**
  - `public/scene.ply` is a hard link: it is the *same file* as the original scan. Writing into it edits the
    original.
  - Rule: write `<name>_clean.ply` next to the original. Delete the `public/scene.ply` link (that removes only
    the link) and hard-link the clean file in its place.
  - Keep `scene.json`'s `"ply"` on the original for the Python tools; the geometry is the same.
  - *Enforced: habit.*
- **[scan-formats] Start from the original PLY; convert any other format once, beside the project.** 2026-12-24.
  - The survey tools, the review window and the renders all read one standard binary PLY. Before this, `new_scan.py`
    linked an SPZ or a compressed PLY without a check, and it failed later.
  - SPZ, SOG, compressed PLY, `.splat`, `.ksplat`, LCC and LCC2 store rounded values. Converting them to a PLY does not
    bring back what was lost.
  - Rule: ask for the original PLY. If there is none, give the file to `new_scan.py --scan` or `tools/addplace.py`. The
    result is `<scan>.from-<format>.ply` in the project's parent folder, with a `.json` record beside it. The same scan
    is reused, and a changed scan gets a new file (`-2`, `-3`). A finished conversion is never overwritten, because
    another film may link it.
  - The reuse check reads the size and the first and last 4 MiB of the file you name. It does not see a change only in
    the files beside it (the data of an LCC scan, the images of an unbundled SOG). After such a change, move the old
    converted PLY and its record away.
  - LCC and LCC2: the tool takes the finest level that has at most 30 million splats and fits in 35% of the graphics
    card's memory (at 132 bytes a splat). If it cannot read the memory (it asks `nvidia-smi`), the limit is 10 million. `--lod <n>`
    overrides it.
  - Keep a distant sky as PLY, SOG or compressed PLY. SPZ positions past the range wrap to the far side and can
    put the sky inside the scene. The range depends on the file's fractional bits. At 12 bits it is about ±2,048
    units per axis. A position of 3,190 came back as −906. On the Queensboro Plaza sky, 2.9% of splats moved.
    The tool warns if a converted position reaches an endpoint. Wrapped values can fall well inside the range,
    so no warning does not mean the sky is safe. Check it in the first survey views.
  - On Queensboro Plaza (10,911,308 splats), splat-transform 3.13.1 failed twice while writing SPZ v3. It wrote
    SPZ v4 successfully. Reading v3 worked on the small sky file and remains untested at full size.
  - The Queensboro Plaza conversions from SPZ v4, SOG, compressed PLY and `.splat` passed CPU survey checks.
    `.ksplat`, LCC and LCC2 remain untested on real captures, including the position of an LCC sky. The converter's
    install was not tried on macOS or Linux.
  - *Enforced: `core/tools/scanin.py` (header, splat count, size and disk space checks) and its tests; habit for
    asking for the PLY and for checking the first survey views.*
