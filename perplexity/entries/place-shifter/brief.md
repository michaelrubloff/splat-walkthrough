# Place Shifter

## What the demo is and what it does

Time snow, nightfall or one of eight patterns to a subject stop. Twist the room around a sculpture or cover its surfaces in ornamental tiles. Walk through a ring into a second scan, or reveal it through one of eight masks with a clean, fire or plasma edge. Morph Lab by VibrantNebula (MIT).

## The problem it solves and who it is for

A timed overlay can start in the wrong room, hide a subject or flicker on a frame that should be quiet. Exhibit designers need to see where a transformation begins, how visible it is and whether a visitor can walk through it.

## Technical overview

Perplexity Portable Computer runs PPLX 27B in Local mode. The model chooses a stop, subject and named look. The MCP server fits the cue to the walk and compares stills with effects on and off. For a doorway it sizes the second place from the user's measurement, the capture's own units or a ceiling height the user agrees to assume. It checks for floor under the landing and the path ahead. A morph reveals the new room during the pause, then the walker continues there. The master receives a frame-to-frame pop check. Scan processing and rendering run on the workstation. Setup downloads dependencies and model weights.

| Tool calls made by the model | Run time, start to summary | Credits used |
| --- | --- | --- |
| 32 | 8.5 min | None (Local mode) |
| 26 | 8.9 min | None (Local mode) |

## The Dell system it runs on

Dell Pro Max Tower T2 with an NVIDIA RTX PRO 6000 Blackwell GPU and 96 GB of GPU memory.
