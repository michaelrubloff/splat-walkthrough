# Lessons: the core and its engine adapters

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

## Engines: the core and its adapters

The Remotion timing, GPU checks, sort retries and review playback measurements below were recorded with Spark.
Current projects draw with Radix on WebGPU and use the same sorted frame for playback and pause. See
`review/README.md` for timing on Radix and the two adapter guides for current checks.

- **[same-frames] Prove a renderer refactor with identical frames.** Core/adapter split, 2026-11-17.
  - The renderer moved out of the Remotion component into `src/phone.ts` so that a second engine could share it.
    "It looks the same" is not a check for a change like that.
  - Check used: two throwaway projects, one made from the skill before the change and one after, with the same scan,
    `scene.json`, walk and exposure file. 1002 PNG frames (461 at 1080p final, 461 preview, 30 metering, 4 at 4K,
    3 debug stills, 2 survey views, 41 branding) had the same SHA-256, and so had the timeline; preflight, `tsc` and
    eslint printed the same lines. A second render of the "before" project was identical too, so a difference would
    have meant something. Then the real test: an existing 63.5 s master, re-rendered after the change from copies of
    its project's walk files, came out as the same file, byte for byte.
  - Rule: a change to `src/phone.ts`, `src/track.ts` or `src/camera-sim.ts` that is not meant to change the picture is
    checked this way: PNG sequences, hashed and compared. Cover final and preview modes, a second resolution and the
    debug options, and give both projects a real `scene.json` and walk (the placeholders show almost nothing).
  - Used again when places and portals went into the core (2026-11-17): 177 Remotion PNGs (1080p final, preview,
    metering, 4K, debug stills, survey views) and 90 HyperFrames PNGs had the same hashes before and after, the
    timeline and the track were the same files, and every survey and check tool printed the same lines. Make the
    "before" project from `git archive` of the skill before the first edit.
  - *Enforced: habit (`stages/6-retro.md`).*
- **[engine-track] Every engine draws from one sampler.** HyperFrames adapter, 2026-11-17.
  - The timeline that the checks read (`tools/out/timeline.json`) cannot drive a renderer: it has one sample per
    frame, at the frame's start. The picture needs the stabilized camera at mid-readout (6 ms later) and 16 raw
    orientations across the readout and exposure, for rolling shutter and motion blur.
  - Rule: `frameInputs` (`src/track.ts`) is the only code that samples the walker model for a frame. An engine calls
    it live or reads `tools/out/track.json` (`scripts/export-track.mts`); it never re-derives the camera. The track
    also carries the phone's constants and the scene transform, so a walk rendered by another engine's project keeps
    its own lens and look (`export-track.mts --from <project>`; a project made before the split has those constants in
    its `Walkthrough.tsx`, and the exporter reads them there).
  - The two routes agree to about 1e-14, not to the bit: JSON keeps every number exactly, but Node (the exporter) and
    Chrome (a live engine) evaluate the walker model to slightly different doubles. In pictures that is nothing, or
    one color value one level apart in a rare frame (`[hf-match]`). Engines that must match bit for bit have to take
    the camera the same way.
  - *Enforced: preflight (`[hf-track]`, and `[engine-track]` in a PlayCanvas project); `hf_render.py` and
    `pc_render.py` export the track before every render.*

- **[win-prio] On Windows, keep the render's browser out of background scheduling.** Tutorial benchmark, 2026-11-28.
  - The same 898-frame walk of a 10.9M-splat scan at 1080p, one browser, took 8 to 11 minutes on a Windows
    workstation with a large workstation card and a fast desktop processor, and 3 to 4.5 minutes on an M2 Pro laptop.
    The frames were the same (42.5 dB or better on the lowest frame). The workstation's graphics card was busy a
    median of 11% of the time: the frame time goes to sorting the splats on the processor and moving data between
    processor and card, which a bigger card does not speed up.
  - Part of it is Windows: it schedules the headless Chrome's processes as background work. PlayCanvas, 90 frames:
    0.48 s a frame at the default (sort and draw 248 ms median), 0.34 s at above-normal priority (134 ms), 0.33 s at
    high; normal priority gains nothing; the frames had the same SHA-256 every time. Chrome's own flags against
    background throttling (`UseEcoQoSForBackgroundProcess`, `--disable-background-timer-throttling`) changed nothing;
    the power plan was already High performance.
  - The whole walk, one browser, before and after: Remotion 10:43 -> 6:18, HyperFrames 10:11 -> 5:51, PlayCanvas
    8:07 -> 5:25; PlayCanvas's 898 frames had the same SHA-256 before and after, so the picture does not change.
  - Rule: every render runs under `tools/prio.py`, which keeps the render's whole process tree at above-normal
    priority on Windows (a no-op elsewhere). `pc_render.py`, `hf_render.py` and `youtube4k.py` do it themselves;
    a Remotion render from the command line is prefixed `python -I tools/prio.py -- npx remotion render ...`.
  - Don't quote render speed from one machine as the engine's speed. Name the machine, and on Windows check that the
    render ran under `prio.py`.
  - *Enforced: the render scripts; habit for a Remotion render typed by hand.*
- **[rm-gpu] Stop a Remotion render when headless Chrome falls back to a software renderer.** 2026-12-02.
  - Without hardware WebGL (SwiftShader, llvmpipe, Microsoft Basic Render Driver and similar), headless Chrome renders
    far slower and not bit for bit with a hardware master. HyperFrames (`[hf-gpu]`) and PlayCanvas (`[pc-gpu]`)
    already stopped on software WebGL; Remotion did not.
  - Rule: `isSoftwareWebGl` and `webGlRendererInfo` in `src/track.ts` are the single detector shared by all three
    engines (accepting hardware ANGLE/Metal, D3D11 and OpenGL strings and rejecting SwiftShader, llvmpipe, software
    and Basic Render). `src/phone.ts` queries the WebGL renderer before loading the scan and calls `onWebGl`;
    `src/Walkthrough.tsx` (`engineFor`, shared by `Walkthrough`, `Walkthrough4K`/`6K`/`8K`, `Preview`, `Meter` and
    `Survey`) logs `[splat] gl renderer: <renderer>` and stops with `[rm-gpu]` unless `allowSoftwareGpu: true` is
    passed in props. `tools/youtube4k.py` prints the last 20 lines on failure so the error stays visible.
  - Check: forcing software WebGL (`--gl=swiftshader`) stopped both a `Walkthrough` still and `Walkthrough4K` in under
    10 s before loading the scan; with `allowSoftwareGpu: true`, a `Preview` still completed cleanly. Overhead: one
    `getParameter` and regex test per browser tab (< 0.1 ms once; 0 ms per frame).
  - *Enforced: `src/Walkthrough.tsx` (`engineFor`), `src/phone.ts`, preflight (`[rm-gpu]`).*
- **[rm-sort] Stop a Remotion render on any frame whose splat sort did not settle.** 2026-12-02.
  - `waitSorted` in `src/phone.ts` gives up after 60 tries (200 in portal or effects films) and increments
    `sortGaveUp`. Previously `src/Walkthrough.tsx` only threw when `e.portals || e.effects` was set, so a plain
    one-place film drew an unsettled frame silently (`[hf-sort]`).
  - Rule: `src/Walkthrough.tsx` and `src/Survey.tsx` stop the render with `[rm-sort]` whenever `sortGaveUp` rises on
    a frame, in every film. `debug.sortTries` (`0` forces a give-up) lets a check prove the stop directly.
  - Check: on a plain one-place film, `debug.sortTries: 0` stopped frame 60 with `[rm-sort]` without writing an output
    file; reference frames across one-place, six-effect and two-place portal films in Remotion and HyperFrames stayed
    byte-identical. Overhead: one integer comparison per frame (0 ms).
  - *Enforced: `src/Walkthrough.tsx`, `src/Survey.tsx`, preflight (`[rm-sort]`).*
- **[review-window] The review window plays with an older sort and is exact when paused; judge it against a render before trusting it for a new kind of film.** Review window build, 2026-12-06.
  - Sorting 5 million splats takes about 60 ms (18 ms distance readback, 38 ms sort, 6 ms order upload), and drawing
    takes under 1 ms. Waiting for the sort on every frame gave 13 frames a second at 640x360. The window now draws
    each live frame with the newest finished sort and starts the next sort itself (`LIVE_SORT_TRIES = 0` in
    `review/src/page/view.ts`); nothing in `src/phone.ts` changed. Measured: 30 frames a second on a 5 million splat
    walk (12 sorts a second), on a scan with a snow effect (8 sorts a second) and on a film with a shader effect, a
    ticker and sound (7 sorts a second, one second at 18 frames).
  - A paused frame waits for a settled sort (71 to 214 ms) and is the render's picture: largest difference 0 against
    `hf_render.py` (640x360 Draft look and 1080p Final look), and 1 level in 48 of 230,400 pixels against Remotion's
    own still on a Remotion project.
  - A change to the walk, looks, leans, glide or background updates the open window in 234 to 626 ms without
    loading the scan again. A change to the lens, or to anything an effect builds into its shader, reloads it.
  - A film with portals or several places still waits for each sort while playing; its rate was not measured.
  - Finding the scan point under a click takes 222 to 239 ms and can miss near blurred edges (one pick landed 0.28 m
    under the floor), so a note also carries the distance from the lens.
  - Rule: read motion and timing from playback, and read the picture only from a paused frame marked `exact`. Before
    trusting the window for a kind of film it has not shown before (a new effect, portals, another engine), render
    one frame and compare it with the paused frame; they must agree within 2 levels.
  - *Enforced: the window's `exact` mark; `review/test/film.test.mts` (the film file's track equals `export-track.mts`).*

- **[shared-engine] One engine install per machine; a project links to it, one link per package.** 2026-12-17.
  - A disk audit of one machine found 267 `node_modules` folders under the projects made with this skill, 92 GB in
    all: every project and every proof scaffold had run its own `npm ci`. About 80 of them were the same 0.75 GB
    Remotion install, and 24 GB of the total was the same headless browser, which Remotion downloads into
    `node_modules/.remotion` on a project's first render. The scan never had this problem: it is a hard link.
  - Linking a project's whole `node_modules` to one shared folder is not enough. Remotion keeps its bundle cache in
    `node_modules/.cache/webpack` and, when it finds a cache there that belongs to another project, deletes all of
    them (`@remotion/cli` `setup-cache.js`, `other-exists`): two projects would clear each other's cache at every
    render. And `npm install`, run in such a project by mistake, wrote through the links to `.bin` and to the scope
    folders (`@types`, `@remotion`) and left the shared install without `@remotion/cli` and `@types/react`.
  - Rule: `tools/deps.py install <project>` (what `new_scan.py --install` runs) installs an engine once per machine,
    in `~/splat-engines/<engine>-<key>`, where the key is the project's `package.json`, `package-lock.json`,
    `vendor/`, `.puppeteerrc.cjs` and `.npmrc` without the project's name, with the system and processor. The project's `node_modules` is a real folder that
    holds one link per package (a scoped package by itself, inside a real `@scope` folder), a link to `.remotion`,
    copies of the `.bin` shims, and the project's own `.cache`. Remotion's browser is fetched into the install when
    it is made (when that fetch fails, the first render downloads it there). To change a project's packages, give it its own first: `deps.py install <project> --local`.
  - Measured on Windows, 2026-12-17, with a 97 MB scan: 6 Remotion frames, 4 HyperFrames frames and 4 PlayCanvas
    frames rendered from a linked project are byte for byte the frames of a project with its own `npm ci`; two
    linked Remotion projects rendering at once each keep their own cache; `npm install`, `npm install <package>`,
    `npm ci` and `remotion upgrade` in a linked project left every file of the shared install unchanged (npm
    replaces the links with its own copies and leaves the marker, so a project counts as having its own packages
    as soon as one package there is a real folder, and `install` then deletes nothing without `--replace`). The second
    project of an engine installs in under a second. Not yet run on macOS or Linux, where the links are symbolic
    links.
  - A second reader, given only the code and asked for ways it deletes what it should not, found eight in the
    first version, seven of them reproduced: `prune` deleted any folder in the store folder that was not a finished
    install (a store pointed at a folder of projects would have lost them); a store named by a relative path or
    through a link at install time looked unused at prune time; a prune stopped part way left an emptied install
    marked finished. Rule for a tool that deletes: it touches only names it made (`<engine>-<16 hex>`), compares
    places by their resolved paths, removes the "finished" mark before the contents, and is read by someone who did
    not write it before it ships.
  - A third reader, another model given the finished branch, found more of the same kind: a folder in the store
    was still deleted on its name alone (it now needs the tool's own file inside); a project on an unplugged Mac
    volume counted as gone, because only a Windows drive letter was checked (the volume is now recorded with the
    project); two spellings of one folder on a volume that ignores case compared unequal (`os.path.samefile` now);
    `--replace` deleted a project's packages before it knew the links could be made (they step aside and come back
    on failure); and an engine update left the old engine's scope folders and command shims behind.
  - Install and prune now lock the store for selection, publication, registration and removal. Each build has
    its own staging lock during package and browser setup. The system releases the locks on process exit.
    Tests on Windows killed a lock holder and tried prune during linking with simulated package installs.
  - The Python tools share one capture-space array in `~/splat-cache` across projects and places. The key combines
    decoder version, size and the same sampled digest as `new_scan.py`. A synthetic scan on Windows gave the
    previous array byte for byte, including with two writers. On a real 243 MB scan (3.75 million splats kept,
    Windows, 2026-12-17) the shared array equals the old decoder's byte for byte, the entry is 115 MB, the first
    open took 0.8 s and later opens 0.01 s, and a second project of the same scan opened it with no copy of its
    own. A multi-GB scan and macOS have not been measured for this change.
  - *Enforced: `tools/tests/test_deps.py` (the layout, sharing, repair, removal that never touches the install,
    prune, and one test per finding of both reviews), `tools/tests/test_decode_cache.py`, `new_scan.py --install`
    and `tools/deps_test.py` on a machine
    (`MAC.md`).*
- **[project-disk] A project keeps only what cannot be made again; the rest has a clean command.** 2026-12-17.
  - The same audit: the projects of one machine showed 1.18 TB. About 0.9 TB of that was the scans counted once per
    hard link, which cost nothing. The real cost was three things nobody removed: the engine installs
    (`[shared-engine]`), 41 GB of image sequences in 90 folders from adapter proofs, several of them plain reruns
    written beside the first run (`final`, `final_again`; `rm_run`, `rm_run2`), and the tools' caches (a
    `tools/out/splats.npy` of about 330 MB in every project of one scan). A normal film's project was 4 to 5 GB;
    the proof matrix, a full project per engine per variant and all of them kept, was most of the rest.
  - Rule: when measuring a folder of projects, count a file with several hard links once. A proof's record is its
    numbers and stills; its scaffolds are deleted when those are written down, and a rerun reuses the folder name.
    `tools/clean.py` lists what a project can make again by category, with the command that makes each again, and
    deletes only with `--apply` and a named category; it never deletes the scan, a file in `out/` itself, the
    voice, the review notes, or a file in `tools/out` it has no rule for. An image sequence is 20 or more files of
    one name whose numbers go up by one step: twenty numbered photographs in a folder are not one.
  - *Enforced: `tools/clean.py` and `tools/tests/test_clean.py`; the retro's step 7 (`stages/6-retro.md`); habit for
    proof scaffolds.*
