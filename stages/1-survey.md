# Stage 1: Survey the capture

Part of the splat-walkthrough process. `SKILL.md` has the gates, "Working habits" and "Rules that don't bend";
this page has the steps of Stage 1. It is read when that stage begins.

Gates (as in `SKILL.md`):
- Nothing is sent at this stage unless you have a question for the user (which place it is, where the scale comes
  from, what to feature).
- For people frozen in the capture, ask the user whether they may appear `[frozen-people]`.
- Fill in the README's "Scene notes" right after the survey: every later stage reads them instead of surveying again.

## Find up and level the floor

Run these commands from the project folder. Keep both TODO markers while measuring.
The timeline estimate is temporary and supplies no scale evidence.

```sh
python -I tools/plystats.py public/scene.ply
python -I tools/proj.py public/scene.ply projection.png
```

Compare the axis peaks with the three projections. Each panel labels the
horizontal and downward file axes. Find a broad walking
surface and check which way doorposts, steps and walls rise from it. If they
extend toward **decreasing file Y**, set `"flipX": true` in `src/scene.json`
(a half turn around X, reversing both Y and Z). For increasing Y, use
`false`. Distinguish the floor from a ceiling using the base of a doorway
or another known object. If ambiguous, inspect more views before choosing.

**Y vertical.** Start with `"rot": [0, 0, 0]`, the scale from a known length and `floor` equal
to the file Y floor peak times scale, negated when flipped. For example, a floor
at file Y = −5.2 with scale 1 and walls extending toward more negative Y gives
`"flipX": true, "floor": 5.2`.

**Z vertical.** In the X/Z panel increasing Z runs down the image. In the
Z/Y panel it runs right. Use X/Y as the plan. If the walls rise toward
increasing Z, set `"flipX": false`, `"rot": [-1.5707963267948966, 0, 0]`
and `floor` to the file Z floor peak times the measured scale. This maps
(X,Y,Z) to (X,Z,−Y) before scaling and floor subtraction. For decreasing
Z use `[1.5707963267948966, 0, 0]` and negate the scaled peak. For example,
with increasing Z, a peak at −2 and scale 0.8, set `"floor": -1.6`.
For multiple levels choose open ground at the planned start.

**Fit either orientation.** Check the fit on open floor within 12 cm of this
height. The second command below is an example of choosing a smaller box
(U from −2 to 2, V from −1 to 3) and skipping an obstruction.

```sh
python -I tools/floorfit.py
python -I tools/floorfit.py -2,2,-1,3 --skip 0,1,0,1
```

Use the final JSON line from the chosen box. Replace `rot`, `flipX` and `floor`
together, preserving the other fields. These are absolute values. The tool
combines the U and V slopes in metres per metre along room axes A and N
to get slopes (a, b) in world X and Z, and rotates the normalized normal
(−a, 1, −b) back into file coordinates. It sets that vector as the Y row of
Rx Ry Rz. For Z-up files it fixes the Z angle at zero and solves for X and Y.
Older copies printed “zero yaw” because they fixed the middle angle at zero.
Near a quarter turn about X that could spin the plan on each fit. For a
neutral upright frame and small slopes, `rot` in radians is approximately
`[b, 0, -a]`. Use the printed result for a flipped or previously tilted scan.

Repeat `python -I tools/floorfit.py` and check both residual slopes, corner
heights, sample count and spread. After leveling, draw the plan in the current
room frame and fit walls. These example coordinates suit a wall near V = 3.

```sh
python -I tools/roomplan.py plan.png - -8,8,-8,8 2
python -I tools/walls.py 0.4,2 -2,3,2,3
```

Adjust the plan bounds to include the room. Read the metre grid with U
increasing right and V down. Pick two well separated points on the same
straight wall face, clear of corners, doors and furniture. Pass their
`U0,V0,U1,V1` after the height band in metres. The first fit searches
within 25 cm of the segment. Check that many samples support the line and
that the reported spread is small. Repeat on a second wall. Use the fitted
world directions and a known origin to set C, A and N, then redraw the plan.

**Finish calibration before recording inspections.** Check orientation in
scouting views. Once the scale, floor and axes are supported, remove the
top-level `TODO` and replace the `room.note` TODO with the frame description.
Then finalize the survey views, inspect them, record coverage and confirm
landmarks, in that order. Removing a TODO after recording views changes the
scene signature and voids the inspection. Recheck every view and record it
again before confirming landmarks.

## Steps
Keep the Stage 0 timeline open if available. The starter framing and scale are provisional. Preserve
the user's notes and edits as you calibrate the scene. A local preview gives no clearance to include people.

Without Review, go straight to `tools/survey_status.py` below and survey from the project files.
With Review, select the brief or run `python -I "<skill>/tools/walk_progress.py" "<project>"`.
Keep surveying while the user works. The status reads actual scene and survey files. Leave the scene's
`TODO` in place until the scale, floor and axes have a basis. If a scan changes, reload the preview,
recheck calibration and inspect the new views. Reconfirm points after a new calibration or survey.

Run `python -I tools/survey_status.py` once for setup and survey coverage. It reports tool availability and the
calibration files without reading the PLY. After inspecting views, record their indices with, for example,
`python -I tools/survey_status.py --reviewed 0,1 --people uncertain --notes "Possible person by the doorway"`.
Use `--people clear` only for views you inspected with no people found; use `found` with positions in the notes
when you find people. The report lists unreviewed and uncertain views; changing the scene or survey invalidates
its coverage. Inspect every view, including full-size crops of suspicious regions. A completed manifest records
human/agent inspection, not an automatic people detector or the pre-send people check. Keep Scene notes current.

Output: `src/scene.json` (capture → world in meters, +Y up, floor at y = 0, leveled), a README section
"The capture" that lists its quality limits, and the README's "Scene notes".
- Set the scale from the real place's published dimensions (floor plan, listing, the owner's own records). Fall back
  to objects of known size only when there are none.
- Level the floor (`floorfit.py`) and fit the walls (`walls.py`) to get a room frame.
- Scout with `mkviews.py` and the survey render, and locate subjects with `pick.py`. Record:
  - how close each surface holds up `[distance]`;
  - what smears;
  - which text is garbled `[garbled-text]`;
  - the glossy surfaces likely to carry baked reflections `[reflections]`;
  - people frozen in the capture, and where each stands in 3D: ask the user whether they may appear. If not, the
    check before every send projects them into every frame; a contact sheet is not that check `[frozen-people]`;
  - what a stranger would recognize at once (`story.md` 12).
- **Scene notes.** Right after the survey, fill in "Scene notes" in the project's README (new_scan put the empty
  block there), in a dozen lines: where the scan is sharp and from how near; where it is coarse, smeared or garbled;
  the obstacles and their positions in the room frame; the directions that keep the sky and the far background out
  of frame; where the scale comes from; each person frozen in the capture, where they stand and whether they may
  appear. Every later stage (the walk, effects, portals, graphics, fixes) reads this block instead of surveying
  again; survey again only for something it does not answer, and add the answer to it. A film of several places
  gets one such block per place.
- For the first single-room walk, use the requested names in `walk-brief.json`. Save confirmed world
  points as `anchors` keyed by those names, each an array of x, y, z in metres with Y up. Use floor positions
  for the start and end and a measured surface for gaze. Record the evidence in Scene notes. Bind the
  points with `anchorSignature` from the inspected survey's `signature`. Recheck the current brief and
  signature before replacing the file atomically, keeping any user marks. For uncertain locations,
  let the user scrub, choose **Mark in preview** and click a visible point. Ask for a different
  inspected view if the target is hidden. Keep other work available.
- Nothing is sent at this stage unless you have a question for the user (which place it is, where the scale
  comes from, what to feature). `tools/summary.py` makes a scouting sheet to go with such a question.
