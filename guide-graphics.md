# Graphics inside the scan

A graphic stands inside the capture, not on top of the video: real things pass in front of it, and the
phone's lens, exposure and motion blur treat it like the scan. Add graphics only after the walk is approved
(Stage 2). This page is the whole path for adding a Library piece; use
[guide-graphics-reference.md](guide-graphics-reference.md) for new designs, fitting, the
[place-sheet brief](guide-graphics-reference.md#place-sheet) and failures the helper names. Paint, arrows, alternate
route designs and fitting need Radix on WebGPU (Remotion or HyperFrames); PlayCanvas draws the original six only.

## Kinds

| Kind | What it is | User must say | Key helper flags |
|---|---|---|---|
| `arrow` | hovering arrow (`foldedMetal`, `lightTube`, `chevronEdge`) | target only if overriding the next turn | optional `--design`, `--target <u,v>` or `--target-note <N>` |
| `route` | ground path (`ribbon`, `chevronLane`, `lightPath`, `paintedLane`) | length or endpoint | `--design`, `--along-walk <m>`, `--to <u,v>` or `--to-note <N>` |
| `paint` | ground lettering and arrows (`thermoplastic`, `sprayStencil`, `lightStrip`, `chalk`) | exact words and/or glyph (`left`, `right`, `straight`, `uturn`) | `--design`, `--text`, `--glyph`, an end as for `route` |
| `dimension` | banded pole from ground to measured top with a counting plate | caption words | `--text "<words>"` |
| `title` | large letters standing on and rising from the ground | title words | `--text "<words>"` |
| `sign` | plate hung from the ceiling or a beam (`classic`, `lightbox`, `enamel`) | exact words; the note must sit under something to hang from | `--design`, `--text "<words>"` |
| `label` | plate beside an object (`classic`, `callout` with a glowing dot, `placard` on a post) | one or two lines of words; pin the note on the object | `--design`, `--text "<line>"` (twice for a second line), `--post` |
| `neon` | glowing wall tubes: words, or an arrow, heart or star (`glassTube`, `ledFlex`, `bareTube`) | exact words or a shape (`arrowLeft`, `arrowRight`, `arrowUp`, `heart`, `star`); pin the note on the wall | `--design`, `--text "<words>"` or `--glyph <shape>` |
| `board` | flip-dot, split-flap or flip-disc board flipping to words or a shape (`flipDot`, `splitFlap`, `discWall`) | exact words, one line per row; on the wall if pinned on one, else hung from something up to 6 m over the floor; `discWall` (4.2 x 2.1 m) wants a wide wall | `--design`, `--text "<line>"` (per line), `--mount wall\|hang` |
| `blade` | sign on a bracket from a wall, readable from both sides (`enamelShop`, `lightbox`, `wroughtIron` swings, `edgeLit`) | one or two lines of words; pin the note on the wall | `--design`, `--text "<line>"` (twice for a second line) |
| `pylon` | totem rising from the ground (`transitEnamel`, `parkTimber`, `glassSteel`, `digital`) | words a line each, each arrow's way; pin the note on the ground | `--design`, `--text` per line, `--glyph left\|right\|up\|none` per line |
| `marquee` | bulb letters on a wall (`theater`, `carnival` painted wood, `cagedIndustrial` steel); they come on, then chase | exact words; pin the note on the wall | `--design`, `--text "<words>"` |
| `screen` | the user's clip or picture on an LED wall, a bezel display or a CRT stack (`ledWall`, `bezel`, `crtStack`); it lights the scan | which clip or picture (never in the repository); mounted as a `board`; 1.6 m wide unless told | `--src <clip or image>`, `--design`, `--mount wall\|hang`; `--set <piece>.loop=true` loops it |
| `ticker` | scrolling LED band between two notes (`classic`, `fullColor`, `newsCrawl` with a label) | the message; pin one note at each end on the structure | `--to-note B`, `--design`, `--text "<message>"` (newsCrawl: line one is its label) |

`node scripts/gfx-add.mts --fields <kind>` prints a kind's fields with defaults.

## Steps

1. **Ask for words and numbers.** Ask for every word and number shown on screen, and for
   the spot if a note has a null `point`.
2. **Run the helper once for all notes.** Each `--note` starts a new piece and needs its own `--kind`.
   Use `--target-note <N>` to aim an arrow at another pin or `--to-note <N>` to end a path there.

   ```
   node scripts/gfx-add.mts --note <N> --kind <kind> [--design <id>] [--text "<words>"] [--glyph <name>] [--along-walk <m> | --to <u,v> | --to-note <N>] [--target <u,v> | --target-note <N>] [--t0 <s>]
   ```

   Paint: the pin starts the strip; the words sit centred halfway along it, across the walk, facing the walker.
   Pieces are named `note<N>-<kind>` (a rerun replaces it). The helper checks the engine and
   `src/place.json`, measures ground and surface, writes `src/gfxItems.ts`, checks framing, letter height,
   occlusion and ground area, and renders one contact sheet at `tools/out/gfx/sheet.jpg`. It prints about six lines per piece and the sheet path. Give the Bash call a 10-minute timeout; never poll.
   `--no-stills` skips stills. In older projects, add `    // gfx-add: new entries go above this line` inside `items: [` when prompted, then rerun.
   A ground piece too small to read: offer a raised design or a glance down.
3. **Look at the contact sheet.** Open `tools/out/gfx/sheet.jpg` once and answer the questions
   below for each piece in about 60 words.
4. **Adjust and re-render.** Use `--fields <kind>` for field names, then rebuild with
   `node scripts/gfx-add.mts --set <piece>.<field>=<value>`; it re-renders stills. After a direct edit (such as lowering `light` in `src/gfxItems.ts`), run `node scripts/gfx-add.mts --stills-only` to re-render the sheet. To recheck light, delete
   `tools/out/gfx/light-checked.json` first. Keep each piece where the user pinned it. When the helper warns, report it and offer the fix; never move, resize or
   retime a piece without asking.
5. **Report and update `STATE.md`.** Report what was added, the helper's checks and your sheet look briefly; update `STATE.md`. Before a full render, the review and engine rows in `SKILL.md` apply again.

## Questions for the contact sheet

For each piece:

- Does it read?
- Does it sit in the place (anchored, right scale, matching light)?
- Is anything covering it while it is read?
- On light tiles (a project's first piece, self-lit designs), is it brighter than real surfaces beside it?

## No note, or a new design

- **No note:** run `node scripts/gfx-add.mts --at <u,v> --t0 <s> --kind <kind> --dry-run` (with any piece flags). It prints
  the entry and an estimate without writing anything; give the user the estimate first.
- **A new design** outside the Library is the expensive path (the LED ticker took 120k-590k tokens): estimate first,
  then use [guide-graphics-reference.md](guide-graphics-reference.md).

## Rules for this path

- Words and numbers come from the user or a measurement (`[gfx-facts]`).
- Capitals must be at least 18 px while read, from the piece's front.
- Covered while read is a fault; covered in passing is the point (`[gfx-depth]`).
- No brighter than real surfaces beside it (`[gfx-look]`). The graphics-on/off light check runs once per project,
  except self-lit designs (`lightTube` arrow, `lightStrip` paint, `lightbox` sign), which keep it per piece.
- The place sheet (`src/place.json`) is made once per project (`python -I tools/placesheet.py`, then
  [guide-graphics-reference.md#place-sheet](guide-graphics-reference.md#place-sheet)). Without its descriptive part,
  the helper uses the kind's default design and says so.
