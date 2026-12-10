# Lessons: the walk, the camera and focus

The Spark fields and shader patch below describe the original tests. Radix applies the same sharp zone,
per-splat blur and opacity adjustment in `src/phone.ts`.

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

## Blocking and camera

- **[intent] A walk needs intent.** Scan 1 v2.
  - The handheld physics were good, but: "we don't necessarily get the feeling that there's a real person
    who is walking through the space with some kind of intention."
  - Rule: every stop is a real object, and gaze keys land on it. Lean in to look closer, and turn to see
    where you're going. Give the walk a recognizable start (record tap, tilt up) and end (last long look,
    record stop).
  - *Enforced: habit, plus the reviewer's motion gate.*
- **[height] Lens height reads as walker height.** Scan 2 v6.
  - The lens median was 1.50 m (eyes at 1.60, phone 0.13 below them). The reviewer said the walker looked
    "sub five foot".
  - Rule: lens median about 1.65 m, from `EYE_HEIGHT 1.70` and `PHONE_DROP 0.06`.
  - *Enforced: preflight (runs `scripts/camheight.mts`).*
- **[eye-level] Don't look down at plain surfaces.** Scan 1 v4.
  - Looking down at a white countertop was "not interesting or relatable".
  - Rule: stay at eye level or only slightly down. Tilt down only for something worth seeing. Looking *up* at
    something worth seeing is fine, and was praised in a review.
  - *Enforced: habit.*
- **[distance] Every capture has a near limit.**
  - Splats fall apart up close: scan 1 held to about 0.9 m, small objects in scan 2 to about 0.6 m,
    and thin posts went soft sooner.
  - Mirrors and mirrored surfaces smear at any distance. Doorway jambs are soft, so only pass by them.
  - Rule: measure the limits in the survey and write them in the README.
  - *Enforced: a project tool (`qa.py`, view distance and body clearance).*
- **[garbled-text] Small captured text is garbled.** Scan 2 v3.
  - A sign's title read well at 1–2 m, but its small labels and body text were garbled at every distance.
    Large lettering holds up.
  - Rule: don't dwell on small text. Start, or cut away, before the viewer tries to read it.
  - *Enforced: habit.*
- **[motion-first] Lock the motion before the sound.** This was the reviewer's working order on every project.
  - Changing the path afterward moves the voice windows, footsteps and subtitles.
  - *Enforced: the reviewer's gates.*

- **[turn-speed] Turn speed is set by who will watch.** Scan 2 v8 → v9.
  - Feedback passed on by the reviewer: the side-to-side moves were too fast.
    v8's turns were tuned to a 50°/s peak and measured 42–60°/s; hand shake and gait sway were negligible (0.4°/s).
  - Rule: cap every deliberate turn and tilt at 30°/s peak (yaw·cos pitch and pitch combined, 0.5 s smoothing).
    Let the video run longer rather than shorten what the viewer looks at: the time standing on each subject never
    drops below the approved version's; a walking stretch after a turn may shrink, but not below 0.3 s. Walking
    past or under nearby things (a lamp overhead) adds rotation on top of a turn: slow that approach.
  - v9 grew from 84 to 103 s; the approved voice takes still fitted ([retime]).
  - The cap belongs to the film, not to the walker model. Scan 5 used 40°/s (39.9 measured), and the reviewer had
    no note on it. Set `TURN_PEAK_DEG` in `src/blocking.ts` and say in the README why the film uses that cap; never
    edit `src/motion.ts` for it (scan 5 did, before the constant existed).
  - *Enforced: a project tool (`turncheck.py`: peaks against the film's own cap, which the timeline carries, and
    holds against a reference timeline); preflight warns above 35°/s.*
- **[stops] Ease out to a stop; lean slowly.** Scan 2 v10 → v11.
  - The reviewer: the camera "abruptly comes to a halt… a little robotic", at the two stops where the walker heads
    straight at the subject and leans in straight after.
  - Cause, inherited from scan 1: the speed loop braked at a constant 0.42 m/s² but lagged its target, reached the
    stop still at ~0.3 m/s, and the route position was clamped there: a 2–4 m/s² halt at every stop. The lean-ins
    (0.15 m in 0.9 s, 0.31 m/s peak, then dead still) read like a camera dolly.
  - Rule: brake with v = v0·(1 − minJerk(τ)) over ~1.8 s, starting where the remaining distance is v·T/2;
    jerk-limit the speed loop elsewhere (1.5 m/s³). Leans take 1.4–1.5 s in and 1.3–1.4 s out.
  - *Enforced: a project tool (`turncheck.py` fails a smoothed lens acceleration above 1.0 m/s²; v10 measured 1.45,
    v11 0.87; between stops the measure is averaged over a whole step, `[lurch-step]`); preflight flags the old clamp.*
- **[lurch-step] Between stops, measure the lurch over a whole step.** Scan 5, v3, and the retro's measurements.
  - Seen: at walking speeds just over 1 m/s `turncheck.py` failed stretches of plain walking, and the walk was slowed
    to 0.98 m/s to pass. The note written then blamed the gait's surge growing with speed.
  - Measured afterward, on that walk at 1.0, 1.1, 1.25 and 1.45 times its speeds: in steady walking the 0.2 s window
    reads 0.4–0.7 m/s² at every speed from 0.3 to 1.4 m/s (0.68 at most, at 0.9 m/s). The step's surge does not grow. It adds to whatever else
    the walker does: indoors nothing happens between stops, but a faster walk changes speed from leg to leg (the
    speed loop runs at up to 0.6 m/s²), and surge plus speed change read 1.01 at 1.22 m/s and 1.12 at 1.42 m/s.
  - Rule: between stops (more than 3 s before arriving, 2.5 s after leaving) average the lens speed over one whole
    step before differentiating: 0.43, 0.57 and 0.63 m/s² on the same three walks, which is the body's own
    acceleration. Around stops keep the 0.2 s window: every approved walk reads what it read (0.87, 0.83, 0.74,
    0.92), the old hard stops still fail (1.48, and 1.76 on a walk forked before the fix), and a stop approached too
    fast still fails (1.15 at 1.45 times: slow the last leg).
  - A window that changes from frame to frame puts steps of its own into the average: one window per stretch.
  - *Enforced: a project tool (`turncheck.py`, which prints both readings).*

- **[showcase-views] When the space is the subject, show all of it (`story.md` 3–4).** Scan 4 v1 → v2.
  - The reviewer on two walks: "spending a lot of time just moving laterally and having a very small field of view…
    imagine someone filling out the entire room", and "turning around maybe halfway ... to show the entirety of
    the space".
  - Technique: route through the middle of the space, not along its edge; a mid-route turn round built from
    overlapping looks ([look-wrap]); a wider lens ([lens]).
  - *Enforced: habit, plus the reviewer's motion gate.*
- **[lens] Choose the field of view per film.** Scan 4 v2: 90° horizontal for whole-room views (a phone's main camera
  is about 64–70°, its 0.5× about 105–120°). `LENS_HFOV` in blocking.ts feeds the renderer and the timeline's `hfov`,
  which focuscheck reads. Cost: depth of field reads about 37% weaker in pixels at the same pupil. Keep 64° where
  closeness matters.
  - *Enforced: a project tool (focuscheck uses the film's hfov).*
- **[dead-view] Every second is worth looking at (`story.md` 5).** Scan 4 v2, before sending: about 6 s facing glass
  up close, found on a contact sheet. Technique: scan every contact sheet for 3 s or more of a wall, glass or one
  close object, and pan toward the space instead.
  - *Enforced: habit (an automatic check is on the backlog).*
- **[far-targets] A target you walk toward sits well beyond the route.** Scan 4 v2: a target 0.4 m past the last stop, at
  eye height, made the camera dive 38° on arrival (pitch 39.5°/s, focus 0.7 m). A target the walker walks through does
  the same. Rule: such a target is a direction: put it 5 m or more past the last stop; near targets only for things seen
  from a standstill.
  - Scan 5 met it twice more. A second, late look at something 2 m away, stacked on a look already tracking it while
    walking round it, peaked at 67°/s: let the eyes go to it once and stay. And a target half-way along a long space that
    the walk then passed peaked at 66°/s: the far end of the space is the target, and the next look starts before the
    walker reaches the turn.
  - *Enforced: project tools (turncheck flags the spike, focuscheck the focus miss).*
- **[reverse-loop] Turn back by walking a small loop, not on the spot.** Scan 5 v3.
  - A route that went behind an object and straight back out reversed on the spot: the phone, held out in front,
    swings round the body, and the lens read 1.13 m/s².
  - Rule: where the route doubles back, give it a loop a meter or two across, at 0.55–0.7 m/s.
  - *Enforced: a project tool (turncheck's lens acceleration).*
- **[glow-near] Pass a glowing thing at 1.5 m or more.** Scan 5 v3.
  - Seen on a still before sending: walking past a ring of bright points 0.9 m from its near rim, edge-on, a fifth
    of the frame burned out. Cause: bright points far inside the focus distance spread into wide discs, and seen
    edge-on they all stack along one line of sight.
  - Rule: the lens clears anything that glows by 1.5 m or more (the approved walk crossed the ring's plane 1.58 m
    and 2.92 m from its rim). The renderer also eases the glow off as the lens nears the ring's plane and caps how
    far over white a pixel may feed it (`src/portalMath.ts`, wrapped by `src/phone.ts`/`src/portalFx.ts` and
    `src/pc/portal-glow.ts`).
  - *Enforced: `scripts/portalcheck.mts` (round a glowing ring: 1.5 m or more from its rim where the lens crosses its
    plane; 0.45 m for a ring with no glow); between those two moments, stills of the nearest pass.*
- **[frozen-people] People frozen in a capture are a question for the user, and keeping them out is a check in 3D.**
  Scan 5.
  - A capture of a public place held bystanders. The user: "keep those people out".
  - Rule: note them in the survey and ask before blocking. If they stay out, block every look and turn away from
    them (a turn round goes by the other side).
  - The check before anything is sent, test renders included, is geometric. Locate each person in 3D (two clean
    views, triangulated), project them into every frame of the walk, and look at full-size crops of the frames where
    they come closest. Every frame includes the stretch in which their place is seen through a ring while the lens is
    still in the other place. Scan 5: inside the frame in 0 of 2,589 frames; closest, 5.7° beyond the frame's edge.
  - A contact sheet proves nothing about small things: on a 320 px tile, something 45 px tall in the 1080p frame is
    8 px. Scan 5's first check was contact sheets, and only of the frames after the crossing.
  - Identify a suspicious shape before reporting it. After delivery a dark shape about 18 × 45 px, far from the
    lens, was reported to the user as a possible person. It was dark metalwork seen end-on: from above, thin lines
    and arcs at every height from the floor to 2.25 m, no body-shaped cluster, and no one there in clean views from
    four angles. Views from two other angles and from above settle it in minutes; the
    false alarm cost a round with the user. Nothing was hidden, and the delivered version stands.
  - To find what a shape on screen is made of, hide splats in distance slabs along the sight line (a tube round the
    ray through that pixel) and see which slab removes it. Three guessed boxes were wrong before one sweep found it.
  - *Enforced: habit. (The projection check as a tool, and a people sweep of the scouting views, are on the
    backlog.)*
- **[look-wrap] Split a pan that swings past 180°.** Scan 4 v2: one look from 75° left to a target that moved from 80° to
  108° right while the walker climbed; when the angle between them passed 180°, the shortest-way interpolation flipped
  (a 325°/s spike). Rule: a pan over about 150°, or toward a target that moves relative to the walker, is two
  overlapping looks (the second starts about 2 s before the first ends). A full turn is eight overlapping 45° looks,
  one every 1.8 s, each 2.9 s (peak 28°/s).
  - *Enforced: a project tool (turncheck).*
- **[stairs] Floors with steps need a floor-height map and planned footfalls.** Scan 4.
  - `floormap.py` → `floor.json`; the walker's base height eases between planned footfalls (steppiness 0.6);
    `stairs.py check` keeps every footfall 6 cm or more from a riser edge, measured along the walked line.
  - Find risers by comparing the tread levels either side (edges are only partly captured). Oblique risers: put stair
    footfalls on the walking line (no left/right offset).
  - Floor-map artifacts: object tops (tripods, half-walls: more than 0.45 m above the lowest floor within 0.35 m) and wall
    tops (more than 1.0 m within 0.8 m) read as floor until lowered; fill holes, then median-settle the filled cells;
    mark lowered cells as obstacles for the route tools.
  - `routefind.py` (A* on the clearance map) finds lane centers; lanes 0.55 m wide allow 0.22 m clearance, not 0.30.
  - *Enforced: project tools (stairs.py, qa.py, budget.py's stairs limit).*

## Depth of field and focus

- **[dof] Spark has per-splat depth of field; drive it from a lens model.** Scan 2 v10.
  - `SparkRenderer.focalDistance` and `apertureAngle` widen each splat by its own blur and lower its opacity to
    match, so edges composite in sort order: no halos, no see-through foreground (checked with a magenta clear color)
    and no darkening. A PlayCanvas test of post-process depth of field showed halos at depth edges; the PlayCanvas
    adapter does it per splat too (`[pc-dof]`).
  - For an entrance pupil D: `apertureAngle = 2·atan(D / 4f)` (a Gaussian of sigma R/2 for a blur disc of radius R).
  - Cost: small at 1080p (6.6 min for 105 s); the 4K took about 19 min.
  - *Enforced: habit.*
- **[dof-strength] The reviewer wanted it obvious, everywhere.** Scan 2 v10.
  - A real phone (3.9 mm pupil) was invisible, and iPhone Cinematic strength (13 mm) still "not strong enough".
  - A fixed pupil blurs close-ups heavily and far subjects hardly at all (blur grows with D/f). Rule: scale the pupil
    with the focus distance, 40 mm per meter, kept to 35–130 mm.
  - A per-look boost can hide a poorly captured background: 160 mm on a sign turned the bad room behind it into soft
    shapes (the reviewer's idea). Ease the pupil toward one combined target, or it dips before the boost arrives.
  - Flat subjects (a poster, a flat wall) barely change at any strength: there is nothing at another depth.
  - *Enforced: habit.*
- **[focus] With strong depth of field, focus on what is centered.** Scan 2 v11 → v12.
  - The reviewer listed 12 moments: "nothing in focus", or an object's surround sharp and the object soft. Measured: the
    frame center soft (> 2 px) in 22% of frames, nearly all during turns, because focus aimed at each look's subject
    point and switched half-way through the turn.
  - Rule: continuous center autofocus. `afdepth.py` measures the distance to the frame center (9 rays within ±1.5°);
    `motion.ts` fills gaps, takes a 0.3 s median (things that flick past the center) and racks to it, critically
    damped in dioptres (ωn 8). Result: the center soft in 1% of frames, no hunting.
  - The camera doesn't depend on focus, so after any motion change: export, `afdepth.py`, export again. The file
    carries a frame count and pose checksum; a stale one falls back to the subject points and says so.
  - *Enforced: a project tool (`focuscheck.py`); preflight fails a stale `afdepth.json`.*
- **[focus-band] Keep the subject and its surroundings sharp together.** Scan 2 v12.
  - The reviewer liked the detail around an object in focus, but wanted the object too. A physical lens at this strength
    keeps only ±10% of the focus distance sharp (±9 cm at 0.9 m).
  - Rule: a sharp zone, as in iPhone Portrait/Cinematic mode: blur starts beyond |d − f| / d = 0.2: the camera's
    `PHONE.focusBand` in `src/track.ts`. The oldest Spark projects have it as `FOCUS_BAND`, patched into Spark's splat
    shader at startup; that patch throws if Spark's shader changes.
  - *Enforced: preflight warns about depth of field without it.*
- **[depth-grid] Depth from splat centers misses flat walls.**
  - An occupancy grid of splat centers with opacity ≥ 0.5 and ≥ 2 per voxel let rays pass through a plain wall (a
    few large, flat splats): "14 m" readings. For depth and focus use opacity ≥ 0.15 and ≥ 1 per voxel
    (`depthgrid.py`); keep the strict grid for the near limit (`qa.py`), where false hits matter more.
  - *Enforced: habit.*

- **[af-range] Autofocus must see as far as the room goes.** Scan 4: a depth grid sized for a smaller room (14 m,
  4.4 m high) left autofocus blind in a much larger space; raised to 30 m and 7.1 m. Set its range from the survey. In focuscheck,
  "center at <max> m" also means the gaze has left the capture (a target set too high, looking over a wall into nothing):
  lower the target.
  - *Enforced: a project tool (focuscheck).*
