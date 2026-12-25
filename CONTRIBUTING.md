# Contributing

The skill grows from what films teach. If yours taught something, it is welcome here.

## Where your own additions live
The retro at the end of each film (`stages/6-retro.md`) writes to two files that this repository never ships, so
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

### Updating Radix

The Remotion adapter, the HyperFrames adapter and the review window each keep the same tarball under
`vendor/radix/`. The filename records the Radix version and upstream commit, currently release 0.0.2
(tag `v0.0.2`, commit `ee98236`). To update it:

1. Check out the chosen release tag or commit of `sparkjsdev/radix`. Compare the phone projection in `core/src/phone.ts`
   with the built-in `ewa` fragment and its output in Radix. Check the Gaussian coverage, alpha cap,
   `minAlpha` discard and premultiplication. The phone must blend sRGB-encoded RGB into its half-float
   reference target and decode it in the sensor pass.
2. With the checkout's dependencies installed, run `npm run build` and then `npm pack`. Include the short commit hash in
   the tarball name. Replace the archive in all three copies and update each vendor notice.
   Add the outgoing archive's project-relative path and SHA-256 digest to `RETIRED_VENDOR` in `tools/engine_sync.py`.
3. Point each `package.json` dependency at the new `file:vendor/radix/...` path. Run `npm install` in each
   of the three folders to refresh its lockfile. Compare stills before and after, including sharp highlights,
   strong depth of field and an open portal. Render the same frame alone and at the end of a range.

## Reporting a problem
Say which engine, the system and graphics card, the scan's size (splat count), the command that failed, and the
output of the failing check or of `tools/check_env.py`.
