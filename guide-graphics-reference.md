# Graphics inside the scan (experimental)

Part of the splat-walkthrough process. `SKILL.md` has the stages, "Working habits" and the rules this file
refers to; read this file only when the film needs it.

A sign, a label, a measurement, a title, a route or an LED ticker can stand IN the place instead of lying on top of the video: it
holds its spot as the walker moves, real things in the scan pass in front of it, and the phone's lens, exposure and
motion blur treat it like everything else. Remotion and HyperFrames draw these items with Radix.
In the earlier tests on two scans with Spark, the same items matched across both adapters to within
3 levels in a few hundred pixels. The `playcanvas` engine draws the original six designs from the same item file:
on one street scan, a route, two labels, a dimension, a sign, a title
and an LED ticker stood in the same place at the same size, with the same text, hiding, animation, power-on flicker
and dead LEDs as in Remotion (`[pc-gfx]`). Not for films of several places. A film with no
items renders exactly as it always did, in every engine (`[gfx-idle]`).

| Kind | What it is | It needs |
|---|---|---|
| `sign` | a plate hung on two rods (or chains) from a structure overhead; it swings down and its letters rise. Designs `classic`, `lightbox` (backlit, lights the scan) and `enamel` (chipped plate on chains); `rods` picks rods or chains | the top edge's center, a size, the text, the height it hangs from |
| `label` | a plate pinned to a real object by a rod, or standing on its own post. Designs `classic`, `callout` (floating panel, leader line and a glowing dot that lights the scan) and `placard` (museum placard on a slanted post; needs `post`) | the plate's center and size, one or two lines, and the anchor point on the object (or the ground height for a post) |
| `neon` | glowing tubes on a wall forming a word (single-stroke letters), an arrow, a heart or a star; they strike on with a stutter and arrows chase. Designs `glassTube` (glass on a dark backing tray, tube ends bent back through it, a raceway), `ledFlex` (flex on clear acrylic on standoff bolts) and `bareTube` (bare glass on tall supports, electrode boots, GTO wire to a raceway); each stands at least 0.08 m off the wall and lights the scan | `at` and `normal` (a note measures the wall), `text` or `shape`, optional `color`, `cap`, `chase` |
| `board` | a flip-dot sign, a split-flap departure board or a flip-disc wall that flips to its message in a wave from left to right (dots 0.08 s each, flaps 0.06 s a step from blank); it wakes within 6 m, or flips at its t0 where the walk never surely comes that near. Designs `flipDot` (yellow on black, 56 x 14), `splitFlap` (one flap module per character, 20 across, a row for each line) and `discWall` (two colors, 64 x 32, words or a shape); no design is lit from within. `mount` is `wall` (on rails at least 0.08 m off the wall) or `hang` (on rods from what is overhead) | `at`, `mount` with `normal` (a note measures the wall) or `hangTo` and `faceToward`, `message` (a line each), optional `cols`, `rows` and `scale` (the whole board, to make its letters read) |
| `blade` | a sign standing out from a wall on a bracket, its face square to the wall so it reads from both sides; the bracket swings out from the wall to 90 degrees over 0.9 s with a damped settle, then a lit sign strikes on. Designs `enamelShop` (enamel plate on rings under a scrolled iron bracket), `lightbox` (double-sided lit box on flat straps; lights the scan), `wroughtIron` (flat-bar frame hung from a square bar; sways `swing` degrees, 3 by default) and `edgeLit` (acrylic panel with etched lettering lit from its lower edge; lights the scan); only the bracket plate touches the wall, and everything else stands at least 0.08 m off it | `at` and `normal` (a note measures the wall), `text`, optional `sub`, `out`, `w`, `h`, `swing`; a note grows `w`, `h` and `out` so the words read from where it was pinned |
| `marquee` | bulb letters on a wall in capitals (a stroke font thickened into letters); each letter comes on in turn (0.25 s), then the bulbs chase (6 a second by default). At most 2,000 bulbs. Designs `theater` (channel letters, a lit acrylic face on a metal return, standing in a marquee box with a brass rim and a ring of bulbs), `carnival` (painted wooden letters with a drop shadow on a painted board on blocks, colored bulbs along every stroke) and `cagedIndustrial` (steel letters on pipe standoffs between two pipe rails, a caged bulb along every stroke); each stands well over 0.08 m off the wall and lights the scan with one warm light. A bulb is a socket, a glass envelope and a glowing filament; a default piece costs 10, 11 and 9 draw calls | `at` and `normal` (a note measures the wall), `text`, optional `cap` (0.6 m), `chase`, `bulbColor` |
| `screen` | a screen on real structure playing the user's own clip frame-exact (`gfx-add --src` runs `tools/screenframes.py` at the film's rate into the git-ignored `public/screens/<piece>/`; a picture is a one-frame clip). It powers on in 0.6 s from t0 (LED modules wake in a sweep, a backlight fades up, CRTs open from a line); the clip runs from t0 + 0.6 s and holds its last frame, or loops. Designs `ledWall` (6 mm pixels in 0.192 m modules, seams, cabinets on rails), `bezel` (a display, its backlight blooming; a ceiling pole when hung) and `crtStack` (six CRTs, 3 x 2, curved glass and scanlines, on a steel rack); each lights the scan with the mean color of the frame on show. `mount` is `wall` (at least 0.08 m off the wall) or `hang` | `at`, `mount` with `normal` (a note measures the wall) or `hangTo` and `faceToward`, `w` (default 1.6 m), optional `h` (the clip's shape), `src`, `loop` |
| `dimension` | a banded pole from the ground to a measured height, and a plate that counts up to the value | a point, the ground and the top measured there, a caption |
| `title` | large letters standing on the ground, rising out of it one by one | a point, the ground height, the lines, the capital height |
| `route` | a ribbon, raised chevrons, floor lights or a painted lane along a line | the line's two ends and the ground measured under it |
| `paint` | lettering and directional arrows poured across the ground, with cutouts for covers and grates | the center, reading direction, measured ground from `roadsurface.py`, and words or glyphs |
| `arrow` | a hovering arrow that drops into view and turns toward its target | the hover point, measured ground height and a room point or `"nextTurn"` for the next waypoint |
| `pylon` | a wayfinding totem standing on the ground; it rises out of it over 1.2 s, its panels turn into place and its arrows pulse. Designs `transitEnamel` (enamel slab on a steel post, a color band, chipped corners), `parkTimber` (timber post in a steel shoe, a finger board a line pointed toward its arrow, routed lettering), `glassSteel` (glass fin in a steel frame, lettering and arrows printed as frit) and `digital` (steel cabinet and screen, white words and running chevrons, lights the scan). A note sizes the capitals to read from where it was pinned; on the first write, words that exceed the 1.4 m panel shrink capitals down to 24 px where read (never under 0.10 m), and rows whose font measures wider than planned are narrowed to fit | `at`, `ground`, `faceToward`, `lines`, optional `arrows` (one of `left`, `right`, `up`, `none` per line), `h`, `cap` |
| `ticker` | an LED band along a structure, its message scrolling in dot-matrix letters; it powers on module by module. Designs `classic` (amber), `fullColor` (RGB board; `{#rrggbb}` in the message colors what follows; its light follows the colors) and `newsCrawl` (backlit panel: a fixed `label` block at the left and a white crawl) | its two ends, its height, the message (with optional colored bullets) |

- **When:** after the walk is approved (Stage 2). The items ride on the approved motion; they never change it.
- **Ask first** what each one should say. Every name and every number on screen comes from the user or from a
  measurement in the scan; never name a thing from how it looks (`[gfx-facts]`).
- **The steps for each item:**
  1. Find the anchor in stills of the approved walk, and its place in the room frame: the README's Scene notes
     first, then `tools/locate.py`, the survey views and `tools/pick.py` for what they do not give.
     For a review-window note, anchor at the clicked `point` (`u`, `v`, `y`) and snap it to the measured ground,
     wall or structure. If `point` is null, ask the user where to place the item. `where` records the lens position
     and `t` is the moment.
  2. Measure it: `python -I tools/vclear.py <u> <v>` prints the ground and the underside of what is overhead at a
     point (measure two or three points on the same structure; they should agree to a few centimeters);
     `python -I tools/routeground.py U0,V0 U1,V1 --write` measures the ground under a route's line.
  3. Add the item to `src/gfxItems.ts` (`items`). `src/gfxPlan.ts` says what every field is; `EXAMPLE` in
     `gfxItems.ts` shows entries to copy from. Places are `u, v` in the room frame and `y` in meters above the
     floor; `t0` is the second of the film at which the item starts to draw itself; `faceToward` is where the walker
     stands while it reads.
  4. `node scripts/export-gfx.mts`: when each item draws, when it is wholly in frame, and how tall its capitals are
     on a 1080p frame (18 px is the least that reads). Then `python -I tools/gfxcover.py`: when something in the
     scan is in front of it. A column passing in front is the point of the exercise; text covered while it is meant
     to be read is not.
  5. Look at stills (1080p final: `debug.shots` in Remotion, `--frames <f>-<f> --png` in HyperFrames and
     PlayCanvas) while it draws, when it has finished, and where `gfxcover.py` says something is in front. Compare
     one with `noGfx` (`"noGfx": true` in the props, or `--debug-opts noGfx=true`) to judge the light: set `light` in
     `gfxItems.ts` so a plate is no brighter than real surfaces beside it (`[gfx-look]`).
  6. Before the full render, the two-still test (Working habits). Then send a preview (the usual 1080p render,
     checked with `tools/shotqa.py`) and take notes: "lower", "larger text", "bring it in later". Update `STATE.md`.
     Change the numbers, run step 4 again, look again.
- **Does it touch?** For each piece `gfx-add` measures the gap from its back, rods, post or pin to the scan: air is
  positive, sunk is negative, and past the limit (0.03 m, more on a rough surface) is a `WARNING`. It never moves the
  piece or changes the exit code: report the warning and offer the fix. `tools/out/gfx/placement.jpg` shows each piece as
  its outline over the frame (dashed where the scan covers it; paint, routes and the lowest 0.12 m of a standing piece
  are not tested for cover and are never dashed, so look at the stills), an enlarged crop, and a cut through the splats
  at its worst point with the gap as an orange bar. A red point has no captured surface near it: a rod in open air, or a
  hole in the scan. The outline is the piece's face drawn level: a hung piece can lean up to 2 degrees, a title's
  width is an estimate, and a neon's backing is not outlined. The gap is measured on the splats that placed the
  piece, so a new piece reads near zero at its middle (a wall piece about 0.01 m). It finds loose corners and rods,
  curved walls and the results of an edit; whether the piece is on the right object is for your eye `[gfx-contact]`.
- **A ticker** is the one to reach for when the user wants something that looks like it belongs to the place: a
  real display, not a caption. Only where it hangs is measured (two ends just clear of what it runs behind or under,
  and a height under the structure: `tools/vclear.py`); the message, the bullets' colors and the LED color are the
  user's. It is a long band, so `export-gfx.mts` counts it as in frame when a third of its length is, and judges
  its letters where they are nearest (`[gfx-led]`). Its two notes pinned on two faces of a corner (`wallat`'s normals
  more than 30 degrees apart) run it straight through the corner. It stays at the pins (ruling R23) and the helper
  warns, giving how far it must move out along the faces' bisector for its housing to clear each face by 0.08 m and
  the two `--set '<piece>.from=...' --set '<piece>.to=...'` that move it there; offer them to the user.
- **The look.** `textured: true` (the default) paints each plate with grain, uneven shading, a folded edge and
  screws, and softens its text a little, so it reads as an object in the place. Colors come from `src/brand.json`.
  The fonts are Google Fonts families named in `gfxItems.ts` (use the brand's); the graphics load them themselves,
  the same way in every engine, and the render stops rather than draw a fallback (`[gfx-font]`). Archivo and Source
  Sans 3 ship in `src/fonts/` and render offline; any other family is fetched at every render.
- **Every render:** the pop check as usual (`tools/shotqa.py` runs it); one frame rendered alone must be the frame
  of the full run (`[pure-time]`).
- **Depth of field.** Fitted items share the scan's focus. With the original unfitted designs, the default
  depth of field blurs only the scan (`[gfx-look]`). PlayCanvas's `--dof post` also blurs the items by depth.
- **What it does not do yet:** films of several places; sound for the items; autofocus on an item (focus reads the
  capture as it is). The metering pass sees the items: after adding a large bright one, run the exposure step again.
  Untested in `playcanvas`: see-through or glowing parts.

## Choosing a design

In the review Library, open **Graphics** and search by family, design name, ID or material. Set the item's
`design` to that ID. For a route, `ribbon` is the original. `chevronLane` drops raised chevrons in sequence,
`lightPath` lights floor dots spaced by `dot` meters, and `paintedLane` draws a strip `lane` meters wide.

On a real street, run `python -I tools/roadsurface.py U0,V0 U1,V1 --name crossing --half 0.9` along the route.
Size `--half` for half the widest piece (including a fitted arrowhead) plus 0.30 m. In `src/gfxItems.ts`, add
`import routeGround from "./generated/paint_crossing.json" with { type: "json" };` and set `ground: routeGround`.
Fitted routes use this grid for height and light. When both inputs are present, its heights take precedence over `h`/`step`.

Run `python -I tools/placesheet.py`, then give the scouting stills to the side agent using the
[place-sheet brief](#place-sheet). To shortlist designs, load `src/kinds/designs.ts` and call
`rankDesigns(kind, place, treatments)` from `src/gfxDesign.ts`. It ranks matches for era, setting, materials
and treatments, highest first. A design's wear and variation repeat from the project and item names.
Set `seed` to carry the same variation across renames. An original item's default design, whether named or omitted,
keeps its original seed.

When upgrading a film, `tools/engine_sync.py` keeps its authored `src/gfxItems.ts`. Copy the matching imports
and the `project`, `theme` and `place` fields from the starter's `core/src/gfxItems.ts` into that file.
They connect project seeds to the package name, treatments to `src/scene.json` and designs to `src/place.json`.

If the user asks for winter, set `"theme": "winter"` in `src/scene.json`. On fitted materials, `winter` adds
`frost` and `snowCap`, and `snow` adds just the cap. `horror` adds `grime`, `rust`, `flicker`, `deadBulbs`
and `drained`. `abandoned` adds `grime`, `rust` and `neglected`. `holiday` or `festive` gives `festive`,
and `corporate` or `pristine` gives `pristine`. An item's `treat` list overrides the theme.

Paint, arrows and alternate route designs use the fitting layer automatically. Set `GFX.fit` to `true` in
`src/gfxItems.ts` to fit original designs too. Fitted pieces pick up local light and reflections, pass behind
nearer splats and blur when they are out of focus. Nightfall and snow affect their light. Self-lit designs (the
`lightTube` arrow, `lightStrip` paint and the lit signage: neon, marquees, screens, lightboxes and the rest) light nearby
splats. A film draws at most 8 such lights: more merge,
closest first, and `export-gfx.mts` and the render log name the merged pieces. Once any piece is fitted, every piece in the film
goes through the fitting layer. Original pieces that used a stippled ground shadow lose it in that pass.
Fitting needs Radix on WebGPU in Remotion or HyperFrames. PlayCanvas and earlier
Spark projects can use the original six designs.

When `src/place.json` has `measured.white`, fitted pieces take the probe's light scaled, channel by channel, so that
a 0.85 white there takes the color of the scan's own white, with open sky as bright as it; a sheet without it keeps
the earlier light (run `placesheet.py` again to add it). The white's probe stands 0.1 m out from it (on the surface its
own splats fill the probe's view) and takes the white's color as the renderer draws it there, averaged in linear light
(the sheet's `rgb` only when the probe sees too little of it); the `gfx-light` line prints it as `drawn`. To check the
calibration, render a still with `debug.whitePlate`
(`{ "at": { "u", "v", "y" }, "normal": { "u", "v" } }`, without `normal` it lies flat): a matte white plate, 0.4 m
square, drawn like a fitted piece, in a film with one. Beside the scan's whites (a tiled wall, a street marking) its
luminance should be within 15 % of theirs. Calibration is local: each piece takes the nearest of `measured.whites`
within 20 m that faces its way, else `white` (the render log's `gfx-light` line names it), so check with the plate
beside the white a piece used. In HyperFrames: `--debug-opts 'whitePlate={"at":{"u":1,"v":2,"y":0.1}}'`; in
PowerShell 5.1 write each `"` inside it as `\"`, or the quotes are stripped and the plate silently disappears
(hf-build warns).

For paint, run `python -I tools/roadsurface.py U0,V0 U1,V1 --name <item>` along the measured strip.
Import `src/generated/paint_<item>.json` as the item's `ground`. Confirm any low-confidence detected hole
printed as a warning against the scan. Supply a measured center and radius with `--hole u,v,r` (repeatable).
Use `--no-detect` to keep only the holes you supply.
Through the helper, roadsurface's warnings come back as the piece's (`roadsurface: ...`) with the `--half` and `--slab`
it used: check the cutout on the sheet, and to change holes rerun `python -I tools/roadsurface.py <from> <to> --name
<piece> --half H --slab A,B --hole u,v,r` (or `--no-detect`), then `node scripts/gfx-add.mts --stills-only`. Report it;
do not change it without asking. The helper measures a paint strip's floor as wide as its words, which run across the
walk (`--half` is half their width plus 0.3 m). A `--set` that makes them wider than that floor (a larger `cap`, longer
`lines`) warns `the words are <w> m across the walk, wider than the <g> m of floor measured for them` and gives the
roadsurface run, in the grid's own slab, that measures it again; past the floor's edge the outer letters take the
edge's height and light, and no cover cutouts. The piece is written as asked.

To time an entrance to the walk, use `wake: { within: distance }` for horizontal distance in meters or
`wake: { inView: true }` for the first frame in view, from either side (the helper's in-frame checks and the reading
distance count a piece's front only). Both start looking at `t0`. An item's `fx` list can
start a ripple at the arrow's `"land"` or a dissolve at the paint's `"rise"`. A numeric `at` is film time
in seconds. The companion effect uses the item's anchor.

Keep an entry to a few lines. Open the stills yourself, as in `SKILL.md` ("Working habits"): one sheet, plus the
stills that decide the round. No side agent judges them. Before building
a new design, announce it and give a token estimate.

## Signage

The wall and hanging kinds (`sign`, `label`, `ticker`, `neon`, `board`, `blade`, `pylon`, `marquee`, `screen`) take
their size and place from measurements; the guide's kinds table says where to pin each note (`screen` is a wall kind:
pin its note on the wall).

**Wall measuring.** For a wall kind, `gfx-add.mts` runs `tools/wallat.py U,V,Y --toward U,V` at the note's point
(`--toward` is where the walker stands). It fits the wall's line in the floor plan to the splats within `--r` (0.5 m)
of the point and 0.6 m of height around it. A fit that is too rough is tried once more at r 0.25 (a pillar face is
often narrower than 1 m). With no wall there it stops with `no wall at <u>,<v>,<y>: <reason>`, and a note with no
point on the scan stops with `pin it on the wall itself`; nothing is placed in the air. It returns a `WallFit`:

| Field | Meaning |
|---|---|
| `at` | the clicked point snapped onto the front of the wall the camera sees, from the wall's own splats: a pipe, lamp or sign in front of it does not pull it off the wall (wallat warns when one stands over 0.05 m out; its JSON's `clutter` says how far). What stands within 0.15 m of the wall is kept with it, and when the kept splats' front stands over 0.05 m off their fitted plane (a rough wall, a column's curve, or a conduit, a ledge or a frame close to the wall: the fit cannot tell which), wallat warns that `at` is on their front |
| `normal` | horizontal unit vector out of the wall, toward the walker |
| `along` | horizontal unit vector along the wall, to the viewer's right |
| `ground` | the floor 0.4 m in front of the wall, found within 8 m below the point (a sign high on a facade over a street) |
| `width` | the flat, unbroken run of wall through `at` |
| `top` | the world height to which the plane continues above `at` |
| `rms` | the plane fit's residual in meters |
| `clutter` | how far the front of everything in the band stands out from `at`: over 0.05 m something stands in front of the wall (`wallat: splats stand <c> m in front of the wall ...`); under -0.05 m splats stand behind it, a recess or a window (`wallat: splats stand behind the wall ...`, with how far they would have put `at` back) |

wallat prints its warnings on stderr (`wallat: ...`); the helper passes them on as the piece's, once each, for the walls
the piece is measured on (a board that wallat refuses and that hangs gets none).

The front face of a wall piece stands at least 0.08 m off `at`, on mounting hardware that bridges the gap (0.03 m was
swallowed by the wall's own splats). A piece wider than `width` warns `wider than the flat wall here (<w> m): make it
narrower or move it`; it stays at the pin until the user says otherwise.

**Hanging.** A `sign` (and a hung `board`) hangs 0.45 m under its hang height, on rods or chains. The hang height is the
clicked point itself when the note was pinned overhead (2.2 m or more above the ground). Otherwise it is the lowest dense
layer overhead that at least two of the three sample points agree on within 0.3 m (the median of those that agree;
`signHang` in `core/src/gfxAdd.ts`; the layers come from `vclear.py --profile`, the whole opacity-by-height profile, as
its line for people stops at 400 characters), and the helper says `hangs from <h> m`. What it hangs from is at most 6 m
above the ground at the note (`hangReach`), so a note clicked on the floor under a 2.9 m ceiling or a 4.8 m deck hangs
it. If the samples find nothing overhead within that, there is no height and the recipe stops: ask the user to pin the
note under the beam or ceiling it should hang from. A `board` or a `screen` goes on the wall when `wallat` accepts the
point and hangs only when it refuses and something is within 6 m above the ground; `--mount wall|hang` overrides.

**Lettering.** On the first write, `gfx-add.mts` sizes capitals for about 24 px at the farthest distance where the
camera sees the finished piece whole, from the front, and clear of the scan. It measures again as the piece grows and
reports `reading distance <d> m`. When it finds no such frame, it uses the note's camera for the reading distance.
A timing edit keeps saved dimensions. If the new reading calls for a visibly different fit, the report gives the
`--set` values to apply it. Entries saved before their dimensions were recorded still use the reading on rebuild.
A `sign`, `label`, `pylon` and `board` grow to capitals of 0.35 m at
most (a board by `scale`, and hung, its bottom no lower than 2.1 m over the floor), a `blade` to 1.4 x 1.0 m, a `marquee` from 0.6 m to 2 m;
past that the piece keeps its largest lettering and warns with what to do. 24 px is the sizing target; the rule the guide
holds a piece to is 18 px while its words are read. Set a size yourself with `--set <piece>.<field>=<value>`. A board's columns are
fixed: words that do not fit fail when the film is resolved, naming the piece and the limit. A marquee wider than its
wall warns in `gfx-add.mts` and stays as built.
Letters on `neon` come from the public-domain Hershey stroke font (see `NOTICE`).

**Light budget.** A film draws at most 8 piece lights. With more, the two closest merge until 8 remain: into one line
light from the one to the other when each is within the other's reach, else the one that reaches further keeps its own
light and the other lights nothing (a line would light the space between them); `export-gfx.mts` and the render log
name the merged pieces. Nothing is thrown at render.

**Light on the scan** (`[spill]`, `src/lightBudget.ts`). A lit piece multiplies the scan's color, in linear light, by
1 + its irradiance over the place's own: a surface takes the light in proportion to its albedo, as it would, and black
stays black. A light's power is its glowing area times its glow over the local white times 0.85 / pi (a lightbox face 4,
an edge-lit panel 1.3, a ticker panel 3 (`fullColor`) or 2.5, a digital pylon 2.4, neon tubes 20, bulbs 15, a callout's LED
dot 120); long pieces (neon, ticker, lightbox, blade, marquee, screen, pylon) are line lights along their length. A
`lightStrip` inscription is a line along it on the floor with 5 % of its diffusers' light: they face up, flush, and
light their own floor little. It falls with the square of the distance (with the distance near a long piece), softened
over 0.1 m, and ends smoothly at its reach, where it has fallen to 2 % of the place's light (0.6 to 6 m). A scan's
splat normals are rough, so 70 % of a surface's light ignores its normal; nothing occludes it, so the far side of a
thin wall takes up to 70 % of the light where it stands. A piece's contact and cast shadows dim the place's light, not
the pieces' own: in a shadow the light shows more. The gain near a piece depends on its emitting area, power, and the receiving surface's
distance and orientation. It falls to zero at the light's reach. The render log's
`gfx-light-spill` lines give each light's place, length and reach; render a still with `--debug-opts noSpill=true` to
compare without it.

**Lit faces** (`[face-glow]`). A lightbox's tubes target four times the local white in linear light. In dim places their
minimum output can exceed that ratio. The opal face also reflects light from the room. Dark vinyl blocks the tubes.
A digital pylon draws its picture with emissive pixels. Both lightboxes and the digital pylon accept a lamp `color`
as `#rrggbb`. Their edge glow adds light outside the face. In the self-lit still pair the off tile keeps the piece
at the same film time and turns off its emission, edge glow and spill. Other pieces keep their lighting.

**Calibrated local light.** See [Choosing a design](#choosing-a-design): fitted pieces take the nearest of
`measured.whites` within 20 m that faces their way, else `measured.white` (run `placesheet.py` again to add them).
The probe stands 0.1 m out from the white. To check, render a still with `debug.whitePlate` (a 0.4 m matte plate; in
PowerShell 5.1 write each `"` inside `--debug-opts` as `\"`) and compare it with the scan's whites within 15 %.

**Theme responses.** `src/scene.json`'s theme (or an item's `treat`) acts on signage like this:

| Treatment | Effect |
|---|---|
| `flicker` | lit parts (tubes, bulbs, lightbox faces, screen backlight) flicker at film time; a piece's light flickers with them in the same phase and by the same factor (a digital pylon's screen too) |
| `deadBulbs` | 12 % of emissive elements go dark (at least one in any bank of three or more): neon segments, bulbs, LEDs, flip dots stuck on one side, a dead monitor in a stack |
| `grime`, `rust` | Enamel, iron and steel get a seeded tint up to 30% darker. Low-chroma brown oxide gathers at edges, rivets, bottoms and drip lines. Tubes, bulbs and meshes without plate-spanning UVs stay clean. Plates that share their material retain wear. |
| `GFX.darkWear` | Optional project setting for fitted signs, labels, blades, pylons and boards with wear. With `darkWear: true`, dry dust and oxide show up on near-black paint. The extra deposits taper to zero at 0.16 linear luminance. Light lettering keeps the original tint. The shader cannot tell dark ink from dark paint, so inspect lettering near the rim. Omit the setting for the original finish. |
| `frost`, `snowCap` | upper faces and top edges |
| `drained` | emissive colors keep 0.4 of their saturation |
| `festive` | marquee and neon: warmer, richer colors; bulbs alternate two colors |
| `neglected` | hung and blade pieces hang up to 2 degrees off true; dull finish |
| `pristine` | glossier finish, no wear |

**Screen footage.** A screen shows the user's own clip, never something we supply. Put it under the project's
`public/screens/`, which is git-ignored: the footage and images are never committed. Make the frames with
`python -I tools/screenframes.py <clip> --name <name> --fps <film fps> [--in <s>] [--out <s>]`; it writes numbered JPEGs
and a `manifest.json` (with each frame's mean color, for the screen's light). The clip is resampled to the film's rate, so
the frame rule is `i = clamp(floor((t - tOn) * fps + 1e-6), 0, count - 1)`: film frame k after the screen comes on shows
file k, a clip shorter than the screen's time holds its last frame, and a frame depends on film time alone.

## The helper's stops and warnings

What `node scripts/gfx-add.mts` refuses, and what it reports, beyond the guide's steps:

- **Flags.** A flag the piece's kind does not take is refused (`--mount` on a title, `--to-note` on an arrow,
  `--ground` on a wall piece or a ticker); an `--at` piece without `--t0` starts at 0 s and the helper says so.
- **Ground at the pin.** When the ground the helper measures round a floor piece's note (arrow, route, paint, dimension,
  title, pylon) lies more than 0.3 m from the pinned point, as stray splats under stairs can make it, the helper stops:
  pass `--ground <the pin's height>` if the piece stands where the note is pinned, or pin the note over even floor. An
  unposted `label` (without `--post` and not a `placard`) does not stop on uneven ground; it uses the walk floor and
  says so in the piece heading.
- **`--set` types.** `--set` takes JSON for lists and points (`--set 'note1-title.lines=["East"]'`; in PowerShell 5.1
  write each inner quote as `\"`) and refuses a value of another type than the field's.
- **Design.** With no `--design` the helper picks a design the engine draws (a PlayCanvas route is `ribbon`) and names
  the one that suits the place best.
- **A board or a screen whose note has no point** stops: pin the note on the wall itself or on the floor under what it
  hangs from, or start the piece with `--at <u,v> --t0 <the note's t> --mount hang` instead of `--note N` to hang it
  at a spot the user gives.
- **A board the walk never comes within 6 m of** after its t0 gets no wake: it flips at its t0, and the helper says how
  near the walk comes.
- **Order of the report.** The helper prints its checks first, then renders the stills; what they add and the sheet path
  follow.
- **Level change.** A lane run `--along-walk` stops short of a level change and warns (`the floor changes level after X m;
  the lane stops at Y m`): offer `--to u,v` to run past the step.
- **Light check.** A light pair that changed nothing (the piece out of view there) is not counted; the helper says `light
  not checked` and the next run checks it again.
- **Focus and done tiles.** The focus check warns (without failing the run) when lettering lacks 0.5 s of continuous
  clear frames with blur radius under 4 % of its capital height. When blur is measured, a piece's done tile and
  self-lit pair use the sharpest finished, in-frame, clear frame (earliest on a tie); ground pieces keep their largest
  footprint frame.

## Place sheet

`src/place.json` holds what the place looks like, so graphics and pieces placed in the scan can match its colors, light
and character. It has two parts: `measured` (from the scan itself) and the descriptive fields (`name`, `location`,
`era`, `setting`, `materials`, `mood`, from a side agent looking at scouting stills).

- **Measured part:** run `python -I tools/placesheet.py [--place <name|index>]` from the project folder. It reads the
  opaque splats and writes `measured` into `src/place.json` (`palette` of six `#rrggbb` colors most common first,
  `brightness` 0..1, gray-world `kelvin` rounded to 100, `keyLight` as a unit `[x, y, z]` vector rounded to 0.01 or
  `null` when up-facing and side-facing splats do not differ clearly in brightness, `white`: the brightest flat,
  low-saturation patch of 0.25 m2 or more that does not face down and is not clipped, as its median color `rgb`, that
  color's luminance `level`, its center `at` and `normal`, or `null` when there is none, and `whites`: up to 48 such
  patches spread over the scan, at least 0.7 times as bright as `white`, each with its `area` and whether it is
  `clipped`. It prints the white's area and median), keeping every other field. If
  `src/place.json` is missing, it creates `{ "name": "", "measured": { ... } }`.
- **Survey stills:** `src/generated/survey.json` holds the survey camera views written by `tools/mkviews.py` (for
  example `python -I tools/mkviews.py uvpano <U,V>` for 8 views), not image files. Produce the stills before launching
  the side agent:
  - Remotion: `npx remotion render Survey tools/out/sv --sequence` writes one image per view of
    `src/generated/survey.json` into `tools/out/sv/` (in view order). Skip this if `tools/out/sv/` already holds the
    rendered stills for the current `src/generated/survey.json`.
  - HyperFrames / PlayCanvas (no `Survey` composition yet): render six to eight stills spread across the space into
    `tools/out/sv/` with `python -I tools/hf_render.py --out tools/out/sv/f<frame> --frames <frame>-<frame> --png` or
    `python -I tools/pc_render.py --out tools/out/sv/f<frame> --frames <frame>-<frame> --png`.
  Pick six to eight image files from `tools/out/sv/` that cover the views in `src/generated/survey.json` and pass their
  paths, the place's name (if known), and `README.md` ("Scene notes") to a side agent.
- **Descriptive part (side agent's brief, copy verbatim):**

  > Look at the six to eight rendered survey stills in `tools/out/sv/` (corresponding to the views listed in `src/generated/survey.json`), plus the place's name (if given) and the user's notes in `README.md` under "Scene notes".
  > Return ONLY a JSON object with these fields:
  > - `name` (string: the place's name if given in the prompt or "Scene notes", otherwise `""`)
  > - `location` (string: city, region or general location only if stated in the notes; omit if unknown)
  > - `era` (string: architectural or stylistic era visible in the place, e.g. `"1930s"`, `"contemporary"`)
  > - `setting` (string: kind of place, e.g. `"indoor gallery"`, `"covered street arcade"`, `"courtyard"`)
  > - `materials` (array of up to six short strings naming the dominant visible materials)
  > - `mood` (one-line string describing the light and atmosphere)
  >
  > Rules:
  > - Never name a business, person, or brand from how it looks (`[gfx-facts]`): use only names explicitly given by the user or in "Scene notes".
  > - Do not include `measured` (the Python tool writes that field).
  > - Keep the survey stills in your own context; return ONLY the JSON object, with no prose around it.

- **Merge:** write the returned JSON fields into `src/place.json`, keeping `measured` intact (either run
  `tools/placesheet.py` after merging, or merge into the file `tools/placesheet.py` already wrote).
