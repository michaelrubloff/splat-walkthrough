# Walk Director

Turn a Gaussian splat scan into a handheld walkthrough. Choose what a first-time visitor should see, then check the route and the rendered views.

## Who it is for

Capture artists and space planners showing a place to someone who cannot visit.

## What you need

Use the Perplexity Portable Computer Windows app with PPLX 27B. It is built and tested on a Dell Pro Max Tower T2 with NVIDIA RTX PRO 6000 Blackwell (96 GB), but does not need 96 GB: the model's files are about 18 GB and the renderer peaks at about 4.5 GB. The Dell Pro Max 16 and 18 Plus laptops (RTX PRO 5000, 24 GB) use the same app and setup. Linux, which GB10 runs, is not supported yet. Install Git, Python 3.12, Node 24 LTS (or 22.18+ on Node 22) with npm, and FFmpeg with ffprobe on PATH. Allow about 20 GB for PPLX 27B.

Use `queensboro-plaza.spz` to make your own walk. The finished sample stays in a separate project.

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
3. If Plugins is available, upload `perplexity/dist/walk-director.zip`.
4. Download PPLX 27B under Settings → Local Inference. Start a new task and choose **Local → PPLX 27B**.
5. Paste the Walk Director request from `perplexity\dist\first-requests.txt`. Setup fills in your path in place of the example below.

> `Call how_to for walk-director and read every page. Start a new project named my_queensboro from my scan at C:\Users\<you>\splat-projects\samples\queensboro-plaza.spz. It is a street under the elevated train at Queensboro Plaza, already captured in metres. Make a walk for a first-time visitor that features the sticker-covered no-turn sign and Abuela's food cart. Survey it, name the subjects, plan and check the route, and give me the 1080p master and share copy. Carry on through every step without asking me, then give me the summary.`

## Review the walk

After the first request finishes, paste this in the same task. The review window plays the current walk in your browser. Keep the local review server running while you use it. The window caches its own copy of the scan in the project’s `review/out/scan-cache/`.

> `The walk is finished. Do not start a new project and do not call how_to. Call open_project with name my_queensboro, then call open_review. Give me the full browser address from open_review, then stop and wait for my notes.`

Open the address in your browser. Scrub to the food cart on the live timeline. Click **Pin note**, type “Hold on the cart for one more second” and click **Save**. Return to the same task and paste the second message. You can ignore “No agent connected” here.

> `I'm done pinning notes. Do not call how_to. Call review_notes. Start from the plan it returns and change only what my note asks for. Call submit_walk_plan, then check_walk. Use job_status until each job finishes. Then call answer_note for each note. Carry on without asking me and stop before rendering.`

Replay the walk and read the reply beside the note. The original MP4 stays as it was. Ask for a new render when you’re ready.

## What you get

The overhead plan, subject stills, preview sheet, versioned 1080p master and share MP4 live in the project's `out/` folder. The summary gives their paths. By default the workspace is `~/splat-projects`.

[Watch the sample Queensboro walk (MP4)](https://github.com/michaelrubloff/splat-walkthrough/releases/download/samples-v1/queensboro-walk-share.mp4)

![A frame from the Queensboro Plaza walk](../../sample/queensboro-walk.jpg)

## If something goes wrong

- If the tools are missing, fully quit Perplexity and reopen it after adding the server.
- Start each first request in a new task. Keep both review messages in the Walk Director task. Select **Local → PPLX 27B** and decline any switch to cloud inference.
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
