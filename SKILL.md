---
name: splat-walkthrough
description: Use when making a video from a Gaussian splat, 3DGS or radiance-field capture (a .ply/.spz scan), such as a handheld phone walkthrough, tour or flythrough rendered with Spark through Remotion or HyperFrames, or with PlayCanvas. Also use when the user reports holes, white blotches, softness, a short-looking walker, colour shifts, odd footsteps, voice or subtitle problems in such a video, or asks for 4K/6K/8K or YouTube versions of it.
---

# Splat walkthrough: from scan to finished video

Each review has taught us something about what makes these films work. This skill is where that knowledge lives,
independent of any one capture, so that every new scan starts where the last one ended and adds one thing.
Read `story.md` (the principles of a good walkthrough story) at the start of a film. The lessons (the rules and
checks that serve the principles) are read stage by stage, never all at once: "What to read when" below says which.
Add to both at the end.

Skill folder: where this skill is installed, usually `~/.claude/skills/splat-walkthrough` (shown as `<skill>` below).

| File | What it holds |
|---|---|
| `story.md` | The principles: one promise acted out, a person not a camera, orient → explore → reveal → resolve, words on their moments, a trick made of the medium. Not tied to any capture. |
| `lessons.md`, `lessons/` | Every rule we have learned: symptom, cause, rule and check. Each has a tag, e.g. `[pixel-radius]`. `lessons.md` is the index (every tag, its one-line rule, the file it is in); the lessons are in `lessons/<topic>.md`. |
| `diagnose.md` | When the user reports a problem: their words → the test to run → the fix. |
| `projects.md` | Your record of past projects (generic descriptions only; it starts empty), and the next-level backlog. |
| `projects.local.md` | Your machine only, never published: each project's folder, and optional settings: `venv:` (the tools' Python), `tts-venv:` (the voice venv new projects link) and, only when it is not the one on the PATH, `ffmpeg:` (the ffmpeg the tools use). |
| `core/` | The capture-free starting code every engine shares: the walker model, the phone camera (Spark scene, sort wait, depth of field, sensor and ISP passes), the camera track, and the survey, QA, sound, voice and delivery tools. Its walk, script and branding are labelled placeholders. `core/TOOLS.md` lists every tool. |
| `adapters/<engine>/` | One thin adapter per video engine, laid over the core: `remotion`, `hyperframes` and `playcanvas`. Each has an `ENGINE.md` with its files and render commands. `adapters/README.md` says what an adapter must do and how one is proved. |
| `tools/new_scan.py` | Makes a new scan project from `core/` plus one adapter (`--engine`), or from another project with `--from`. |
| `tools/preflight.py` | Lints a project for known pitfalls. |
| `tools/vidqa.py` | Checks a video before it is sent. |
| `tools/setup.py` | First-time setup with Python 3.12: makes the tools' venv (and the voice venv with `--voice`), writes `venv:`, `tts-venv:` and `ffmpeg:` into `projects.local.md`, runs `check_env.py`, and with `--scan` renders 2 s. `INSTALL-mac.md` and `INSTALL-windows.md` have the steps. |
| `tools/check_env.py` | Checks a machine: the Python packages the tools import (`requirements.txt`, and `requirements-voice.txt` with `--voice`), the ffmpeg features the scripts use, Node, npm and free disk space. |
| `MAC.md` | Running on macOS: what differs from Windows, what has not been checked on a Mac yet, and a short test. |

The project tools named below (`tools/qa.py`, `share.py` and so on) come with the new project. Its `TOOLS.md`
lists each tool by stage, and the top of each file gives its arguments.

## What to read when
A session re-reads everything it has read on every later turn, so read what the stage in hand needs and no more.
**Do not read the lessons in full at the start.** Read a stage's lesson files when you enter that stage, and read
them whole then: a lesson marked "Enforced: habit" is kept only by being read. When a stage's text or a tool's
message names a tag you have not read (`[pixel-radius]`), find it in `lessons.md` and read that one lesson.

| When | Read |
|---|---|
| Any session | This file through "Commands", and "Rules that don't bend" at its end; then only the stage in hand. In a session that continues a project: its `STATE.md` and README first. |
| Before anything is sent to the user (every stage) | `lessons/review.md`. |
| Setup (Stage 0) | Stage 0; the project's `ENGINE.md` and `TOOLS.md`. `INSTALL-*.md` or `MAC.md` only if the machine is not set up. |
| Survey (Stage 1) | Stage 1; `TOOLS.md` "Stage 1"; the lessons `[distance]` `[garbled-text]` `[reflections]` `[frozen-people]` `[ply-copy]`. |
| Planning the walk (Stage 2) | `story.md`; the README's Scene notes; Stage 2; `lessons/walk.md`; `TOOLS.md` "Stage 2". |
| Motion preview and the user's notes | `lessons/review.md`, `lessons/rendering.md`; for each note, its row in `diagnose.md` and the tag it names. |
| Sound (Stage 3) | Stage 3; `lessons/sound.md`; `TOOLS.md` "Stage 3". |
| Voice, subtitles and branding (Stage 3, and whenever `src/brand.json` is written, in a film with no voice too) | `story.md` 7–8; `lessons/voice.md` (it holds `[brand-research]` and `[brand-layer]`). |
| Delivery and high-res files (Stage 4) | Stage 4; `lessons/delivery.md`, `lessons/rendering.md`. |
| Fixes after review (Stage 5) | Stage 5; `diagnose.md`; the lessons it names; `lessons/delivery.md` (`[versions]`). |
| Effects | "Effects" below; the README's Scene notes; `story.md` 11–13; `lessons/effects.md`; `[pure-time]` `[glow-key]` `[frozen-people]`. |
| Portals and places | "Films of more than one place" below; the README's Scene notes (one block per place); `story.md` 11–12; `lessons/places.md`; `lessons/sound.md` (`[place-sound]`) for their sound. |
| Graphics inside the scan | "Graphics inside the scan" below; the README's Scene notes; `lessons/graphics.md`; `[pure-time]`; in a `playcanvas` project also `[pc-gfx]`. |
| Engine: `remotion` | The project's `ENGINE.md`; `lessons/engines.md`; `[colorspace]` `[concurrency]`. Once, before the first render. |
| Engine: `hyperframes` | The project's `ENGINE.md`; `lessons/engines.md`, `lessons/hyperframes.md`. Once, before the first render. |
| Engine: `playcanvas` | The project's `ENGINE.md`; `lessons/engines.md`, `lessons/playcanvas.md`. Once, before the first render. |
| Retro, or a change to the skill's shared code (Stage 6) | Stage 6; `lessons.md` (the index and the shape of a lesson); `lessons/engines.md`; `adapters/README.md` for a change to an adapter. |

## Working habits
These cut reading, turns and repeated work. None of them removes a check, a review gate or a look at the picture.
- **Small edits.** Change a file with an edit of the lines that change; do not write a whole file again.
- **One call for routine commands.** Chain commands that always run together (`a; b; c`, as Stage 2 does). After a
  render, `python -I tools/shotqa.py <file> -- <vidqa options>` runs vidqa, the pop check and a contact sheet in one
  call and prints one verdict with the images you still have to open.
- **One sheet, few full-size images.** Tile a round's test stills into one contact sheet (1600 px wide or less) and
  open that. Open two or three stills at full size per round, the ones that decide it. This is the default for
  routine rounds only: the stills a stage names (a ring's five moments, an effect's moments, a graphic's step 5),
  the crops vidqa saves and the crops of the people check are always opened.
- **Two stills before a full render of an effect or a graphics shot:** the shot's first frame, and the frame where
  the subject is largest, at 1080p final. Go on to the full render only if both pass: text reads at full size
  (capitals of 18 px or more), and the thing is physically grounded (it stands on, hangs from or lies on something
  real, at the right scale, lit like what is beside it) and clearly intended (nobody would take it for a glitch or
  an overlay). This comes before the full render; it replaces none of the stills that the stage asks for.
- **Survey once.** The survey's findings go into the README's Scene notes (Stage 1). Later stages read them.
- **Session notes at every review gate.** Each time you stop for the user (a survey question, a motion round, the
  script, the sound, a preview of portals, effects or graphics, a delivery, a fix), write the project's `STATE.md`
  again, 10 lines or so, before you send:

      # <project>: where this project stands
      Updated: <date>, after: <what was just sent or approved>
      - Approved by the user: <motion v3, script, voice takes, sound v2 ...>
      - Pending (sent, waiting for notes): <file, what was asked>
      - Next step, exactly: <the command or the edit>
      - Standing decisions (people may appear? approved script and voice takes, never regenerated; branding):
      - Key files: <the files this stage edits; the timeline or master the next stage starts from>
      - Latest files (version, path, which checks passed):
      - Open questions for the user:

  Tell the user they can start the next stage in a new session: "read `STATE.md` and the README of <project>, then
  go on". A long session re-reads all of its history on every turn; a new one starts from these two files. In such a
  session read them first, trust what they say is approved, and do not survey or render again to find it out.

## Engines
A project renders with one video engine. The walk, the phone look, the sound and every check are the same in all of
them: they live in the core, and an engine only supplies the frame clock, the capture and the encode (PlayCanvas
also supplies the splat renderer). The stages
below name renders by what they are (the internal preview, the 1080p final master, a still); the project's
`ENGINE.md` has the command for each.

| Engine | Choose it when | Covers |
|---|---|---|
| `remotion` (default) | you want the whole process in one project | everything: preview, master, stills, survey views, metering, branding layer, 4K/6K/8K YouTube files |
| `hyperframes` | the film continues in HyperFrames, or you want an Apache-2.0 engine | preview, master at any size, stills, metering. Not yet: survey views, the branding layer and the YouTube packaging script (`ENGINE.md` lists the gaps) |
| `playcanvas` | you want PlayCanvas's own splat renderer (MIT), or the film continues in a PlayCanvas scene | preview, master at any size, stills, metering. Not yet: survey views, the branding layer, the YouTube packaging script, several browsers at once (`ENGINE.md` lists the gaps) |

Remotion and HyperFrames draw with the same renderer (three.js and Spark), so the same walk gives the same picture
in both: their lossless frames match pixel for pixel (in a 1905-frame check, all but one colour value of one pixel,
which was one level apart: `[hf-match]`). PlayCanvas shares the camera (the track, the phone's passes and constants)
but draws the splats itself: its framing and timing match exactly, its picture closely but not pixel for pixel
(`[pc-match]`). Don't cut between a PlayCanvas render and another engine's within one film.
A project's walk can be rendered by another engine's project without touching it:
`node scripts/export-track.mts --from <project>`.
PlayCanvas renders two places joined by one starter ring, with per-splat depth of field, up to 7680x4320
(`[pc-places]`), and one-place effects (`dissolve`, `scan`, `night`, `snow`, `unroll`, `ripple`) with `--dof splat`
or `--dof off` up to 7680x4320 (`[pc-fx]`, proved through 4K). Use Remotion or HyperFrames for effects in a
multi-place or portal film, effects combined with graphics inside the scan, or a portal film with a tuned or missing
ring look, graphics, sky files, more than two places, more than one link, or depth of field other than splat.
Graphics inside a single scan render in all three engines.

## Commands (run in the project folder; 30 fps; masters are BT.709)
The commands are the same in PowerShell and in a macOS or Linux shell. **Which Python:** if `projects.local.md` has
a `venv:` line, run every `python` command in this skill with that venv's interpreter, written out in full
(`<venv>/Scripts/python.exe` on Windows, `<venv>/bin/python` on macOS and Linux); nothing needs activating. Without
that line, `python` is whichever Python has numpy, scipy, Pillow and matplotlib. The voice tools use `.venv-tts`.

Remotion (`adapters/remotion/ENGINE.md` has the full list):

    python -I tools/prio.py -- npx remotion render Preview tools/out/pv.mp4 --codec=h264 --crf=20                  # internal only
    python -I tools/prio.py -- npx remotion render Walkthrough out/<name>_master_v<N>.mp4 --props=tools/props_noaudio.json --codec=h264 --crf=12 --image-format=png
    npx remotion still Walkthrough out/f<frame>.png --frame=<frame> --props=<props.json> # a 1080p final still
    python -I tools/youtube4k.py --res 4K --version v<N>            # renders Walkthrough4K natively + current mix and subs

HyperFrames (`adapters/hyperframes/ENGINE.md`):

    python -I tools/hf_render.py --out tools/out/pv.mp4 --width 640 --mode meter --crf 20       # internal only
    python -I tools/hf_render.py --out out/<name>_master_v<N>.mp4                               # 1080p final master
    python -I tools/hf_render.py --out out/f<frame> --frames <frame>-<frame> --png              # a 1080p final still

PlayCanvas (`adapters/playcanvas/ENGINE.md`):

    python -I tools/pc_render.py --out tools/out/pv.mp4 --width 640 --mode meter --crf 20       # internal only
    python -I tools/pc_render.py --out out/<name>_master_v<N>.mp4                               # 1080p final master
    python -I tools/pc_render.py --out out/f<frame> --frames <frame>-<frame> --png              # a 1080p final still

Every engine:

    python -I tools/vsheet.py tools/out/pv.mp4 tools/out/pv.png 1.0 0 <seconds>         # contact sheet, 1 s step
    python -I tools/share.py out/<name>_master_v<N>.mp4 out/<name>_v<N>_share.mp4           # picture only, 28 MiB
    python -I tools/mixvo.py --master out/<name>_master_v<N>.mp4 --out <name>_v<N>         # + voice, bed, subtitles
- Debug renders: Remotion takes a props file (copy `tools/props_noaudio.json` and add, for example,
  `"debug": { "maxSh": 0 }`, `{ "clear": 16711935 }` (magenta) or `{ "ply": "tinted.ply" }`; the `ply` file must be
  inside `public/`). HyperFrames takes `--debug-opts maxSh=0,clear=16711935`; PlayCanvas takes
  `--debug-opts clear=16711935` (it has no `maxSh` switch). `noFx` renders a film without its effects, `noGlow`
  without its bloom (Remotion: `"debug": { "noFx": true }`; HyperFrames and PlayCanvas: `--debug-opts noFx=true`).
- Every engine renders with one browser tab or worker by default, because each one loads the whole scan into GPU
  memory. Raise it only on a card with room: `Config.setConcurrency` in `remotion.config.ts` (or `--concurrency=<n>`
  on one render), `--workers <n>` for HyperFrames `[concurrency]`.

## Stage 0: Start from the starter (never from an empty engine project)
    python -I <skill>/tools/new_scan.py --name <scan> --ply <path/to/scan.ply> [--engine remotion|hyperframes|playcanvas] --install
    python -I <skill>/tools/preflight.py <new project folder>
new_scan copies `<skill>/core` and the engine's adapter (`<skill>/adapters/<engine>`; Remotion unless you say
otherwise) into a new folder beside the PLY (`--parent` to choose another). The starter belongs to no capture. It
carries the camera model, phone simulation, sound, voice and delivery tools, and every shared fix so far. Its
`blocking.ts`, `brand.json`, `vo.py` script lines and `cues.json` are labelled placeholders, so a new project compiles
and renders before it is blocked. Ask which engine only if the user has named none: Remotion is the default.
- Fix every preflight FAIL before the first render. Then write the scene-specific files that new_scan prints, from the
  new brief and `story.md`. No earlier capture's walk, script, branding or look is a template.
- `--from <project>` copies another project's code instead. Use it for a second film from the same capture, whose
  shared files must stay identical `[multi-film]`.
- A scan that came with a separate sky file (a street scan's dome): new_scan links only the capture, so link the sky
  too, `python -I tools/addplace.py --sky <sky.ply>`, in every project made from it. All three engines draw it with
  the capture; without it the open sky is black `[pc-sky]`.
- A fix that every project needs goes into the skill as well as the project (Stage 6): `core/` if it is about the
  walk, the picture, the sound or a check; `adapters/<engine>/` only if it is about how that engine draws or encodes.

## Stage 1: Survey the capture
Output: `src/scene.json` (capture → world in metres, +Y up, floor at y = 0, levelled), a README section
"The capture" that lists its quality limits, and the README's "Scene notes".
- Set the scale from the real place's published dimensions (floor plan, listing, the owner's own records). Fall back
  to objects of known size only when there are none.
- Level the floor (`floorfit.py`) and fit the walls (`walls.py`) to get a room frame.
- Scout with `mkviews.py` and the survey render, and locate subjects with `pick.py`. Record:
  - how close each surface holds up `[distance]`;
  - what smears;
  - which text is garbled `[garbled-text]`;
  - the glossy surfaces likely to carry baked reflections `[reflections]`;
  - people frozen in the capture, and where each stands in 3D: ask the user whether they may appear. If not, the
    check before every send projects them into every frame; a contact sheet is not that check `[frozen-people]`;
  - what a stranger would recognise at once (`story.md` 12).
- **Scene notes.** Right after the survey, fill in "Scene notes" in the project's README (new_scan put the empty
  block there), in a dozen lines: where the scan is sharp and from how near; where it is coarse, smeared or garbled;
  the obstacles and their positions in the room frame; the directions that keep the sky and the far background out
  of frame; where the scale comes from; each person frozen in the capture, where they stand and whether they may
  appear. Every later stage (the walk, effects, portals, graphics, fixes) reads this block instead of surveying
  again; survey again only for something it does not answer, and add the answer to it. A film of several places
  gets one such block per place.
- Nothing is sent at this stage unless you have a question for the user (which place it is, where the scale
  comes from, what to feature). `tools/summary.py` makes a scouting sheet to go with such a question.

## Stage 2: Block the walk (gate: the user approves the motion)
- Read the README's Scene notes first; they hold what the survey found.
- Start from the film's promise and whose eyes these are (`story.md` 1–6). Block for intent `[intent]` and lens
  height `[height]`. Then run:
  `node scripts/export-timeline.mts; python -I tools/afdepth.py; node scripts/export-timeline.mts`
  `python -I tools/qa.py; python -I tools/turncheck.py; python -I tools/focuscheck.py --band 0.2; node scripts/camheight.mts`
- Turns peak at the film's cap or less (`TURN_PEAK_DEG` in `src/blocking.ts`: 30°/s unless the film has a reason for
  another, `[turn-speed]`); stops ease out and leans take 1.4 s or more `[stops]` `[lurch-step]`.
  Depth of field: pupil per metre of focus, a sharp zone, centre autofocus `[dof]` `[dof-strength]` `[focus]`
  `[focus-band]`. Test its strength on 1080p stills (`debug.shots`) before a full render.
- Iterate on the 640×360 preview render and contact sheets. These are internal only.
- Send a 1080p render in final mode with no audio (the "1080p final master" command of your engine).
  Make the share copy with `tools/share.py` `[review-1080]` `[send-cap]`. Check both:
      python -I tools/shotqa.py out/<name>_master_v<N>.mp4 -- --no-audio-ok   # vidqa (repeated frames, tags), pop check, contact sheet
      python -I <skill>/tools/vidqa.py out/<name>_v<N>_share.mp4 --max-mib 30 --no-audio-ok
  `shotqa.py` is the usual way to check a rendered file at every stage: it runs the skill's `vidqa.py` with the
  options after `--`, `popcheck.py` and a one-per-second contact sheet, and `--stills <s,s>` adds full-size frames.
  It looks at nothing for you: open the images it lists before you send. A project made before this tool existed
  has no `tools/shotqa.py`: copy it from `<skill>/core/tools/`.
- Update `STATE.md` with every version sent and every answer (Working habits).
- Lock the motion before any sound work `[motion-first]`.

## Stage 3: Voiceover, sound bed and subtitles (gate: the user approves the sound)
- **Script:** a Claude Doc with every claim sourced `[script-sources]`. Send its link; the user approves the text
  before any synthesis. Write it to be spoken, each line on its moment (`story.md` 7–8).
- **Voice:** `tools/vo_eleven.py` (audition, then synth). Whisper-check every take `[whisper]`. Check any line
  the user flags with `accent.py` `[accent]`.
- **Bed:** `tools/audio.py` for floor surfaces, footsteps and acoustics. Check it with `stepcheck.py` and
  `bedcheck.py` `[steps-pitchless]` `[surface]` `[reverb]`.
- **Mix and subtitles:** `tools/mixvo.py`, `subs.py`, then `mixcheck.py` `[dead-air]` `[sidechain-tail]`.
- Send the share copy with burned-in subtitles, plus the `.srt`. Update `STATE.md` when the script is approved, and
  with every sound version sent.
- **A film with no voice** (the bed is the whole soundtrack): `tools/mixbed.py --master out/<name>_master_v<N>.mp4
  --out <name>_v<N>` sets the loudness (-20 LUFS) and makes the 1080p delivery and the share copy; no script, voice or
  subtitles. Its high-res file is the clean one only.

## Stage 4: Masters and high-res files
- Render masters in BT.709 at CRF 10–12 `[colorspace]` (Remotion: with PNG frames).
- Render and encode the high-res files with `tools/youtube4k.py --res 4K --version v<N>` (or `6K` / `8K`)
  `[youtube]` (Remotion; in a HyperFrames or PlayCanvas project render the high-res master with
  `hf_render.py --width 3840 --crf 10` or `pc_render.py --width 3840 --crf 10`).
  Always pass `--version`: without it, the script overwrites the last files of that size, which may be
  the ones the user already has. A film with no voiceover gets the clean file only, and `--no-brand` leaves the
  branding layer out. Then check every size against the approved 1080p master (36 dB applies to all):
      python -I tools/shotqa.py out/<name>_v<N>_youtube_4K.mp4 -- --ref out/<name>_master_v<N>.mp4 --frames <N>
  (vidqa with those options, plus the pop check and a contact sheet; open the dip crops it lists.)
- A FAIL is never delivered `[pixel-radius]` `[dips-not-mean]`.
- Files over 30 MiB stay on disk. Give the user their full local paths.

## Stage 5: Fixes after review
First find out which file the user watched (share copy, 1080p or 4K), then look their words up in
`diagnose.md`. Read `STATE.md` and the README's Scene notes before any new survey. Each fix gets:
1. a new version `v<N+1>`;
2. a full-video diff against the last approved master, to prove the change stayed local `[versions]`:
       python -I tools/shotqa.py out/<name>_master_v<N+1>.mp4 -- --ref out/<name>_master_v<N>.mp4 --expect <s0-s1,...> --psnr-min 40 --no-audio-ok
3. a 1080p share copy for the user. High-res files may render alongside it, but they are delivered only after the
   user approves the fix. Re-make every size that was already delivered (4K, and 6K/8K if they exist), with
   `--version v<N+1>`.
4. If the user says not to wait for their approval, deliver once every check has passed. Send the share copy with
   the paths, say that the approval step was skipped at their request, and keep the previous version's files.
   Your own checks are never skipped.

## Films of more than one place: places and portals
A film can join several captures ("places") with portals and walk through them in one take: a ring opens in the
air, the other place is seen through it, the walker goes round it and through it. Read `story.md` 11–12 and the
lessons in `lessons/places.md` first. Everything above still applies; this is what changes at each stage.
A film of one capture needs none of it and renders exactly as it always did.

- **Stage 0:** make the project from the first place, then add the others (hard links, as for the scan):
      python -I tools/addplace.py <name> <path/to/capture.ply> [--sky <sky.ply>]    # another place
      python -I tools/addplace.py --sky <sky.ply>                                    # a sky for the first place
  `src/scene.json` keeps the first place at its top level and gains `"places"`, `"portals"`, `"sky"`, `"far"` and
  `"extSplats"` (`src/places.ts` explains each).
- **Stage 1:** survey every place on its own, in its own frame, with `--place <name>` on the tools: scale, level,
  floor datum, room frame, near limits, people `[place-survey]`. A level floor needs no map; steps take
  `floormap.py`, evenly sloping ground `floorplane.py`. Set each floor datum so the floor is 0 where its portal stands.
- **Stage 2:** write each portal into `scene.json`: where it stands and which way it faces in the place it is
  entered from, where it comes out and what is seen through it in the place it leads to (both in those places' room
  frames), its radius and its centre's height. Give it a clock in `src/blocking.ts` (`PORTAL_KEYS`, keyed to the walk
  like a gaze key). Every number of the ring is in `PORTAL_LOOK` and is the film's to tune.
  PlayCanvas draws only the starter ring. Render a tuned ring with Remotion or HyperFrames. The route and the subjects are written with
  `atPlace`, `wpPlace` and `beforePortal`. Then, with the usual checks:
      node scripts/export-timeline.mts; node scripts/portalcheck.mts     # through each ring once, well inside, fully open
  `qa.py`, `afdepth.py` and `focuscheck.py` follow the walk through the rings by themselves. Preflight runs the
  crossing check. Block for the look as well: go round a glowing ring 1.5 m or more from its rim `[glow-near]`
  (the crossing check measures it where the lens crosses the ring's plane), turn back by a loop `[reverse-loop]`,
  and let the eyes go to the ring once and stay `[far-targets]`.
- **The look**, before any review: stills of the ring opening, edge-on, from behind, at the crossing and looking
  back; a frame with no ring lit, with and without `debug.noGlow`, must match `[glow-key]`.
- **Every render:** the pop check (no flash at an opening or a crossing; `tools/shotqa.py` runs it, or
  `python -I tools/popcheck.py <video>` alone), and one frame rendered alone must be the frame of the full run
  `[pure-time]`. Each tab holds every place: two captures of 16M
  splats rendered with 3 tabs; three captures of 25M with 1.
- **Stage 3:** one sound per place, the rings' own, and an exchange at every crossing. The same command as ever,
  `python -I tools/audio.py`, but what it makes is described in `tools/audio_places.py`: each place's bed, floor and
  room, and the levels. The starter's is a labelled placeholder (the places take turns between two examples): write
  each place's own, then delete its `PLACEHOLDER` line. The places either side of a crossing must differ in
  spectrum, not only in level, and every ring's sound sits under the beds `[place-sound]`. `bedcheck.py` fails a
  crossing where the sound does not change, `stepcheck.py` two floors that cannot be told apart. `bedcheck.py` reads
  the finished file, so a ring's own drop behind the lens counts: compare the two beds layer by layer
  (`audio.py --stems`). A room's return leaves with its place. A person still has to listen.
- **Not built:** two rings open at once, and a walk that returns to a place it left. `portalcheck.mts` fails both.
- **PlayCanvas** renders two places joined by one starter ring. Use the default `--dof splat` for the final
  render and the workflow's `--mode meter` pass. Preflight refuses additional places or links, custom ring
  looks, other depth-of-field modes, sky files, graphics, effects, and output above 7680x4320.
  The 1080p reference walk repeated exactly in shuffled order. During the opening the disc measured 28.75 dB
  against Spark and the PlayCanvas rim looked slightly whiter `[pc-places]`. The high-resolution comparison
  covers seven final-mode poses at 3840, 6144 and 7680 pixels wide. All 1,810 frames of the 4K final walk
  repeated in shuffled order.

## Effects: a place turned into something else
For part of a walk a captured place can dissolve to dust, show itself as bare points, fall to night, take snow,
build itself ahead of the walker, or move like water. Read `story.md` 11-13 first. A film with no effects needs
none of this and renders exactly as it always did.

| Kind | What it does | It needs |
|---|---|---|
| `dissolve` | from a point a front runs out; what it passes becomes motes that drift off; it can re-form | a point, a speed, a reach; `above` to spare the floor |
| `scan` | a wall of light sweeps along a direction; behind it the capture shows as bare coloured points | a point, a direction, a speed, a depth |
| `night` | day falls to night; what is picked by colour lights up and throws its light; stars; a sky backdrop | how long the fall takes; optional `pick`, `stars`, `sky` |
| `snow` | flakes fall round the lens and snow settles on what faces up, with a cold haze | how long it takes to settle |
| `unroll` | beyond a front that runs away along an axis, the place is wrung round it and thinned to nothing | a point on the axis, a direction, a speed |
| `ripple` | rings of waves run out across the floor; floor, walls and ceiling rise and fall, then settle | a point on the floor, a speed, a height, a wavelength, a life |

- **Write them** in `src/blocking.ts` `EFFECTS`, once the walk is blocked (Stage 2). Each has a `kind`, when it
  starts (`at`: seconds, or keyed to the walk like a gaze key), points as `[u, v, y]` in a place's room frame (y
  above that place's floor) and a few numbers in metres and metres per second. `src/room.ts` `FxCue` says what
  every number is, and the starter's `blocking.ts` has one example line per kind. Several can run at once; in a
  film of several places each names its `place`. Moments that undo an effect (`back`, `dawn`, `melt`) are optional.
- **Check them:** `node scripts/fxcheck.mts` (preflight runs it): each starts inside the film, the stars are inside
  the far plane and nearer than a sky file's dome, a night has a sky to darken (`[fx-far-field]`), and splat
  positions are not too coarse for what moves (`[fx-precision]`).
- **Look before rendering:** stills of each effect at three or four moments (`debug.shots`), at 1080p final. Tune
  on stills. A full render comes last, after the two-still test (Working habits).
- **Glow.** Some effects light things: a dissolve's edge, a scan's wall, what a night picks, the brightest stars.
  Only values above the glow's key bloom, and the key must clear the capture's own whites, or its sky and windows
  glow too. With every effect idle, a still must render the same with `debug.noGlow`: raise `FX_LOOK.glowKey` until
  it does (`[glow-key]`; `tools/plystats.py` prints how far a capture's colours go over white). The effects write
  their light as a multiple of the key, so raising it keeps them lit and in their own colour (`[fx-light]`). In a
  film with portals the rings' look sets the glow.
- **Metering** (auto-exposure and white balance) runs without the effects, or the phone lifts a night back up and
  takes the blue out of snow (`[fx-meter]`). Remotion's `Meter` composition does this by itself; in HyperFrames and
  PlayCanvas add `--debug-opts noFx=true` to the metering render.
- **Every render:** the pop check (`tools/shotqa.py` runs it), and one frame rendered alone must be the frame of
  the full run (`[pure-time]`).
  A splat sort that does not settle stops the render: use fewer tabs.
- **What effects do not change:** autofocus, the clearance check and the near-limit check read the capture as it
  is, so focus stays on a wall that has dissolved. No sound is made for them yet.
- **People.** An effect that thins or moves what stands in front (dissolve, scan, unroll) shows what was hidden
  behind it. People frozen in a capture are checked by projection into every frame, never by "hidden behind a
  column" (`[frozen-people]`).
- **PlayCanvas** draws all six effect kinds in a one-place film (with or without a sky file) using `--dof splat` or
  `--dof off`, with `tools/pc_render.py --mode meter --width 320 --debug-opts noFx=true` for metering (`[pc-fx]`).
  Proved on one street scan at 1080p and 4K (6K/8K effects and whole-walk effects renders are untested). Preflight and
  the page refuse effects in a multi-place or portal film, effects combined with graphics inside the scan, `--dof post`,
  and sizes above 7680x4320: use `remotion` or `hyperframes` for those.

## Graphics inside the scan (experimental; all three engines)
A sign, a label, a measurement, a title, a route or an LED ticker can stand IN the place instead of lying on top of the video: it
holds its spot as the walker moves, real things in the scan pass in front of it, and the phone's lens, exposure and
motion blur treat it like everything else. It is new: built and used on two scans, in the `remotion` and `hyperframes` engines (the two that draw with Spark:
the same items gave the same picture in both, to within 3 levels in a few hundred pixels). The `playcanvas` engine
draws all six kinds from the same item file: on one street scan, a route, two labels, a dimension, a sign, a title
and an LED ticker stood in the same place at the same size, with the same text, hiding, animation, power-on flicker
and dead LEDs as in Remotion (`[pc-gfx]`). Not for films of several places. A film with no
items renders exactly as it always did, in every engine (`[gfx-idle]`).

| Kind | What it is | It needs |
|---|---|---|
| `sign` | a plate hung on two rods from a structure overhead; it swings down and its letters rise | the top edge's centre, a size, the text, the height it hangs from |
| `label` | a plate pinned to a real object by a rod, or standing on its own post | the plate's centre and size, one or two lines, and the anchor point on the object (or the ground height for a post) |
| `dimension` | a banded pole from the ground to a measured height, and a plate that counts up to the value | a point, the ground and the top measured there, a caption |
| `title` | large letters standing on the ground, rising out of it one by one | a point, the ground height, the lines, the capital height |
| `route` | a ribbon laid on the ground along a line, drawing itself out and ending in an arrow | the line's two ends and the ground measured under it |
| `ticker` | an LED band along a structure, its message scrolling in dot-matrix letters; it powers on module by module | its two ends, its height, the message (with optional coloured bullets) |

- **When:** after the walk is approved (Stage 2). The items ride on the approved motion; they never change it.
- **Ask first** what each one should say. Every name and every number on screen comes from the user or from a
  measurement in the scan; never name a thing from how it looks (`[gfx-facts]`).
- **The steps for each item:**
  1. Find the anchor in stills of the approved walk, and its place in the room frame: the README's Scene notes
     first, then `tools/locate.py`, the survey views and `tools/pick.py` for what they do not give.
  2. Measure it: `python -I tools/vclear.py <u> <v>` prints the ground and the underside of what is overhead at a
     point (measure two or three points on the same structure; they should agree to a few centimetres);
     `python -I tools/routeground.py U0,V0 U1,V1 --write` measures the ground under a route's line.
  3. Add the item to `src/gfxItems.ts` (`items`). `src/gfxPlan.ts` says what every field is; `EXAMPLE` in
     `gfxItems.ts` shows two items to copy from. Places are `u, v` in the room frame and `y` in metres above the
     floor; `t0` is the second of the film at which the item starts to draw itself; `faceToward` is where the walker
     stands while it reads.
  4. `node scripts/export-gfx.mts`: when each item draws, when it is wholly in frame, and how tall its capitals are
     on a 1080p frame (18 px is the least that reads). Then `python -I tools/gfxcover.py`: when something in the
     scan is in front of it. A column passing in front is the point of the exercise; text covered while it is meant
     to be read is not.
  5. Look at stills (1080p final: `debug.shots` in Remotion, `--frames <f>-<f> --png` in HyperFrames and
     PlayCanvas) while it draws, when it has finished, and where `gfxcover.py` says something is in front. Compare
     one with `noGfx` (`"noGfx": true` in the props, or `--debug-opts noGfx=true`) to judge the light: set `light` in
     `gfxItems.ts` so a plate is no brighter than real surfaces beside it (`[gfx-look]`).
  6. Before the full render, the two-still test (Working habits). Then send a preview (the usual 1080p render,
     checked with `tools/shotqa.py`) and take notes: "lower", "larger text", "bring it in later". Update `STATE.md`.
     Change the numbers, run step 4 again, look again.
- **A ticker** is the one to reach for when the user wants something that looks like it belongs to the place: a
  real display, not a caption. Only where it hangs is measured (two ends just clear of what it runs behind or under,
  and a height under the structure: `tools/vclear.py`); the message, the bullets' colours and the LED colour are the
  user's. It is a long band, so `export-gfx.mts` counts it as in frame when a third of its length is, and judges
  its letters where they are nearest (`[gfx-led]`).
- **The look.** `textured: true` (the default) paints each plate with grain, uneven shading, a folded edge and
  screws, and softens its text a little, so it reads as an object in the place. Colours come from `src/brand.json`.
  The fonts are Google Fonts families named in `gfxItems.ts` (use the brand's); the graphics load them themselves,
  the same way in every engine, and the render stops rather than draw a fallback (`[gfx-font]`).
- **Every render:** the pop check as usual (`tools/shotqa.py` runs it); one frame rendered alone must be the frame
  of the full run (`[pure-time]`).
- **Depth of field.** In the default mode of every engine the depth of field blurs the scan, not the items
  (`[gfx-look]`). PlayCanvas's `--dof post` blurs them with the scan by their depth, and their colours stay the same.
- **What it does not do yet:** films of several places; sound for the items; autofocus on an item (focus reads the
  capture as it is). The metering pass sees the items: after adding a large bright one, run the exposure step again.
  Untested in `playcanvas`: see-through or glowing parts.

## Stage 6: Retro (the project is not finished without it)
When the user signs off ("happy with this", "uploading"):
1. Add every new lesson to the file for its topic in `lessons/`, in the same format, and its one line to the index
   in `lessons.md`; correct any lesson that changed.
2. Promote lessons:
   - one that was broken twice, or that code can check, becomes a check in `preflight.py` or `vidqa.py`;
   - a lesson about what makes the film work becomes a principle in `story.md`, written so it holds for any capture;
   - a fix that every project needs goes into `core/` (or the engine's adapter), with no place, owner, person or
     artwork names in it. Then make a throwaway project from it for each engine the fix touches (`new_scan --engine
     <engine> --install`; a core fix touches them all) and check it: preflight with no FAIL, `npx tsc --noEmit`, and a
     2 s preview render. A change to `src/phone.ts`, `src/track.ts` or `src/camera-sim.ts` that is not meant to change
     the picture is proved by rendering the same frames before and after and comparing them exactly (`[same-frames]`).
3. Fill in the project README's lessons section, and keep a short project note in auto-memory for that folder.
   The skill is the main record; memory only points to it.
4. Update `projects.md` (generic names only: "an apartment", "a shop"; no place names, owners, people, paths, or who
   the film was for) and `projects.local.md`:
   - add this project's row and what it added;
   - update the backlog.
   The skill never depends on one capture: no capture becomes "the reference" for how a film should look or move.
5. Commit the skill folder (it is a local git repo; one commit per retro, naming the project), so its growth
   stays visible. Other sessions may be working in it `[shared-skill]`: run `git -C <skill> status` before your first
   edit and again before committing; if it shows changes you did not make, stop and ask. Stage the files you
   changed by path, then `git -C <skill> commit -m "Retro: <project>"`.
6. Offer the user one backlog item for the next scan.

## Rules that don't bend
- You can't see or hear the video. Measure it and look at stills before anything is sent `[measure]`.
- Nothing is sent below 1080p final mode.
- Never edit the original PLY. Write `*_clean.ply` and hard-link that instead `[ply-copy]`.
- Never regenerate a voice line the user has approved.
- API keys live only in User environment variables, never in files or memory.
- Every change after approval is a new version with its own master.
- Every effect is a pure function of the frame's time: frames render out of order `[pure-time]`.
- People frozen in a capture appear only if the user has said they may `[frozen-people]`.
