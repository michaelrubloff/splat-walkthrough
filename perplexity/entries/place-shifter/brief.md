# Place Shifter

## What the demo is and what it does

Cue snow, a light change or a spatial effect when the walker reaches a subject. A doorway can carry the same camera move into a second scan.

## The problem it solves and who it is for

A timed overlay can start in the wrong room, hide a subject or flicker on a frame that should be quiet. Exhibit designers need to see where a transformation begins, how visible it is and whether a visitor can walk through it.

## Technical overview

Perplexity Portable Computer runs PPLX 27B in Local mode. PPLX 27B maps a request to a local stop and subject. The MCP server writes a cue sheet, validates it against the actual camera route and compares rendered stills with the effects disabled. A doorway adds a second scan and checks the crossing geometry. The master receives a frame-to-frame pop check. The demo processes scans and renders on the workstation. Setup downloads dependencies and model weights.

| Tool calls made by the model | Render time | Credits used |
| --- | --- | --- |
| PENDING: Task 11 | PENDING: Task 11 | PENDING: Task 11 |

## The Dell system it runs on

Dell Pro Max Tower T2 with an NVIDIA RTX PRO 6000 Blackwell GPU and 96 GB of GPU memory.
