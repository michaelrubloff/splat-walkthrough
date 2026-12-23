# Splat Doctor

Check a distracting patch, soft frame or bad export against measurements. For confirmed bright floaters, make a separate repair copy.

## Who it is for

Capture technicians and editors deciding whether a problem needs a new export, a repair or a rescan.

## What you need

Use the Perplexity Portable Computer Windows app with PPLX 27B. It is built and tested on a Dell Pro Max Tower T2 with NVIDIA RTX PRO 6000 Blackwell (96 GB), but does not need 96 GB: the model's files are about 18 GB and the renderer peaks at about 4.5 GB. The Dell Pro Max 16 and 18 Plus laptops (RTX PRO 5000, 24 GB) use the same app and setup. Linux, which GB10 runs, is not supported yet. Install Git, Python 3.12, Node 24 LTS (or 22.18+ on Node 22) with npm, and FFmpeg with ffprobe on PATH. Allow about 20 GB for PPLX 27B.

Use `queensboro-plaza.spz` and the finished `queensboro_walk` master. Both are included in setup.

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
3. If Plugins is available, upload `perplexity/dist/splat-doctor.zip`.
4. Download PPLX 27B under Settings → Local Inference. Start a new task and choose **Local → PPLX 27B**.
5. Paste the Splat Doctor request from `perplexity\dist\first-requests.txt`. Setup fills in your path in place of the example below.

> `Call how_to for splat-doctor and read every page. My scan is C:\Users\<you>\splat-projects\samples\queensboro-plaza.spz and its size is as captured. Report the scan's statistics and make a report card for it. Then open the project queensboro_walk and check the film I watched, C:\Users\<you>\splat-projects\samples\queensboro_walk\out\queensboro_walk_master_v1.mp4: it looked soft to me at about 7 seconds. Measure the video, measure the softness at that time, look at that frame and the frames beside it, and quote the measured blur and its time. Carry on through every step without asking me, then tell me what you found and where the report card is.`

## What you get

Scan reports go to `out/report_card.md` in the reported workspace project. Repairs go to `out/repairs/*_clean.ply`. The tool returns the paths and measured counts. By default the workspace is `~/splat-projects`.

[Watch the sample Queensboro walk (MP4)](https://github.com/michaelrubloff/splat-walkthrough/releases/download/samples-v1/queensboro-walk-share.mp4)

![A frame from the Queensboro Plaza walk](../../sample/queensboro-walk.jpg)

## If something goes wrong

- If the tools are missing, fully quit Perplexity and reopen it after adding the server.
- Run one request at a time, each in a new task. Select **Local → PPLX 27B** and decline any switch to cloud inference.
- Allow about 1 minute for the first request. If setup fails, check `perplexity/setup.log` and run setup again after fixing the reported problem.

## Two more requests

Replace `<you>` with your Windows user folder name.

> `Call how_to for splat-doctor and read every page. Measure C:\Users\<you>\splat-projects\samples\subway-concourse.spz at its captured size. It is an upright capture, already in metres. Make a report card. Tell me which subject needs the most viewing distance and whether that view fits inside the scan. Carry on through every step without asking me, then give me the summary.`

> `Call how_to for splat-doctor and read every page. Open queensboro_walk. Measure the master I watched at C:\Users\<you>\splat-projects\samples\queensboro_walk\out\queensboro_walk_master_v1.mp4. Check for repeated frames and abrupt changes. Quote the measurements and explain whether a planned hold accounts for any repeats. Carry on through every step without asking me, then give me the summary.`

## What runs locally

The model, MCP tools, scan processing and render jobs run on the workstation. Installation downloads packages, browser components and voice weights. The local narration option uses Kokoro and Whisper. An explicitly requested ElevenLabs voice uses the repository’s separate off-device voice workflow.

## Engine option

HyperFrames is the default. Remotion and PlayCanvas can be selected when starting a project. Check the repository's engine licensing notes before commercial use of Remotion.

## Limits

Depth diagnosis needs the matching scan, camera timeline and frame. A compressed share copy may show a defect that is absent from the master. Sparse or white surfaces can leave the result inconclusive.
