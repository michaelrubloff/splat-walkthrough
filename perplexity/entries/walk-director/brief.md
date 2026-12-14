# Walk Director

## What the demo is and what it does

Turn a Gaussian splat of a room into a handheld walkthrough. Choose what a first-time visitor should see, then review a measured route and its rendered views.

## The problem it solves and who it is for

A free camera can cross a wall or dwell on a view that a visitor would never choose. Capture artists and space planners need a short film that makes a room legible to someone seeing it for the first time.

## Technical overview

Perplexity Portable Computer runs PPLX 27B in Local mode. PPLX 27B reads numbered candidate stills returned by a local MCP server and names the subjects. The server fits a floor, checks camera clearance, speed and gaze, and renders a preview before encoding the 1080p master and share copy. The camera follows one measured route through the scan. The demo processes scans and renders on the workstation. Setup downloads dependencies and model weights.

| Tool calls made by the model | Run time, start to summary | Credits used |
| --- | --- | --- |
| 45 | 14.9 min | None (Local mode) |
| 34 | 13.9 min | None (Local mode) |

## The Dell system it runs on

Dell Pro Max Tower T2 with an NVIDIA RTX PRO 6000 Blackwell GPU and 96 GB of GPU memory.
