# Graphics inside the scan

A graphic stands inside the capture: real things pass in front of it; the phone's lens, exposure and motion blur
treat it like the scan. Add graphics only after the walk is approved (Stage 2). Library pieces are only for a film of
one capture (the helper refuses a film of several places). This page is the whole path for a Library piece;
[the reference](guide-graphics-reference.md) covers new designs and fitting. Fitting and every design but the
original six need Radix on WebGPU (Remotion or HyperFrames); PlayCanvas draws only those six.

## Kinds

| Kind | What it is | User must say | Helper flags |
|---|---|---|---|
| `arrow` | hovering arrow (`foldedMetal`, `lightTube`, `chevronEdge`) | target only if overriding the next turn | `--target <u,v>` or `--target-note <N>` |
| `route` | ground path (`ribbon`, `chevronLane`, `lightPath`, `paintedLane`) | length or endpoint | `--along-walk <m>`, `--to <u,v>` or `--to-note <N>` |
| `paint` | ground lettering and arrows (`thermoplastic`, `sprayStencil`, `lightStrip`, `chalk`) | exact words and/or glyph (`left`, `right`, `straight`, `uturn`) | `--text`, `--glyph`, an end as for `route` |
| `dimension` | banded pole from ground to measured top with a counting plate | caption words | `--text` |
| `title` | large letters rising from the ground | title words | `--text` |
| `sign` | plate hung from the ceiling or a beam (`classic`, `lightbox`, `enamel`) | exact words; pin the note under something to hang from | `--text` |
| `label` | plate beside an object (`classic`, `callout` with a glowing dot, `placard` on a post) | one or two lines of words; pin the note on the object | `--text` per line, `--post` |
| `neon` | glowing wall tubes (`glassTube`, `ledFlex`, `bareTube`) | exact words or a shape (`arrowLeft`, `arrowRight`, `arrowUp`, `heart`, `star`) | `--text` or `--glyph <shape>` |
| `board` | board flipping to words or a shape (`flipDot`, `splitFlap`, `discWall`) | exact words, a line per row; on the wall it is pinned on, else hung from up to 6 m overhead; `discWall` (4.2 x 2.1 m) needs a wide wall | `--text` per line, `--mount wall\|hang` |
| `blade` | sign on a bracket from a wall, read from both sides (`enamelShop`, `lightbox`, `wroughtIron` swings, `edgeLit`) | one or two lines of words | `--text` per line |
| `pylon` | totem rising from the ground (`transitEnamel`, `parkTimber`, `glassSteel`, `digital`) | words a line each, each arrow's way; pin the note on the ground | `--text` per line, `--glyph left\|right\|up\|none` per line |
| `marquee` | bulb letters on a wall that come on, then chase (`theater`, `carnival`, `cagedIndustrial`) | exact words | `--text` |
| `screen` | the user's clip or picture on a screen (`ledWall`, `bezel`, `crtStack`); it lights the scan | which clip or picture (never committed); mounted as a `board`; 1.6 m wide unless told | `--src <clip or image>`, `--mount wall\|hang`; `--set <piece>.loop=true` loops it |
| `ticker` | scrolling LED band between two notes (`classic`, `fullColor`, `newsCrawl` with a label) | the message; pin one note at each end on the structure | `--to-note B`, `--text` (newsCrawl: line one is its label) |

Pin a `neon`, `blade` or `marquee` note on the wall. `node scripts/gfx-add.mts --fields <kind>` prints a kind's
fields (defaults where set).

## Steps

1. **Ask for words and numbers:** every word and number shown, and the spot if a note's `point` is null.
2. **Run the helper once for all notes.** Each `--note` starts a new piece and needs its own `--kind`.
   `--target-note <N>` aims an arrow at another pin; `--to-note <N>` ends a path there.

   ```
   node scripts/gfx-add.mts --note <N> --kind <kind> [--design <id>] [--text "<words>"] [--glyph <name>] [--along-walk <m> | --to <u,v> | --to-note <N>] [--target <u,v> | --target-note <N>] [--t0 <s>]
   ```

   Paint: the pin starts the strip; the words sit centred halfway along it, across the walk, facing the walker.
   Pieces are named `note<N>-<kind>` (a rerun replaces it). A piece placed with `--at` is named `at<N>-<kind>` with
   the lowest free N; rerunning `--at` adds another piece, so change a written one with
   `--set at<N>-<kind>.<field>=<value>`. The helper checks the engine and `src/place.json`, measures, writes
   `src/gfxItems.ts`, checks framing, letter height, occlusion and ground area, and renders a contact sheet. Give the
   Bash call a 10-minute timeout; never poll. `--no-stills` skips stills.
   A film made before the helper has no `scripts/gfx-add.mts`: `tools/engine_sync.py` adds it but moves a Spark film
   to Radix, so ask the user first. In older projects, add the line the helper prints inside `items: [`, then rerun.
   If it warns the walk is not approved, stop until `STATE.md` records it; if it warns of placeholder brand colours,
   ask the user for one. On exit 1, pieces with report lines are still in `src/gfxItems.ts` (a `FAIL` is for step 4); a failed pin
   or engine check writes nothing; an unmeasured piece says why on stderr: ask the user for another pin, a
   smaller piece or the `--ground <m>` it offers, never a guessed height.
   A ground piece too small to read: offer a raised design or a glance down (`pathLow` in `LOOKS`: a walk change
   the user approves again, in a new version).
3. **Look at the contact sheet.** Open `tools/out/gfx/sheet.jpg` once and answer the questions
   below for each piece in about 60 words. Open `tools/out/gfx/placement.jpg` too when the report warns that a piece
   floats, is sunk, overhangs or has a point with no surface, and after a hand edit or a `--set` that moves a piece.
4. **Adjust and re-render.** Rebuild with `node scripts/gfx-add.mts --set <piece>.<field>=<value>`; it re-renders
   stills. After a hand edit to `src/gfxItems.ts`, `node scripts/gfx-add.mts --stills-only` re-renders the sheet. To recheck light, delete
   `tools/out/gfx/light-checked.json` first. Keep each piece where the user pinned it. When the helper warns, report it
   and offer the fix; never move, resize or retime a piece unasked.
5. **Report and update `STATE.md`.** Briefly report what was added, the helper's checks and your sheet look.
   Before a full render, the review and engine rows in `SKILL.md` apply again; after a large or self-lit
   piece, run the metering render and `tools/exposure.py` again.

## Contact sheet questions

- Does it read?
- Does it sit in the place (anchored, right scale, matching light)?
- Is anything covering it while it is read?
- On light tiles (a project's first piece, self-lit designs), is it brighter than real surfaces beside it?

## No note, or a new design

- **No note:** run `node scripts/gfx-add.mts --at <u,v> --t0 <s> --kind <kind> --dry-run` (with any piece flags). It prints
  the entry and an estimate and writes nothing; give the user the estimate first.
- **A new design** outside the Library is the expensive path (the LED ticker took 120k-590k tokens): estimate first,
  then use [the reference](guide-graphics-reference.md).

## Rules for this path

- Words and numbers come from the user or a measurement (`[gfx-facts]`).
- Capitals must be at least 18 px while read, from the piece's front.
- Covered while read is a fault; covered in passing is the point (`[gfx-depth]`).
- No brighter than real surfaces beside it (`[gfx-look]`). The graphics-on/off light check runs once per project,
  but per piece for self-lit designs (any that light the scan).
- The place sheet (`src/place.json`) is made once per project (`python -I tools/placesheet.py`, then
  [its brief](guide-graphics-reference.md#place-sheet)). Without its descriptive part, the helper uses the kind's
  default design and says so.
