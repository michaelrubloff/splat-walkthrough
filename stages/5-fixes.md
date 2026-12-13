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
A note about a graphic inside the scan (a `note<N>-<kind>` or `at<N>-<kind>` piece: arrow, route, paint, dimension,
title) goes to `guide-graphics.md` step 4 instead of `diagnose.md`; the version, diff and share copy below still apply.
Read `STATE.md` and the README's Scene notes before any new survey.

A fix that changes the walk or a gaze (`src/blocking.ts`) runs Stage 2's checks again (`stages/2-walk.md`). Before
the edit, run `node scripts/export-timeline.mts` (in a film without `RANDOM_DRAWS`, note the `steps=` it prints),
and copy `tools/out/timeline.json` to `versions/v<N>/timeline.json`: `turncheck.py` compares the holds with the
newest timeline there. If that export prints `afdepth.json is stale`, v<N> already had subject-point focus, and
`afdepth.py` will change the focus all through the film: ask the user before you run it `[focus]`. If they keep
subject-point focus, leave `afdepth.py` out of the chain below; preflight's `[focus]` FAIL is then expected: tell
the user, and write their choice in the README's Scene notes. After the edit, run the checks and fix every FAIL
before the render:
    node scripts/export-timeline.mts; python -I tools/afdepth.py; node scripts/export-timeline.mts
    python -I tools/qa.py; python -I tools/turncheck.py; python -I tools/focuscheck.py --band 0.2; node scripts/camheight.mts
    python -I <skill>/tools/preflight.py <project>

If `src/blocking.ts` has no `RANDOM_DRAWS` line (a film made before it), compare the `steps=` the export prints now
with the count before the edit. Such a film draws its steps and the hand's corrections from one random sequence, so a
step added or dropped (a pivot counts) moves the whole film slightly (1–3 px at 1080p from about 1 s on), and the diff
cannot be local. Try another value (a key's `o`, a `dwell`) that keeps the count; if none fits the note, tell the
user, and judge the fix with `turncheck.py` and stills. Never add the line inside a fix: it changes the motion once.

For non-camera fixes too, save the approved timeline before editing and export again afterward.
If the project lacks `tools/fixplan.py`, copy it from `<skill>/core/tools/`.
Before rendering, plan the diff with the saved and newly exported timelines:
`python -I tools/fixplan.py --before versions/v<N>/timeline.json --after tools/out/timeline.json --ref out/<name>_master_v<N>.mp4 --video out/<name>_master_v<N+1>.mp4 --expect <s0-s1,...>`.
It prints command argument lists, never runs them. Add `--legacy-rng` for a film without `RANDOM_DRAWS`.
It includes `--no-audio-ok` for picture-only masters and prefixes, even when the film has sound.
Check mixed share and delivery files separately without that flag, including Stage 3's sound checks.
It selects a full comparison or an unchanged prefix conservatively; it cannot predict graphics, exposure or sound
changes from a camera timeline. Supply every expected edit window, follow the checks below, and inspect the rest.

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
   changed, and that the diff covered only the part before the change. In a film without `RANDOM_DRAWS`, if `steps=`
   changed too, no part can be diffed (see above). A start diff that fails otherwise is a real change outside the
   fix: find it.
3. a 1080p share copy for the user (`python -I tools/share.py out/<name>_master_v<N+1>.mp4 out/<name>_v<N+1>_share.mp4`
   for the picture; a film with sound gets its mix, subtitles and share copy from `tools/mixvo.py` or `tools/mixbed.py`,
   as in Stage 3; the project's `TOOLS.md` "Stage 3" lists them). In a film with sound, a change to the walk's timing
   moves the voice, footsteps and subtitles too, and the mix only pads or trims the old sound to the new length.
   Before the mix, re-time the approved takes, never synthesize them again (`[retime]` and `[card-fit]` in
   `lessons/voice.md`); run `tools/audio.py` and `tools/subs.py` again; and if the project has a branding layer,
   render it again as `out/<name>_brand_v<N+1>.mov` (the project's `ENGINE.md`). High-res files may render
   alongside the share copy, but they are delivered only after the user approves the fix. Re-make every size that
   was already delivered (4K, and 6K/8K if they exist) as `v<N+1>`: `--version v<N+1>` to `youtube4k.py`, or
   `v<N+1>` in the `--out` name in HyperFrames and PlayCanvas (Stage 4).
4. If the user says not to wait for their approval, deliver once every check has passed. Send the share copy with
   the paths, say that the approval step was skipped at their request, and keep the previous version's files.
   Your own checks are never skipped.

## Before you send (from the earlier stages)
- When you send or name files, say which is which: the master is the full-quality film to keep and edit from; the
  share copy is the same film compressed under 30 MiB, for review only.
- A project made before this tool existed has no `tools/shotqa.py`: copy it from `<skill>/core/tools/`.
- People frozen in the capture who may not appear: the check before every send projects them into every frame; a
  contact sheet is not that check `[frozen-people]` (`lessons/walk.md` has the method).
