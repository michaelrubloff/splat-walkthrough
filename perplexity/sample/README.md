# Sample scans and finished project

Run `py -3.12 perplexity/setup.py` from the repo root with 6 GB free for samples. Setup downloads about 1 GB from [samples-v1](https://github.com/michaelrubloff/splat-walkthrough/releases/tag/samples-v1) into `~/splat-projects/samples/`. You can open `queensboro_walk` immediately in Sound Stage, Splat Doctor or Place Shifter.

| File | Contents |
| --- | --- |
| `queensboro-plaza.spz` | Street scan under the elevated train for Walk Director and Splat Doctor |
| `queensboro-plaza-sky.ply` | Sky dome for the street scan |
| `subway-concourse.spz` | Indoor scan for a second walk |
| `chambers-street.spz` | Upside-down scan for the Place Shifter doorway |
| `queensboro_walk.zip` | Finished 66-second walk from the no-turn sign to the food cart, with its timeline, master and share copy |
| [`queensboro-walk-share.mp4`](https://github.com/michaelrubloff/splat-walkthrough/releases/download/samples-v1/queensboro-walk-share.mp4) | Watch the walk separately without installing the tools |

`fetch.py` checks each download against its SHA-256. The project zip omits the 2.6 GB street scan. The pinned splat-transform converter rebuilds `queensboro_walk/public/scene.ply` and `chambers-street.ply` from their SPZ files. Fetch checks each rebuilt PLY before installing it, updates the project paths and syncs the engine files. Setup links the unpacked project to HyperFrames in `~/splat-engines` (about 300 MB per version). Running setup again reuses verified downloads, keeps your edits and refreshes the sample engine. Projects with private packages keep them.

The 6 GB check covers the samples. Allow extra space for engines, tools, voice models and renders. The Python tools share decoded scans in `~/splat-cache`. A new walk from the Queensboro SPZ also saves a separate 2.6 GB PLY in `~/splat-projects/scans`.

## A controlled Splat Doctor example

Run `make_faulty.py` with the tools Python, a source Gaussian PLY and a **new** output path. Pick a visible position in capture coordinates on the camera side of a coloured wall.

```text
<tools-python> -I perplexity/sample/make_faulty.py room.ply faulty.ply --center 2 1.65 0 --radius 0.075
```

The example coordinates depend on the scan. The script adds a small disk of bright foreground splats to the new copy. Render a view of that disk to produce the master and frame used for diagnosis.
