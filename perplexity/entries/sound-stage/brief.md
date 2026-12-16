# Sound Stage

<p class="lede">Footsteps, the street, and a narrator who knows where you are.</p>

<div class="strip">
<figure><img src="brief-1.jpg" alt="The opening view of the sticker-covered sign, with a caption"><figcaption><b>0:01</b> “You start at a sticker-covered sign.”</figcaption></figure>
<figure><img src="brief-2.jpg" alt="The street with turn arrows, with a caption"><figcaption><b>0:48</b> “A food cart comes into view.”</figcaption></figure>
<figure><img src="brief-3.jpg" alt="Arriving beside the food cart, with a caption"><figcaption><b>0:58</b> “You finish at the food cart.”</figcaption></figure>
</div>

<p class="result"><b>A silent 66-second walk → footsteps, street ambience, seven narrated lines and a captioned copy.</b> Frames from the 16 Dec run in the app: 17 tool calls, 2.8 minutes, 0 credits.</p>

## What the demo is and what it does

Sound Stage is the sound department of Splat Walkthrough, an open-source AI video director for Gaussian splat scans of real places. Hand it a finished walk and it adds footsteps that land on the walker’s steps and change with the floor, a room tone or street bed, and optional narration with captions. PPLX 27B writes each line for what is on screen at that moment; a local voice speaks it and local speech recognition checks the words before the captions are made.

## The problem it solves and who it is for

Splat flythroughs are almost always silent, and silent footage reads as a render rather than a place. Adding sound means an editor syncing footsteps to a virtual camera by hand and rewriting narration until each line lands on the right shot. Sound Stage is for creators, tour makers and editors who want a walk that sounds like being there, with every cue anchored to the picture.

## Technical overview

Perplexity Portable Computer runs PPLX 27B in Local mode. The model reads the walk’s timeline from a local MCP tool server (stops, looks, turns and the floor under each step), writes the script against it and confirms materials and proper names with the user. Kokoro speaks the approved lines and Whisper checks the words. The server places footfalls on the camera’s own steps, adds room tone, mixes, burns captions into a separate copy and measures picture length and audio. All of it runs on the workstation. The only off-device option is a voice the editor asks for by name: ElevenLabs.

| Run on the Queensboro sample | Tool calls | Start to summary | Credits |
| --- | --- | --- | --- |
| 13 Dec, pass 1 | 15 | 2.6 min | None (Local mode) |
| 13 Dec, pass 2 | 19 | 2.7 min | None (Local mode) |
| 16 Dec, from the downloaded samples | 17 | 2.8 min | None (Local mode) |

## The Dell system it runs on

Built and tested on a Dell Pro Max Tower T2 with an NVIDIA RTX PRO 6000 Blackwell (96 GB). It does not need 96 GB: PPLX 27B’s files are about 18 GB, and the renderer peaked at about 4.5 GB of GPU memory in our heaviest 1080p render (two scans, 19.5 million splats). The Dell Pro Max 16 and 18 Plus laptops (RTX PRO 5000, 24 GB) use the same Windows app and setup. Dell Pro Precision with GB10 runs Linux on Arm; the Linux version of setup is next.
