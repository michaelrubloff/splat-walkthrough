# Place Shifter

<p class="lede">Snow on cue, then a doorway from a Queens street into a Manhattan subway.</p>

<div class="strip">
<figure><img src="brief-1.jpg" alt="The street and the food cart under falling snow"><figcaption><b>0:31</b> Snow, asked to start at 0:05</figcaption></figure>
<figure><img src="brief-2.jpg" alt="The food cart dissolving as subway stairs show through it"><figcaption><b>1:06</b> A doorway opens through the food cart</figcaption></figure>
<figure><img src="brief-3.jpg" alt="Stairs and railings in the Chambers Street subway station"><figcaption><b>1:16</b> The walker lands at the Chambers Street stairs</figcaption></figure>
</div>

<p class="result"><b>A finished walk plus two requests in plain words → snow, a fire-edged doorway into a second scan and an 81-second 1080p film.</b> Frames from the 16 Dec run in the app: 34 tool calls, 12.5 minutes, 0 credits.</p>

## What the demo is and what it does

Place Shifter is the effects department of Splat Walkthrough, an open-source AI video director for Gaussian splat scans of real places. Tell it what should happen and where: snow that starts five seconds in, nightfall at a stop, a room that twists around a sculpture, or a doorway at the food cart into a different scan. PPLX 27B finds the moment in the walk, places the effect, checks it and renders the film. Eight patterns and eight doorway masks with clean, fire or plasma edges come from Morph Lab by VibrantNebula (MIT).

## The problem it solves and who it is for

An effect inside a 3D scan usually means a VFX artist timing shaders to a camera path by hand and re-rendering until nothing pops, and a doorway into another place means lining up two scans by hand. Place Shifter is for creators, exhibit designers and brand teams who want to direct a transformation in words and get it timed to the walk: it starts on the subject, keeps the subject visible and lands the walker on real floor in the second place.

## Technical overview

Perplexity Portable Computer runs PPLX 27B in Local mode against a local MCP tool server. The model reads the walk’s moments (stops, looks, turns) and picks the cue. The server fits it to the walk and renders stills with the effect on and off, so the model can see what changed. For a doorway, the server sizes the second scan, checks for floor under the landing and the path beyond, and lengthens the film when the doorway needs time (65 to 80 seconds in the run above). The master gets a frame-to-frame pop check. Rendering (Radix, WebGPU) and encoding run on the workstation; no step runs off-device.

| Run on the Queensboro sample | Tool calls | Start to summary | Credits |
| --- | --- | --- | --- |
| 13 Dec, pass 1 | 32 | 8.5 min | None (Local mode) |
| 13 Dec, pass 2 | 26 | 8.9 min | None (Local mode) |
| 16 Dec, from the downloaded samples | 34 | 12.5 min | None (Local mode) |

## The Dell system it runs on

Built and tested on a Dell Pro Max Tower T2 with an NVIDIA RTX PRO 6000 Blackwell (96 GB). It does not need 96 GB: PPLX 27B’s files are about 18 GB, and the renderer peaked at about 4.5 GB of GPU memory in our heaviest 1080p render, this doorway (two scans, 19.5 million splats). The Dell Pro Max 16 and 18 Plus laptops (RTX PRO 5000, 24 GB) use the same Windows app and setup. Dell Pro Precision with GB10 runs Linux on Arm; the Linux version of setup is next.
