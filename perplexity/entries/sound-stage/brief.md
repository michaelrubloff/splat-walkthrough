# Sound Stage

## What the demo is and what it does

Give a finished walkthrough footsteps, room tone and optional narration. The sound follows the walker’s stops and changes underfoot as the floor changes.

## The problem it solves and who it is for

In a silent walkthrough, a viewer cannot hear when the walker stops or moves from wood onto tile. Editors need those cues anchored to the picture, with enough time for each sentence to land.

## Technical overview

Perplexity Portable Computer runs PPLX 27B in Local mode. PPLX 27B reads the local timeline and asks the editor to confirm materials and facts. Kokoro speaks the approved lines and Whisper checks the words. The server synthesizes footfalls and room tone, burns captions into a separate copy, and measures the picture length and audio. A bed-only request skips speech entirely. The demo processes scans and renders on the workstation. Setup downloads dependencies and model weights. An editor can separately request ElevenLabs by name for off-device speech synthesis.

| Tool calls made by the model | Run time, start to summary | Credits used |
| --- | --- | --- |
| 15 | 2.6 min | None (Local mode) |
| 19 | 2.7 min | None (Local mode) |

## The Dell system it runs on

Dell Pro Max Tower T2 with an NVIDIA RTX PRO 6000 Blackwell GPU and 96 GB of GPU memory.
