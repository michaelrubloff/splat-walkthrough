# Morph Lab field parity

## Results and tolerance

Both backends built all 136 mode IDs. On WebGL2, 135 matched the original within 0.001 on every channel.
Pattern `lyapunovGarden` reached a maximum color difference of 0.004 at isolated samples (mean 0.000003).
On WebGPU, 13 masks had float-precision differences up to 0.0026. The chaotic iterated map in mask
`lyapunovGarden` produced larger edge differences at about 0.03% of samples, with a maximum of 0.91.
That mask matched exactly on WebGL2. These differences were accepted as float precision in the reference run.
The harness retains its 0.001 threshold so future runs still report these cases.

## Running the comparison

Run from the repository root with Node 22.18+ and the review package's dependencies installed. The runner finds HyperFrames' cached headless Chrome, starts a temporary loopback server, and selects hardware ANGLE for the host OS. Use `--browser <executable>` or `HYPERFRAMES_BROWSER_PATH` to override discovery.

```powershell
$clone = 'C:/path/to/3DGS_Morphlab'   # a checkout of github.com/VibrantNebula/3DGS_Morphlab at bed7393
node core/tools/morphlab-parity/run.mjs --morphlab "$clone" --check
node core/tools/morphlab-parity/run.mjs --self-test --backend webgpu --out out/parity/self-webgpu
node core/tools/morphlab-parity/run.mjs --self-test --backend webgl2 --out out/parity/self-webgl2
node core/tools/morphlab-parity/run.mjs --morphlab "$clone" --backend webgpu --out out/parity/webgpu
node core/tools/morphlab-parity/run.mjs --morphlab "$clone" --backend webgl2 --out out/parity/webgl2
```

Use the read-only Morph Lab checkout at bed7393. At startup the runner extracts the dyno input declarations, GLSL helpers and statements from both original modifiers. The reference runs those statements in raw WebGL2. For the volumetric kaleidoscope it also loads the original layout function, uses it to position three instances, and supplies their world matrices to the reference shader. The screen kaleidoscope and off share the upstream passthrough field. The WebGL2 port run forces Radix's `webgpu-gl` backend. Both backends use a floating-point render target and bypass the phone camera and display transforms.

Each mode evaluates 64 × 64 × 8 positions at three progress values and two times, or 196,608 samples. The sample ID in each readback aligns rows across GPU conventions. The reference and port use the same nonzero pivot, animated displacement and nonzero color intensity. Debug, audio, and webcam inputs are off. Pattern channels are XYZ, RGB and opacity. Mask channels are target visibility and edge weight.

Each output directory receives its own `parity.json`. Inspect `gpu`, `referenceGpu`, `allModesBuild`, and `modes.pattern` / `modes.mask`. The build check draws a shader containing both complete registries and checks the readback on each branch. Each mode then runs with its own specialized shader, even if the combined build failed. Each channel reports its maximum and mean absolute difference. A failed build, invalid readback, or channel maximum over 0.001 produces a nonzero exit code. The self-test renders the twist port twice and requires exactly zero difference. `--check` extracts the original shaders and runs the combined WGSL and GLSL source builders on the CPU. It can run without Chrome or a GPU.
