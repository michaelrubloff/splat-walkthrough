# Lessons

This is the skill's memory of techniques. The principles they serve are in `story.md`; a lesson says how to honor a
principle, with numbers, and how that is checked. Each lesson has a tag, what was seen, the cause, the rule and how it
is enforced:
- **preflight / vidqa:** a skill tool catches it.
- **a project tool:** a tool that comes with every project (`core/tools`, or the engine adapter's) catches it.
- **habit:** only the agent's own diligence catches it.

Most lessons hold for every video engine: they are about the walk, the picture or the sound, which live in the shared
core. A lesson that belongs to one engine says so: `[colorspace]`, the tab counts in `[concurrency]` and every tag
that starts with `[rm-` are Remotion's, every tag that starts with `[hf-` is HyperFrames', and every tag that starts
with `[pc-` is PlayCanvas's. The Spark measurements and workarounds below describe older Remotion and HyperFrames projects.
New projects use Radix. Their renderer and per-frame sort are described in each adapter's `ENGINE.md`.

A habit lesson that gets broken again should become a check (see `stages/6-retro.md`).

"Scan 1", "scan 2" and so on are only labels, so that lessons from the same capture can be told apart. They say
nothing about what or where the captures were.

Add new lessons in the same shape:

    - **[tag] One-line rule.** Project/version, date: what the reviewer saw (their words in quotes). Cause.
      Rule, with numbers. *Enforced: …*

## Where each lesson is

The lessons are in `lessons/`, one file per topic. Below, every tag with its one-line rule, under the file that
holds it. To look a tag up, find it here and read that one lesson (search the file for the tag in square
brackets). Do not read every file at the start: SKILL.md names the files for each stage ("What to read when" and
each stage's "Read first").
Lessons from your own films are in `lessons/my-lessons.md`, which has its own index (`stages/6-retro.md`); this file
and the topic files are replaced by updates.

### `lessons/walk.md`: the walk, the camera and focus
- [intent] A walk needs intent.
- [height] Lens height reads as walker height.
- [eye-level] Don't look down at plain surfaces.
- [distance] Every capture has a near limit.
- [garbled-text] Small captured text is garbled.
- [motion-first] Lock the motion before the sound.
- [turn-speed] Turn speed is set by who will watch.
- [stops] Ease out to a stop; lean slowly.
- [lurch-step] Between stops, measure the lurch over a whole step.
- [showcase-views] When the space is the subject, show all of it (`story.md` 3–4).
- [lens] Choose the field of view per film.
- [dead-view] Every second is worth looking at (`story.md` 5).
- [far-targets] A target you walk toward sits well beyond the route.
- [reverse-loop] Turn back by walking a small loop, not on the spot.
- [glow-near] Pass a glowing thing at 1.5 m or more.
- [frozen-people] People frozen in a capture are a question for the user, and keeping them out is a check in 3D.
- [look-wrap] Split a pan that swings past 180°.
- [stairs] Floors with steps need a floor-height map and planned footfalls.
- [dof] Spark has per-splat depth of field; drive it from a lens model.
- [dof-strength] The reviewer wanted it obvious, everywhere.
- [focus] With strong depth of field, focus on what is centered.
- [focus-band] Keep the subject and its surroundings sharp together.
- [depth-grid] Depth from splat centers misses flat walls.
- [af-range] Autofocus must see as far as the room goes.

### `lessons/review.md`: review and process
- [review-1080] Never send the 640×360 Preview as the film to approve.
- [route-check] Show the draft before the 1080p render.
- [send-cap] 30 MiB per file.
- [measure] You can't see or hear the result.
- [memory-scope] Auto-memory is per working folder; this skill is global.
- [reviewer-list] When the reviewer offers a list, measure first.
- [deadline-order] Under a deadline, build the one film first and the reusable feature after.
- [ledger-clock] Times in a ledger come from the clock.
- [option-values] A tool's option value is not a positional argument.
- [shared-skill] Other sessions may be working in the skill.
- [multi-film] Several films from one capture: the shared files stay identical.
- [glide] A glide holds one speed along the lens path, skips footsteps, and should not double back at a hairpin.
- [background] Choose a film's background once, inspect it against holes in the review window, and meter exposure again after changing it.
- [review-requests] Work the window's requests through the MCP tools, one at a time.

### `lessons/rendering.md`: rendering, color and capture artifacts
- [colorspace] Remotion 4 renders untagged BT.601 by default.
- [tags] ffmpeg 9 ignores `-color_primaries` / `-color_trc` for libx264 here.
- [pixel-radius] Spark clamps each splat at 512 px on screen.
- [dips-not-mean] Compare high-res renders frame by frame.
- [concurrency] One Chrome tab by default; more only where the GPU has room.
- [res-scale] Scale the radius cap, grain and bloom from the short side.
- [shape-lens] Preserve the diagonal field of view by default and block the walk for its shape.
- [exposure] Phone auto-exposure (AE) fights HDR-merged captures.
- [reflections] Hot white blotches on glossy surfaces are baked reflections.
- [ply-copy] Never edit the original PLY.
- [scan-formats] Start from the original PLY; convert any other format once, beside the project.

### `lessons/delivery.md`: delivery and versions
- [youtube] YouTube upload spec.
- [versions] Every change after approval is a new version.
- [version-names] High-res files carry their version.
- [encode-dupes] Re-encodes repeat near-still frames.
- [subs-ref] Check a subtitled high-res file against the clean one.

### `lessons/sound.md`: the sound bed
- [steps-pitchless] Footsteps must be pitchless thuds.
- [sandpaper] No sole scuffs, and a quiet rustle.
- [surface] Take the floor material from the splats.
- [reverb] Use diffuse reverb only.
- [dead-air] No dead air under a voiceover.
- [sidechain-tail] ffmpeg's `sidechaincompress` stops early.
- [place-sound] A change of place has to be heard in the balance, not only in the content.
- [audio-length] The audio must be as long as the picture.

### `lessons/voice.md`: voiceover, subtitles and branding
- [elevenlabs] ElevenLabs is the voice, Kokoro the fallback.
- [script-sources] Every claim in the script is sourced.
- [whisper] Whisper-check every take.
- [accent] An accent can drift on a single line.
- [subs-style] Subtitles are a low-profile yellow.
- [subs-fringe] A red fringe in the Windows viewer doesn't show on YouTube.
- [retime] When the walk changes after the voice is approved, re-time it; don't regenerate.
- [card-fit] The end card has to hold the spoken sign-off.
- [brand-research] Build titles and cards on the real identity of the place or organization (`story.md` 9).
- [brand-layer] Branding is its own alpha layer.

### `lessons/places.md`: films of several places (places and portals)
- [unfold] A second place is just more of the world.
- [place-layers] Draw the places as layers, and make the disc one-sided.
- [portal-through] The place changes only when the lens passes through the open disc.
- [pure-time] Every effect is a closed-form function of the frame's time.
- [glow-key] Glow by a key above white, and measure that nothing else trips it.
- [place-survey] Survey every place on its own, then join them.
- [hf-places] HyperFrames draws a portal film as Remotion does.

### `lessons/effects.md`: effects (a place turned into something else)
- [fx-built-snow] Check snow depth at the crosswalk and cover at the door.
- [fx-idle] An effect that is not at work changes nothing, exactly.
- [fx-shrink-first] Shrink a splat before you move it.
- [fx-coherent] Move the place as one thing, not each splat by its own dice.
- [fx-light] A light keeps its color only if its strongest channel alone goes over the key.
- [fx-pick] Pick by more than color.
- [fx-normal-sign] A splat's thin axis has no sign.
- [fx-far-field] Whatever an effect opens, something shows through.
- [fx-meter] Meter the exposure without the effects.
- [fx-precision] Splat positions are 16-bit unless the scene asks for more.
- [fx-layers] An effect's own splats belong to a place.
- [fx-cue-check] A cue that is not a number passes every comparison.
- [fx-hash] One random number, one job.
- [ref-look] A perfect match with a reference picture's numbers is a flat filter.
- [fx-exports] `src/blocking.ts` must export `EFFECTS` and `FX_LOOK`, even when empty.
- [save-splat] Bake an effect with the shader's own text, not with a second copy of it.

### `lessons/graphics.md`: graphics inside the scan
- [gfx-depth] Draw the objects opaque, writing depth, before the splats.
- [gfx-idle] No items, no change, exactly.
- [gfx-facts] Names and numbers on screen come from the user or from a measurement.
- [gfx-ground] Lay a route on the ground's own shape, from its center and both edges.
- [gfx-look] A flat vector panel reads as an overlay; paint, grain, light and a mount make it an object.
- [gfx-led] A display that belongs to the place reads as real where a designed plate reads as added.
- [gfx-cutout] After multiplying grain over cut-out letters, put their alpha back.
- [gfx-font] Canvas text: load the font yourself and prove a face is loaded; a stretch goes in the shorthand.
- [gfx-engines] The same items in both Spark engines: the walk matches exactly, the graphics to a hair.
- [gfx-contact] Measure whether a piece touches at every mounting point, square to the surface.
- [gfx-module-name] Do not name a module like a component beside it.
- [gfx-shutter] Averaging several renders of one frame: blend One/One, not three's additive blending.

### `lessons/engines.md`: the core and its engine adapters
- [same-frames] Prove a renderer refactor with identical frames.
- [engine-track] Every engine draws from one sampler.
- [win-prio] On Windows, keep the render's browser out of background scheduling.
- [rm-gpu] Stop a Remotion render when headless Chrome falls back to a software renderer.
- [rm-sort] Remotion captures the finished Radix frame. Older Spark projects stop on an unsettled sort.
- [review-window] Radix uses the fully sorted frame for playback and pause. Spark can play with an older sort until paused.
- [shared-engine] One engine install per machine; a project links to it, one link per package.
- [project-disk] A project keeps only what cannot be made again; the rest has a clean command.

### `lessons/hyperframes.md`: the HyperFrames engine
- [hf-timers] HyperFrames freezes the page's timers and clock during a render; a sort that reads the GPU needs real ones.
- [hf-gpu] `--start` / `--end` render on a software GPU without saying so.
- [hf-sort] Older Spark projects count the frames whose sort did not settle. The count must be zero.
- [hf-telemetry] Turn HyperFrames' telemetry off for every command.
- [hf-pin] Pin HyperFrames to an exact version.
- [hf-track] The page draws the track, not the walk.
- [hf-match] HyperFrames and Remotion draw the same picture, pixel for pixel.
- [hf-workers] Time per frame, and what PNG frames cost.
- [hf-browser] HyperFrames brings its own Chrome and keeps state outside the project.

### `lessons/playcanvas.md`: the PlayCanvas engine
- [pc-sort] PlayCanvas's GPU sort does not repeat, and its CPU sort answers a frame late.
- [pc-settings] Turn off everything that makes a frame depend on the frames before it.
- [pc-gamma] Tone mapping off, and splats blend gamma-encoded.
- [pc-webgl2] Render with WebGL2, so the phone's shaders stay one copy.
- [pc-white] A scan can hold colors above white; decide where they stop.
- [pc-radius] PlayCanvas caps a splat's on-screen radius at 1024 px, whatever the render size.
- [pc-dof] Depth of field goes into PlayCanvas's splat shader; its post-process one is a different look.
- [pc-places] Sort visible portal splats where the shader draws them.
- [pc-sky] A place's sky file is drawn with its capture, as the Spark engines draw it.
- [pc-fx] Sort moving effect splats and procedural clouds where the shader draws them.
- [pc-gfx] Graphics inside the scan: unlit, opaque, depth-writing meshes, built from the core's plan.
- [pc-gpu] The headless Chrome must be given the hardware GPU.
- [pc-pin] Pin PlayCanvas and puppeteer to exact versions.
- [pc-transport] Hand frames from the page to Node over a WebSocket.
- [pc-match] How close PlayCanvas comes to the Spark engines.
- [pc-speed] Time per frame.
