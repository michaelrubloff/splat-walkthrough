# Showpieces: graphics made of the scan, light and movement

A showpiece is the moment a short vertical clip is built on. It is added from a pinned note like any Library piece:
[the graphics guide](guide-graphics.md) has the steps and rules, and this page only what differs. Radix on WebGPU only
(Remotion or HyperFrames).

**Not in the helper yet.** `node scripts/gfx-add.mts` refuses each kind marked "not yet" below. Say so if a user asks
for one, and offer a Library piece in its place: a `marquee` or `neon` for a word, a `ticker` for movement. Never write
one into `src/gfxItems.ts` by hand: nothing would check its place, its size or its source.

## Kinds

| Kind | What it is | User must say | Helper flags | Added |
|---|---|---|---|---|
| `gather` | a word, an arrow or a logo made of the scan's own splats, which leave their place and go home at the end | the words, shape or logo; whether the place gives up its splats | `--text` per line, `--glyph <shape>` or `--logo <file>`; `--source-note <N>` | not yet |
| `projection` | a picture in light thrown on real walls and floors, bending round corners as the camera moves | the words, shape or logo | `--text`, `--glyph` or `--logo` | not yet |
| `flock` | birds that take off from a ledge and sweep past | where they start and where they go | `--to-note <N>` | not yet |
| `swarm` | points of light that form shapes or words; it needs dusk or night | the words, shapes or logo | `--text`, `--glyph` or `--logo` | not yet |

- `--source-note` pins where in the scan a gathered word's splats come from.
- `--glyph` names a shape: `arrow`, `heart`, `star` or `ring`.

## Logos

Use only the user's own file, unchanged: a `.png`, `.webp` or `.svg` of the logo on a transparent background. The helper
copies it to `public/logos/<piece>`, which git ignores: a logo is never committed. Show one still with a client's
logo and get a yes before any clip.

## Contact sheet questions

- Does it read in 9:16, at once and with the sound off?
- Does it belong to the place?
- Is anything real in front of it while it is read?
- Is it worth the first second of a clip?
