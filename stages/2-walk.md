# Stage 2: Block the walk (route check, then the gate: the user approves the motion)

Part of the splat-walkthrough process. `SKILL.md` has the gates, "Working habits" and "Rules that don't bend";
this page has the steps of Stage 2. It is read when that stage begins.

Gates (as in `SKILL.md`):
- The route check comes first `[route-check]`: send the draft clip and its contact sheet, and say in the same message:
  "This is a low-cost draft for the route, the stops and the framing only. It is small and soft on purpose;
  sharpness, focus and the feel of the motion are judged on the 1080p film that comes next." Change the walk and send
  the draft again until the user says go on. Skip it only if the user has said not to wait.
- Then send a 1080p render in final mode with no audio, and its share copy, for the user to approve the motion.
- Lock the motion before any sound work `[motion-first]`.

## Steps
- Before replacing starter values, read the project files and check for saved drafts and notes.
  If Review is installed, run `node "<skill>/review/review.mts" notes "<project>"`. Reuse the Stage 0
  timeline if available. Carry the user's changes into the surveyed route. Recheck note positions
  and timing after calibration and flag conflicts before overwriting anything.
- Confirm `SHAPE` in `src/blocking.ts` before choosing the route. An upright version gets its own walk, gaze targets
  and 1080p motion review. Check the main subject at the start, through turns and at the reveal. For a wider
  upright view, raise `LENS_HFOV` and compare a still at the same pose. See `[shape-lens]`.
- Read the README's Scene notes first; they hold what the survey found.
- Without Review, for several rooms or levels, or if planning fails, keep the last working route and
  block the walk by hand in `src/blocking.ts` from Scene notes. Explain the limit in one line, for example
  “Plan walk handles one room on one level, so I’ll use the survey to lay out this route by hand.”
  For two places follow `guide-portals.md` and run the crossing check. Keep all the checks below.
- With Review, for one surveyed room on one level with known endpoints and a brief, run
  `python -I "<skill>/tools/walk_progress.py" "<project>" --plan` once, or use **Plan walk**.
  Check progress without `--plan`. Inspect the result under the brief, including any timing tradeoff,
  rejections and focus limits. The untouched example may update immediately. Review an existing walk's
  proposal with the user before switching. Resolve stale inputs against the latest version and recheck
  early pins. Keep the last working walk if measurements fail. The first draft still needs the checks
  below. For submitted directions follow `review/mcp/instructions.md` and repeat affected checks.
- Start from the film's promise and whose eyes these are (`story.md` 1–6). Block for intent `[intent]` and lens
  height `[height]`. Then run:
  `node scripts/export-timeline.mts; python -I tools/afdepth.py; node scripts/export-timeline.mts`
  `python -I tools/qa.py; python -I tools/turncheck.py; python -I tools/focuscheck.py --band 0.2; node scripts/camheight.mts`
- Turns peak at the film's cap or less (`TURN_PEAK_DEG` in `src/blocking.ts`: 30°/s unless the film has a reason for
  another, `[turn-speed]`); stops ease out and leans take 1.4 s or more `[stops]` `[lurch-step]`.
  Depth of field: pupil per meter of focus, a sharp zone, center autofocus `[dof]` `[dof-strength]` `[focus]`
  `[focus-band]`. Test its strength on 1080p stills (`debug.shots`) before a full render.
- Iterate on the draft: the 640×360 preview render and its contact sheet.
- **Route check, before the 1080p render** `[route-check]`. When the draft passes your own checks, send the user
  the contact sheet (`tools/out/pv.png`) and the draft clip (`tools/out/pv.mp4`), and say in the same message: "This
  is a low-cost draft for the route, the stops and the framing only. It is small and soft on purpose; sharpness,
  focus and the feel of the motion are judged on the 1080p film that comes next." Ask whether this is the right
  route and whether it looks at the right things. Change the walk and send the draft again until they say go on.
  Skip it only if the user has said not to wait. Record the answer in `STATE.md`.
- Then send a 1080p render in final mode with no audio (the "1080p final master" command of your engine).
  Make the share copy with `tools/share.py` `[review-1080]` `[send-cap]`. Check both:
      python -I tools/shotqa.py out/<name>_master_v<N>.mp4 -- --no-audio-ok   # vidqa (repeated frames, tags), pop check, contact sheet
      python -I <skill>/tools/vidqa.py out/<name>_v<N>_share.mp4 --max-mib 30 --no-audio-ok
  `shotqa.py` is the usual way to check a rendered file at every stage: it runs the skill's `vidqa.py` with the
  options after `--`, `popcheck.py` and a one-per-second contact sheet, and `--stills <s,s>` adds full-size frames.
  It looks at nothing for you: open the images it lists before you send. A project made before this tool existed
  has no `tools/shotqa.py`: copy it from `<skill>/core/tools/`.
- When you send or name files, say which is which: the master is the full-quality film to keep and edit from; the
  share copy is the same film compressed under 30 MiB, for review only.
- Update `STATE.md` with every version sent and every answer (`SKILL.md`, "Working habits").
- Lock the motion before any sound work `[motion-first]`.
