# Stage 0: Start from the starter (never from an empty engine project)

Part of the splat-walkthrough process. `SKILL.md` has the gates, "Working habits" and "Rules that don't bend";
this page has the steps of Stage 0. It is read when that stage begins.

Gates (as in `SKILL.md`):
- On the first walkthrough prompt, open the interactive timeline once before survey for a trusted local scan or
  project. Respect headless and no-browser requests and “survey first”.
- Ask these questions only for new films, alongside the timeline. Ask which shape the user wants if the brief leaves it open
  (widescreen 16:9 is the default). Ask which engine only
  if the user has named none: Remotion is the default.
- Fix every preflight FAIL before the first render. No earlier capture's walk, script, branding or look is a template.

## Steps

### Open the timeline first
Use the scan or project the user identified. If it is missing or ambiguous, ask for its local path. Never run
an untrusted project. For setup alone, unattended jobs, render-only requests or a browser opt-out, skip the
launch (omit `--timeline`). Do the same if the user asks to survey first. Respect installation, network
and privacy limits. On first setup include
`tools/setup.py --review` when allowed. Leave the optional `--scan` test render out of setup unless requested.

**Existing project.** Read `STATE.md` and the project README. Keep its engine, shape, work and decisions.
Reuse the open window. If needed, start it and continue working with the project in place.

    node "<skill>/review/review.mts" timeline "<project>"

**New scan.** Pass the user's choices with `--shape` and `--engine`. For unspecified options open immediately
with provisional defaults (16:9 widescreen and Remotion). Ask about those options alongside the timeline.
Other shapes are 9:16 vertical, 1:1 square and 4:5 portrait. Review can save a new shape with **Use this shape**.
If the user changes engine, preserve the first project and reconcile their edits in the new one.

    python -I "<skill>/tools/new_scan.py" --name "<project-name>" --scan "<path/to/scan>" --brief "<user's walkthrough request>" --install --timeline

Pass the brief as one literal argument. Add only the choices the user supplied. For example, add
`--duration 15 --shape 16:9 --start "entrance" --end "balcony" --subject "windows"` for those explicit
choices. The requested duration must be greater than zero and at most 120 seconds.
Start and end name standing locations. Subject and optional `--reveal` name the first and
last gaze targets. The assistant translates the words into these fields. Leave unconfirmed positions
unmarked. The brief is saved locally in `walk-brief.json`. Never use the words as shell commands.
With Review installed, a plain PLY can start with `--timeline` alone when installation is deferred.
For an existing project preserve its brief and decisions, adding a missing brief only from the user's
request. Never add a starter stamp yourself.

Give the user the local URL returned by the launcher. Explain that the starter walk is provisional until survey
and blocking. They can scrub, pin notes and draft changes now. Continue without waiting for the browser to close.
Opening Review grants no permission to render, show people in the film or approve a route.
For several rooms or levels, keep the timeline for notes and block the route by hand after survey.
For a portal between captures, start with the first place and follow `guide-portals.md` from Stage 0.

If the browser does not open, offer the printed link. Without WebGPU, try the slower WebGL2 preview.
If launch or preview fails, say why in one line, for example “The preview is unavailable, so I’ll survey
the scan and plan the walk by hand.” Keep the project, run preflight below and continue to Stage 1.
Do not wait for Review or recreate the project. Retry later with the existing-project command.

### Check the project

    python -I "<skill>/tools/preflight.py" "<project>"

new_scan copies `<skill>/core` and the engine's adapter (`<skill>/adapters/<engine>`; Remotion unless you say
otherwise) into a new folder beside the scan (`--parent` to choose another). The starter belongs to no capture. It
creates `<parent>/<name>`: pass the destination's parent, not the destination itself, and do not pre-create a nested
project. Once created, `python -I tools/survey_status.py` in that project reports tools, calibration and view coverage
in one call, without loading the scan or installing anything. It does not replace preflight.
It carries the camera model, phone simulation, sound, voice and delivery tools, and every shared fix so far. Its
`blocking.ts`, `brand.json`, `vo.py` script lines and `cues.json` are labeled placeholders, so a new project compiles
and renders before it is blocked.
- `--install` gives the project its engine without a copy of it: the packages are installed once per machine and
  the project's `node_modules` holds links to them `[shared-engine]`. A project whose `node_modules` is missing (an
  old one, or one that `tools/clean.py` cleaned) gets it back with `python -I <skill>/tools/deps.py install
  <project>`. Do not run `npm ci` or `npm install` in a project unless it is meant to keep its own packages
  (`--install-local`).
- Fix every preflight FAIL before the first render. Then write the scene-specific files that new_scan prints, from the
  new brief and `story.md`. No earlier capture's walk, script, branding or look is a template.
- **The scan's format `[scan-formats]`.** Ask for the original PLY first: the other formats store rounded values and lose
  some quality. `--scan` (or `--ply`, the same option) also takes a compressed PLY, SPZ, SOG (`.sog` or `meta.json`),
  `.splat`, `.ksplat`, LCC and LCC2. It converts them to `<scan>.from-<format>.ply` in the project's parent folder and
  links that file. Keep it: later films from the same scan reuse it.
  - The first conversion downloads the converter (about 250 MB, once per machine, in `~/splat-engines`; `SPLAT_ENGINES`
    moves it). Tell the user before it starts. On Queensboro Plaza (10,911,308 splats), a 273 MB SPZ v4 produced
    a 2.58 GB PLY. The 349 MB `.splat` produced a 611 MB PLY without view-dependent color.
  - LCC and LCC2: the tool lists the levels of detail and takes the finest one that suits the graphics card. `--lod <n>`
    picks another (0 is the finest). A sky stored in the scan is linked too. The project goes beside the capture's
    folder, not inside it.
  - SPZ v4, SOG, compressed PLY and `.splat` passed CPU survey checks on Queensboro Plaza. Ask for a PLY for a
    distant sky because SPZ can lose positions beyond ±2,048 units on any axis. Tell the user that `.ksplat`, LCC
    and LCC2 are untested on real captures. Check the splat count, the up direction and
    the first survey views before going on.
  - An ASCII PLY is linked with a warning, but the survey tools cannot read it. Ask for a binary PLY.
- `--from <project>` copies another project's code instead. Use it for a second film from the same capture, whose
  shared files must stay identical `[multi-film]`. When `--scan` is the same scan as `<project>/public/scene.ply`,
  `new_scan` keeps `src/scene.json` and `src/generated/` (`afdepth.json`, `floor.json`, `floors.json`, `exposure.json`,
  `survey.json`); when the scan differs, it writes neutral placeholders and prints a warning.
- A scan that came with a separate sky file (a street scan's dome): new_scan links only the capture, so link the sky
  too, `python -I tools/addplace.py --sky <sky>`, in every project made from it. All three engines draw it with
  the capture; without it the open sky is black `[pc-sky]`.
- A fix that every project needs goes into the skill as well as the project (Stage 6): `core/` if it is about the
  walk, the picture, the sound or a check; `adapters/<engine>/` only if it is about how that engine draws or encodes.

## Engines
A project renders with one video engine. The walk, the phone look, the sound and every check are the same in all of
them: they live in the core, and an engine only supplies the frame clock, the capture and the encode (PlayCanvas
also supplies the splat renderer). The stages name renders by what they are (the internal preview, the 1080p final
master, a still); the project's `ENGINE.md` has the command for each.

| Engine | Choose it when | Covers |
|---|---|---|
| `remotion` (default) | you want the whole process in one project | everything: preview, master, stills, survey views, metering, branding layer, 4K/6K/8K YouTube files |
| `hyperframes` | the film continues in HyperFrames, or you want an Apache-2.0 engine | preview, master at any size, stills, metering. Not yet: survey views, the branding layer and the YouTube packaging script (`ENGINE.md` lists the gaps) |
| `playcanvas` | you want PlayCanvas's own splat renderer (MIT), or the film continues in a PlayCanvas scene | preview, master at any size, stills, metering. Not yet: survey views, the branding layer, the YouTube packaging script, several browsers at once (`ENGINE.md` lists the gaps) |

Remotion and HyperFrames draw the same walk with Radix on WebGPU. The earlier 1905-frame comparison on Spark
found one color value of one pixel one level apart (`[hf-match]`). PlayCanvas shares the camera (the track, the phone's passes and constants)
but draws the splats itself: its framing and timing match exactly, its picture closely but not pixel for pixel
(`[pc-match]`). Don't cut between a PlayCanvas render and another engine's within one film.
A project's walk can be rendered by another engine's project without touching it:
`node scripts/export-track.mts --from <project>`.
PlayCanvas renders two places joined by one starter ring, with per-splat depth of field, up to 7680x4320
(`[pc-places]`), and one-place effects (`dissolve`, `scan`, `night`, `snow`, `unroll`, `ripple`) with `--dof splat`
or `--dof off` up to 7680x4320 (`[pc-fx]`, proved through 4K). Use Remotion or HyperFrames for effects in a
multi-place or portal film, effects combined with graphics inside the scan, or a portal film with a tuned or missing
ring look, graphics, sky files, more than two places, more than one link, or depth of field other than splat.
The original six graphics designs render in a single scan in all three engines. Fitted graphics need Radix on WebGPU.

## The skill's files
| File | What it holds |
|---|---|
| `story.md` | The principles: one promise acted out, a person not a camera, orient → explore → reveal → resolve, words on their moments, a trick made of the medium. Not tied to any capture. |
| `lessons.md`, `lessons/` | Every rule we have learned: symptom, cause, rule and check. Each has a tag, e.g. `[pixel-radius]`. `lessons.md` is the index (every tag, its one-line rule, the file it is in); the lessons are in `lessons/<topic>.md`. |
| `diagnose.md` | When the user reports a problem: their words → the test to run → the fix. |
| `stages/` | One page per stage (`0-setup.md` to `6-retro.md`): the steps and commands of that stage. `SKILL.md` keeps the gates and says when to read each. |
| `guide-portals.md`, `guide-effects.md`, `guide-graphics.md`, `guide-glide.md`, `guide-background.md` | The process for films of several places, for effects, for graphics inside the scan, for a constant-speed glide and for the background. Read one only when the film needs it. |
| `guide-graphics-dressing.md` | String lights and lanterns inside the scan. `guide-graphics.md` says when to read it. |
| `guide-graphics-reference.md` | The long reference for graphics inside the scan: new designs, fitting and the place-sheet brief. `guide-graphics.md` says when to read it. |
| `projects.md` | What a project record holds, and the skill's backlog of ideas. |
| `projects.local.md` | Your machine only, never published: each project's folder, and optional settings: `venv:` (the tools' Python), `tts-venv:` (the voice venv new projects link) and, only when it is not the one on the PATH, `ffmpeg:` (the ffmpeg the tools use). |
| `core/` | The capture-free starting code every engine shares: the walker model, the phone camera (Radix scene, per-frame sort, depth of field, sensor and ISP passes), the camera track, and the survey, QA, sound, voice and delivery tools. Its walk, script and branding are labeled placeholders. `core/TOOLS.md` lists every tool. |
| `adapters/<engine>/` | One thin adapter per video engine, laid over the core: `remotion`, `hyperframes` and `playcanvas`. Each has an `ENGINE.md` with its files and render commands. `adapters/README.md` says what an adapter must do and how one is proved. |
| `review/` | The interactive timeline for the project's walk, sound and notes (`node <skill>/review/review.mts timeline <project>`). `review/README.md` has its commands, keys and files. |
| `tools/new_scan.py` | Makes a new scan project from `core/` plus one adapter (`--engine`), or from another project with `--from`. |
| `tools/preflight.py` | Lints a project for known pitfalls. |
| `tools/vidqa.py` | Checks a video before it is sent. |
| `tools/setup.py` | First-time setup with Python 3.12: makes the tools' venv (and the voice venv with `--voice`), writes `venv:`, `tts-venv:` and `ffmpeg:` into `projects.local.md`, runs `check_env.py`, and with `--scan` renders 2 s. `INSTALL-mac.md` and `INSTALL-windows.md` have the steps. |
| `tools/check_env.py` | Checks a machine: the Python packages the tools import (`requirements.txt`, and `requirements-voice.txt` with `--voice`), the ffmpeg features the scripts use, Node, npm and free disk space. |
| `tools/deps.py` | Shares installs. `install` and `prune` lock the store. `status` lists it `[shared-engine]`. |
| `tools/clean.py` | Dry run until `--apply`. `--caches` and `--shared-caches` take `--older-than DAYS`. |
| `MAC.md` | Running on macOS: what differs from Windows, what has not been checked on a Mac yet, and a short test. |

The project tools the stage pages name (`tools/qa.py`, `share.py` and so on) come with the new project. Its `TOOLS.md`
lists each tool by stage, and the top of each file gives its arguments.
