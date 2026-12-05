# Sample scans and finished project

The two scans and the finished walkthrough for the `samples-v1` release are pending selection. Setup reports this and continues. You can supply a local Gaussian PLY or SPZ to Walk Director. Sound Stage and Place Shifter can open a project that has already completed its Walk Director master render.

When assets are published, setup reads the filename and SHA-256 table in `fetch.py`, downloads each asset into `~/splat-projects/samples/`, and verifies its bytes before publishing it there. A finished project zip should contain the project files at its root, including its scan, generated route, timeline, state and master. Its archive stem is its project name. Prepare it with portable project-relative assets and a lockfile. Setup installs the engine packages after extraction.

For a controlled Splat Doctor example, run `make_faulty.py` with the tools Python, a source Gaussian PLY and a **new** output path. Pick a visible position in capture coordinates on the camera side of a coloured wall. For example:

```text
<tools-python> -I perplexity/sample/make_faulty.py room.ply faulty.ply --center 2 1.65 0 --radius 0.075
```

The example coordinates depend on the scan. The script adds a small disk of bright foreground splats to the new copy. Render a view of that disk to produce the master and frame used for diagnosis.
