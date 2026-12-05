# Sound Stage

Give a finished walkthrough footsteps, room tone and optional narration. The sound follows the walker’s stops and changes underfoot as the floor changes.

## Who it is for

Editors and tour producers finishing a silent walkthrough.

## What you need

Use a Dell Pro Max Tower T2 with NVIDIA RTX PRO 6000 Blackwell (96 GB), the Perplexity Portable Computer Windows app and PPLX 27B under Local. Budget about 2 GB for the toolchain, plus free space for the local model (about 20 GB), engine packages, scans and renders. Install Git, Python 3.12, Node 22.13+ LTS with npm, and FFmpeg with ffprobe on PATH.

Bring a completed local walkthrough project with its timeline, scan and 1080p master. The packaged sample release is pending. To prepare your own input from a scan, use the local server in a new Local task: call `how_to` with `walk-director`, read all pages and follow the steps through the master render. Then start this entry in a new task and select that project.

## Install and run

1. Clone the entry branch and run setup in PowerShell.

   ```powershell
   git clone --branch perplexity https://github.com/michaelrubloff/splat-walkthrough.git
   cd splat-walkthrough
   py -3.12 perplexity/setup.py
   ```

   With an existing local checkout on the entry branch, run just the last command. Setup downloads dependencies and voice models, builds the skill zips and calls the server once.
2. In Settings → MCP servers → Add server, choose **Local (stdio)**. Copy the printed Name, Command and Arguments fields exactly. The name is `splat-tools`.
3. Where Plugins is available, upload `perplexity/dist/sound-stage.zip`. The example requests also read the same instructions directly from the server.
4. Download PPLX 27B under Settings → Local Inference. Start a new task, choose **Local → PPLX 27B**, and decline requests to switch to cloud inference.

## Three requests to paste

> Call how_to for sound-stage and read every page. Ask me which finished project to open. Add footsteps and room tone with no narration. Ask me to confirm floor materials and room acoustics, then deliver the checked mix and share copy.

> Call how_to for sound-stage and read every page. Open the finished project I select. Ask for two facts I want a visitor to learn. Draft two English lines for the subject stops, show me the text for approval, then synthesize locally and deliver captions.

> Call how_to for sound-stage and read every page. Ask me for a finished walk. Give it a wood-to-tile transition if I confirm those materials. Keep speech out, check the pauses for dead air, and tell me where the full and share mixes were saved.

## What you get

Find the versioned mixed MP4s in the project's `out/` folder. A narrated run also produces a subtitled master, share copy and SRT. The sound summary reports the paths. By default the workspace is `~/splat-projects`.

## What runs locally

The model, MCP tools, scan processing and render jobs run on the workstation. Installation downloads packages, browser components and voice weights. The local narration option uses Kokoro and Whisper. An explicitly requested ElevenLabs voice uses the repository’s separate off-device voice workflow.

## Engine option

HyperFrames is the default. Remotion and PlayCanvas can be selected when starting a project. An existing project keeps the engine it was created with. Check the repository's engine licensing notes before commercial use of Remotion.

## Limits

Sound Stage needs a master with the matching generated timeline. Colour alone cannot identify a floor material. Whisper checks English speech, and each approved line must fit between walking beats.
