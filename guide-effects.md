# Effects: a place turned into something else

Part of the splat-walkthrough process. `SKILL.md` has the stages, "Working habits" and the rules this file
refers to; read this file only when the film needs it.

For part of a walk a captured place can dissolve to dust, show itself as bare points, fall to night, take snow,
build itself ahead of the walker, or move like water. Read `story.md` 11-13 first. A film with no effects needs
none of this and renders exactly as it always did.

| Kind | What it does | It needs |
|---|---|---|
| `dissolve` | from a point a front runs out; what it passes becomes motes that drift off; it can re-form | a point, a speed, a reach; `above` to spare the floor |
| `scan` | a wall of light sweeps along a direction; behind it the capture shows as bare colored points | a point, a direction, a speed, a depth |
| `night` | day falls to night; what is picked by color lights up and throws its light; stars; a sky backdrop | how long the fall takes; optional `pick`, `stars`, `sky` |
| `snow` | flakes fall round the lens and snow settles on what faces up, with a cold haze | how long it takes to settle |
| `unroll` | beyond a front that runs away along an axis, the place is wrung round it and thinned to nothing | a point on the axis, a direction, a speed |
| `ripple` | rings of waves run out across the floor; floor, walls and ceiling rise and fall, then settle | a point on the floor, a speed, a height, a wavelength, a life |

- **Write them** in `src/blocking.ts` `EFFECTS`, once the walk is blocked (Stage 2). Each has a `kind`, when it
  starts (`at`: seconds, or keyed to the walk like a gaze key), points as `[u, v, y]` in a place's room frame (y
  above that place's floor) and a few numbers in meters and meters per second. `src/room.ts` `FxCue` says what
  every number is, and the starter's `blocking.ts` has one example line per kind. Several can run at once; in a
  film of several places each names its `place`. Moments that undo an effect (`back`, `dawn`, `melt`) are optional.
- **Check them:** `node scripts/fxcheck.mts` (preflight runs it): each starts inside the film, the stars are inside
  the far plane and nearer than a sky file's dome, a night has a sky to darken (`[fx-far-field]`), and splat
  positions are not too coarse for what moves (`[fx-precision]`).
- **Look before rendering:** stills of each effect at three or four moments (`debug.shots`), at 1080p final. Tune
  on stills. A full render comes last, after the two-still test (Working habits).
- **Glow.** Some effects light things: a dissolve's edge, a scan's wall, what a night picks, the brightest stars.
  Only values above the glow's key bloom, and the key must clear the capture's own whites, or its sky and windows
  glow too. With every effect idle, a still must render the same with `debug.noGlow`: raise `FX_LOOK.glowKey` until
  it does (`[glow-key]`; `tools/plystats.py` prints how far a capture's colors go over white). The effects write
  their light as a multiple of the key, so raising it keeps them lit and in their own color (`[fx-light]`). In a
  film with portals the rings' look sets the glow.
- **Metering** (auto-exposure and white balance) runs without the effects, or the phone lifts a night back up and
  takes the blue out of snow (`[fx-meter]`). Remotion's `Meter` composition does this by itself; in HyperFrames and
  PlayCanvas add `--debug-opts noFx=true` to the metering render.
- **Every render:** the pop check (`tools/shotqa.py` runs it), and one frame rendered alone must be the frame of
  the full run (`[pure-time]`).
  A splat sort that does not settle stops the render: use fewer tabs.
- **What effects do not change:** autofocus, the clearance check and the near-limit check read the capture as it
  is, so focus stays on a wall that has dissolved. No sound is made for them yet.
- **People.** An effect that thins or moves what stands in front (dissolve, scan, unroll) shows what was hidden
  behind it. People frozen in a capture are checked by projection into every frame, never by "hidden behind a
  column" (`[frozen-people]`).
- **PlayCanvas** draws all six effect kinds in a one-place film (with or without a sky file) using `--dof splat` or
  `--dof off`, with `tools/pc_render.py --mode meter --res meter --debug-opts noFx=true` for metering (`[pc-fx]`).
  Proved on one street scan at 1080p and 4K (6K/8K effects and whole-walk effects renders are untested). Preflight and
  the page refuse effects in a multi-place or portal film, effects combined with graphics inside the scan, `--dof post`,
  and sizes above 7680x4320: use `remotion` or `hyperframes` for those.
