# Walk Director

Turn a Gaussian splat scan into a handheld walkthrough. Choose what a first-time visitor should see, then check the route and the rendered views.

## Who it is for

Capture artists and space planners showing a place to someone who cannot visit.

## What you need

Use the Perplexity Portable Computer Windows app with PPLX 27B. It is built and tested on a Dell Pro Max Tower T2 with NVIDIA RTX PRO 6000 Blackwell (96 GB), but does not need 96 GB: the model's files are about 18 GB and the renderer peaks at about 4.5 GB. The Dell Pro Max 16 and 18 Plus laptops (RTX PRO 5000, 24 GB) use the same app and setup. Linux, which GB10 runs, is not supported yet. Install Git, Python 3.12, Node 22.13+ LTS with npm, and FFmpeg with ffprobe on PATH. Allow about 20 GB for PPLX 27B, 2 GB for tools and extra space for renders.

Use `queensboro-plaza.spz` to make your own walk. The finished sample stays in a separate project.

The [samples](../../sample/README.md) need 6 GB free, including about 1 GB of downloads. Allow about 10 GB total if you also want to make a new walk from the street scan. Walk Director converts the SPZ again and saves another 2.6 GB scan in your workspace.

## Install and run

1. In PowerShell, clone the entry branch and run setup. In an existing checkout, run just the last command.

   ```powershell
   git clone --branch perplexity https://github.com/michaelrubloff/splat-walkthrough.git
   cd splat-walkthrough
   py -3.12 perplexity/setup.py
   ```

2. In Settings → MCP servers → Add server, choose **Local (stdio)**. Copy the printed Name, Command and Arguments for `splat-tools`. Fully quit Perplexity and reopen it.
3. If Plugins is available, upload `perplexity/dist/walk-director.zip`.
4. Download PPLX 27B under Settings → Local Inference. Start a new task and choose **Local → PPLX 27B**.
5. Paste the Walk Director request from `perplexity\dist\first-requests.txt`. Setup fills in your path in place of the example below.

> `Call how_to for walk-director and read every page. Start a new project named my_queensboro from my scan at C:\Users\<you>\splat-projects\samples\queensboro-plaza.spz. It is a street under the elevated train at Queensboro Plaza, already captured in metres. Make a walk for a first-time visitor that features the sticker-covered no-turn sign and Abuela's food cart. Survey it, name the subjects, plan and check the route, and give me the 1080p master and share copy. Carry on through every step without asking me, then give me the summary.`

## What you get

The overhead plan, subject stills, preview sheet, versioned 1080p master and share MP4 live in the project's `out/` folder. The summary gives their paths. By default the workspace is `~/splat-projects`.

[Watch the sample Queensboro walk (MP4)](https://github.com/michaelrubloff/splat-walkthrough/releases/download/samples-v1/queensboro-walk-share.mp4)

![A frame from the Queensboro Plaza walk](../../sample/queensboro-walk.jpg)

## If something goes wrong

- If the tools are missing, fully quit Perplexity and reopen it after adding the server.
- Run one request at a time, each in a new task. Select **Local → PPLX 27B** and decline any switch to cloud inference.
- Allow about 15 minutes and about 40 tool calls for the first request. If setup fails, check `perplexity/setup.log` and run setup again after fixing the reported problem.

## Two more requests

Replace `<you>` with your Windows user folder name.

> `Call how_to for walk-director and read every page. Start a new project named my_concourse from C:\Users\<you>\splat-projects\samples\subway-concourse.spz. It is an upright capture, already in metres. Use the size as captured. Survey the space and name the subjects. Take a first-time visitor from a wide view to two details that help them find their way. Check the route, preview it and deliver the master and share copy. Carry on through every step without asking me, then give me the summary.`

> `Call how_to for walk-director and read every page. Start a new project named sign_walk from C:\Users\<you>\splat-projects\samples\queensboro-plaza.spz. Use the size as captured. Survey the street and name the subjects. Open at the food cart and finish on the sticker-covered sign. Check the walk and show me the overhead plan and the preview sheet. Carry on through every step without asking me, then give me the summary.`

## What runs locally

The model, MCP tools, scan processing and render jobs run on the workstation. Installation downloads packages, browser components and voice weights. The local narration option uses Kokoro and Whisper. An explicitly requested ElevenLabs voice uses the repository’s separate off-device voice workflow.

## Engine option

HyperFrames is the default. Remotion and PlayCanvas can be selected when starting a project. Check the repository's engine licensing notes before commercial use of Remotion.

## Limits

Indoor floor and scale estimates depend on capture coverage. Without a measurement, the survey assumes a 2.6 m ceiling. The plan takes 15–120 seconds and two to six subject stops. Missing geometry remains visible.
