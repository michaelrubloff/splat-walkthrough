# Splat Doctor

<p class="lede">Something looks wrong in the film. The local AI measures it before anyone touches the scan.</p>

<div class="strip">
<figure><img src="brief-1.jpg" alt="The sticker-covered sign, sharp in the centre of the frame"><figcaption><b>0:07</b> Reported soft. Measured: sharp, 0.0 px of blur</figcaption></figure>
<figure><img src="brief-2.jpg" alt="The same sign off-centre while the camera turns"><figcaption><b>0:11</b> The real soft moment: 10.8 px, mid-turn</figcaption></figure>
<figure><div class="card"><b>SCAN REPORT CARD</b>10.9 million splats<br>76 × 54 × 15 m, as captured<br>12 candidate views measured<br>View most likely to smear: c10<br>Keep the camera 25 m from it</div><figcaption>Written by the same run</figcaption></figure>
</div>

<p class="result"><b>A hunch (“it looked soft at about 7 seconds”) → a measured answer and a report card for the scan.</b> From the 16 Dec run in the app: 21 tool calls, 1.5 minutes, 0 credits.</p>

## What the demo is and what it does

Splat Doctor is the diagnostics desk of Splat Walkthrough, an open-source AI video director for Gaussian splat scans of real places. Point it at a scan, or at a film and the moment that looked wrong, and PPLX 27B investigates: it measures the scan and which views will smear up close, measures the video at the time you named, looks at that frame and its neighbours, and answers with numbers. For confirmed bright floaters it recolours the splats responsible in a separate repair copy and leaves the original untouched.

## The problem it solves and who it is for

When a splat film looks wrong, the cause could be the capture, a floater in front of the camera, the camera path or the export, and people usually guess, then re-render or rescan. Capture technicians and editors need evidence tied to the exact file and frame first. In the sample run the hunch was wrong: the frame at 7 seconds was sharp, and the softest moment came four seconds later, while the camera turned.

## Technical overview

Perplexity Portable Computer runs PPLX 27B in Local mode. The model turns a viewer’s description into a timestamp and calls measurement tools on a local MCP server: scan statistics and a report card, a video probe and a blur measurement across the film. It then looks at the measured frames itself. For a floater, the server projects the splats into that view and compares their depth with the surface behind; a confirmed repair writes a separate PLY with the same splat count. Everything runs on the workstation; no step runs off-device.

| Run on the Queensboro sample | Tool calls | Start to summary | Credits |
| --- | --- | --- | --- |
| 13 Dec, pass 1 | 17 | 1.1 min | None (Local mode) |
| 13 Dec, pass 2 | 18 | 1.1 min | None (Local mode) |
| 16 Dec, from the downloaded samples | 21 | 1.5 min | None (Local mode) |

## The Dell system it runs on

Built and tested on a Dell Pro Max Tower T2 with an NVIDIA RTX PRO 6000 Blackwell (96 GB). It does not need 96 GB: PPLX 27B’s files are about 18 GB, and the renderer peaked at about 4.5 GB of GPU memory in our heaviest 1080p render (two scans, 19.5 million splats). The Dell Pro Max 16 and 18 Plus laptops (RTX PRO 5000, 24 GB) use the same Windows app and setup. Dell Pro Precision with GB10 runs Linux on Arm; the Linux version of setup is next.
