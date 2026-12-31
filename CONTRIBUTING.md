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
  frames before and after and show that they are identical (`[same-frames]`; "The render check" below, and
  `adapters/README.md`, "Proving an adapter").
- A change that is meant to change the picture: say what changes and attach stills of both.
- A new check in `tools/preflight.py` or `tools/vidqa.py`: name the lesson it enforces.
- Never rename something a project stores (a key in `src/scene.json`, `src/brand.json` or `src/blocking.ts`) without
  still reading the old name.
- US spelling; "the agent", not a product name; LF line endings; `git diff --check` clean.

### The render check

`tools/parity.py` renders the same films with a base and a branch, compares the frames byte for byte, and exits 1 if
anything differs. A new feature must leave films that do not use it unchanged, so run it for every branch that touches
drawing. It needs a GPU, `npm ci` in `review/`, and a kit made once from two scans on the kit's volume:

    python -I tools/parity.py kit --queensboro <scan.ply> --queensboro-sky <sky.ply> --chambers <scan.ply> --out <kit>

Set `SPLAT_PARITY_KIT` to that folder. The three checks used most, each with a new folder for `--out`:

    python -I tools/parity.py run --base origin/main --branch HEAD --out <folder>                  # films without the feature
    python -I tools/parity.py run --base origin/main --branch HEAD --checks window --out <folder>  # the review window's frames and keys
    python -I tools/parity.py run --base origin/main --branch HEAD --checks time --out <folder>    # ms per frame

- Use `--offline` with a local browser in `HYPERFRAMES_BROWSER_PATH` to prevent dependency installs.
  Window and timing checks can use matching Review dependencies alone. For final frames the engine store
  must also contain each side's locked packages. A missing installation stops that run.
- `HEAD` checks the last commit. To include uncommitted changes, give the checkout's folder instead (`--branch .`).
- A branch that is behind its base shows the base's newer changes as differences. The report says so and names the commit
  to use as `--base` instead.
- `--quick` runs three films instead of all. `--backends webgl2` forces WebGL2. `--help` lists the rest.
- Read `report.md`. For each frame that differs it gives the largest and mean pixel difference and a crop of both sides.
- A run that stops early still leaves a report, marked NOT COMPLETE, and does not exit 0. A browser that did not start is
  tried once more and the report says "retried". Pictures that differ are never tried again.
- Only one check uses the GPU at a time on a machine. For any other GPU work beside it, take the same lock:
  `python -I tools/gpulock.py run -- <command>`. Review renders and Studio drafts already take it.
  With `--project`, the guard normally waits for enough free graphics memory or refuses at the timeout.
  A required minimum above the card's total memory fails immediately. An empty limit uses the estimate.
  Review adds `--warn-low-memory` to start with a warning when free memory falls below the estimate.
  A positive `SPLAT_GPU_MIN_FREE_MIB` still requires a reading at or above that limit. Zero skips
  the memory check. Neither setting bypasses a busy reservation.
- The films are in `tools/paritylib/films/`, with walks that fit the Queensboro Plaza and Chambers Street scans. For your
  own scans, change the scene and walk files there until the lens sees the scan. A feature that adds a kind of film
  adds it to `films.json`. Two all-black pictures count as a failure; a film with frames that are meant to be black names
  them there, as in `"black": [0]`.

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
