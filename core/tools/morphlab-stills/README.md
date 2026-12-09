# Morph Lab Library stills

Run from the repository root with the review dependencies installed and a Radix Remotion or HyperFrames project. Frame numbers start at zero. Use a frame with recognizable foreground detail. For morphs, pick a frame looking into the overlap between two aligned places.

```powershell
$project = 'C:/path/to/your-radix-project'
$out = 'review/library/thumbs/modes'
node core/tools/morphlab-stills/run.mjs --project "$project" --frame 120 --kind pattern --out "$out"
node core/tools/morphlab-stills/run.mjs --project "$project" --frame 120 --kind morph --via 0 --out "$out"
```

These commands use 640×360. To render a selection at 1080p or check the inputs without launching Chrome:

```powershell
node core/tools/morphlab-stills/run.mjs --project "$project" --frame 120 --kind pattern --modes twist,girihDecagon,volumetricKaleidoscope --size 1920x1080 --out out/stills
node core/tools/morphlab-stills/run.mjs --project "$project" --frame 120 --kind morph --via 0 --modes radial,girihTiles --size 1920x1080 --out out/stills
node core/tools/morphlab-stills/run.mjs --project "$project" --frame 120 --kind morph --via 0 --out "$out" --check
node core/tools/morphlab-stills/run.mjs --project "$project" --frame 237 --kind pattern --modes girihDecagon --set "radiusMeters=8,displacementMeters=0.9" --out out/stills
node core/tools/morphlab-stills/run.mjs --project "$project" --frame 237 --kind morph --via 0 --set "radius=12,softness=0.4" --out out/stills
```

## Station clips

Run these commands from the worktree root. They use the street-level Queensboro Plaza scan beneath the elevated line and the Chambers Street mezzanine. Frame 600 looks diagonally up the elevated line from the refuge. Frame 465 looks toward the aligned portal centers as the camera approaches the refuge.

```powershell
$project = 'C:/path/to/your-radix-project'
$out = 'review/library/thumbs/modes'
node core/tools/morphlab-stills/run.mjs --project "$project" --frame 600 --kind pattern --size 640x360 --clip 3 --fps 24 --out "$out"
node core/tools/morphlab-stills/run.mjs --project "$project" --frame 465 --kind morph --via 0 --size 640x360 --clip 3 --fps 24 --out "$out"
```

Add `--check` to validate the scans, frame, module graph and FFmpeg encoder on the CPU. Add `--modes twist,girihDecagon` to the pattern command for a shorter preview. Use a separate output directory for previews and custom settings.

`--clip` enables video. Its value is seconds, rounded to the nearest whole frame at `--fps` (default 24). The camera, exposure and focus stay fixed. Patterns ease to full strength in the first 40% and continue animating with elapsed time. Morphs hold the source for 0.3 s, use Morph Lab's eased transition, then hold the destination for 0.3 s. Each JPEG comes from the frame nearest 60% of the clip.

The browser streams RGBA frames directly to the project's FFmpeg, using the executable resolved by `ff.py`. Each finished mode adds a `clip` filename to its `index.json` row. Clips use H.264, yuv420p, CRF 26, faststart and no audio. Both dimensions must be even.

The runner reads the frame, lens, exposure, white balance and aligned scans from the project and renders them with the repository's Radix phone engine. Each invocation opens one headless Chrome and loads each place once. It uses the parity harness's hardware WebGPU flags, including `--disable-dawn-features=use_dxc`. Pass `--backend webgl2` to force the fallback, or `--browser <executable>` to select Chrome. It also honors `HYPERFRAMES_BROWSER_PATH`.

One cue replaces the film's effects for the preview. Its shader includes every mode of the chosen kind, even for a subset. Between modes the engine updates that cue's mode, layout and style uniforms. Volumetric copies share the capture's GPU data and generator.

Patterns use the review frame's camera place and keep the film's view through an open portal. The runner prints the selected place index and name, including during `--check`. Patterns center on the focus point. Still-only runs use progress 0.6. Each mode uses the same showcase settings as its copyable Library cue. Most fields use 0.6 m displacement, 0.65 color intensity and a 12 m radius. The upstream `off` and `screenKaleidoscope` displacement fields both show the original scan.

Use `--set` for comma-separated pattern controls or for morph `radius` and `softness`. Values override the preset for every selected mode in that run. Pattern controls accept the same ranges, IDs and booleans as film cues. Use a separate output directory for custom looks to keep the Library thumbnails paired with their examples.

Morphs center on the lens. At progress 0.5, used for still-only runs, the default radial edge reaches focus distance (up to the 1000 m radius limit). The source is the frame's place if it belongs to the selected pair, otherwise the pair's `from` place. Each mask gets a clean preview. The first selected mask (default `radial`) also gets fire and plasma variants.

The output directory receives quality-85 JPEGs named `pattern-<id>.jpg` or `morph-<id>.jpg`, plus `index.json` with ID, label, family and filename. Morph rows include style. Sequential runs merge the index by filename, so both kinds and subsets can share the Library thumbnail directory. Run one writer at a time per output directory. The tool only reads the input project.
