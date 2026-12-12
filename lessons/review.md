# Lessons: review and process

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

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
- **[review-requests] Work the window's requests through the MCP tools, one at a time.** Timeline editing and agent link, December 2026.
  - The user drops Library items on the timeline, types an "@" line or pins a note, presses Submit and says "do my notes". Start with `review/mcp/instructions.md`; it is the workflow for an already connected window. For connection setup only, read `review/README.md` "Connect an agent".
  - Rule: call `take_request` until none are left; fit each piece to its place rather than pasting the example line (graphics with the project's `scripts/gfx-add.mts`, run from the project folder: a note is `--note N`, a dropped draft is `--at u,v --t0 t --kind <item.id>` from the request's point and time; if it refuses a kind it names the guide to follow; a project without the script needs `engine_sync.py` first; see `guide-graphics.md`); close each with a one-line `close_request` reply; `show_moment` the result. Never submit the user's drafts, delete, or render without asking first. Undo in the window covers your work, one step per request, and reopens it.
  - *Enforced: habit; the server refuses a stale write and your own undo of the user's steps.*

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
- **[glide] A glide holds one speed along the lens path, skips footsteps, and should not double back at a hairpin.** Glide mode checks on a 14.1 m route, 5 December 2026.
  - Measured on a 0.5 m/s glide: `glidecheck.mts` reported speed 0.499600 to 0.500112 m/s, height error 0.000000 m, roll 0, and 1243 frames (41.45 s) against 1816 frames (60.53 s) for the same route walked. At 0.2 m/s the length check was 0.0002 s off; at 5 m/s speed stayed 4.979513 to 5.000129 m/s.
  - On a route that turns back on itself (a hairpin at a waypoint), the straight-line distance between two frames dropped to 0.102 m/s for one frame pair at 0.5 m/s even though the lens kept its speed along the path. `glidecheck.mts` measures such frames along the path and prints a note, and because a glide reverses direction at full speed there, a glide route should not double back.
  - `ease: 0` starts and ends at full speed (2.14 m/s^2 for one frame), which `turncheck.py` and preflight's `[stops]` print as a note on a glide and do not fail. A lean (`LEANS`) still moves the lens off the route (0.060 m of extra path on the test film); the speed check leaves those frames out.
  - The glide film ran through `audio.py` (room bed with no footsteps), `qa.py`, preflight (0 fail, 0 warn after `afdepth.py`), a 1243-frame preview render with every sort settled, and `vidqa.py` (passed). Walk films stay bit-for-bit unchanged: the timeline, camera track, 11 PNG frames, and `ambience.wav` kept the same SHA-256 before and after.
  - Rule: choose glide with the user for its own reason (`story.md` 2), avoid hairpin reversals on the route, skip `stepcheck.py`, and run `node scripts/glidecheck.mts`.
  - *Enforced: `scripts/glidecheck.mts`, `preflight.py`.*
- **[background] Choose a film's background once, inspect it against holes in the review window, and meter exposure again after changing it.** Background checks on a room capture with open areas, 5 December 2026.
  - `BACKGROUND` in `src/blocking.ts` holds `null` (black, matching earlier films), `{ color: [r, g, b] }`, or `{ sky: { top, low } }` with every channel from 0 to 1. One background applies to the whole film; `debug.clear`, when given, replaces it (including a sky). Remotion and HyperFrames draw both flat colors and sky gradients; PlayCanvas draws flat `BACKGROUND.color` only. A film whose `night` effect already sets a `sky` cannot also set a non-null `BACKGROUND`.
  - Measured on the test film: flipping Black, Magenta and Sky and saving with **Use for this film** kept `state().reloads` unchanged, with a save taking 5 to 7 ms on the server (four saves timed at 4.6 to 7.3 ms). The paused 1080p Final-look frame in the review window equaled the `hf_render.py` still exactly (largest difference 0 levels on frame 1350 of the test film, with a sky showing through 444,905 of its 2,073,600 pixels). On the film code, films with `BACKGROUND = null` stayed bit for bit unchanged (15 hashes the same before and after).
  - Rule: flip backgrounds on paused frames in the review window (`B` flips the last two), save the chosen value with **Use for this film** (or pin it with **Note it**), and run the metering pass and `tools/exposure.py` again before a final render.
  - *Enforced: `scripts/fxcheck.mts`, `preflight.py`, and habit (meter exposure again).*
