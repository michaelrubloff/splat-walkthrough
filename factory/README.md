# The clip factory

Many short clips from one surveyed scan. A camera move is approved once per scan and shape. After that a clip is that
move, a look and an output preset, and a queue renders the clips with nobody at the computer. HyperFrames projects only,
always the final picture at 1080p.

Everything is kept in a private folder on the scan's drive: `SPLAT_FACTORY`, else a `factory:` line in
`projects.local.md`, else `~/splat-factory`. It never goes in the skill folder. Nothing in it is deleted for you.

## Who decides

Only the owner lists a scan, approves a shot, or asks for the queue to start. `--owner-said` takes the owner's own words
and stores them. An agent may prepare shots, make clips and add jobs when the owner asks for clips.

## The steps

Run each as `python -I factory/factory.py ...` with the skill's Python.

1. `scans allow <project> --id queensboro --name "Queensboro Plaza" --owner-said "..."` lists the film's scan, its sky and
   its further places. A scan is known by the contents of the whole file: a cleaned or converted copy is listed
   separately. The queue refuses every other scan, when a job is added and again before it renders.
2. `shot add <project> --scan queensboro --id crossing --beat 4 --cover 9.5 --people clear` freezes a copy of a film whose
   walk is finished: current focus, exposure metered for this walk (or none), no effects of its own. `--beat` is when a
   look arrives. `--people` says whether anybody frozen in the scan is close to the lens. A look with any effect besides
   night, snow or fog also needs `--people-through-effects clear`: nobody is in view. Show the owner the walk first.
3. `shot approve queensboro/crossing/9x16 --owner-said "..."`. Each shape is its own approval. The files in a
   shot's folder are what was approved: after any edit there, the queue refuses the shot.
4. `make --template look-reveal --shot queensboro/crossing --look night --look snow --preset reel --id night-snow` writes a
   recipe. Templates: `plain` (no look), `look-reveal` (the look arrives at the beat), `look-held` (from the first frame).
5. `queue add night-snow` freezes one job for each look and preset, or none if any is refused. `--dry-run` only checks.
6. `queue start` renders them one at a time in a process of its own, so the terminal can be closed. Nothing else may use
   the GPU meanwhile. `queue status`, `queue stop` (after the current job), `queue cancel <job>`, `queue retry <job>`.

Videos are in `queue/jobs/<job>/video/`, and `log.txt` beside it. A video is the picture only and is not ready to post:
it has no sound, cover picture or caption file, and its bitrate may be above the platform's 25 Mbps. Finish it by hand
for now. A file named `.partial` is not finished. A job is tried twice. The queue ends after three failed jobs in a row
or below 20 GiB free. A job that a restart cut off stays `interrupted` until `queue retry`.

## Presets

`presets` prints them; `safe <preset> <still.png> --out <new.png>` draws the covered parts on a copy of a still. The Reel
margins are published for ads, and the feed margins and the 3:4 profile crop are **unverified**. `presets.json` holds
every number with its source. Nothing is drawn in the video: names and credit go in the caption.

## Measuring

`python -I factory/baseline.py <project> --out <run.json>` times one 12 s clip from focus to cover.
`factory/baseline/queensboro.blocking.ts` is its walk.
