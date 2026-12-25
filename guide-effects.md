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
| `grade` | moves the scan's colors toward a chosen light: a tone curve, color strength and a tint per tone range | nothing; it can be fitted to a reference picture (below) |
| `unroll` | beyond a front that runs away along an axis, the place is wrung round it and thinned to nothing | a point on the axis, a direction, a speed |
| `ripple` | rings of waves run out across the floor; floor, walls and ceiling rise and fall, then settle | a point on the floor, a speed, a height, a wavelength, a life |
| `pattern` | bends, folds or recolors one scan around a point | a displacement `mode`, `at` and `from` |
| `morph` | reveals a second place through a moving mask and continues the walk there | a `mask`, `at`, `dur`, `from`, destination `to` and connecting portal `via` |

- **Write them** in `src/blocking.ts` `EFFECTS`, once the walk is blocked (Stage 2). Each has a `kind`, when it
  starts (`at`: seconds, or keyed to the walk like a gaze key), points as `[u, v, y]` in a place's room frame (y
  above that place's floor) and a few numbers in meters and meters per second. `src/room.ts` `FxCue` says what
  every number is, and the starter's `blocking.ts` has one example line per kind. Several can run at once; in a
  film of several places each names its `place`. Moments that undo an effect (`back`, `dawn`, `melt`) are optional.
- **Check them:** `node scripts/fxcheck.mts` (preflight runs it): each starts inside the film, the stars are inside
  the far plane and nearer than a sky file's dome, and a night has a sky to darken (`[fx-far-field]`).
  The distance-from-origin warning (`[fx-precision]`) comes from Spark's packed positions. On Radix,
  `extSplats` controls the final color and opacity clamp.
- **Look before rendering:** stills of each effect at three or four moments (`debug.shots`), at 1080p final. Tune
  on stills. A full render comes last, after the two-still test (Working habits).
- **Glow.** Some effects light things: a dissolve's edge, a scan's wall, what a night picks, the brightest stars.
  Only values above the glow's key bloom, and the key must clear the capture's own whites, or its sky and windows
  glow too. With every effect idle, a still must render the same with `debug.noGlow`: raise `FX_LOOK.glowKey` until
  it does (`[glow-key]`). On Radix, each splat's final color and opacity are clamped to 0..1 and rounded to
  8 bits after effects and view-dependent color, as in Spark's packed format. Only float splats can keep a
  color above white and bloom above the usual glow key. Set `"extSplats": true` in `src/scene.json` to request
  them (`film.extSplats` in the track). Effects write their light as a multiple of the key (`[fx-light]`).
  In a film with portals the rings' look sets the glow.
- **Metering** (auto-exposure and white balance) runs without the effects, or the phone lifts a night back up and
  takes the blue out of snow (`[fx-meter]`). Remotion's `Meter` composition does this by itself; in HyperFrames and
  PlayCanvas add `--debug-opts noFx=true` to the metering render.
- **Every render:** the pop check (`tools/shotqa.py` runs it), and one frame rendered alone must be the frame of
  the full run (`[pure-time]`).
  On Radix a frame with snow, a scan effect and graphics was byte for byte identical across separate runs,
  and when rendered alone or as the last frame of a range.
- **What effects do not change:** autofocus, the clearance check and the near-limit check read the capture as it
  is, so focus stays on a wall that has dissolved. No sound is made for them yet.
- **People.** An effect that thins or moves what stands in front (dissolve, scan, unroll) shows what was hidden
  behind it. People frozen in a capture are checked by projection into every frame, never by "hidden behind a
  column" (`[frozen-people]`).
- **PlayCanvas** draws `dissolve`, `scan`, `night`, `snow`, `unroll` and `ripple` in a one-place film (with or without a sky file) using `--dof splat` or
  `--dof off`, with `tools/pc_render.py --mode meter --res meter --debug-opts noFx=true` for metering (`[pc-fx]`).
  Proved on one street scan at 1080p and 4K (6K/8K effects and whole-walk effects renders are untested). Preflight and
  the page refuse effects in a multi-place or portal film, effects combined with graphics inside the scan, `--dof post`,
  and sizes above 7680x4320: use `remotion` or `hyperframes` for those.

## Matching a reference picture

When the user gives a picture ("make it look like this night"), render two or three PNG stills of the place without a
look, then run `python -I tools/reflook.py <picture> --still <png> --still <png> --id <id>` in the project
(`TOOLS.md`, "Fit a look to a reference picture"). It writes a look that holds one `grade`.
1. Open `tools/out/reference/<id>/sheet.jpg`. Name three differences you see between the reference and the
   prediction. The printed distance is not a score: a perfect match loses the place's own light `[ref-look]`.
2. Change `amount` or one tone range in the look file, or run again with another `--amount` and `--replace`.
3. Render stills of the look and show them to the user beside the reference. Never show the prediction alone.

A grade changes color only. It lights no lamps, lays no snow and adds no fog, wet ground or new sky: say so with the
stills. `night` with a `pick` lights a surface, and `snow` covers the ground. Effects apply in the order of the list:
put a grade before `dissolve`, `scan` or `unroll`, or it darkens their glow too.

## Choosing a pattern or morph

In the review window, open **Library → Effects → Pattern** or **Morph**. Expand a family such as `girih` or
`domain-warp`, or search by family, display name or ID. Select a mode to copy its example into `EFFECTS`
in `src/blocking.ts`. The ID beside each name is the exact value for `mode` or `mask`.
Both kinds require a Radix project running Remotion or HyperFrames.

A pattern ramps up over `ramp` seconds (default 4). Add `back` to ramp down over the same interval.
Use `from: [u, v, y]` for its center and `settings` for overrides such as `frequency`, `displacementMeters`
and `colorIntensity`. The Library includes the upstream `off` and `screenKaleidoscope` IDs. Both leave
the splats in place. The 2D kaleidoscope would require a screen pass. `volumetricKaleidoscope` repeats the scan in 3D.

A morph starts in `place` (default 0). `via` is the zero-based index of the pair joining that place to `to`
in `src/scene.json`. The pair aligns the scans and naming it suppresses its ring throughout the film.
The mask grows from `from` over `dur` seconds. Its default radius is 1000 m and its softness is 0.5 m.
Choose `clean`, `fire` or `plasma` for the edge. The default is `clean`. At the end the walk continues in `to`.
