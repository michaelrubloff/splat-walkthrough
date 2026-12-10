# Projects

What a record of films looks like, and the skill's backlog of ideas. Your own record is `my-projects.md`: Stage 6 of
each project (`stages/6-retro.md`) makes it from the table below and adds a row. This repository never ships that
file, so an update never conflicts with it. No tool reads either file; the per-machine details (each project's
folder, the voice environment) go in `projects.local.md`, which git ignores.

**Starting code:** `tools/new_scan.py` copies the skill's own `core/`, which belongs to no capture and to no video
engine (the camera model, the phone renderer, the camera track and the tools, with a placeholder walk, script and
branding), and lays one engine adapter over it (`adapters/remotion`, `adapters/hyperframes` or `adapters/playcanvas`).
Nothing about a past capture carries over: its walk, script, branding and looks are never a template. How a film
should work comes from `story.md` and the brief. `--from <project>` copies another project instead, for a second film
of the same capture. Fixes every project needs go back into `core/` (or the adapter) at the retro.

Use generic words only: "an apartment", "a shop", "a street". No names of places, owners, people or paths, and
nothing that says who a film was for.

| # | Scan | Capture | Video | What it added | Status |
|---|---|---|---|---|---|
| 1 | *(e.g. an apartment)* | *(splat count, SH degree, axes)* | *(length, kind of film)* | *(new techniques, checks or fixes)* | *(approved version; sizes delivered)* |

## Per-project numbers worth comparing

Lens height, near limit, peak turn speed, 4K render time, review rounds to lock the motion, and the problems the
reviewer caught that the checks did not. The last of these is the one to shrink: each retro should turn the latest
reviewer catches into checks.

## Next-level backlog (ideas; the reviewer picks)

- **A dead-view check:** flag runs of 3 s or more where most of the frame is within a couple of meters, or one flat
  surface (glass, a wall), so such stretches are caught before the contact sheet.
- **Blotch sweep before the first review:** a full-path, low-res pass that flags bright local outliers on
  surfaces, so baked reflections get fixed before the reviewer sees them.
- **Hole sweep:** render with a magenta clear color and count magenta pixels per frame.
- **Phone auto-exposure that works on HDR-merged captures:** cap at about +0.15 EV, and protect warm
  highlights.
- **Output-shape checks still to run:** upright 6K and 8K, effects and portals outside widescreen, full square
  and 4:5 walks in HyperFrames and PlayCanvas, and the Mac shape checks.
- **YouTube chapters, title and description** written from the voiceover script.
- **Places and portals, the rest** (the feature is in the core; these are not):
  - **The sound per place, the rest.** The engine and the checks are in the core (`placesound.py`,
    `audio_places.py`, `mixbed.py`). Not yet: the floor's material from the splats' color in each place
    (`floorsurf.py` reads the first place's map, so a place's surface is one name or a function the film writes);
    stairs in the places engine (a firmer landing going down, as the one-place bed has); a voiceover over such a
    bed (`mixvo.py` takes `ambience.wav` as it is, but that was never run on one). And nobody has listened to a
    chain of three places: it was measured only.
  - **A crossing test of the two beds alone.** `bedcheck.py` reads the finished file, so a ring's own sound
    dropping behind the lens counts as a change of place (lessons `[place-sound]`). A second measure, bed against
    bed from the layers `audio.py` already holds, would say whether the places themselves differ. Not built: its
    pass mark has no failing film to be set against yet.
  - **Walk tools that know one place:** `stairs.py check`, `nearest.py`, `locate.py`, `floorsurf.py` read the first
    place's maps; `qa.py` draws no path image for a film of several places.
  - **Two rings open at once, and a route that returns to a place it left.** Both are refused by `portalcheck.mts`
    today. They need one renderer pass per visible portal and a place that can sit in the world twice.
  - **A glow that cannot leak:** a mask of what the effect wrote, instead of a threshold a capture's own whites can
    cross (`[glow-key]`).
  - **Keeping people out, as tools** (`[frozen-people]`): the projection check (each located person projected into
    every frame, through an open ring too, with full-size crops where they come closest); a hide sweep along a sight
    line, to find what a shape on screen is made of; and a people sweep of the scouting views, so bystanders are
    found in the survey.
  - **More looks.** The ring of sparks is one look with its numbers in `PORTAL_LOOK`. A closing that pulls the far
    place's splats back in, and a look that is not fire, were never tried.
- **Longer tours of one building:** several rooms of one capture with doors, lifts or stairs between them.
- **A shared tools package** instead of fork-and-copy. Several films from one capture mean byte-identical shared
  files copied by hand after every fix (`[multi-film]`). The capture-free `core/` is the one source of the shared
  code, but each project still holds its own copy, so a fix still has to be copied into the core and every live
  project.
- **HyperFrames adapter, the rest:** survey views, the branding layer (HTML is HyperFrames' home ground) and the
  YouTube packaging script, so a HyperFrames project can run every stage on its own.
- **PlayCanvas adapter, the rest:** survey views, the branding layer, the YouTube packaging script and several
  browsers at once (`adapters/playcanvas/ENGINE.md`).
- **Places and portals in PlayCanvas, the rest:** two places joined by one starter ring are built (`[pc-places]`).
  Still to add: more than two places or one link, custom ring looks, sky files, graphics and effects in a portal film.
- **One home for the phone's derived numbers:** the reference view, the passes' uniform values, the aperture formula
  and the splat radius cap are inline in `src/phone.ts` and repeated in the PlayCanvas adapter's
  `src/pc/phone-values.ts`. Move them into one core file both import, with the `[same-frames]` proof for Remotion and
  HyperFrames.
- **A shared encode step:** HyperFrames and Remotion encode inside the engine; the PlayCanvas adapter has its own
  ffmpeg call. One core script (frames in, H.264 with CRF and BT.709 in the stream out) would serve the next engine.
- **Colors above white in the Spark engines:** Spark drops them when it loads a scan (`[pc-white]`), so bright
  windows render a little darker than the scan holds. Measure it on a scan with a view-dependent sky or lamps before
  deciding whether it matters.
- **Effects, next:** sound for each effect; autofocus and the clearance check reading the place as the effect leaves
  it; effects combined with portals or graphics in PlayCanvas (one-place effects are built: `[pc-fx]`); a glow that is
  a mask and not a threshold (`[glow-key]`); more kinds (rain, fog, a flood, a tint that spreads), each tried on stills
  of a recognizable subject first.
- **One project, several engines:** today a project has one engine, and another engine renders its walk through
  `export-track.mts --from`. Adapters already keep to their own paths, so they could share a project once their
  `package.json` files are merged.
- **Backport the second-round fixes** (ease-out stops, turn cap, depth of field with center autofocus) to any project
  forked before them; preflight flags them.
- **Autofocus depth from the renderer:** a low-res depth pass (Spark can color splats by depth) instead of the
  splat-center grid, so focus measures exactly what the frame shows, mirrors and thin edges included.
- **Subject-aware autofocus:** prefer the look's subject when it is near the center (a phone's tap-to-focus),
  and fall back to the center otherwise.
