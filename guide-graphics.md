# Graphics inside the scan

A graphic stands inside the capture instead of lying on top of the video: real things pass in front of it, and the
phone's lens, exposure and motion blur treat it like the scan. Add graphics only after the walk is approved
(Stage 2). This page is the whole path for adding a Library piece; use
[guide-graphics-reference.md](guide-graphics-reference.md) for new designs, fitting details, the
[place-sheet brief](guide-graphics-reference.md#place-sheet) and failures the helper names. Paint, arrows, alternate
route designs and fitting need Radix on WebGPU (Remotion or HyperFrames); PlayCanvas draws the original six designs
only.

## Kinds

| Kind | What it is | User must say | Key helper flags |
|---|---|---|---|
| `arrow` | hovering arrow (`foldedMetal`, `lightTube`, `chevronEdge`) | target only if overriding the next turn | optional `--design`, `--target <u,v>` or `--target-note <N>` |
| `route` | ground path (`ribbon`, `chevronLane`, `lightPath`, `paintedLane`) | length or endpoint | `--design`, `--along-walk <m>`, `--to <u,v>` or `--to-note <N>` |
| `paint` | ground lettering and arrows (`thermoplastic`, `sprayStencil`, `lightStrip`, `chalk`) | exact words and/or glyph (`left`, `right`, `straight`, `uturn`) | `--design`, `--text`, `--glyph`, `--along-walk <m>`, `--to <u,v>` or `--to-note <N>` |
| `dimension` | banded pole from ground to measured top with a counting plate | caption words | `--text "<words>"` |
| `title` | large letters standing on and rising from the ground | title words | `--text "<words>"` |
| `sign` | plate hung from the ceiling or a beam (`classic`, `lightbox`, `enamel`) | exact words; the note must sit under something to hang from | `--design`, `--text "<words>"` |
| `label` | plate beside an object (`classic`, `callout` with a glowing dot, `placard` on a post) | one or two lines of words; pin the note on the object itself | `--design`, `--text "<line>"` (twice for a second line), `--post` |
| `neon` | glowing tubes on a wall: words, or an arrow, heart or star (`glassTube`, `ledFlex`, `bareTube`) | exact words or a shape (`arrowLeft`, `arrowRight`, `arrowUp`, `heart`, `star`); the note must be pinned on the wall itself | `--design`, `--text "<words>"` or `--glyph <shape>` |
| `board` | flip-dot sign, split-flap departure board or flip-disc wall that flips to its words or a shape (`flipDot`, `splitFlap`, `discWall`) | exact words, one line per row; on the wall when the note is pinned on one, else hung from a ceiling or beam within 2 m above it; `discWall` is 4.2 x 2.1 m by default and wants a wide wall | `--design`, `--text "<line>"` (once per line), `--mount wall\|hang` |
| `blade` | sign standing out from a wall on a bracket, face square to it, reading from both sides (`enamelShop`, `lightbox`, `wroughtIron` swings, `edgeLit`) | one or two lines of words; pin the note on the wall itself | `--design`, `--text "<line>"` (twice for a second line) |
| `pylon` | totem on the ground that rises out of it (`transitEnamel`, `parkTimber`, `glassSteel`, `digital` screen) | the words, a line each, and which way each arrow points; pin the note on the ground where it stands | `--design`, `--text "<line>"` per line, `--glyph left\|right\|up\|none` per line |
| `ticker` | scrolling LED band between two notes (`classic` amber, `fullColor`, `newsCrawl` with a label block) | the message; pin one note at each end on the structure | `--to-note B`, `--design`, `--text "<message>"` (newsCrawl: the first of two lines is its label) |

Run `node scripts/gfx-add.mts --fields <kind>` to print a kind's fields with defaults.

## Steps

1. **Ask for words and numbers.** Ask the user for every word, caption or number that will show on screen, and for
   the spot if a note has a null `point`. Read the project's `README.md` Scene notes only if you need space context.
2. **Run the helper once for all notes.** Each `--note` starts a new piece and needs its own `--kind`.
   Use `--target-note <N>` to aim an arrow at another pin or `--to-note <N>` to end a path there.

   ```
   node scripts/gfx-add.mts --note <N> --kind <kind> [--design <id>] [--text "<words>"] [--glyph <name>] [--along-walk <m> | --to <u,v> | --to-note <N>] [--target <u,v> | --target-note <N>] [--t0 <s>]
   ```

   Example (Chambers Street):

   ```
   node scripts/gfx-add.mts --note 1 --kind arrow --note 2 --kind route --design paintedLane --along-walk 6
   ```

   Pieces are named `note<N>-<kind>` (rerunning replaces that piece). The helper checks the engine and
   `src/place.json`, measures ground and surface quality, writes `src/gfxItems.ts`, checks framing, letter height,
   occlusion and ground area, and renders one contact sheet at `tools/out/gfx/sheet.jpg`. It prints about six lines
   per piece plus the sheet path. Give the Bash call a 10-minute timeout (600000 ms) and never poll. Pass
   `--no-stills` to skip stills. In older projects, add `    // gfx-add: new entries go above this line` inside `items: [` when prompted, then rerun.
   If a ground piece projects too small to read from the level camera, offer a raised design or a camera glance down.
3. **Look at the contact sheet.** Open `tools/out/gfx/sheet.jpg` once and answer the questions
   below for each piece, in at most about 60 words per piece.
4. **Adjust and re-render.** Use `--fields <kind>` to see field names, then rebuild a written piece with
   `node scripts/gfx-add.mts --set <piece>.<field>=<value>` (e.g. `--set note2-route.lane=0.8`); it rebuilds,
   rechecks and re-renders stills. After a direct edit (such as lowering `light` in `src/gfxItems.ts` when a piece
   is too bright), run `node scripts/gfx-add.mts --stills-only` to re-render the sheet. To recheck light, delete
   `tools/out/gfx/light-checked.json` first. Keep each piece where the user pinned it. When the helper warns (the walk
   passes close, something covers it, it may not read), report the warning and offer the fix; do not move, resize or
   retime a piece without asking.
5. **Report and update `STATE.md`.** Report what was added, the helper's checks and your look at the sheet in a few
   lines, and update `STATE.md`. Before sending a full render, the review and engine rows in `SKILL.md` apply again.

## Questions for the contact sheet

For each piece on `tools/out/gfx/sheet.jpg`:

- Does it read?
- Does it sit in the place (anchored, right scale, matching light)?
- Is anything covering it while it is read (covered in passing is fine)?
- On light tiles (first piece of a project, and self-lit designs), is it brighter than real surfaces beside it?

Do not suggest new designs.

## No note, or a new design

- **No note:** run `node scripts/gfx-add.mts --at <u,v> --t0 <s> --kind <kind> --dry-run` (with any piece flags). It prints
  the entry and an estimate without writing anything; give the user the estimate before going on.
- **A new design:** building a new design outside the Library is the expensive path (the LED ticker took roughly
  120k-590k tokens). Say so and give an estimate before starting, then use
  [guide-graphics-reference.md](guide-graphics-reference.md).

## Rules for this path

- Words and numbers come from the user or a measurement (`[gfx-facts]`).
- Capitals must be at least 18 px while read.
- Covered while read is a fault; covered in passing is the point (`[gfx-depth]`).
- No brighter than real surfaces beside it (`[gfx-look]`). The graphics-on/off light check runs once per project,
  except self-lit designs (`lightTube` arrow, `lightStrip` paint, `lightbox` sign), which keep it per piece.
- The place sheet (`src/place.json`) is made once per project (`python -I tools/placesheet.py`, then
  [guide-graphics-reference.md#place-sheet](guide-graphics-reference.md#place-sheet)). Without its descriptive part,
  the helper uses the kind's default design and says so.
