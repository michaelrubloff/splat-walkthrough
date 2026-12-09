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
`diagnose.md`. Read `STATE.md` and the README's Scene notes before any new survey. Each fix gets:
1. a new version `v<N+1>`;
2. a full-video diff against the last approved master, to prove the change stayed local `[versions]`:
       python -I tools/shotqa.py out/<name>_master_v<N+1>.mp4 -- --ref out/<name>_master_v<N>.mp4 --expect <s0-s1,...> --psnr-min 40 --no-audio-ok
3. a 1080p share copy for the user. High-res files may render alongside it, but they are delivered only after the
   user approves the fix. Re-make every size that was already delivered (4K, and 6K/8K if they exist), with
   `--version v<N+1>`.
4. If the user says not to wait for their approval, deliver once every check has passed. Send the share copy with
   the paths, say that the approval step was skipped at their request, and keep the previous version's files.
   Your own checks are never skipped.
