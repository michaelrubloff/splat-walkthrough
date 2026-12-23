# Walk Director

<p class="lede">Describe the visit. Watch the walk. Pin a change to a frame.</p>

<div class="strip">
<figure><img src="brief-1.jpg" alt="A sticker-covered no-turn sign under the elevated train"><figcaption><b>0:04</b> Opens on the sticker-covered sign</figcaption></figure>
<figure><img src="brief-3.jpg" alt="Abuela's Empanadas cart, close up"><figcaption><b>0:55</b> Ends on Abuela’s food cart</figcaption></figure>
<figure><img src="brief-review.jpg" alt="The review window with a note pinned to the walk timeline"><figcaption><b>Review</b> Pin a note at the cart</figcaption></figure>
</div>

<p class="result"><b>One paragraph of direction → a 57-second 1080p film</b> from a 10.9-million-splat scan of Queensboro Plaza, New York.<br><b>37 tool calls, 12.8 minutes, 0 credits</b> for the 16 Dec run before review.</p>

## What the demo is and what it does

Walk Director plans the camera route for Splat Walkthrough, an open-source AI video director for Gaussian splat scans of real places. Tell PPLX 27B who will watch and what they should see. It chooses stops, checks the walk and delivers a 1080p master and a share copy.

Scrub the live timeline in the review window. Pin “Hold on the cart for one more second” to a frame. Ask Perplexity to read the notes, revise the walk, check it and reply. Replay the change before rendering again.

## The problem it solves and who it is for

A camera can pass through a wall or rush past the detail a visitor came to see. Capture artists, venue teams and museums can direct a visit and point out the exact moment to change without setting camera keyframes by hand.

## Technical overview

Perplexity Portable Computer runs PPLX 27B in Local mode. An MCP server fits the floor and draws numbered views. The model names subjects and plans a route. The server checks wall clearance, eye height, turn speed and gaze. Radix renders with WebGPU. FFmpeg encodes the film. No step runs off-device. Setup downloads the tools and sample scans once.

| Queensboro walk before review | Tool calls | Start to summary | Credits |
| --- | --- | --- | --- |
| 13 Dec, pass 1 | 45 | 14.9 min | None (Local mode) |
| 13 Dec, pass 2 | 34 | 13.9 min | None (Local mode) |
| 16 Dec, from the downloaded samples | 37 | 12.8 min | None (Local mode) |

## The Dell system it runs on

Tested on a Dell Pro Max Tower T2 with an NVIDIA RTX PRO 6000 Blackwell (96 GB). PPLX 27B’s files take about 18 GB. Our heaviest 1080p render peaked at about 4.5 GB of GPU memory. The Dell Pro Max 16 and 18 Plus (RTX PRO 5000, 24 GB) use the same Windows setup. Linux on Arm for GB10 is not supported yet.
