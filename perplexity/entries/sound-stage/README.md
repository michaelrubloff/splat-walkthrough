# Sound Stage

Give a finished walkthrough footsteps, room tone and optional narration. The sound follows the walker’s stops and changes underfoot as the floor changes.

## Who it is for

Editors and tour producers finishing a silent walkthrough.

## What you need

Use the Perplexity Portable Computer Windows app with PPLX 27B. It is built and tested on a Dell Pro Max Tower T2 with NVIDIA RTX PRO 6000 Blackwell (96 GB), but does not need 96 GB: the model's files are about 18 GB and the renderer peaks at about 4.5 GB. The Dell Pro Max 16 and 18 Plus laptops (RTX PRO 5000, 24 GB) use the same app and setup. Linux, which GB10 runs, is not supported yet. Install Git, Python 3.12, Node 24 LTS (or 22.18+ on Node 22) with npm, and FFmpeg with ffprobe on PATH. Allow about 20 GB for PPLX 27B.

Open the finished Queensboro Plaza project `queensboro_walk` directly. It includes the master and its matching timeline.

Setup checks for 6 GB free for the [samples](../../sample/README.md), including about 1 GB of downloads. The sample and new projects link to matching engines in `~/splat-engines` (about 170 MB per HyperFrames version). Existing private installs stay local. The Python tools share decoded scans in `~/splat-cache`.

The first walk from the Queensboro SPZ saves a separate 2.6 GB PLY in the workspace. Later walks from the same file reuse it. Leave room for tools, voice models, caches and renders. Setup used about 7 GB on a clean install. Allow 16 GB for setup, all four first requests and the review window, plus PPLX 27B.

## Install and run

1. In PowerShell, clone the entry branch and run setup. In an existing checkout, run just the last command.

   ```powershell
   git clone --branch perplexity https://github.com/michaelrubloff/splat-walkthrough.git
   cd splat-walkthrough
   py -3.12 perplexity/setup.py
   ```

2. In Settings → MCP servers → Add server, choose **Local (stdio)**. Copy the printed Name, Command and Arguments for `splat-tools`. Fully quit Perplexity and reopen it.
3. If Plugins is available, upload `perplexity/dist/sound-stage.zip`.
4. Download PPLX 27B under Settings → Local Inference. Start a new task and choose **Local → PPLX 27B**.
5. Paste the Sound Stage request from `perplexity\dist\first-requests.txt`. Copy the paragraph beginning with “Call how_to”.

> `Call how_to for sound-stage and read every page. Open the project queensboro_walk. Write a narration for a first-time visitor walking from the sticker-covered no-turn sign to the food cart at Queensboro Plaza: six to eight short lines spread evenly across the whole walk, with no gap longer than ten seconds. "Queensboro" is a proper name; confirm it in names. The ground is asphalt for the whole walk and the room is outdoor. Add footsteps and a street ambience bed, mix it, and make the deliveries. Carry on through every step without asking me, then give me the summary.`

## What you get

Find the versioned mixed MP4s in the project's `out/` folder. A narrated run also produces a subtitled master, share copy and SRT. The sound summary reports the paths. By default the workspace is `~/splat-projects`.

[Watch the sample Queensboro walk (MP4)](https://github.com/michaelrubloff/splat-walkthrough/releases/download/samples-v1/queensboro-walk-share.mp4)

![A frame from the Queensboro Plaza walk](../../sample/queensboro-walk.jpg)

## If something goes wrong

- If the tools are missing, fully quit Perplexity and reopen it after adding the server.
- Run one request at a time, each in a new task. Select **Local → PPLX 27B** and decline any switch to cloud inference.
- Allow about 3 minutes for the first request. If setup fails, check `perplexity/setup.log` and run setup again after fixing the reported problem.

## Two more requests

> `Call how_to for sound-stage and read every page. Open queensboro_walk. Use asphalt throughout and an outdoor street ambience. Add footsteps without narration. Check the steps and pauses, then deliver the full mix and share copy. Carry on through every step without asking me, then give me the summary.`

> `Call how_to for sound-stage and read every page. Open queensboro_walk. Narrate the walk from the no-turn sign to the food cart in six short English lines, no more than ten seconds apart. Describe only what the visitor can see. Use asphalt and outdoor acoustics. Mix the voice with footsteps and street ambience and deliver the captioned copy and SRT. Carry on through every step without asking me, then give me the summary.`

## What runs locally

The model, MCP tools, scan processing and render jobs run on the workstation. Installation downloads packages, browser components and voice weights. The local narration option uses Kokoro and Whisper. An explicitly requested ElevenLabs voice uses the repository’s separate off-device voice workflow.

## Engine option

HyperFrames is the default. Remotion and PlayCanvas can be selected when starting a project. An existing project keeps the engine it was created with. Check the repository's engine licensing notes before commercial use of Remotion.

## Limits

Sound Stage needs a master with the matching generated timeline. Colour alone cannot identify a floor material. Whisper checks English speech, and each approved line must fit between walking beats.
