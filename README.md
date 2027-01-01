# splat-walkthrough

A skill for AI coding agents that turns a Gaussian splat scan of a real place into a
video that looks like someone walked through it holding a phone.

It is free and open source ([Apache 2.0](#license)).

[![Sponsor](https://img.shields.io/badge/Sponsor-GitHub_Sponsors-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/michaelrubloff)
[![Radiance Fields](https://img.shields.io/badge/radiancefields.com-news_and_guides-e8590c)](https://radiancefields.com)
[![YouTube](https://img.shields.io/badge/YouTube-Radiance_Fields-ff0000?logo=youtube&logoColor=white)](https://www.youtube.com/@RadianceFields/)
[![Instagram](https://img.shields.io/badge/Instagram-Radiance_Fields-e4405f?logo=instagram&logoColor=white)](https://www.instagram.com/radiancefields/)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-Michael_Rubloff-0a66c2)](https://www.linkedin.com/in/michaelrubloff/)
[![SuperSplat](https://img.shields.io/badge/SuperSplat-more_scans-1f6feb)](https://superspl.at/user/radiancefields)

**Watch the video:** [how it works and what it makes](https://youtu.be/4k7oZA1oZlw)

| A walk down a street | A walk through an abandoned building |
|---|---|
| ![A handheld walk under an elevated railway](media/walk-street.gif) | ![A handheld walk through a flooded, painted hall](media/walk-building.gif) |

## What it can make

Every picture here was rendered from a splat scan by this skill. None of it is filmed video.

| Effect: day falls to night and a sign lights up | Effect: the steel dissolves to dust and re-forms |
|---|---|
| ![Night and neon on a waterfront sign](media/effect-night.gif) | ![An elevated line dissolving to dust](media/effect-dissolve.gif) |

**The phone camera: focus and depth of field**

<img src="media/focus-room.gif" alt="Focus settling on a dessert on a kitchen table" width="720">

The walk is rendered through a simulated phone camera. It focuses on what the walker looks at, so as the camera comes
up to the table the dessert turns sharp and the kitchen behind it goes soft. You can ask for a stronger or weaker
blur, or none.

| Graphics placed inside the scan | Posters in a station passage |
|---|---|
| ![A painted path and signs on a street](media/graphics-street.gif) | ![Animated posters along a passage](media/graphics-passage.gif) |

Single frames, with the phone camera's focus, exposure and grain:

![A street under an elevated line](media/still-street.jpg)

![A flooded hall with painted walls](media/still-building.jpg)

![A sign glowing at night](media/still-night.jpg)

## Try it first

The [tutorial](tutorial/README.md) turns a real street scan into a film you can change while you watch it.
Change the sky, let it snow, or light a green sign at night. It needs one install, Node, and a 2.7 GB scan to download. You can use your own AI agent
or do it by hand.

```sh
node tutorial/start.mjs
```

It says where to get the scan and what to run next.

## Quick start: let your AI assistant do it

You don't need to type any commands yourself. Your AI assistant installs everything, makes the video and asks you
what you think of it.

**What you need**

- **A splat scan of a place,** best as the original `.ply` file. This is what apps and tools for Gaussian splatting
  export. Other formats are converted first (see [What you need](#what-you-need)). No scan yet? Use the sample scan
  below.
- **A computer with a good graphics card.** A Windows PC with a decent NVIDIA graphics card is what this was built
  and tested on. All three engines have also passed the 640×360 walkthrough, portal and effects tests on
  a 16 GB Apple Silicon laptop.
- **An AI coding agent that runs on your computer,** such as [Claude Code](https://claude.com/claude-code). It
  was written and tested with Claude Code, and any coding agent that can run commands and look at images can follow
  it.

**Paste this to your assistant**

```
Set up the splat walkthrough skill from https://github.com/michaelrubloff/splat-walkthrough. Follow INSTALL-mac.md on a Mac or INSTALL-windows.md on Windows, then tell me the verdict.
```

It checks what is already on your computer and asks before it installs any program. Then it runs one setup command
and tells you, in three parts, what works, what will cause trouble and how to fix it, and what nobody has tested on
a computer like yours yet. It will ask whether you want voiceovers (you can say no and add them later). You can
also ask for a two-second test render from a scan during setup.

A few things only you can do:

- **Allow an installer** when your computer asks.
- **On a new Mac,** a window from Apple may offer to install "command line developer tools". Click Install and
  wait a few minutes.
- **On a Mac without Homebrew,** you type your Mac password into Terminal once, for Homebrew's installer. To open
  Terminal: press Command + Space, type Terminal, press Return. Nothing appears on screen while you type the
  password; that is normal.
- **If it installed any programs,** close the assistant and open it again when it says setup is done, so it finds
  them.

Installing by hand instead: [`INSTALL-mac.md`](INSTALL-mac.md) or [`INSTALL-windows.md`](INSTALL-windows.md).

**Then make a video**

1. **Open the assistant in the folder that holds your scan.** The project is made in a new folder next to the scan.
2. **Ask for a walkthrough.** Say what the place is and who the video is for, in your own words. For example:
   *"Use the splat-walkthrough skill to make a phone walkthrough of my-room.ply. It's my living room, and it's for
   family who haven't visited yet. Keep the first one short."* A first walk of 15 to 20 seconds is a good start:
   it renders quickly, and you can ask for a longer one once you like how it moves.
3. **Start on the timeline.** The assistant opens it automatically in your browser as soon as the local project
   is ready. Scrub the walk, pin a note or draft an edit while the assistant surveys the scan. The first route
   and scale are provisional. Say “survey first” to start with the survey or “no browser” to skip the window.
   If the tab stays closed, try the local link. Without WebGPU the preview can use slower WebGL2.
   If the preview fails, the assistant continues the survey and plans the route by hand. It also plans by
   hand for several rooms, multiple levels or [portals between places](guide-portals.md).
4. **Answer its questions.** It may need a real measurement for scale, such as a doorway width, and will ask
   what to feature and whether any people caught in the scan may appear.
5. **Review the route.** It sends you a short video of the walk with no sound yet. Say in your own words
   what to change ("too fast", "look at the window longer", "it feels robotic"). Expect more than one round. Then it
   does the same for the sound.
6. **Get the video.** Once you approve it, it makes the final files (1080p, and 4K or higher if you ask) and tells
   you where they are on your computer.

**Working in Review.** To return to a trusted project, ask the assistant to continue it or run
`node "<skill>/review/review.mts" timeline "<project>"`. Review plays the walk live with a timeline of stops, looks,
effects, graphics and sound, updates as the assistant edits the walk, and lets you pause on any frame to pin a note (and
mark a 3D spot in the scene) that the assistant reads and marks done. You can also edit the film on its timeline: drag
blocks, change values, or drop Library items onto it as drafts, then press **Submit** and tell your coding agent "do my
notes". Claude Code, Codex and Antigravity connect through an MCP server that comes with the window (Codex needs one
extra setting line, given there), and **Undo** in the window covers the agent's edits too, one step per note. Focus and
sharpness are still checked on 1080p stills, and final approval still happens on a rendered video. After the survey,
**Plan walk** measures a route through one room on one level, and [**Studio**](review/README.md#timeline-studio) lets
you move a stop on a map, aim the camera, save cuts and render a draft. See [`review/README.md`](review/README.md).

**Things you can ask for**

You don't need special words. Describe what you want to see and hear, at the start or in your notes:

- **Length and pace.** "About 20 seconds", "slow and calm", "stop longer at the window".
- **What to look at.** "Start at the door", "end on the view", "don't go into the kitchen".
- **Focus.** The camera focuses where the walker looks, and things nearer or farther go soft, as on a real phone.
  "Blur the background more", "keep everything sharp", "hold focus on the sign".
- **Sound.** Every video gets footsteps that match the floor and the walk, and the sound of the room. A voiceover
  and subtitles are optional. See [Sound](#sound).
- **Shape and size.** Widescreen (16:9) unless you say otherwise: "make it vertical for phones", "a square
  one too". Ask for a wider view if the subject feels tight in the vertical frame. See [Shape and size](#shape-and-size).
- **Effects and graphics.** Day turning to night, snow, a place dissolving to dust, signs and posters placed inside
  the scan, or a portal from one scan into another. These are newer and have more limits; the sections below say
  which engine does what.
  Radix projects also include 66 pattern IDs for one scan and 70 morph masks for moving between two scans.
  Browse them by family in the review Library and copy an example into the film. [Effects guide](guide-effects.md)
- **The look of a picture.** "Make it look like this photo". The assistant fits a color grade to your picture and
  shows you its renders beside it. The grade changes color only: it cannot place a lamp, build snow or replace the
  sky. [Matching a reference picture](guide-effects.md#matching-a-reference-picture)

**Sample scan**

To try it before you have a scan of your own, use the street scan the video was made from. It is on SuperSplat,
where you can look around it in your browser first: <https://superspl.at/scene/80ff76f5>. Press **Download** and
choose **Source file**: the original binary `.ply` (2.7 GB, 10.9 million splats). The other download is rebuilt from
SuperSplat's compressed copy. The scan is already in meters, so give the survey a scale of 1.0. Its license is
CC BY-NC (credit the author, no commercial use), as that page shows; this repository's Apache 2.0 license covers
the code, not the scan. It is large: every browser tab loads the whole scan into graphics memory, so keep to one tab
(the default) and review at 1080p.

## Sound

The scan has no sound, so the agent builds it. You approve it separately from the picture.

- **Footsteps and the room.** Made from the walk itself: each step lands where the walker's foot does, on the floor
  of that place (carpet, tile or asphalt, for example), with the echo of a space that size and a quiet room tone under it. It
  is mixed to sound like a phone's microphone recorded it.
- **Voiceover (optional).** The agent writes a short script from facts you give it or sources it can cite, and you
  approve the words before any voice is made. Two voices are supported: [ElevenLabs](https://elevenlabs.io) (paid,
  the better one) and Kokoro (free, runs on your computer).
- **Subtitles.** Made from the approved script, burned into the copy you review and delivered as an `.srt` file.
- **No words at all.** A film can be only footsteps and the room.
- **Several places.** In a portal film each place has its own sound, the portal has one too, and the sound
  changes as you step across.
- **Taking it further.** Music and added sound effects are not built in. Ask for the sound as separate files
  (stems) and add your own in a video editor.

## Shape and size

- **Pick the shape.** Widescreen (16:9) is the default. Ask for vertical (9:16) for phones, square (1:1) or 4:5,
  and say so at the start if you can.
- **A vertical film is its own film.** It is not a crop of the widescreen one: an upright frame sees less to the
  sides and more of the floor and ceiling, so the agent plans the walk and what to look at for that shape, and you
  review it separately.
- **Review the walk at 1080p.** That means 1920×1080 widescreen, 1080×1920 vertical, 1080×1080 square or 1080×1350 at 4:5.
- **Bigger files on request.** After you approve the walk, the agent compares each larger master with that shape’s 1080p film.
  Widescreen supports native 4K, 6K and 8K. Vertical 4K was checked on a full Remotion walk and short clips in the
  other two engines. The PlayCanvas clip fell below the comparison threshold in both vertical and widescreen.
  Vertical 6K and 8K still need testing.
- **A YouTube copy.** Remotion can package a vertical 4K upload with sound and subtitles.

Square and 4:5 checks cover complete 1080p films with titles and subtitles in Remotion and one framing still per
shape in HyperFrames and PlayCanvas.

## What happens at each stage

You give your AI agent a trained splat (a `.ply` file) and say who the film is for. The agent surveys the scan, plans a walk
with stops and things to look at, renders it through a simulated phone camera (gait, hand shake, stabilizer, rolling
shutter, autofocus and depth of field, exposure, grain), adds footsteps, room sound, an optional voiceover and
subtitles, and delivers 1080p and 4K/6K/8K files. You review each stage and say what to change.

The skill is the written-down process: the stages, about 1,000 lines of lessons from past films (each a symptom, a
cause, a rule and a check, in one file per topic), a table that maps a reviewer's words to the test to run, and the
code every new project starts from.

The agent cannot see or hear the video. It measures every render and looks at still frames, and it stops for your
review at the two gates below. `SKILL.md` has the gates and rules; each stage's steps are in `stages/`.

| Stage | What the agent does | What you get or decide |
|---|---|---|
| 0. Start | Makes a project with `tools/new_scan.py`, opens Review, then checks it with `tools/preflight.py`. | An interactive timeline with a provisional walk. |
| 1. Survey | Sets the scale from real dimensions, levels the floor, fits the room, scouts views, and records the scan's limits: how close each surface holds up, what smears, which text is garbled, glossy surfaces, people frozen in the scan. Writes them as "Scene notes" in the project's README, so later stages do not survey again. | It may send a scouting sheet with questions. |
| 2. Block the walk | Writes the route, the stops and what the walker looks at, from the film's one promise (`story.md`). Checks turn speed, stops, lens height and focus. Shows you a low-cost draft first, then renders at 1080p with no sound. | **Route check:** a contact sheet and a small draft clip, to confirm the route and what it looks at before the slower render. They are soft on purpose. **Gate: you approve the motion** on the 1080p film. You get a share copy under 30 MiB. Expect more than one round. |
| 3. Sound | Writes a sourced script for your approval, synthesizes and checks the voice, builds footsteps and room sound from the walk, mixes, and makes subtitles. | **Gate: you approve the sound.** |
| 4. Masters | Renders the 1080p master and native 4K, 6K or 8K files, and compares every size against the approved 1080p frame by frame. | The final files, as paths on your disk. |
| 5. Fixes | Looks your words up in `diagnose.md`, runs the test, fixes, and proves the change stayed local with a full-video diff. | A new version each time. Earlier versions are kept. |
| 6. Retro | Adds what this scan taught to your lessons (`lessons/my-lessons.md`), turns repeated mistakes into automatic checks, and commits the skill folder. | The next scan starts where this one ended. |

Each version comes as two files in the project's `out` folder. The master (`<name>_master_v<N>.mp4`) is the
full-quality film: keep it and edit from it. The share copy (`<name>_v<N>_share.mp4`) is the same film compressed to
under 30 MiB so it can be sent in a chat or an email for review: watch it, then throw it away.

Stage 6 changes your copy of the skill and commits there. Your lessons go into `lessons/my-lessons.md` and your
record of films into `my-projects.md`; this repository never ships either file, so `git pull` in the skill folder
takes later changes without touching them. `CHANGELOG.md` says what each version changed and what to do after
updating. To send a lesson or a fix back, see `CONTRIBUTING.md`.

## Doing it yourself

The install steps are in [`INSTALL-mac.md`](INSTALL-mac.md) and [`INSTALL-windows.md`](INSTALL-windows.md): install
Git, Python 3.12, Node and ffmpeg, clone this repository into `~/.claude/skills/splat-walkthrough`, and run
`tools/setup.py --review` with Python 3.12. Omit `--review` for a headless setup.

### What you need

| | |
|---|---|
| A scan | A trained 3D Gaussian splat as a `.ply` in the standard 3DGS layout (positions, `f_dc`/`f_rest` colors, opacity, scales, rotations). The original Queensboro Plaza PLY has 10,911,308 splats and takes 2.71 GB. Compressed PLY, SPZ, SOG, `.splat`, `.ksplat`, LCC and LCC2 are also accepted and converted to a PLY first. They store rounded values and lose some quality, so use the original PLY if you have it. SPZ v4, SOG, compressed PLY and `.splat` passed CPU survey checks on Queensboro Plaza. `.ksplat`, LCC and LCC2 are untested on real captures. |
| An AI coding agent | Written and tested with [Claude Code](https://claude.com/claude-code) (any paid plan), and any coding agent that can run commands and look at images can follow it. The skill is long: the agent reads its process file (`SKILL.md`) at the start of every session, and the lessons stage by stage. |
| Windows or macOS | Tested on Windows 11. The Apple Silicon Mac tests used the earlier Spark renderer and PlayCanvas. Every script is Python or Node, so the same commands run on macOS. Projects hard-link the scan, so the scan and project must be on one drive (one APFS volume on a Mac). Linux has not been tried. [Mac results and test](MAC.md) |
| A GPU | Rendering happens in headless Chrome on your graphics card. New Remotion and HyperFrames projects use Radix on WebGPU. The whole scan is loaded into GPU memory, so a large scan needs a card with room for it. There is no tested minimum yet. |
| Node.js | 22.18 or newer in the 22 line, or 24 or newer. Node 23 is not accepted by the engines' `package.json`. Renders were proved on Node 24. |
| Python | 3.12, the version tested. `tools/setup.py` makes a virtual environment with it (about 270 MB) and installs `requirements.txt`; the voice tools get their own (`--voice`, about 470 MB, `requirements-voice.txt`). |
| ffmpeg | `ffmpeg` and `ffprobe` on your PATH, with libx264, prores_ks, loudnorm and h264_metadata, and libass for burned-in subtitles. Homebrew's `ffmpeg` has no libass; on a Mac, `brew install ffmpeg-full` adds one that has it, and the scripts find it. `tools/check_env.py` tests each of these. |
| Git | To install the skill. The agent also commits new lessons to your copy of it. |
| Disk space | Each engine is installed once per machine and shared by every project that uses it (`tools/deps.py`): about 700 MB for Remotion with its browser, 300 MB for HyperFrames, 150 MB for PlayCanvas. A project adds only its links and its bundle cache (about 90 MB for Remotion). The first scan that is not a plain PLY downloads a converter to the same folder (`~/splat-engines`, about 250 MB, once per machine). On Queensboro Plaza (10,911,308 splats), the 273 MB SPZ v4 produced a 2.58 GB PLY. The 349 MB `.splat` produced a 611 MB PLY without view-dependent color. Renders, lossless frames and high-resolution masters add several GB per film. Setup counts less than 10 GiB free as trouble, and less than 25 GiB as tight. |

Optional, for a voiceover: an [ElevenLabs](https://elevenlabs.io) plan with API access (paid), or the free local
Kokoro voice. A film can also have no words at all.

### Start a walkthrough

Open your coding agent in any folder and say what you want. One prompt is enough:

```
Use the splat-walkthrough skill to make a phone walkthrough of D:\scans\my-room.ply.
It is <what the place is>. The film is for <who will watch it>, about 60 seconds.
```

On a Mac the path looks like `/Users/<you>/scans/my-room.ply`. Add `Engine: hyperframes` or `Engine: playcanvas`
if you don't want the default (Remotion). Keep the scan on the drive where the project should live: the project is
created in a new folder beside the `.ply` and hard-links it.

The assistant includes `--install --timeline` when it runs `tools/new_scan.py` for an interactive walkthrough.
If you're scripting project creation, leave out `--timeline` to keep it headless.

The agent will ask you things it cannot know: which place this is, where a real measurement comes from (a floor plan,
a listing, a published dimension) so the scale is right, what to feature, and whether people caught in the scan may
appear.

### Using fewer tokens

A long session costs more per message than a short one, because the agent re-reads the whole conversation every time
it answers. The skill is set up so that a film does not have to be one long session:

- **Start a new session for each stage.** Every time the agent stops for your notes it updates `STATE.md` in the
  project folder: what you have approved, what is waiting for you, the exact next step, the files that matter. To
  go on in a new session, say: `Use the splat-walkthrough skill. Read STATE.md and README.md in <project folder>,
  then go on.` Nothing is lost by this: your approvals, the survey's findings ("Scene notes" in the project's
  README) and every version are on disk.
- **Your coding agent reads only what the stage needs.** The lessons are split by topic, and `SKILL.md` says which file belongs
  to which stage, so sound lessons are not read while the walk is planned.
- **Checks run as one command.** After a render, one tool (`tools/shotqa.py`) runs the video checks and makes the
  contact sheet, and lists the images the agent still has to look at.

None of this skips a check or a review. How much it saves has not been measured yet.

Expect a large token count all the same. One tester's first film read about 4.6 million tokens, nearly all of them
cached: the same conversation counted again at every step. Most providers bill cached reading at a fraction of the
normal price, so check the cost, not the count.

## The three engines

A project renders with one engine. The walk, the phone look, the sound and every check are the same in all three:
they live in the shared `core/`. An engine supplies the frame clock, the capture and the encode. Each engine's
`ENGINE.md` (in `adapters/<engine>/`) lists its files, its commands and what it lacks.

| Engine | Choose it when | Its license | The splat renderer |
|---|---|---|---|
| `remotion` (default) | You want every stage in one project. It is the only engine with all of them. | The [Remotion License](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md): free for individuals, for-profit organizations with up to 3 employees, and non-profits. A larger company needs a paid [company license](https://www.remotion.pro/license). | [Radix](https://github.com/sparkjsdev/radix) on three.js (both MIT) |
| `hyperframes` | The film continues in HyperFrames, or you need an engine with an open-source license and the same picture as Remotion. | Apache 2.0 | Radix on three.js (both MIT) |
| `playcanvas` | You want PlayCanvas's own splat renderer, or the film continues in a PlayCanvas scene. | MIT | PlayCanvas's own |

The license column is about the engine you install, not about this repository. Check the engine's own license
before you use it for work.

Remotion and HyperFrames draw the same walk with the same renderer. Their original Spark comparison found
one color value one level apart in 1,905 frames.
PlayCanvas shares the camera but draws the splats itself: its framing and timing match exactly, its picture closely
but not pixel for pixel. Don't cut between a PlayCanvas render and another engine's within one film.

Radix sorts the splats on the GPU for each frame. Without WebGPU it uses WebGL2 and waits for an exact sort
before drawing each frame. The fallback is slower. Very large scans in the standard binary PLY format are read
in chunks by `core/src/plyStream.ts`. The decoded scan still needs to fit in memory.

On a 486-frame 1920 × 1080 film, HyperFrames took 104 seconds with Radix and 127 seconds with Spark.
Capturing and encoding each frame took most of the time. Compared with Spark stills of the same frames,
Radix differed by about 2.3 levels out of 255 on average, with about 2% higher edge contrast. Sharp frames
showed no brightness shift. Frames with very strong depth of field were about one level brighter.

Older projects keep their own Spark engine. They still render and open in the review window. To move one
to Radix, run `python -I tools/engine_sync.py <project>` from the skill folder, then run
`python -I tools/deps.py install <project>` (or `npm install` in a project that keeps its own packages). Add `--dry-run` to the sync command to list the files it would replace, including engine code
and package files. It keeps the adapter, project name, captures, scene settings, blocking, generated data,
branding, scene notes, approval state, and the project's voice, cues, audio, budget and depth-grid settings.

### What each engine lacks today

**Remotion**
- Remotion covers every stage. It stops the render if Chrome uses a software GPU (`[rm-gpu]`) and waits for the sorted frame before capturing it.

**HyperFrames**
- No survey views (the Stage 1 scouting stills).
- No branding layer (title, lower third, end card). The mix accepts any ProRes 4444 layer of the film's length.
- No YouTube packaging script: the high-resolution master renders, but the encode with the mix and subtitles is not
  scripted.
- No alternative scan for A/B tests, and no audio inside the render: the mix is always made afterward.

**PlayCanvas**
- Two places can share one starter portal with per-splat depth of field. The size limit is 7680x4320.
  The workflow meters at 320x180. Preflight refuses additional places or links, custom ring looks, sky files, graphics, effects,
  other depth-of-field modes and larger portal frames. On the 1080p test walk the rim looked slightly whiter
  than Spark's. All 1,810 frames repeated exactly in shuffled order. Seven final-mode poses were compared
  with Spark at 3840, 6144 and 7680 pixels wide. Frame 75 repeated alone at 8K. The full 4K final also
  repeated all 1,810 frames in shuffled order.
- One-place effects (`dissolve`, `scan`, `night`, `snow`, `unroll`, `ripple`, with procedural snow flakes, night
  stars, sky backdrop or a separate sky file, and glow) render with `--dof splat` or `--dof off`, and meter with
  `--debug-opts noFx=true`. Preflight and the page refuse effects in a multi-place or portal film, effects combined
  with graphics inside the scan, `--dof post`, and sizes above 7680x4320. Proved against Remotion on one street scan
  at 1080p (19 frames, shuffled repeat, 3 s clip) and 4K (4 frames); 6K/8K effects and whole-walk effects renders are
  untested.
- No survey views, no branding layer, no YouTube packaging script.
- One browser renders the whole film (no parallel workers).
- No alternative scan for A/B tests, and no switch for the spherical-harmonics degree.
- WebGL2 only, not WebGPU.

### Graphics inside the scan (experimental)

A sign, label, measured height, title, route, ticker, ground marking, hovering arrow or piece of signage (neon, a
departure board, a blade sign, a pylon, a marquee, a screen) can stand **in** the place instead of lying on top of the
video. It holds its spot as the walker moves, real things in the scan pass in front
of it, and the phone's lens, exposure and motion blur treat it like everything else in the frame. You describe
what you want and roughly where ("a ticker along that beam saying ...", "label the door with its height"); the
assistant finds the spot in the scan, measures it, places the item, checks when it is in view and how large its
text is, and sends you a preview to give notes on. You can also pin a note where a piece should go in the review
window, and the assistant runs `node scripts/gfx-add.mts` in the project: it measures that spot, hangs the piece from
what is overhead or stands it on the wall, sizes its lettering to read from the walk, and renders check stills. Lit
pieces (neon, lightboxes, marquees, screens) light the scan around them. A film without any renders exactly as before.

| Kind | What you get |
|---|---|
| `sign` | a plate hung on two rods from something overhead; it swings down and its letters rise |
| `label` | a plate pinned to a real object by a rod, or standing on its own post |
| `dimension` | a banded pole from the ground to a measured height, with a plate that counts up to the value |
| `title` | large letters standing on the ground |
| `route` | a ribbon with an arrowhead, raised chevrons, a line of floor lights or a painted lane |
| `ticker` | an LED band along a structure, its message scrolling in dot-matrix letters |
| `paint` | lettering or directional glyphs that follow the measured ground and leave covers and grates clear |
| `arrow` | a hovering arrow that drops into view and points toward a spot or the next waypoint |
| `neon` | words or a shape in wall tubes: glass tube, LED flex or bare tube |
| `board` | a flip-dot, split-flap or disc-wall board that flips to its words, on a wall or hung |
| `blade` | a sign on a bracket out from a wall: enamel shop sign, lightbox, wrought iron or edge-lit glass |
| `pylon` | a totem rising from the ground: transit enamel, park timber, glass and steel, or a digital screen |
| `marquee` | bulb letters on a wall that come on, then chase |
| `screen` | your own clip or picture, frame-exact, on a wall or hung; it lights the scan |
| `festoon` | string lights hung between two pinned notes, with bulbs that light one by one |
| `lantern` | a lantern hung overhead or on a wall bracket |

`sign`, `label` and `ticker` also have newer designs: lightbox and enamel signs, callout and placard labels, and
full-color and news-crawl tickers.

What to know before you rely on it:

- It is new. It has been built and used on two scans, and nobody has yet run it from this repository with a fresh
  assistant on a scan of their own.
- **Remotion and HyperFrames** draw every design with Radix on WebGPU. Paint, arrow, alternate route designs, the
  signage kinds (`neon`, `board`, `blade`, `pylon`, `marquee`, `screen`), the newer sign, label and ticker designs and
  `GFX.fit` need WebGPU. Earlier Spark projects support the original six designs.
- **PlayCanvas** draws the original sign, label, dimension, title, route ribbon and ticker. On one street scan (at 1080p, 4K and 8K, with `textured: true` and `false`,
  `until`, and the metering pass), a route, two labels, a dimension, a sign, a title and an LED ticker stood in the
  same place at the same size, with the same text, hiding, animation, power-on flicker, dead LEDs and sub-pixel
  averaged look as in Remotion; the picture around them differs as PlayCanvas's always does. Untested there:
  see-through or glowing parts.
- Not in films of several places, in any engine.
- Placing an item takes a few rounds, like the walk itself: the assistant works from stills and measurements, not
  from watching the video.
- Names and numbers on screen must come from you or from a measurement in the scan. The assistant should ask what
  each item says; it cannot know what something is called from how it looks.
- The check for what passes in front of an item is coarse, and text sizes are estimated before the render. Look at
  the preview.
- Many lit pieces slow live play in the review window: with eight signage pieces it measured 32 fps instead of 90 at
  1080p. Renders are not affected.

## Hardware and render settings

Every engine renders with **one browser tab** by default, because each tab loads the whole scan into GPU memory.
That is the safe setting for an ordinary graphics card.

If your card has room, more tabs render faster and give exactly the same frames:

- **Remotion:** raise `Config.setConcurrency(1)` in the project's `remotion.config.ts` (it then applies to every
  render, `tools/youtube4k.py` included), or add `--concurrency=<n>` to one `npx remotion render` command.
- **HyperFrames:** add `--workers <n>` to `tools/hf_render.py`.
- **PlayCanvas:** one browser only.

If a render fails or crawls after you raise it, go back to 1. The times quoted in the lessons were measured on a
large workstation card; measure on yours.

## Honest limits

- **The scan sets the ceiling.** Splats fall apart up close (the scans so far held to between 0.6 m and 2 m,
  depending on the surface), small text is often garbled, glossy surfaces carry baked reflections that show as hazy
  blotches, and people caught in the capture are frozen in it. The survey records these and the walk is planned
  round them, but no check adds detail the scan does not have.
- **Expect several review rounds.** Past films took two to four rounds to lock the motion, and some a further round
  after other people saw them. The checks catch more with every project, but you still have to watch each version.
- **Mac coverage.** Radix on Mac is untested. First check that the render browser reports WebGPU.
  On Dec 2, 2026 a 16 GB M2 Pro passed all nine 640×360 films with Spark and PlayCanvas on ANGLE Metal.
  The earlier 1080p test covered one small capture. The full suite at 1080p and 4K, 6K and 8K renders,
  in-scene graphics, voice and burned-in subtitles still need Mac tests.
  The plain Homebrew ffmpeg tested lacked libass. [Mac results and open questions](MAC.md)
- **No tested minimum hardware.** The tested configurations include a Windows 11 workstation and one Apple Silicon
  laptop. The largest capture pair that fits on a Mac, Intel Macs and Macs with less than 16 GB under load remain
  untested. One tab is the default.
- **Scale needs a real measurement.** Without one the walker's height and speed are guesses, and they read wrong.
- **Voice costs money or quality.** ElevenLabs is the voice the lessons were written for and it is a paid service.
  Kokoro is free and local, and is the fallback. The voice checks assume English.
- **One engine per project.** A walk can be exported to another engine's project, but a project does not switch.
- **Not built yet:** two portals open at once, a walk that returns to a place it left. `projects.md` has the backlog.

## What is in this repository

| Path | What it holds |
|---|---|
| `SKILL.md` | The process the agent follows: the gates of each stage, the rules, and what to read when. |
| `stages/` | One page per stage (`0-setup.md` to `6-retro.md`): its steps and commands. The agent reads a stage's page when that stage begins. |
| `CHANGELOG.md`, `CONTRIBUTING.md` | What each version changed, and how to send a lesson or a fix back. |
| `guide-portals.md`, `guide-effects.md`, `guide-graphics.md`, `guide-glide.md`, `guide-background.md` | The process for films of several places, effects, graphics inside the scan, a constant-speed glide, and the background. The agent reads one only when a film needs it. |
| `guide-graphics-dressing.md` | String lights and lanterns: where to pin them, when they light and what to look for. |
| `guide-graphics-reference.md` | The long reference for graphics inside the scan: new designs, fitting and the place sheet. |
| `story.md` | The principles of a good walkthrough story. |
| `lessons.md`, `lessons/` | Every rule learned so far: symptom, cause, rule and check, each with a tag such as `[pixel-radius]`. `lessons.md` is the index of the tags; the lessons are in `lessons/`, one file per topic. |
| `diagnose.md` | A reviewer's words → the test to run → the fix. |
| `projects.md` | A template for your own record of past projects, and the backlog. |
| `core/` | The starting code every engine shares: the walker, the phone camera, the camera track, and the survey, QA, sound, voice and delivery tools. `core/TOOLS.md` lists every tool. |
| `adapters/` | One thin adapter per engine (`remotion`, `hyperframes`, `playcanvas`), each with an `ENGINE.md`. `adapters/README.md` says what an adapter must do and how one is proved. |
| `review/` | The review window: a browser preview of a project's walk, timeline, sound and notes, whose timeline you can edit, and (`review/mcp/`) the MCP server your coding agent uses to carry out your notes. `review/README.md` has its commands. |
| `tools/new_scan.py` | Makes a new project from `core/` plus one adapter. |
| [`factory/`](factory/README.md) | Makes short clips with different looks from one approved camera move in HyperFrames. |
| `tools/preflight.py` | Lints a project for known pitfalls. |
| `tools/vidqa.py` | Checks a video before it is sent. |
| `tools/setup.py` | One-command setup: the Python environments, `projects.local.md`, the checks, an optional 2 s test render, and a verdict. |
| `tools/check_env.py` | Checks this machine: Python packages, the ffmpeg features the scripts use, Node, npm and free disk space. |
| `tools/deps.py` | Shares installs. `install` and `prune` lock the store. `status` lists it `[shared-engine]`. |
| `tools/clean.py` | Dry run until `--apply`. `--caches` and `--shared-caches` take `--older-than DAYS`. |
| `INSTALL-mac.md`, `INSTALL-windows.md` | The install steps for each system, with a short block for the assistant that does them. |
| `MAC.md` | Running on macOS: what differs from Windows, the first run on a Mac, what is not yet verified, and a test. |
| `requirements.txt`, `requirements-voice.txt` | The Python packages, for the main tools and for the voice tools. |
| `LICENSE`, `NOTICE` | The Apache 2.0 license, and the notice that must travel with any copy. |

## License

[Apache License 2.0](LICENSE). You may use this, change it and build on it, for commercial work too.

The pattern and morph shaders are ported from Morph Lab by VibrantNebula (MIT). [Original project](https://github.com/VibrantNebula/3DGS_Morphlab)

If you pass it on, whole or in part, changed or not, or inside something else, the license asks you to keep the
`LICENSE` and `NOTICE` files with it and to say which files you changed.

It is free. If you paid for it, or for a product that is mostly this, the original is here at no charge:
https://github.com/michaelrubloff/splat-walkthrough

The license covers this repository. The bundled fonts, Archivo and Source Sans 3, are under the SIL Open Font License
1.1 instead: see [`core/src/fonts/NOTICE.md`](core/src/fonts/NOTICE.md). The engines and packages a project installs
have their own licenses ([The three engines](#the-three-engines)).
