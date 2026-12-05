# Splat Doctor

Trace a distracting patch, soft frame or bad export back to a measurement. For confirmed bright floaters, it can recolour the contributing splats in a separate repair copy.

## Who it is for

Capture technicians and editors deciding whether a problem needs a new export, a repair or a rescan.

## What you need

Use a Dell Pro Max Tower T2 with NVIDIA RTX PRO 6000 Blackwell (96 GB), the Perplexity Portable Computer Windows app and PPLX 27B under Local. Budget about 2 GB for the toolchain, plus free space for the local model (about 20 GB), engine packages, scans and renders. Install Git, Python 3.12, Node 22.13+ LTS with npm, and FFmpeg with ffprobe on PATH.

Bring a local Gaussian PLY for a report, or the exact watched video and its matching project for frame-level diagnosis. The packaged sample release is pending.

## Install and run

1. Clone the entry branch and run setup in PowerShell.

   ```powershell
   git clone --branch perplexity https://github.com/michaelrubloff/splat-walkthrough.git
   cd splat-walkthrough
   py -3.12 perplexity/setup.py
   ```

   With an existing local checkout on the entry branch, run just the last command. Setup downloads dependencies and voice models, builds the skill zips and calls the server once.
2. In Settings → MCP servers → Add server, choose **Local (stdio)**. Copy the printed Name, Command and Arguments fields exactly. The name is `splat-tools`.
3. Where Plugins is available, upload `perplexity/dist/splat-doctor.zip`. The example requests also read the same instructions directly from the server.
4. Download PPLX 27B under Settings → Local Inference. Start a new task, choose **Local → PPLX 27B**, and decline requests to switch to cloud inference.

## Three requests to paste

> Call how_to for splat-doctor and read every page. Ask me for my scan path and a measured ceiling height. Make a report card for the scan and explain which subject needs the most viewing distance. Tell me when the scale is assumed.

> Call how_to for splat-doctor and read every page. Ask which master I watched and the time of the soft frame. Open its matching project, inspect that moment and its neighbours, and quote the measured blur before recommending a fix.

> Call how_to for splat-doctor and read every page. Ask for the matching project, master and timestamp of a white patch. Compare the bright splats with the nearby surface. If the measurements confirm floaters, make a clean scan copy and give me the before and after counts.

## What you get

Scan reports go to `out/report_card.md` in the reported workspace project. Repairs go to `out/repairs/*_clean.ply`. The tool returns the paths and measured counts. By default the workspace is `~/splat-projects`.

## What runs locally

The model, MCP tools, scan processing and render jobs run on the workstation. Installation downloads packages, browser components and voice weights. The local narration option uses Kokoro and Whisper. An explicitly requested ElevenLabs voice uses the repository’s separate off-device voice workflow.

## Engine option

HyperFrames is the default. Remotion and PlayCanvas can be selected when starting a project. Check the repository's engine licensing notes before commercial use of Remotion.

## Limits

Depth diagnosis needs the matching scan, camera timeline and frame. A compressed share copy may show a defect that is absent from the master. Sparse or white surfaces can leave the result inconclusive.
