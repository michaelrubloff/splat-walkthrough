# Lessons: review and process

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md, "What to read when").

## Review

- **[review-1080] Never send the 640×360 Preview as the film to approve.** Scan 2 motion review.
  - The reviewer asked, "the video looks out of focus?" The 360p preview had been upscaled on a large screen.
  - Rule: send 1080p `Walkthrough` renders in final mode (`--props=tools/props_noaudio.json`). Preview is
    a draft: it goes out only as the route check, labeled as one (`[route-check]`).
  - *Enforced: habit; `vidqa` prints the resolution.*
- **[route-check] Show the draft before the 1080p render.** A tester's first film, 2026-12-03.
  - The first thing the user saw was the finished 1080p render. A wrong route or a wrong subject costs a whole
    render and a review round to find out, and a first-time user has committed to it before seeing anything.
  - Rule: before the 1080p render, send the contact sheet and the draft clip, and say with them that they are a
    low-cost draft for route, stops and framing only, soft on purpose, and that sharpness, focus and motion are
    judged on the 1080p film. The motion gate stays at 1080p: a sheet shows no turn speed, sway or focus pull.
  - *Enforced: habit (SKILL.md, Stage 2).*
- **[send-cap] 30 MiB per file.**
  - The file-send channel accepts at most 30 MiB per file (adjust to yours). `tools/share.py` makes a two-pass copy at 28 MiB.
  - The reviewer accepted 84 s at about 2.7 Mbit/s. A video much longer than about 100 s drops below that, so send
    it in parts (or a section the review is about) rather than starve the bitrate.
  - 4K/6K/8K files (hundreds of MB) stay on disk. Give the reviewer the full local path.
  - *Enforced: `vidqa --max-mib 30`.*

## Process

- **[measure] You can't see or hear the result.**
  - Measure everything (stills, contact sheets, PSNR, stepcheck, mixcheck, accent, camheight), and tell the
    reviewer what was measured.
  - The reviewer is often away and reviews on a large screen.
  - *Enforced: habit.*
- **[memory-scope] Auto-memory is per working folder; this skill is global.**
  - A scan in another folder won't see the memories saved under the first project's folder. Lessons go here first; the
    folder's auto-memory keeps only a short project note that points to the skill.
  - *Enforced: habit (Stage 6).*
- **[reviewer-list] When the reviewer offers a list, measure first.** Scan 2 v12: `focuscheck.py` found the same
  moments the reviewer later listed, and the list then served as the check, one side-by-side still per item.
  - *Enforced: habit.*
- **[deadline-order] Under a deadline, build the one film first and the reusable feature after.** Scan 5 had a
  deadline of under a day. The film was built as a special case in its own
  project, with cut lines written down in the order things would be dropped, one review of a full cut instead of
  three gates, and the feature and the retro deferred with the user's agreement. By the ledger the first silent cut
  went out about a quarter of an hour after the design was approved and the third version was approved inside an hour
  and a half. The skill's own checks were never skipped.
  - *Enforced: habit.*
- **[ledger-clock] Times in a ledger come from the clock.** Scan 5: several were written by estimate and were up to
  an hour off. Read the time when the entry is written.
  - *Enforced: habit.*
- **[option-values] A tool's option value is not a positional argument.** Scan 5: `turncheck.py --cap 40` read "40"
  as the timeline's file name. Rule: when a tool takes both, skip every argument that follows a `--option`; the
  shared `--place` flag is taken off the command line by `tools/scene.py` before any tool reads its own arguments.
  - *Enforced: habit.*
- **[shared-skill] Other sessions may be working in the skill.** Once the starter was restructured by one
  session while a film was being made from the older copy by another. Rule: `git -C <skill> status` before the first
  edit; uncommitted changes that are not yours mean someone else is at work: stop and ask. Stage by path, never
  `git add -A` over another session's files. Port a project's fixes onto the skill as it stands now, not by copying
  files over it.
  - *Enforced: habit (SKILL.md, Stage 6).*
- **[multi-film] Several films from one capture: the shared files stay identical.** Scan 4: three projects, one per
  film, forked from the first. Every fix to the shared code (camera model, floor and room code, renderer, branding layer,
  floor-aware tools) was copied to all three and compared with `md5sum`; only blocking, brand.json, vo.py and cues.json
  differ. This is the case for a shared tools package (projects.md backlog).
  - *Enforced: habit.*
