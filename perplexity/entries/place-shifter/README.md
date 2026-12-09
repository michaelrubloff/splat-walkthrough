# Place Shifter

Cue snow, a light change or one of eight Morph Lab patterns when the walker reaches a subject. Twist the scan around a sculpture, cover the room in ornamental tiles or let a pattern fade at the next stop. To enter a second scan, walk through a ring or reveal the new room through one of eight moving masks with a clean, fire or plasma edge. Morph Lab by VibrantNebula (MIT).

## Who it is for

Artists and exhibit designers timing a change in a captured space to a visitor’s movement.

## What you need

Use a Dell Pro Max Tower T2 with NVIDIA RTX PRO 6000 Blackwell (96 GB), the Perplexity Portable Computer Windows app and PPLX 27B under Local. Budget about 2 GB for the toolchain, plus free space for the local model (about 20 GB), engine packages, scans and renders. Install Git, Python 3.12, Node 22.13+ LTS with npm, and FFmpeg with ffprobe on PATH.

Bring a completed, surveyed local walkthrough with a checked route and master, plus a second Gaussian PLY for a doorway. The packaged sample release is pending. To prepare your own input from a scan, use the local server in a new Local task: call `how_to` with `walk-director`, read all pages and follow the steps through the master render. Then start this entry in a new task and select that project.

## Install and run

1. Clone the entry branch and run setup in PowerShell.

   ```powershell
   git clone --branch perplexity https://github.com/michaelrubloff/splat-walkthrough.git
   cd splat-walkthrough
   py -3.12 perplexity/setup.py
   ```

   With an existing local checkout on the entry branch, run just the last command. Setup downloads dependencies and voice models, builds the skill zips and calls the server once.
2. In Settings → MCP servers → Add server, choose **Local (stdio)**. Copy the printed Name, Command and Arguments fields exactly. The name is `splat-tools`.
3. Where Plugins is available, upload `perplexity/dist/place-shifter.zip`. The example requests also read the same instructions directly from the server.
4. Download PPLX 27B under Settings → Local Inference. Start a new task, choose **Local → PPLX 27B**, and decline requests to switch to cloud inference.

## Three requests to paste

> Call how_to for place-shifter and read every page. Ask which finished walk to open. At the first subject stop, begin medium snow. Leave the opening clear, compare the stills, and render a 1080p master when the effect passes.

> Call how_to for place-shifter and read every page. Open the finished walk I choose. At the first subject stop, give the subject a medium kaleidoscope look. Fade it at the next stop. Show me the stills and report what fraction of pixels changed.

> Call how_to for place-shifter and read every page. Ask for my finished walk, a second local scan and the subject stop where the room should change. Reveal the new room with a ribbon bloom mask and a fire edge. Check the landing and show me the sweep before rendering the master.

## What you get

The project's `perplexity_effects.json` holds the sheet you submit. The fitted cues, including a doorway morph, are in `perplexity_plan.json`. The `out/fx_stills/` folder holds comparison frames and `out/` holds the new numbered master and share copy. By default the workspace is `~/splat-projects`.

## What runs locally

The model, MCP tools, scan processing and render jobs run on the workstation. Installation downloads packages, browser components and voice weights. The local narration option uses Kokoro and Whisper. An explicitly requested ElevenLabs voice uses the repository’s separate off-device voice workflow.

## Engine option

Use HyperFrames (default) or Remotion. Morph Lab patterns and masks use the Radix renderer. Place Shifter refuses PlayCanvas because this entry needs effect rendering. An existing project keeps the engine it was created with. Check the repository's engine licensing notes before commercial use of Remotion.

## Limits

The walk needs an effect-free frame for comparison. A doorway needs a reachable entrance and enough clear floor on both sides. PlayCanvas projects cannot run Place Shifter.
