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
| `night` | day falls to night; what is picked by color lights up and throws its light; stars; a sky backdrop | how long the fall takes; optional `pick` or `picks`, `stars`, `sky` |
| `snow` | flakes fall round the lens and snow settles on what faces up, with a cold haze | how long it takes to settle |
| `fog` | distant things fade into the air, and low mist lies on the ground and drifts | `reach`, the meters at which about a third of the view is left; `amount: 0` for mist alone, `low: 0` for fog alone |
| `grade` | moves the scan's colors toward a chosen light: a tone curve, color strength and a tint per tone range | nothing; it can be fitted to a reference picture (below) |
| `unroll` | beyond a front that runs away along an axis, the place is wrung round it and thinned to nothing | a point on the axis, a direction, a speed |
| `ripple` | rings of waves run out across the floor; floor, walls and ceiling rise and fall, then settle | a point on the floor, a speed, a height, a wavelength, a life |
| `builtSnow` | snow rises around prints and tracks, then melts if asked | installed `snow.ply`, `at` and `grow` |
| `pattern` | bends, folds or recolors one scan around a point | a displacement `mode`, `at` and `from` |
| `morph` | reveals a second place through a moving mask and continues the walk there | a `mask`, `at`, `dur`, `from`, destination `to` and connecting portal `via` |

- **Write them** in `src/blocking.ts` `EFFECTS`, once the walk is blocked (Stage 2). Each has a `kind`, when it
  starts (`at`: seconds, or keyed to the walk like a gaze key), points as `[u, v, y]` in a place's room frame (y
  above that place's floor) and a few numbers in meters and meters per second. `src/room.ts` `FxCue` says what
  every number is, and the starter's `blocking.ts` has one example line per kind. Several can run at once; in a
  film of several places each names its `place`. Moments that undo an effect (`back`, `dawn`, `melt`) are optional.
- **Check them:** `node scripts/fxcheck.mts` (preflight runs it): each starts inside the film, the stars are inside
  the far plane and nearer than a sky file's dome, and a night has a sky to darken (`[fx-far-field]`).
  It no longer warns about distance from the origin (`[fx-precision]`): that came from Spark's packed positions. On
  Radix, `extSplats` controls only the final color and opacity clamp.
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
- **Picking one lamp at night.** If a second lamp or a stripe of wall also glows, add `radius` to the
  night cue’s `pick`. For example, `radius: 0.35` restricts emission to matching splat centers within
  35 cm of `pick.at`. The height and plane checks still apply. Use `pick.reach` separately for the light
  falling on nearby surfaces. Omit `radius` to keep the original selection.
  For a shared look, set `"effects.0.pick.radius": 0.35` beside `effects.0.pick.at` and `effects.0.pick.rgb`
  in the project's `src/looks/looks.json` fit. Replace 0 with the night effect's index. The radius is a
  physical measurement, so fitting a different view leaves it unchanged. Use at least 0.01 m.
- **Several lights at night.** Use one night cue with `picks: [lampA, lampB]` in place of `pick`.
  Each of the 1 to 8 entries needs its own `at` and `rgb`. All other pick settings work per lamp.
  A single fade darkens the place once. The strongest selection weight wins where lamps overlap. Ties favor
  higher gain and then the earlier entry. The strongest spill in each color channel lights the surroundings.
  For a shared look, keep the common style in its portable `pick` and put the list in the local fit's
  `set`. Omit any other `effects.0.pick` overrides. For example, with the night cue first, replace
  the sample positions and colors with measurements from your place.

  ```json
  {
    "effects.0.picks": [
      { "at": [1, 2, 4], "rgb": [1, 1, 1], "radius": 0.25 },
      { "at": [1, 7, 4], "rgb": [1, 0.9, 0.7], "radius": 0.2, "gain": 1.5 }
    ]
  }
  ```

  Each entry inherits the look's tolerance, tint, gain and scaled reach unless overridden.
  Distances in the list are meters. Omit the list and the single pick to leave both lights off.
- **Metering** (auto-exposure and white balance) runs without the effects, or the phone lifts a night back up and
  takes the blue out of snow (`[fx-meter]`). Remotion's `Meter` composition does this by itself; in HyperFrames and
  PlayCanvas add `--debug-opts noFx=true` to the metering render.
- **Every render:** the pop check (`tools/shotqa.py` runs it), and one frame rendered alone must be the frame of
  the full run (`[pure-time]`).
  On Radix a frame with snow, a scan effect and graphics was byte for byte identical across separate runs,
  and when rendered alone or as the last frame of a range.
- **What effects do not change:** autofocus, the clearance check and the near-limit check read the capture as it
  is, so focus stays on a wall that has dissolved.
- **Sound.** An effect is silent until `SOUNDS` in `src/blocking.ts` says it is heard (see "Sound" below).
- **People.** An effect that thins or moves what stands in front (dissolve, scan, unroll) shows what was hidden
  behind it. People frozen in a capture are checked by projection into every frame, never by "hidden behind a
  column" (`[frozen-people]`).
- **Fog and mist** (`fog`) need Radix on WebGPU, one place, and no graphics in the film; `fxcheck` and the review
  window name what stands in the way. Export the track, then run `tools/airmap.py`: it maps the ground, the roofs and
  the color of the air into `public/air.json`. Without the map the ground is flat and nothing counts as covered.
  Under a roof the distance fog is 60 % thinner, so an indoor place with open entries keeps some of it. Low mist is
  the same indoors and out. In the review window, select the block to set its numbers; the picture follows as you
  change them.
- **PlayCanvas** draws `dissolve`, `scan`, `night`, `snow`, `unroll` and `ripple` in a one-place film (with or without a sky file) using `--dof splat` or
  `--dof off`, with `tools/pc_render.py --mode meter --res meter --debug-opts noFx=true` for metering (`[pc-fx]`).
  Proved on one street scan at 1080p and 4K (6K/8K effects and whole-walk effects renders are untested). Preflight and
  the page refuse effects in a multi-place or portal film, effects combined with graphics inside the scan, `--dof post`,
  and sizes above 7680x4320: use `remotion` or `hyperframes` for those.

## Sound

`SOUNDS` in `src/blocking.ts` says which effects are heard. Empty, or no such line, means none, and the film's sound
is then exactly what it was. One entry turns everything on:

```ts
export const SOUNDS: SoundCue[] = [
  { on: "effects" },                                         // every effect, each with its kind's own sound
  { on: "snow", gain: -3 },                                  // one kind, 3 dB quieter
  { on: "ripple", nth: 1, sound: "none" },                   // the second ripple stays silent
  { at: { a: ["arr", 1], o: 0.5 }, sound: "wind", lasts: 6 }, // a sound with no effect
];
```

- **What each kind makes:** `dissolve`, `scan` and `unroll` a `sweep`; `ripple` a `wave`; `night` a `fall`; `pattern` and
  `morph` an `arrive`; `snow` a steady `hush` while it lies. An effect that is undone is heard again as it goes. `wind` is
  the other steady sound. All are made from filtered noise, with no pitch (`[steps-pitchless]`). `src/sound.ts` lists every setting.
- **When:** on the effect's own clock, so a sound moves with the walk. An effect already on at the first frame does not
  arrive, so only its steady sound is heard. A steady sound lasts as long as the effect; one that passes is kept to a few seconds. In a film of several places a sound stays in its place.
- **Hear it** before there is a master: `node scripts/export-timeline.mts`, `python -I tools/audio.py`, then
  `python -I tools/mixbed.py --sound-only` (with a voice: `tools/mixvo.py --sound-only`). It writes `public/mix.wav`, which
  the review window plays. A film with loud steps can miss the loudness mark: `mixbed.py` then prints a WARNING here, and
  FAIL for a delivery. `python -I tools/effectsound.py --stems` writes each sound alone.
- **Levels** follow the loudness of the film's bed. With a voice, the sounds duck under it with the bed. Without one, the
  mix aims at one loudness for the whole film, so a loud sound turns the steps and the room down: the tool prints by how much.
- **Not scored here:** a portal's ring has its sound in the bed already (`tools/audio_places.py`), and an effect that comes with a
  graphic makes none. A look is heard once it is applied to the film, not in a render made with `--look`. Export again after changing the walk, the effects or `SOUNDS`; the mix stops if the walk's length differs.
## Saving a look as a splat

`python -I tools/save_splat.py --time <film seconds> [--look <id|file>]` writes the effects at one moment into a new
PLY, or an SPZ with `--format spz` (TOOLS.md, "Save a look as a splat"). Run it with `--dry-run` first and tell the user
what it lists under "Left out". In a film made from the saved scan (`new_scan.py --from`), remove the effects that are
already in it from `EFFECTS`: both commands name them, and any that stay are applied twice. Four costs to name before a client gets the file:

- **Detail is lost at each save.** A frozen effect cannot be undone, so always start from the original scan.
- **The file is large:** as big as the scan, or smaller where an effect hides splats. Copies of the scan
  (`volumetricKaleidoscope`) would multiply it and are not supported yet.
- **Reflections cannot be invented.** The scan holds only the shine it was captured with. It can be dimmed or tinted.
- **Moved splats look slightly different** from the live effect: their shine is seen from where they are now.

## Built snow

For a one-place Radix walk, run `node scripts/export-timeline.mts` then `python -I tools/snowbuild.py`.
**Open `tools/out/snow/map.png` and confirm or override every roof and enclosed opening before installing.**
Match the IDs to the printed decisions. Outdoor decks and open ground connected to the range edge
or the largest outdoor area get snow. Indoor and unsure regions stay dry. Enclosed openings are unsure.
Use `--full` for a courtyard. Leave a gap in the scanned ceiling bare.
Read U,V in meters from the map, a pin or `pick.py`. Check each box for other ground.
Rebuild with `--dry=-5,0:2,6` or `--full=2,0:7,6` (opposite corners, dry wins). Check again, then repeat
the approved command with `--install`. Use `--under 0` for dry shelter or `--under 1` for full depth.
See `TOOLS.md` for tracks. Rebuild on route changes. Meter the film again after installing snow.

With no cue the snow stays up. In `EFFECTS`, `{ kind: "builtSnow", at: 1, grow: 3, melt: 8 }` raises it over three
seconds and melts it from second eight. Add `snow` for flakes and haze. PlayCanvas cannot draw added files.

## Matching a reference picture

For a color match, choose two or three views and render PNGs. For night, first place lamps in the scene
and render a night look with `--held`. For snow, use the installed, freshly metered snow layer or a held
snow look. Use the same camera positions and exposure settings throughout.

1. Run `python -I tools/reflook.py <picture> --still a.png --still b.png --id match`. If the inputs use
   a held look, add `--base <id>` to keep that look's effects before the new grade. The base stays intact.
2. Inspect `tools/out/reference/match/sheet.jpg`. Judge shadows, surface colors and highlights. Bright lamps
   and lit windows can bias the fit, so the tool leaves them out of dark references and night samples.
3. Render `match` with `--held`. Compare the renders with the reference. To compensate for differences between
   the prediction and the actual render, run
   `python -I tools/reflook.py <picture> --still a.png --still b.png --refine match --render a1.png --render b1.png`.
   Keep the same order. Render again to check the correction. Stop after at most two corrections.
4. Show the actual renders beside the reference for approval. Keep a separate comparison without the grade.
   A smaller distance can still mean flat shadows or lost highlights `[ref-look]`.

The grade reaches the scan, any sky file and the surfaces of fitted graphics. Paint, metal and reflections
follow the same color adjustment as the scan. Lamps and screens keep their own emitted light. The grade
cannot place a lamp, build snow, add mist or replace the sky. Effects apply in list order, so a grade
after `dissolve`, `scan` or `unroll` can darken their glow.

**Checking haze at night.** The reference tool flags possible haze only when every reading is confident
and the reference exceeds the stills' mean by more than 0.10. It leaves fog settings alone. To compare
distance fog, use a separate single-place Radix project without graphics on WebGPU. Keep the camera,
exposure and grade fixed. Build the air map as described above and set `low` and `halo` to zero for the trial.
The map takes its colors from the capture. A daytime capture can make the distance glow at night.
Try the reference photo's average color as an alternative. Convert the report's sRGB `reference.average`
to linear RGB before setting `fog.color`.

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
