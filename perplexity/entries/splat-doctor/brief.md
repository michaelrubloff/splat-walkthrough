# Splat Doctor

## What the demo is and what it does

Trace a distracting patch, soft frame or bad export back to a measurement. For confirmed bright floaters, it can recolour the contributing splats in a separate repair copy.

## The problem it solves and who it is for

A white patch may come from the photographed surface, a foreground floater or the video export. Capture technicians need evidence tied to the file and frame a viewer actually saw before changing a scan.

## Technical overview

Perplexity Portable Computer runs PPLX 27B in Local mode. PPLX 27B turns a viewer’s description into a timestamp and frame selection. Local tools probe the video and project the splats into that view to compare their depths with the surrounding surface. A confirmed repair writes a separate PLY, preserves the vertex count and supports comparison of a fresh render against the original. The demo processes scans and renders on the workstation. Setup downloads dependencies and model weights.

| Tool calls made by the model | Run time, start to summary | Credits used |
| --- | --- | --- |
| 17 | 1.1 min | None (Local mode) |
| 18 | 1.1 min | None (Local mode) |

## The Dell system it runs on

Dell Pro Max Tower T2 with an NVIDIA RTX PRO 6000 Blackwell GPU and 96 GB of GPU memory.
