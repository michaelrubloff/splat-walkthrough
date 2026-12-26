# Running on macOS

The release targets Windows and macOS. On 2026-11-24 one Mac rendered a single capture at 1080p in each
engine. On 2026-12-02 all three engines passed the 640×360 acceptance test on Apple silicon, including
the two-place portal and six-effect films. Both runs used Spark for Remotion and HyperFrames.
Radix on Mac is untested. First check that the render browser reports `[splat] gpu: webgpu` and
`software=false`. If WebGPU is unavailable, Radix uses WebGL2 and waits for an exact sort for each frame.

## What changed

The seven PowerShell scripts are now Python files of the same names. They take the same arguments and write the
same files.

| Script | Run it as |
|---|---|
| `tools/new_scan.py` | `python -I <skill>/tools/new_scan.py --name <scan> --ply <scan.ply> --install` |
| `tools/share.py` | `python -I tools/share.py <master.mp4> <out.mp4> [MiB]` |
| `tools/mixvo.py` | `python -I tools/mixvo.py --master <master.mp4> --out <name>_v<N>` |
| `tools/mixbed.py` | `python -I tools/mixbed.py --master <master.mp4> --out <name>_v<N>` |
| `tools/youtube4k.py` (Remotion) | `python -I tools/youtube4k.py --res 4K --version v<N>` |
| `tools/hf_render.py` (HyperFrames) | `python -I tools/hf_render.py --out out/<name>_master_v<N>.mp4` |
| `tools/pc_render.py` (PlayCanvas) | `python -I tools/pc_render.py --out out/<name>_master_v<N>.mp4` |

- **Arguments** are written `--like-this` (`--out`, `--debug-opts`, `--tts-venv`). The spelling the PowerShell scripts
  had (`-Out`, `-DebugOpts`, `-TtsVenv`) is still accepted, so a command typed from memory or copied from an older
  note still runs. Paths use forward slashes, which both systems take.
- **No shell in between.** Every program (ffmpeg, ffprobe, node, npm) is started with a list of arguments, so no
  path needs quoting and nothing depends on `cmd` or PowerShell. `tools/ff.py` holds what the scripts share. The
  engines' own command lines are started as `node <the package's script>` from the project's `node_modules`, which
  is what `npx` does, without the `.cmd` file `npx` is on Windows.
- **The scan** is still a hard link (`public/scene.ply`), made with `os.link`. If the scan is on another volume, or
  the file system has no hard links (exFAT and FAT32: common on external drives), `new_scan.py` stops before it makes
  anything and says what to do: put the project on the scan's volume (`--parent`), or copy the scan across first.
  There is no symbolic-link fallback, on purpose: HyperFrames hard-links the scan again into its composition folder,
  preflight tells a link from a copy by its link count, and a link to an external drive breaks when the drive is
  unplugged.
- **The voice venv** (`.venv-tts`) is linked as a junction on Windows, as before, and as a symbolic link on macOS and
  Linux. Its Python is `.venv-tts/Scripts/python` on Windows and `.venv-tts/bin/python` elsewhere; the voice tools'
  usage lines give both.
- **Temporary files** (the two-pass logs) go to a temporary folder from Python's `tempfile`, removed afterward.
- **Subtitles.** The font is a system font chosen by system in `tools/subs.py`: Segoe UI Semibold on Windows (as
  before), Helvetica Neue Medium on macOS, DejaVu Sans on Linux. The burn-in points libass at the Windows fonts
  folder on Windows only; on macOS and Linux libass finds system fonts itself. Make the subtitles and burn them in
  on the same kind of system: the font's name is written into `tts/subs.ass`.
- **`tools/summary.py`** (the scouting sheet) looks for a system font on each system instead of only in
  `C:/Windows/Fonts`.
- **Preflight** checks the Python scripts. It still reads the PowerShell scripts of a project made before this
  change, so such a project keeps its checks, and `new_scan.py --from <such a project>` still copies them. Those
  two files are the only places that still name the old extension.
- **Looked at and left alone, because it was already portable:** the Node scripts (they use `node:path` and
  `import.meta.dirname` throughout), the Direct3D flag for Chrome in `scripts/pc-render.mts` (already Windows-only),
  the registry read for the ElevenLabs key in `tools/vo_eleven.py` (already Windows-only; elsewhere it reads the
  environment variable), and every relative import, whose file name was checked letter for letter for a
  case-sensitive disk.

## What a Mac needs

- Git, Python 3.12, Node and ffmpeg from Homebrew: `brew install git python@3.12 node ffmpeg`, and `ffmpeg-full`
  for burned-in subtitles (item 7). `INSTALL-mac.md` has the steps. Homebrew's `node` is newer than the Node 24 the
  renders were proved on; `tools/check_env.py` accepts 22.18 or newer in the 22 line, or 24 or newer.
- `python3.12 tools/setup.py` (`--voice` for the voice tools). It makes `~/splat-venv` (and `~/splat-tts-venv`) with
  Python 3.12, installs the packages, and writes both into `projects.local.md` as `venv:` and `tts-venv:`. The agent
  runs every tool with `~/splat-venv/bin/python` written out, so nothing is activated and no other Python (Apple's,
  Homebrew's newest, conda's) is picked up by accident. One Python for both: kokoro-onnx does not install on 3.14
  or newer.
- The scan and the project on one APFS volume.
- The ElevenLabs key, if you use that voice, as an exported environment variable (`ELEVENLABS_API_KEY`), never in a
  file.

## Questions recorded before the first Mac run

This checklist records the questions as they stood before testing. The dated results below give the
answers from both runs.

1. **Chrome drawing on the GPU.** All three engines render in a headless Chrome and ask it for ANGLE
   (`remotion.config.ts`: `setChromiumOpenGlRenderer("angle")`; HyperFrames: `--browser-gpu`; PlayCanvas:
   `--use-gl=angle`). On Apple Silicon ANGLE should draw through Metal. If Chrome falls back to a software renderer,
   each engine stops the render by default and reports its own error code (Remotion `[rm-gpu]`, HyperFrames `[hf-gpu]`
   or PlayCanvas `[pc-gpu]`).
2. **How many browser tabs fit.** `remotion.config.ts` sets 1 tab, and HyperFrames uses 1 worker. Each tab loads the
   whole scan, and a Mac shares its memory between the system and the GPU. Keep one (`--concurrency=1`,
   `--workers 1`) and raise it only after measuring.
3. **Speed and timeouts.** The times in the docs (seconds per frame, the 20 s scan load) are from a large desktop GPU.
   The wait for a frame is capped at 10 minutes in each engine; a slow first load may need the scan to be smaller.
4. **Sizes above 4K.** 6K and 8K renders need large render targets; whether a given Mac's GPU allows them is unknown.
5. **The same picture.** The docs' pixel-for-pixel comparisons were made on one machine. A different GPU and ANGLE
   back end may round differently, so compare engines on the same machine only.
6. **The headless Chrome itself.** PlayCanvas's `npm ci` downloads `chrome-headless-shell` through puppeteer, and
   HyperFrames finds or downloads its own browser. Both have macOS builds; neither download was run.
7. **ffmpeg from Homebrew.** The scripts need libx264, the `subtitles` filter (libass), `prores_ks`, the
   `h264_metadata` bitstream filter and `loudnorm`. A two-pass first pass writes MP4 to `/dev/null`. Homebrew's
   `ffmpeg` is built without libass: on a Mac tested on 2026-11-24 it had no `subtitles` or `ass` filter, so it
   encodes but cannot burn in subtitles. Homebrew's `ffmpeg-full` is configured with `--enable-libass` (and
   fontconfig, freetype, harfbuzz and libx264), read from its formula on 2026-11-24; it is keg-only, so it is not on
   the PATH, and its macOS bottles are for Apple Silicon only (an Intel Mac builds it from source). Install it beside
   the plain one (`brew install ffmpeg-full`): the render, mix, share and YouTube scripts (everything that goes
   through `core/tools/ff.py`) look for it in `<Homebrew prefix>/opt/ffmpeg-full/bin` and use it when it is there;
   the survey and QA tools keep using the `ffmpeg` on the PATH, which needs no libass. Another ffmpeg can be named
   with an `ffmpeg:` line in `projects.local.md` (the path to the program or its folder). Not yet run on a Mac.
8. **The subtitle font.** That libass finds "Helvetica Neue Medium" by that name through CoreText, and how the
   subtitles then look. The line breaks were tuned for Segoe UI; another font is a little wider or narrower.
9. **The voice venv.** That kokoro-onnx, onnxruntime and faster-whisper install and run on Apple Silicon, and that a
   venv works through the `.venv-tts` symbolic link. No voice was synthesized there.
10. **`new_scan.py` on APFS.** The hard link, the symbolic link for the venv, and the stop when the scan is on
    another volume. On Windows the stop was tested by simulating the error, since the test machine has one volume.
11. **A case-sensitive volume.** File names were checked by script, not by running there.
12. **The Python tools** (survey, checks, sound). They are plain numpy, scipy and Pillow with no system calls, and
    were run on Windows only.
13. **Setup.** `tools/setup.py`, the ffmpeg feature and disk checks in `tools/check_env.py`, and the ffmpeg-full
    lookup in `core/tools/ff.py` were written after the Mac test and run on Windows only (the ffmpeg-full lookup by
    simulating macOS there).

## What was run on Windows for this change

- **Each engine.** A throwaway project made with `new_scan.py --install` from a real scan: preflight with no FAIL,
  `npx tsc --noEmit` clean, a 2 second preview rendered (60 frames; HyperFrames and PlayCanvas reported the hardware
  GPU and every sort settled). Also a 1080p final clip, a PNG still and a render with `--browser` in HyperFrames
  and PlayCanvas, and 30 frames of `Walkthrough4K` in Remotion, started the way `youtube4k.py` starts it.
- **`new_scan`, old against new.** The PowerShell script and the Python one made the same project from the same
  inputs, for each engine and for a copy of a project (`--from`): the same files with the same contents, except what
  was meant to change (forward slashes and the new commands in the README, a final newline). The venv link was made
  as a junction to a scratch venv, used, and removed without touching the venv.
- **The encode scripts, old against new.** Every ffmpeg and ffprobe call of `share`, `mixbed`, `mixvo` (with and
  without a branding layer) and `youtube4k --skip-render` (with and without one) was recorded on both sides: the
  argument lists are identical, call for call. The sound they wrote (`public/mix.wav`, the AAC streams) is identical
  byte for byte. The H.264 streams are not: on that machine x264 does not give the same bytes twice even for one
  script run twice, so the arguments are the proof.
- **The size cap.** `share.py` on a 60 second 1080p film: 27.1 MiB for the 28 MiB target, 4.97 MiB for a 5 MiB one.
  On a clip of 2 seconds a very small target is overshot by about a tenth (1.1 MiB for 1 MiB), as it was before
  this change: two-pass rate control has too few frames to work with.
- **Preflight on older projects.** Three projects that still have PowerShell scripts got the same verdict, line for
  line, from the old preflight and the new one.
- **Not run:** `youtube4k.py` rendering a whole film at 4K with its branding layer (only the 30 frames above, then
  the encode on that clip and on stand-in files), any 6K or 8K render, more than one tab or worker, and the voice
  tools (only their usage text changed).

## First run on a Mac

One Apple Silicon laptop (M2 Pro, 16 GB, macOS 26.6), Node 26.13.1, Python 3.12, Homebrew ffmpeg. The original one-place test,
run on a 1.5 million splat scan (360 MB), 60 frames at 1080p, one tab, in a folder whose path has spaces and `&`:

| Engine | Render of 60 frames | GPU |
|---|---|---|
| PlayCanvas | 9 s (0.145 s per frame), 15.6 s for the whole command | hardware: ANGLE Metal, Apple M2 Pro |
| HyperFrames | 30 s (0.504 s per frame, 1 worker), 31.2 s for the whole command | hardware: ANGLE Metal, Apple M2 Pro |
| Remotion | 30.4 s for the whole command | no line printed; hardware inferred from the time (`npx remotion gpu` fails, as on Windows) |

For all three: the hard link was made, preflight gave 0 FAIL before and after, `tsc` was silent, the share copies were
23 to 25 MiB and vidqa passed. A frame was looked at and shows the scan, not a blank picture.

So items 1 (Remotion by the clock only), 3, 6 and the hard link in 10 are answered. Items 7 and 12 are answered in
part: the encodes and the two-pass share work, burned-in subtitles do not with Homebrew's plain `ffmpeg` (no libass).
After the November run, memory limits, larger frames, cross-platform picture comparisons, subtitle fonts,
voice, case-sensitive volumes and the cross-volume hard-link check were still open.

Seen on the way: Remotion's headless browser downloads into the project on the first render, so its `node_modules`
grows to about 1 GB. npm 11 warns about the install scripts of puppeteer and esbuild; the browser download runs anyway.
The Remotion project prints a `MODULE_TYPELESS_PACKAGE_JSON` warning on `export-timeline`; it is harmless.

## 2026-12-02 — Mac acceptance at 640×360

**All checks passed.** An M2 Pro with 16 GB of unified memory running macOS 26.6.2 used build
`d501861` from a Git archive. The inputs were a 2.7 GB street scan and a 0.6 GB indoor scan.
Remotion, HyperFrames and PlayCanvas each rendered the one-place clip, the two-place portal film
and the one-place six-effect film. All nine passed shot QA, every test step exited zero, and all
16 renderer logs reported ANGLE Metal on the M2 Pro.

| GPU check | Measured on the Mac |
|---|---|
| `fxmath-check` | Maximum local error 5.4e-5 m. Star-center errors were 2.9e-4 m tangential and 1.3e-4 m radial. The corresponding D3D11 tangential error was 2.5e-2 m. |
| `portalmath-check` | Maximum error 1.18e-4 m. All 8,572 peel splats skipped by the CPU had zero alpha on the GPU. |

Every saved Mac still was compared with its Windows counterpart from the same build and inputs.
Luma PSNR ranged from 36.7 to 45.9 dB, with a mean shift under two levels. The open-ring stills
measured 40.8–41.3 dB. The half-float bright pass produced visible glow on Metal. On both systems
the PlayCanvas rim looked more orange than Spark's pale rim in close-up. The default room frame
also sent the walk sideways and close to a wall after crossing on both systems. Pass the capture's
surveyed `scene.json` with `--survey` for an upright view.

| Timing | Mac compared with Windows |
|---|---|
| Full acceptance run | 19.1 min on Mac, 15.6 min on Windows |
| Spark films (Remotion and HyperFrames) | 0.8–1.0× the Windows render time |
| PlayCanvas portal | 414 s on Mac, 152 s on Windows (2.7×) |
| PlayCanvas effects | 1.5× the Windows render time |

The Mac started with about 13 GB of disk free and 11.6 GB of swap already in use.

### Not yet checked on a Mac

- The 9:16, 1:1 and 4:5 walks and their delivery tools. All output-shape tests so far ran on Windows.
- The nine-film suite at 1920×1080 or 4K, and renders at 6K or 8K. The November 1080p result
  covered 60 frames of a single small capture in each engine.
- Intel Macs, Macs with less than 16 GB under load, the largest capture pair that fits in memory,
  and rendering with multiple tabs or workers.
- In-scene graphics and their fonts, voice synthesis and the voice environment link, and burned-in
  subtitles with `ffmpeg-full`. The plain Homebrew ffmpeg tested in November lacked libass.
- Case-sensitive volumes and the hard-link error when a scan and project are on different volumes.
- Radix: whether the browser gives it WebGPU, its limits there, and how large a scan opens on 16 GB. Also the review
  window in Safari, which `open` may choose.
- Renders started from the review window: the Python it picks, whether Cancel leaves no Chrome behind, and whether
  `ffmpeg` and `npx` are found when the window was started from a desktop app instead of Terminal.
- A render of over 10 minutes with the screen left alone, on mains and on battery. `pmset -g assertions` should list
  `caffeinate` during the render and not after it.
- `tools/previewscan.py` on a scan of 10 million splats: time and peak memory.
- The shared engine installs and `tools/clean.py` (`[shared-engine]`, `[project-disk]`). On a Mac a project's
  links are symbolic links, not junctions, and every measurement so far is from Windows. The test below is for this.

## Changes since the first Mac run

Commit `984043b` records the 2026-11-24 run. The review through `17649a1` covered the sky loader,
Windows process priority, graphics and their fonts, shared portal and effect equations, CPU sorting
of moved splats, both GPU math checks, setup and shot QA. The later PlayCanvas adapter also draws
six single-place effects and measures exposure with those effects switched off.

| Path | Finding and Mac test |
|---|---|
| Browser | PlayCanvas and both math checks request ANGLE and add D3D11 only on Windows. HyperFrames hardware mode selects Metal on macOS and D3D11 on Windows. Remotion requests ANGLE and lets Chrome select the backend. Chromium defaults to Metal on Macs that support it. The current test reads the backend and adapter from Radix's GPU log. For PlayCanvas and older Spark projects, it checks the WebGL renderer for ANGLE Metal. [Chromium backend selection](https://chromium.googlesource.com/chromium/src/+/dcda5ff9c06b10d0acafd8a6f21c21217e899dc1/chrome/browser/flag_descriptions.cc) |
| WebGL 2 | The reference and glow passes need renderable half-float targets. WebGL 2 exposes RGBA16F rendering through a color-buffer extension. ANGLE's Metal table marks RGBA16Float renderable and blendable. Its shader translator implements fragment depth writes. The PlayCanvas disc also compares view depths to discard fragments. Inspect the rim, bloom and foreground occlusion in the film. [WebGL extension](https://registry.khronos.org/webgl/extensions/EXT_color_buffer_float/) · [Metal format table](https://github.com/google/angle/blob/main/src/libANGLE/renderer/metal/mtl_format_table_autogen.mm) · [Depth translation](https://github.com/google/angle/blob/main/src/compiler/translator/msl/EmitMetal.cpp) |
| GPU math | Both verifiers capture vertex outputs using transform feedback and read the buffers back. ANGLE implements this on Metal using shader buffer writes. The checks exercise the installed shader compiler on the owner's GPU. [ANGLE implementation](https://chromium.googlesource.com/angle/angle/+/refs/heads/main/src/libANGLE/renderer/metal/doc/TransformFeedback.md) |
| Files | Keep both captures and the project folder on one local APFS volume. The project and place tools hard-link the captures. HyperFrames links each named asset again and compares device and inode. PlayCanvas streams declared public basenames over loopback HTTP. Use exact case for manual asset names. |
| Programs and fonts | Registry access, process priority, executable suffixes, the voice junction and Windows font paths have platform checks or system alternatives. The Python wrappers put their selected ffmpeg first on the child process's PATH. Direct Node and QA commands also need the tools on PATH. Graphics fetch the specified web fonts and verify that they loaded. Offline fonts, text layout, subtitle burn-in and the voice environment still need Mac tests. |

### Memory and first size

Two-place 4K Windows runs reached roughly 22–26 GB of device-wide memory in use. The full PlayCanvas
run reached 26,452 MiB with 17,847 MiB already in use at launch. macOS, Chrome, CPU sort buffers and
GPU resources compete for unified memory on Apple silicon. Smaller frames reduce target storage.
Both captures still have to fit.

| Unified memory | Starting point for the owner |
|---|---|
| 16 GB | Two small captures, 640×360, one worker or tab, splat depth of field. If memory pressure rises, reduce the captures or use one place. The historical 1080p success used one 1.5-million-splat capture. Avoid large two-place 4K by default. |
| 32 GB | Start at 640×360. Try 1080p with one worker after the small test passes. Two large captures at 4K could leave little room for the system. |
| 64 GB | Start with the same acceptance test. Use 1080p for review, then try a short 4K excerpt with one worker while watching Activity Monitor. Whole-walk 4K on Mac remains unmeasured. |

## A test for your Mac

Use the supplied Git archive of the release candidate containing `tools/mac_test.py`. The example
uses a plain tar archive with the skill files at its root. Put it in Downloads under the name below
and unpack into a new or empty skill folder. If it is already unpacked there, start at `cd`.
Use the prerequisites in `INSTALL-mac.md` (Python 3.12, Node, npm, ffmpeg and ffprobe).
Setup and the test run from the extracted files without a Git checkout.

Choose two distinct small, level captures in meters with visible detail ahead of the origin along +X.
Substitute their paths in the last command. Keep the new output folder on the captures' volume for
the hard links. A previous survey can supply the coordinate frames with `--survey scene.json`
(first place at the top level, second in `places[0]`). The test supplies the walk and effect clocks.

```sh
mkdir -p "$HOME/.claude/skills/splat-walkthrough"
tar -xf "$HOME/Downloads/splat-walkthrough-mac-test.tar" -C "$HOME/.claude/skills/splat-walkthrough"
cd "$HOME/.claude/skills/splat-walkthrough"
python3.12 tools/setup.py
"$HOME/splat-venv/bin/python" -I tools/mac_test.py "$HOME/scans/first.ply" "$HOME/scans/second.ply" --width 640 --out "$HOME/Mac test 640"
```

| Film | Remotion | HyperFrames | PlayCanvas |
|---|---|---|---|
| One place, first 60 frames | Render, shot QA, share | Render, shot QA, share | Render, shot QA, share |
| Two places, one starter ring and a crossing | Full walk and shot QA | Full walk and shot QA | Full walk and shot QA |
| One place, all six effects | Full walk and shot QA | Same walk and shot QA | Same walk with `--dof splat` and shot QA |

PlayCanvas first measures the effects walk at 320×180 with `--mode meter --debug-opts noFx=true`
and per-splat depth of field. It keeps the night effect's daytime backdrop in that pass.
`tools/exposure.py` produces one exposure and white-balance sample per frame. The final render uses
that curve with the six effects enabled. All nine films start at 640×360 in final mode, one worker
or tab. Watch Memory Pressure and swap during the portal. For a later 1080p test, use
`--width 1920` and a new output folder.

Bring back the `bring-back` folder inside the chosen output folder. It holds versions, command logs,
wall times, renderer reports, the PlayCanvas exposure curve, sheets, stills and the automated verdict.

- Expect all nine shot QA logs to pass at the expected frame counts. Check all three one-place share
  copies and the type, timeline, track, portal, effects and preflight checks. Check the backend on each
  Radix film. Look for settled sorts and ANGLE Metal on PlayCanvas, including its meter.
- The PlayCanvas project runs `fxmath-check` and `portalmath-check` on the Mac's own GPU. Both must
  report ANGLE Metal and PASS. The effects check compares CPU and GPU centers for visible and invisible
  splats. Its visible local/radial limit is 0.001 m. The star sort-center tangential limit is 0.040 m
  at 400 m radius. Metal's `asin` may differ from D3D11's. Keep the measured errors and the original limits.
- Open the sheets and stills. In each portal film look for the opening peel, the second capture inside
  the disc, foreground occlusion where geometry permits, and continuity at the crossing. In **each**
  effects film inspect unroll, ripple, scan, dissolve, snow and night. Compare the three engines on
  the Mac. Windows pixel hashes are unsuitable as a Mac acceptance gate.
- Add observations about the pictures and memory pressure. A dark view can mean the walk misses the
  capture. Keep the logs for context loss, software rendering, missing frames or math failures.

## A test for the shared engine installs on your Mac

`tools/deps_test.py` checks the one-install-per-machine layout and the clean command where they have not run yet:
with symbolic links, on APFS, with the Mac build of each engine's headless Chrome. It needs one small capture and
about 2 GB free, makes everything inside the folder you name (its own store too, so `~/splat-engines` is not
touched), and takes about ten minutes. Keep the output folder on the capture's volume.

```sh
cd "$HOME/.claude/skills/splat-walkthrough"
"$HOME/splat-venv/bin/python" -I tools/deps_test.py "$HOME/scans/first.ply" --out "$HOME/Deps test"
```

| What it checks, for each engine | A Mac can differ from Windows because |
|---|---|
| The second project of an engine links the first one's install without running npm | nothing; this is the baseline |
| Every package in `node_modules` is a link that resolves inside the store; `@scope` folders and `.bin` are real | the links are symbolic links, made with `os.symlink` |
| Every `.bin` shim resolves, is executable and is a relative link; `tsc` runs from it | on Windows the shims are small files; on a Mac they are relative symbolic links to `../<package>/<script>` |
| `tsc`, `export-timeline` and `export-track` run through the links | Node resolves a symbolic link to its real path |
| The same frames from a linked project and from one with its own `npm ci` are byte for byte identical | the browser is the Mac build, started through a link; Gatekeeper sees a downloaded program |
| Two linked Remotion projects render at once, each with its own bundle cache and none in the store | the cache folder is found from the project's `package.json` |
| `npm install` and `npm ci` in a linked project leave every file of the install unchanged: size, time and mode | on a Mac npm sets the mode of each script it links, and can rewrite its first line; on Windows it writes its own shims |
| After npm, `install` refuses without `--replace` and relinks with it | nothing |
| `rm -rf` and Python's `rmtree` on a linked project leave the install unchanged | `rm` unlinks a symbolic link; the Finder is checked by hand, below |
| `clean.py`: the dry run deletes nothing; `--all --apply` removes `node_modules`, a sequence and a draft, keeps the master, and the scan is still a hard link | hard-link counts come from APFS |
| A renamed project still resolves its packages | the links are absolute paths into the store |

Once, at the end: `prune` keeps every install in use when the store is named directly, through a symbolic link, and
in another case (`STORE` for `store`: APFS ignores case unless the volume was made case-sensitive); then, with no
project left, `prune --apply` empties the store. The unit tests (`tools/tests/test_deps.py`, `test_clean.py` and
`test_decode_cache.py`) run first. They exercise symbolic links, lock recovery after a kill, cache age limits
and concurrent opens of one synthetic capture.

Options: `--other-volume /Volumes/<disk>/tmp` also puts a store on another volume and links a project to it
(hard links cannot cross volumes; these links can). `--no-render` skips the picture comparison, `--no-npm` the npm
checks (they need the network), `--engines remotion` runs one engine.

Bring back the `bring-back` folder: `result.txt` (PASS or the failed checks), `passed.txt`, `system.txt` (the
volume's file system and whether it ignores case), `timings.json` and a log per step. Then one check by hand, which
a script cannot do: make a linked project, put it in the Trash with the Finder, empty the Trash, and run
`python -I tools/deps.py status --store "<out>/store"`. The install must still be listed whole.

The same script ran on Windows on 2026-12-17 against a 97 MB capture: every check passed in all three engines.
Expect the same on a Mac, with one known open question: whether npm's mode changes reach into the install through a
package link (the `npm` rows). If they do, the row fails and names the engine; the install is then still usable, and
the fix is to say so in `[shared-engine]` and tell `deps.py install` to check modes when it repairs.
