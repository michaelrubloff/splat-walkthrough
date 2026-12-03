# Contributing

The skill grows from what films teach. If yours taught something, it is welcome here.

## Where your own additions live
The retro at the end of each film (`SKILL.md`, Stage 6) writes to two files that this repository never ships, so
they never conflict with an update:
- `lessons/my-lessons.md`: your lessons, in the same shape as the shipped ones;
- `my-projects.md`: your record of films and your own backlog.

## Sending a lesson
Open an issue or a pull request with the lesson as the retro wrote it: the tag, what was seen, the cause, the rule
with its numbers, and how it is enforced. Before you send it:
- remove every name of a place, an owner, a client or a person, and every path;
- say how many films it has held on. A lesson from one scan is recorded as that; it becomes a rule for everyone
  after it has held again, and it becomes a check when code can test it.

## Sending a code change
- A change to the shared camera or to how an engine draws (`core/src/phone.ts`, `core/src/track.ts`,
  `core/src/camera-sim.ts`, an adapter's render path) that is not meant to change the picture: render the same
  frames before and after and show that they are identical (`[same-frames]`; `adapters/README.md`, "Proving an
  adapter").
- A change that is meant to change the picture: say what changes and attach stills of both.
- A new check in `tools/preflight.py` or `tools/vidqa.py`: name the lesson it enforces.
- Never rename something a project stores (a key in `src/scene.json`, `src/brand.json` or `src/blocking.ts`) without
  still reading the old name.
- US spelling; "the agent", not a product name; LF line endings; `git diff --check` clean.

## Reporting a problem
Say which engine, the system and graphics card, the scan's size (splat count), the command that failed, and the
output of the failing check or of `tools/check_env.py`.
