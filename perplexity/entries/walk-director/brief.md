# Walk Director

<p class="lede">Describe the visit. A local AI directs the film.</p>

<div class="walk-review">
<figure class="review-window">
<img src="brief-review.jpg" alt="The review window paused at Abuela’s Empanadas with a note pinned to the walk">
<div class="timeline" role="img" aria-label="Timeline detail. The camera stops at the cart and the note is pinned at 0:54."></div>
</figure>
<figure><img src="brief-1.jpg" alt="A sticker-covered no-turn sign under the elevated train"><figcaption><b>0:04</b> Opens on the sign</figcaption></figure>
<figure><img src="brief-3.jpg" alt="Abuela's Empanadas cart, close up"><figcaption><b>0:55</b> Ends on the cart</figcaption></figure>
<div class="review-note">
<p><b>0:54 · Frame 1620</b> <i>“Hold on the cart for one more second”</i></p>
Pin a note in the review window and ask Perplexity to read it. On 22 Dec, PPLX 27B extended the pause at the cart from 4 to 5 seconds, passed the route checks and replied in the app <b>22 seconds</b> after reading the note.
</div>
</div>

<p class="result"><b>One paragraph of direction → a 57-second 1080p film</b> from a 10.9-million-splat scan of Queensboro Plaza, New York.<br><b>37 tool calls, 12.8 minutes, 0 credits</b> for the 16 Dec run before review.</p>

## What the demo is and what it does

Splat Walkthrough is an open-source AI video director for Gaussian splat scans of real places: you say what the film should show, and the AI directs the camera, the effects and the sound. Walk Director is the camera. Tell it who the film is for and what they should see, and PPLX 27B plans a walk through the scan: where it starts, where it stops, what it looks at and for how long. It checks the plan, fixes what fails and delivers a 1080p master and a share copy.

## The problem it solves and who it is for

A splat scan lets a camera go anywhere, which is why most flythroughs feel aimless: they pass through walls, drift past the thing that matters and linger on nothing. A good one means keyframing a camera by hand in 3D software. Walk Director is for capture artists, venue and real-estate teams, museums and filmmakers who want a scan shown the way a visitor would see it, directed in plain words.

## Technical overview

Perplexity Portable Computer is the harness, in Local mode with PPLX 27B. The model works through a local MCP tool server. The server surveys the scan, fits the floor and renders numbered views. The model looks at those images, names the subjects and plans the route. The server measures the route for wall clearance, eye height, turn speed and where each look settles, and the model fixes what fails. Radix, a WebGPU splat renderer, draws the frames in a local browser and FFmpeg encodes them. No step runs off-device. Setup downloads the tools and sample scans once.

| Queensboro walk before review | Tool calls | Start to summary | Credits |
| --- | --- | --- | --- |
| 13 Dec, pass 1 | 45 | 14.9 min | None (Local mode) |
| 16 Dec, from the downloaded samples | 37 | 12.8 min | None (Local mode) |
| 22 Dec, from the downloaded samples | 44 | 12.5 min | None (Local mode) |

## The Dell system it runs on

Built and tested on a Dell Pro Max Tower T2 with an NVIDIA RTX PRO 6000 Blackwell (96 GB). It does not need 96 GB: PPLX 27B’s files are about 18 GB, and the renderer peaked at about 4.5 GB of GPU memory in our heaviest 1080p render (two scans, 19.5 million splats). The Dell Pro Max 16 and 18 Plus laptops (RTX PRO 5000, 24 GB) use the same Windows app and setup. Dell Pro Precision with GB10 runs Linux on Arm; the Linux version of setup is next.
