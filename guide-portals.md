# Films of more than one place: places and portals

Part of the splat-walkthrough process. `SKILL.md` has the stages, "Working habits" and the rules this file
refers to; read this file only when the film needs it.

A film can join several captures ("places") with portals and walk through them in one take: a ring opens in the
air, the other place is seen through it, the walker goes round it and through it. Read `story.md` 11–12 and the
lessons in `lessons/places.md` first. Everything in `SKILL.md` still applies; this is what changes at each stage.
On Radix the disc is cut per splat. A large splat that straddles the rim is kept or dropped whole.
In a still of the open ring, its sparks and the far room seen through the disc, the mean difference from
Spark was 1.6 levels out of 255. A film with one capture needs no portal setup.

- **Stage 0:** make the project from the first place, then add the others (hard links, as for the scan):
      python -I tools/addplace.py <name> <path/to/capture> [--sky <sky>]    # another place
      python -I tools/addplace.py --sky <sky>                               # a sky for the first place
  Both take the formats that Stage 0 lists, and a PLY is still best `[scan-formats]`. Other formats are converted beside
  the project first. For an LCC or LCC2 capture `--lod <n>` picks the level of detail, and a sky stored in it is linked
  unless you give `--sky`.
  `src/scene.json` keeps the first place at its top level and gains `"places"`, `"portals"`, `"sky"`, `"far"` and
  `"extSplats"` (`src/places.ts` explains each).
- **Stage 1:** survey every place on its own, in its own frame, with `--place <name>` on the tools: scale, level,
  floor datum, room frame, near limits, people `[place-survey]`. A level floor needs no map; steps take
  `floormap.py`, evenly sloping ground `floorplane.py`. Set each floor datum so the floor is 0 where its portal stands.
- **Stage 2:** write each portal into `scene.json`: where it stands and which way it faces in the place it is
  entered from, where it comes out and what is seen through it in the place it leads to (both in those places' room
  frames), its radius and its center's height. Give it a clock in `src/blocking.ts` (`PORTAL_KEYS`, keyed to the walk
  like a gaze key). Every number of the ring is in `PORTAL_LOOK` and is the film's to tune.
  PlayCanvas draws only the starter ring. Render a tuned ring with Remotion or HyperFrames. The route and the subjects are written with
  `atPlace`, `wpPlace` and `beforePortal`. Then, with the usual checks:
      node scripts/export-timeline.mts; node scripts/portalcheck.mts     # through each ring once, well inside, fully open
  `qa.py`, `afdepth.py` and `focuscheck.py` follow the walk through the rings by themselves. Preflight runs the
  crossing check. Block for the look as well: go round a glowing ring 1.5 m or more from its rim `[glow-near]`
  (the crossing check measures it where the lens crosses the ring's plane), turn back by a loop `[reverse-loop]`,
  and let the eyes go to the ring once and stay `[far-targets]`.
- **The look**, before any review: stills of the ring opening, edge-on, from behind, at the crossing and looking
  back; a frame with no ring lit, with and without `debug.noGlow`, must match `[glow-key]`.
- **Every render:** the pop check (no flash at an opening or a crossing; `tools/shotqa.py` runs it, or
  `python -I tools/popcheck.py <video>` alone), and one frame rendered alone must be the frame of the full run
  `[pure-time]`. Each tab holds every place. In the earlier Spark tests, two captures totaling 16M
  splats rendered with 3 tabs and three totaling 25M with 1.
- **Stage 3:** one sound per place, the rings' own, and an exchange at every crossing. The same command as ever,
  `python -I tools/audio.py`, but what it makes is described in `tools/audio_places.py`: each place's bed, floor and
  room, and the levels. The starter's is a labeled placeholder (the places take turns between two examples): write
  each place's own, then delete its `PLACEHOLDER` line. The places either side of a crossing must differ in
  spectrum, not only in level, and every ring's sound sits under the beds `[place-sound]`. `bedcheck.py` fails a
  crossing where the sound does not change, `stepcheck.py` two floors that cannot be told apart. `bedcheck.py` reads
  the finished file, so a ring's own drop behind the lens counts: compare the two beds layer by layer
  (`audio.py --stems`). A room's return leaves with its place. A person still has to listen.
- **Not built:** two rings open at once, and a walk that returns to a place it left. `portalcheck.mts` fails both.
- **PlayCanvas** renders two places joined by one starter ring. Use the default `--dof splat` for the final
  render and the workflow's `--mode meter` pass. Preflight refuses additional places or links, custom ring
  looks, other depth-of-field modes, sky files, graphics, effects, and output above 7680x4320.
  The 1080p reference walk repeated exactly in shuffled order. During the opening the disc measured 28.75 dB
  against Spark and the PlayCanvas rim looked slightly whiter `[pc-places]`. The high-resolution comparison
  covers seven final-mode poses at 3840, 6144 and 7680 pixels wide. All 1,810 frames of the 4K final walk
  repeated in shuffled order.

## Doorway in Review

Open **Doorway** next to Library for a Radix walk with two places, one forward crossing, a ring look and no
other effects or graphics. At `/doorway`, the two presets start with a bright straight entrance or a softer
turned exit. Set the rim independently of the camera. Scrub to Open to compare shapes and to Arrival to
position the exit. The custom opening uses width, height and an exponent that moves from diamond through
ellipse to rounded rectangle. Speed changes the distance travelled on either side of the crossing. Reaching
the end early holds that pose. The clock must leave at least 0.05 seconds fully open on both sides of the crossing.

Save here keeps settings in the browser at this server address. It reads the latest list before saving,
including presets from other tabs. Unreadable entries stay in storage. Export JSON makes a reusable file containing
only the named controls. Import it at another address and check the framing against that walk. The exit
offsets are relative to the loaded film. Review uses the existing focus samples and a 720-pixel long side.
The preview leaves the original film alone. A separate command can turn the exported preset into a render draft.

## Render a saved doorway

Run from the kit root with Review's installed dependencies. Pass your own trusted local project. The command
loads its TypeScript just as Review does. Import presets only as JSON. The output parent must already exist
outside the checkout and the project, on the same volume as the scan files.

```sh
node review/scripts/doorway.mts <project> <preset.json> <new-draft>
node review/scripts/doorway.mts <project> --control <new-control>
```

Use a two-place, forward, 30 fps Radix glide with surveyed floor maps, center autofocus, neutral exposure,
one ring and distinct PLY files. Start with no graphics, added layers, effects, leans, custom background or
pupil boosts. The preset is relative to that walk. For a render, keep the opening fully open for at least one
second **after the measured crossing**. The preview allows more freedom. A retime that clips a moving
endpoint, an approach that exceeds the glide speed tolerance, or an exit that misses the surveyed floor
will fail. Glass and Ripple remain preview only because focus rays cannot follow their refraction.

The draft uses Review's sampled poses, room transform, ring and clock. It recomputes rolling-shutter samples,
checks clearance and turns, and measures focus through the actual aperture. It samples a narrow center
and a wider zone. The wider zone also gets a 5 × 5 grid. When at least five rays hit a surface, the
median of those hits contributes an extra depth estimate. The camera balances the nearest and farthest
estimates in diopters, then smooths the focus pull. In `tools/out/camera-report.json`, `areaOnly` counts
frames supported only by the denser grid and `noHit` counts frames that still need interpolation.
The blur check keeps the original nine rays. Inspect the bright rim, foreground, sign and crossing at native size.
The control keeps the source samples and focus. Normal projects keep their current autofocus and blocking.

Only use completed folders containing `draft.json`. A failed tool can leave diagnostics in an incomplete
folder. Use a fresh destination on retry. The files in `public/` are read-only hard links. This is a
render-only snapshot. Its authoritative camera is `tools/out/track.json`. Do not re-export the old blocking
over it. With the project's existing compatible offline HyperFrames build dependencies linked into the
draft, run this from the new folder to build the local composition.

```sh
node scripts/hf-build.mts --track tools/out/track.json --res 1080p --mode final
```

For a matching isolated Remotion project, pass the generated track as `doorway` in the Walkthrough input
props with `mode: "final"` and `withAudio: false`. Use one draft per page. Leave debug overrides and looks
off. The adapter takes the completed track, never a browser preset. The sampled path is separate from
PlayCanvas, the factory scan list, shot approval and the queue. No command here approves a film.
