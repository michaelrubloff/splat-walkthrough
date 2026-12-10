# Lessons: films of several places (places and portals)

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

## Films of several places: places and portals

Scan 5 joined two captures in one handheld take: a walk, a ring of sparks that opens into the other place, round the
back of the ring, through it, and on. It was built as a one-off and made general afterward
(`src/places.ts`, `src/portalState.ts`, `src/portalFx.ts`, the layered draw in `src/phone.ts`). The Spark draw calls and pin below belong to that renderer.
For the current per-splat disc cut and the comparison on the open ring, see `guide-portals.md`.

- **[unfold] A second place is just more of the world.**
  - Each place is put into the first place's world through the portal that leads to it, so that the portal's two
    ends are one disc (`src/places.ts`). The walker then walks one continuous path straight through it: no camera is
    teleported, gait, hand and stabilizer never see a cut, and look targets in the far place are ordinary points.
    The walker model needed no change for this; a chain of places unfolds the same way, each through its own portal.
  - Two walks cut together at the portal would have broken the gait and the stabilizer at the cut.
  - Proved on the port: the far place's matrix came out within 2e-16 of the one-off's, the crossing time was the
    same to the microsecond, and every frame of the camera agreed to 5e-13. The whole walk, rendered with the core
    and encoded as the master was: 2468 of its 2589 frames identical to the delivered master, none below 44.6 dB.
  - *Enforced: the data model (`src/scene.json` "places" and "portals").*
- **[place-layers] Draw the places as layers, and make the disc one-sided.**
  - All places sit in one scene and may overlap in the world. Before each SparkRenderer gathers its splats, only one
    place's meshes are visible: the place seen through the disc for the "behind" pass, the place the lens is in for
    the front pass. Both sorts are awaited, then the two passes are drawn. One place's sky dome stays out of the
    other.
  - Spark's `SparkPortals.render()` is two-sided; here the other place shows only from the lens's own side, so from
    behind the ring is only sparks and the place's own detail shows through. That is what makes walking round it
    worth doing (`story.md` 11).
  - Depth of field works through the disc when both renderers get the same focus distance and aperture: the far
    place is seen along the same rays.
  - A sky file belongs to its place; the far plane has to reach it (`"far"` in scene.json; `tools/addplace.py`
    measures the sky and sets it). A capture hundreds of meters across wants `"extSplats": true`.
  - *Enforced: `src/phone.ts`; preflight (`[spark-pin]`: the draw uses a private method of Spark 2.4.0 and stops if
    it is gone).*
- **[portal-through] The place changes only when the lens passes through the open disc.**
  - Walking round a ring crosses its plane too, outside the disc: that changes nothing. Places overlap in the world,
    so a crossing counts only for a portal of the place the lens is in, inside its disc, while it is open, going its
    way.
  - Rule, checked on every change to the walk: through each disc exactly once, within 70% of its radius, with the
    ring fully open and at least 1 s before it starts to shut; round a ring clear of its rim (`[glow-near]`); never
    through it from behind; one ring alight at a time (the next ignites only after the last one's
    sparks have died, 1.6 s after it shuts); no return to a place already left.
  - The floor underfoot is the floor of the place the feet are in, found from the route's own geometry; the check
    fails if feet and lens disagree for more than 1.5 s.
  - *Enforced: preflight (runs `scripts/portalcheck.mts`).*
- **[pure-time] Every effect is a closed-form function of the frame's time.**
  - Frames render out of order, across tabs. A particle simulation, or anything that compares with the previous
    frame (Spark's own portal teleporting does), gives a different film each render.
  - Rule: the ring's radius, which place the lens is in, every spark and every peeled splat come from the frame's
    time, the portal's clock and the lens position alone. With several portals there is one set of effect uniforms,
    and all of them are rewritten for every frame.
  - Check: the same frame rendered alone and inside a run. On the one-off, three frames alone against the master:
    38.9–42.9 dB, the level of the encode. On the port: a frame of the second ring rendered three times around a
    frame of the first, and once in order, gave one hash; four frames rendered alone by HyperFrames matched
    Remotion's pixel for pixel.
  - *Enforced: preflight (fails on Spark's teleporting calls); the check above is habit.*
- **[glow-key] Glow by a key above white, and measure that nothing else trips it.**
  - Splats blend "over", so bright embers add no light by themselves. Ember colors are written 3.2 times over white
    and a bloom pass on the half-float reference render takes only what is above the key.
  - A capture's own whites can be above white too. Measured on frames with no ring lit, with the glow against
    without: at a key of 1.05 one indoor capture differed at 59.7 dB and an outdoor one at 52.5 dB (its colors reach 2.06;
    `tools/plystats.py` prints this). At 1.25 the indoor one was identical and the outdoor one at 64 dB; at 1.5, 73 dB; at 2.0
    both were identical, but the ring's own glow had nearly gone.
  - Rule: before the look is reviewed, render a frame with no ring lit with and without `debug.noGlow` and compare.
    Raise `PORTAL_LOOK.glowKey` until they match closely, and raise `emberGain` with it so the embers stay as far
    above the key (1.5 with 3.65 on the throwaway chain). The placeholder look ships 1.05, the value the one-off was
    approved with: it is a number to measure, not to trust.
  - The look's numbers are the film's and live in its `src/blocking.ts` (`PORTAL_LOOK`); the shared code has the
    mechanism and no numbers.
  - Effects write their light as a multiple of the key (`fxLit` in `src/fxMath.ts`), so a higher key keeps them lit.
    Measured on idle frames, glow against none: an outdoor capture (colors to 1.88, with a sky file) differed in
    19.5% of pixels at 1.05, 0.9% at 1.5 and 0.004% (one level) at 2.0; another (to 2.06) in 23.8% at 1.05 and 0.001%
    at 2.1. A sign lit at night kept its color at both keys (mean of its lit pixels 252, 45, 32 at 1.05 and
    252, 39, 31 at 2.1); its halo was a little wider at the higher key.
  - Tried and dropped: clamping the capture's colors at white inside the effect's block. It stops the leak, but
    an idle frame is then no longer the plain film's frame (`[fx-idle]`).
  - *Enforced: habit. (A key that cannot leak, a mask instead of a threshold, is on the backlog.)*
- **[place-survey] Survey every place on its own, then join them.**
  - Each place is a capture like any other: its own scale, level, floor datum and room frame. Every survey and
    planning tool takes `--place <name>` and works in that place's frame with its own files (`floormap`,
    `floorplane`, `plan`, `routefind`, `mkviews` and the scouting render, `pick`, `roomplan`, `floorfit`, `walls`).
    The portal's two ends are then written in the two room frames.
  - A place's floor is flat at its datum unless it has a map: `floormap.py` for steps, `floorplane.py` for ground
    that slopes evenly (a street falling 2–3% over the walk: 25 cm in 16 m, too much to ignore, and not stairs).
    Set the datum so the floor is 0 at the portal's end, and the floors meet.
  - Tools that follow the walk trace through the open disc into the next place (`depthgrid.py`, so autofocus and
    `focuscheck`, and `qa.py`).
  - *Enforced: preflight (`[places]`: every capture linked, every place surveyed).*
- **[hf-places] HyperFrames draws a portal film as Remotion does.** The film's places, portals, clocks and look
  travel in the track, and each frame carries its own state; `hf-build.mts` links every place's file. Four stills
  (a ring opening, edge-on, the crossing, the look back) were identical in every pixel.
  - *Enforced: habit (the comparison); `hf_render.py` as for any film.*
