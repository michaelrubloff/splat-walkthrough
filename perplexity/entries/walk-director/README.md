# Walk Director

Turn a Gaussian splat of a room into a handheld walkthrough. Choose what a first-time visitor should see, then review a measured route and its rendered views.

## Who it is for

Capture artists and space planners showing a place to someone who cannot visit.

## What you need

Use a Dell Pro Max Tower T2 with NVIDIA RTX PRO 6000 Blackwell (96 GB), the Perplexity Portable Computer Windows app and PPLX 27B under Local. Budget about 2 GB for the toolchain, plus free space for the local model (about 20 GB), engine packages, scans and renders. Install Git, Python 3.12, Node 22.13+ LTS with npm, and FFmpeg with ffprobe on PATH.

Bring a local indoor Gaussian PLY or SPZ and, if known, a measured wall length or ceiling height. The packaged sample release is pending.

## Install and run

1. Clone the entry branch and run setup in PowerShell.

   ```powershell
   git clone --branch perplexity https://github.com/michaelrubloff/splat-walkthrough.git
   cd splat-walkthrough
   py -3.12 perplexity/setup.py
   ```

   With an existing local checkout on the entry branch, run just the last command. Setup downloads dependencies and voice models, builds the skill zips and calls the server once.
2. In Settings → MCP servers → Add server, choose **Local (stdio)**. Copy the printed Name, Command and Arguments fields exactly. The name is `splat-tools`.
3. Where Plugins is available, upload `perplexity/dist/walk-director.zip`. The example requests also read the same instructions directly from the server.
4. Download PPLX 27B under Settings → Local Inference. Start a new task, choose **Local → PPLX 27B**, and decline requests to switch to cloud inference.

## Three requests to paste

> Call how_to for walk-director and read every page. Ask me for my indoor scan path. Make a 16-second walk for a first-time visitor. Survey the room, show me the candidate subjects, and ask which two to feature. After I approve the route, give me the 1080p master and share copy.

> Call how_to for walk-director and read every page. Ask for my scan and measured wall length. Give a visitor a 30-second tour with an establishing view and two pauses at details I choose. Show the overhead route and explain the scale and clearance checks.

> Call how_to for walk-director and read every page. Ask for my local room scan. Plan a 20-second entrance-to-detail reveal. If the scan is tight, show the measured clearance and suggest a reachable endpoint. Preview the route before making the master.

## What you get

The overhead plan, subject stills, preview sheet, versioned 1080p master and share MP4 live in the project's `out/` folder. The summary gives their paths. By default the workspace is `~/splat-projects`.

## What runs locally

The model, MCP tools, scan processing and render jobs run on the workstation. Installation downloads packages, browser components and voice weights. The local narration option uses Kokoro and Whisper. An explicitly requested ElevenLabs voice uses the repository’s separate off-device voice workflow.

## Engine option

HyperFrames is the default. Remotion and PlayCanvas can be selected when starting a project. Check the repository's engine licensing notes before commercial use of Remotion.

## Limits

Indoor floor and scale estimates depend on capture coverage. Without a measurement, the survey assumes a 2.6 m ceiling. The plan takes 15–120 seconds and two to six subject stops. Missing geometry remains visible.
