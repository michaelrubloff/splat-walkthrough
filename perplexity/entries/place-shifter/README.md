# Place Shifter

Time snow, a light change or a pattern to a stop in a walk. Open a doorway into a second scan with a ring or moving mask. Morph Lab by VibrantNebula (MIT).

## Who it is for

Artists and exhibit designers timing a change in a captured space to a visitor’s movement.

## What you need

Use the Perplexity Portable Computer Windows app with PPLX 27B. It is built and tested on a Dell Pro Max Tower T2 with NVIDIA RTX PRO 6000 Blackwell (96 GB), but does not need 96 GB: the model's files are about 18 GB and the renderer peaks at about 4.5 GB. The Dell Pro Max 16 and 18 Plus laptops (RTX PRO 5000, 24 GB) use the same app and setup. Linux, which GB10 runs, is not supported yet. Install Git, Python 3.12, Node 24 LTS (or 22.18+ on Node 22) with npm, and FFmpeg with ffprobe on PATH. Allow about 20 GB for PPLX 27B.

Start with the finished Queensboro Plaza walk `queensboro_walk` and the doorway scan `chambers-street.ply`. Setup supplies both.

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
3. If Plugins is available, upload `perplexity/dist/place-shifter.zip`.
4. Download PPLX 27B under Settings → Local Inference. Start a new task and choose **Local → PPLX 27B**.
5. Paste the Place Shifter request from `perplexity\dist\first-requests.txt`. Setup fills in your path in place of the example below.

> `Call how_to for place-shifter and read every page. Open the finished walk queensboro_walk. Begin medium snow around the walker 5 seconds after the opening and undo it at stop 1. Then add a doorway that opens at stop 1, near the food cart, into a second place named subway. The second scan is C:\Users\<you>\splat-projects\samples\chambers-street.ply; its size is as captured and the capture is upside down. Use the morph style with the ribbon bloom mask and a fire edge. If the doorway needs a longer film, the film may run up to 90 seconds: call add_doorway again with the length_s it suggests. Check the effects, render the effect stills and look at one, render the master, then give me the summary. Carry on through every step without asking me.`

## What you get

The project's `perplexity_effects.json` holds the sheet you submit. The fitted cues, including a doorway morph, are in `perplexity_plan.json`. The `out/fx_stills/` folder holds comparison frames and `out/` holds the new numbered master and share copy. By default the workspace is `~/splat-projects`.

[Watch the sample Queensboro walk (MP4)](https://github.com/michaelrubloff/splat-walkthrough/releases/download/samples-v1/queensboro-walk-share.mp4)

![A frame from the Queensboro Plaza walk](../../sample/queensboro-walk.jpg)

## If something goes wrong

- If the tools are missing, fully quit Perplexity and reopen it after adding the server.
- Run one request at a time, each in a new task. Select **Local → PPLX 27B** and decline any switch to cloud inference.
- Allow about 9 minutes for the first request. If setup fails, check `perplexity/setup.log` and run setup again after fixing the reported problem.

## Two more requests

> `Call how_to for place-shifter and read every page. Open queensboro_walk. Leave the opening clear. Start medium snow around the walker five seconds in and fade it out at stop 1. Check the effect, compare the stills and render the master. Carry on through every step without asking me, then give me the summary.`

> `Call how_to for place-shifter and read every page. Open queensboro_walk. At stop 1, centre a light kaleidoscope pattern on the food cart. Keep the opening clear. Check the effect, make comparison stills and show me one. Report the fraction of pixels that changed. Carry on through every step without asking me, then give me the summary.`

## What runs locally

The model, MCP tools, scan processing and render jobs run on the workstation. Installation downloads packages, browser components and voice weights. The local narration option uses Kokoro and Whisper. An explicitly requested ElevenLabs voice uses the repository’s separate off-device voice workflow.

## Engine option

Use HyperFrames (default) or Remotion. Morph Lab patterns and masks use the Radix renderer. Place Shifter refuses PlayCanvas because this entry needs effect rendering. An existing project keeps the engine it was created with. Check the repository's engine licensing notes before commercial use of Remotion.

## Limits

The walk needs an effect-free frame for comparison. A doorway needs a reachable entrance and enough clear floor on both sides. PlayCanvas projects cannot run Place Shifter.
