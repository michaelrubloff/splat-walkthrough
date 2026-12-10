# Stage 5: Fixes after review

Part of the splat-walkthrough process. `SKILL.md` has the gates, "Working habits" and "Rules that don't bend";
this page has the steps of Stage 5. It is read when that stage begins.

Gates (as in `SKILL.md`):
- Each fix gets a new version `v<N+1>`, a full-video diff against the last approved master to prove the change
  stayed local `[versions]`, and a 1080p share copy for the user.
- High-res files are delivered only after the user approves the fix.
- If the user says not to wait for their approval, deliver once every check has passed, and say that the approval
  step was skipped at their request. Your own checks are never skipped.

## Steps
First find out which file the user watched (share copy, 1080p or 4K), then look their words up in
`diagnose.md`: read its index (the first 30 lines), search the file for their words, and read only those rows.
A note about a graphic inside the scan (a `note<N>-<kind>` piece: arrow, route, paint, dimension, title) goes to
`guide-graphics.md` step 4 instead of `diagnose.md`; the version, diff and share copy below still apply.
Read `STATE.md` and the README's Scene notes before any new survey.

A fix that changes the walk or a gaze (`src/blocking.ts`) runs Stage 2's checks again (`stages/2-walk.md`). Before
the edit, run `node scripts/export-timeline.mts` and copy `tools/out/timeline.json` to `versions/v<N>/timeline.json`:
`turncheck.py` compares the holds with the newest timeline there. If that export prints `afdepth.json is stale`,
v<N> already had subject-point focus, and `afdepth.py` will change the focus all through the film: ask the user
before you run it `[focus]`. After the edit, run the checks and fix every FAIL before the render:
    node scripts/export-timeline.mts; python -I tools/afdepth.py; node scripts/export-timeline.mts
    python -I tools/qa.py; python -I tools/turncheck.py; python -I tools/focuscheck.py --band 0.2; node scripts/camheight.mts
    python -I <skill>/tools/preflight.py <project>

Each fix gets:
1. a new version `v<N+1>`;
2. a full-video diff against the last approved master, to prove the change stayed local `[versions]`:
       python -I tools/shotqa.py out/<name>_master_v<N+1>.mp4 -- --ref out/<name>_master_v<N>.mp4 --expect <s0-s1,...> --psnr-min 40 --no-audio-ok
   The diff pairs frames by number, so the two films must be the same length (vidqa fails a different frame count).
   Prefer a fix that keeps the length, but not by cutting what the viewer looks at `[turn-speed]`. If the length
   must change (a longer hold, a slower turn), only the part before the change can be diffed: after it, the hand's
   drift follows the film's clock, so the frames of a walk no longer match v<N>. Cut both masters a second before
   the first changed frame (`<f>`, in frames: seconds × 30) and diff the starts:
       ffmpeg -y -i out/<name>_master_v<N>.mp4 -frames:v <f> -an -c:v libx264 -qp 0 tools/out/start_v<N>.mp4
       ffmpeg -y -i out/<name>_master_v<N+1>.mp4 -frames:v <f> -an -c:v libx264 -qp 0 tools/out/start_v<N+1>.mp4
       python -I <skill>/tools/vidqa.py tools/out/start_v<N+1>.mp4 --ref tools/out/start_v<N>.mp4 --psnr-min 40 --no-audio-ok
   Judge the rest on the contact sheet and stills of `shotqa.py` run without `--ref`. Tell the user the film's length
   changed, and that the diff covered only the part before the change (or none of it, if the starts differ too).
3. a 1080p share copy for the user (`python -I tools/share.py out/<name>_master_v<N+1>.mp4 out/<name>_v<N+1>_share.mp4`
   for the picture; a film with sound gets its mix, subtitles and share copy from `tools/mixvo.py` or `tools/mixbed.py`,
   as in Stage 3; the project's `TOOLS.md` "Stage 3" lists them). High-res files may render alongside it, but they
   are delivered only after the user approves the fix. Re-make every size that was already delivered (4K, and 6K/8K
   if they exist) as `v<N+1>`: `--version v<N+1>` to `youtube4k.py`, or `v<N+1>` in the `--out` name in HyperFrames
   and PlayCanvas (Stage 4).
4. If the user says not to wait for their approval, deliver once every check has passed. Send the share copy with
   the paths, say that the approval step was skipped at their request, and keep the previous version's files.
   Your own checks are never skipped.

## Before you send (from the earlier stages)
- When you send or name files, say which is which: the master is the full-quality film to keep and edit from; the
  share copy is the same film compressed under 30 MiB, for review only.
- A project made before this tool existed has no `tools/shotqa.py`: copy it from `<skill>/core/tools/`.
- People frozen in the capture who may not appear: the check before every send projects them into every frame; a
  contact sheet is not that check `[frozen-people]` (`lessons/walk.md` has the method).
