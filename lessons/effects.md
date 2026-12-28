# Lessons: effects (a place turned into something else)

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

## Effects: a place turned into something else
Six effects were tried on a throwaway reel (several captures, a plain lens), all six were kept, and they were then built
into the core and proved through the phone camera. 2026-11-18.

- **[fx-built-snow] Check snow depth at the crosswalk and cover at the door.**
  - At Queensboro Plaza the elevated deck has gaps in the scan. Closing them finds shelter, but the street
    underneath still needs full depth. At 5 cm the stripes showed through. At 10 cm they disappeared.
    Removing the buried splats scarcely changed the image and left the broken far edge.
  - At Chambers Street the whole walk was covered. Inspect the stair and mezzanine for stray snow.
    Open patches inside an interior can be missing ceiling data. They are unsure and stay bare.
    Confirm every labeled region on `map.png` before installing. Read U,V there or on a review pin.
    Use `--full=U0,V0:U1,V1` for a real courtyard or `--dry` to clear a patch.

- **[fx-idle] An effect that is not at work changes nothing, exactly.**
  - A film with effects must be the plain film until the first one starts and after the last one ends, or every
    comparison against an approved master is lost.
  - Rule: one shader block per mesh holds the mesh's effects, with each effect's call guarded by its own window
    (`src/track.ts` `fxWindow`, baked into the block), so outside those seconds every splat goes through untouched,
    and an effect's own splats (stars, flakes) are hidden. In the Spark engine, uniforms were only pushed while
    something was at work or had been at work on the last frame drawn.
  - Measured: frames with effects installed but idle were identical, in every pixel, to the same frames from the
    engine before effects existed: a film of one capture, a film with a sky file and a far plane, and a portal film
    while its ring opened. Films with no effects: 23 stills in four projects, Remotion and HyperFrames, all identical.
  - Out of order too (`[pure-time]`): frames of all six kinds came out identical whether drawn in order, shuffled,
    or straight after a frame of another effect.
  - Check: a still before the first effect, with and without `debug.noFx`.
  - *Enforced: by construction; the check is habit.*
- **[fx-shrink-first] Shrink a splat before you move it.**
  - Symptom: a dissolve that smeared: big translucent blobs dragged across the frame.
  - Cause: large splats were displaced while still large.
  - Rule: a splat first becomes a mote where it stands, and only then drifts.
- **[fx-coherent] Move the place as one thing, not each splat by its own dice.**
  - Symptom: a place breaking up read as television static.
  - Cause: every splat was scattered by its own random numbers.
  - Rule: displace by a smooth function of where the splat is (an angle that depends only on its distance beyond a
    front, a wave of its distance from a point), turn each splat with the motion, and keep the randomness small.
- **[fx-light] A light keeps its color only if its strongest channel alone goes over the key.**
  - Symptom: a red sign lit at night turned yellow when the glow's key was raised; a soft warm edge tinted a band a
    meter wide salmon.
  - Cause: the lit color was the tint times a gain. A channel written above white displays as full, so as the gain
    grows with the key every channel of the tint saturates in turn.
  - Rule: `fxLit(tint, gain)` writes the tint as it is displayed and lifts only its strongest channel (and those
    nearly as strong) to `gain` times the key. A light meant to read as white-hot takes a near-white tint.
  - A light mixed in at part strength glows only where the mix clears the key (about 1 / gain of full strength):
    keep soft edges narrow and their gain above 2.
- **[fx-pick] Pick by more than color.**
  - Symptom: a night effect lit a colored sign and, with it, leaves of the same color behind it.
  - Rule: color (compared whatever the brightness), a height, and where it can be given, a slab: within a distance
    of an upright plane through the thing.
- **[fx-normal-sign] A splat's thin axis has no sign.**
  - Symptom: snow settled on the undersides of beams.
  - Cause: "faces up" was taken from the splat's thinnest axis, which points either way.
  - Rule: take the side the lens sees: flip the axis toward the lens before reading its height.
- **[fx-far-field] Whatever an effect opens, something shows through.**
  - A capture's sky or far-field file showed as giant blobs through a corridor that an effect had thinned: leave
    such a file out of that film, or give it the effect as well.
  - A capture with no sky shows the frame's clear color wherever it is open. When an effect changes the time of
    day it needs a backdrop: `night`'s `sky`, a gradient drawn behind the splats for the whole film.
  - Stars go between the capture and its sky file. A sky file is a dome of opaque splats, and it can begin much
    nearer than it reaches: one began 803 m out and reached 3,239 m. Stars 3,000 m out were hidden behind it, with
    nothing to say so; at 700 m they showed. They are a dome round the lens (no parallax), so only the radius matters.
  - Rule: `tools/addplace.py --sky` records how near the dome comes (`skyNear` in `src/scene.json`), and the cue
    check fails stars at or beyond it, with the radius to use.
  - *Enforced: `fxcheck.mts` (stars against the far plane and the sky's dome; a night with neither a sky file nor a
    backdrop).*
- **[fx-meter] Meter the exposure without the effects.**
  - The phone's auto-exposure and white balance are measured from a metering render. With the effects in it, the
    phone lifts a night back up and takes the blue out of snow.
  - Rule: the metering render uses `debug.noFx` (a night's sky backdrop stays, as it is by day). Scouting stills too.
  - *Enforced: preflight (`[fx-meter]`, Remotion's `Meter` composition); the HyperFrames flag is habit.*
- **[fx-precision] In an older Spark project, splat positions are 16-bit unless the scene asks for more.**
  - Measured 10-15 m from the world's origin, with a ripple and with falling snow: frame-to-frame change
    and its jerk were the same with 16-bit positions as with extended precision (22.9 against 24.8 levels rms on the
    ripple). Nothing steps at room scale.
  - Far from the origin positions are coarser. A 16-bit float has 1024 steps to each doubling of distance, which
    makes 3 cm steps beyond 32 m and 6 cm beyond 64 m: that follows from the format and was not measured. What an
    effect moves there is expected to step: set `"extSplats": true` in `src/scene.json`, as a capture that large
    needs anyway.
  - Radix (Remotion and HyperFrames projects since 1.1.0) keeps positions as 32-bit floats, so none of this applies
    there. On Radix `extSplats` only changes how bright colors and opacity are clamped: do not set it for precision.
  - *Enforced: nothing. An older Spark project's own `fxcheck.mts` warns beyond 32 m; the current one does not.*
- **[fx-layers] An effect's own splats belong to a place.**
  - In a film with portals each place is gathered alone, by which meshes are visible. Stars or flakes outside a
    place's layer would be drawn in both passes: snow from the far place on the near side of the disc.
  - Rule: an effect's own mesh joins the layer of the place it names. Proved on a portal film: snow fell in the far
    place, seen through the ring only, and then round the lens once through it.
  - With a ring whose look sets the glow, the easing of that glow near the ring's plane (`[glow-near]`) dims the
    effects' light with the embers' for that moment: there is one bloom pass. Not tried in a film.
  - An effect's block goes ahead of a portal's own in the mesh's chain, so a ring lights the night and not the day.
    (`mesh.worldModifier = x` replaces the whole chain: append to `worldModifiers`.)
- **[fx-cue-check] A cue that is not a number passes every comparison.**
  - A cue keyed to a stop the walk does not have (`["arr", 5]` on a walk of three stops) resolved to NaN. Every
    check asks "is it before the start? after the end?", and for NaN each answer is no: the cue check printed PASS
    and the shader would have been built with `t > NaN`. Found by an independent review, not by a render.
  - Rule: a cue's moments must be finite numbers when they are resolved (`src/fxState.ts`), or the build stops and
    names the cue. Lists have their lengths checked there too.
  - The same review found a light that could be asked to be darker than what it lights (a gain under the key), and
    a preflight that read a list built from named cues as an empty one. A check that decides "nothing to check"
    from the text of a file must take anything it cannot read as something to check.
  - *Enforced: `src/fxState.ts` (the build); preflight.*
- **[fx-hash] One random number, one job.**
  - Snowfall arrived as a wall: the number that placed a flake across the box also decided when it appeared, so at
    half strength every lit flake lay in one half of the box.
  - Rule: a splat's place, its timing, its speed and its size each take their own hash of its index.
- **[ref-look] A perfect match with a reference picture's numbers is a flat filter.**
  - A grade was fitted on the CPU from day stills of two places to night and snow pictures. With the whole grade applied
    the brightness and color numbers matched almost exactly, and at night the place's contrast fell to a sixth of its
    own on one scan and a quarter on the other: a navy filter. Bright lamps in a night picture also pulled the place's pale walls up with them.
  - Rule: fit the whole grade, show 0.7 of it (`amount`), leave lamps out of the match, and judge rendered stills by eye.
    A grade adds no light, snow or fog.
  - A scan stores some splats far over white (4% of one station's). The first grade added the part over white back
    after grading, so a night would have left ceiling tubes lit; stills are already clipped, so the sheet could not
    show it. A grade now lets go of that part as soon as it moves the color.
  - *Enforced: `tools/reflook.py` writes 0.7, leaves lamps and lit windows out, says when it is not sure of them, and warns when contrast falls below 40% of the place's
    own; judging the stills is habit.*
- **[fx-exports] `src/blocking.ts` must export `EFFECTS` and `FX_LOOK`, even when empty.**
  - Reading them through a namespace import, to forgive an older project, compiled and ran in Node, and the
    bundler still refused the build: it checks the member against the module's exports.
  - *Enforced: preflight.*
- **[save-splat] Bake an effect with the shader's own text, not with a second copy of it.**
  - Saving a look as a splat needs each effect's result for every splat. A copy of the effects in another language would
    drift from the picture, and reading results back from the GPU would tie the tool to one machine.
  - Rule: three prints the effect's shader without a GPU, `scripts/glslCpu.mts` runs that text in 32-bit arithmetic, and
    anything in it that the compiler does not know stops the tool. An engine update then fails a test, not a saved file.
  - A splat file keeps base color and view-dependent color apart, while an effect acts on their sum. The coefficients
    go through the effect's own change of color, measured with a small step in each channel and limited so that the edge of
    a night's pick cannot glitter. On Queensboro Plaza this came closer to the live effect than copying or dropping them.
  - SPZ holds positions up to 2,048 units from the origin. Queensboro Plaza's sky reaches 3,190, and the converter wrote it
    without a word: some splats came back more than 1,100 units away. Such a file stays a PLY.
  - *Enforced: `core/test/fxKernel.test.mts` holds each kind to its GLSL twin and to values worked by hand; `tools/scanin.py`.*
