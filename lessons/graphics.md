# Lessons: graphics inside the scan

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

## Graphics inside the scan
Signs, labels, a measurement, a title and a route were built into a street scan for a film's B-roll, then given a
painted look and used again in an indoor one. 2026-11-25 and 2026-12-01. Experimental. The `remotion` and
`hyperframes` engines share the core's code (each has a hook of a few lines); the `playcanvas` engine builds the same
items with its own modules (`[pc-gfx]`).

- **[gfx-depth] Draw the objects opaque, writing depth, before the splats.**
  - A graphic sits in the place only if real things can pass in front of it. Blended (half-transparent) objects
    cannot be ordered against splats.
  - Rule: every object is an opaque three.js mesh in the splat scene that writes depth; cut-outs (letters, rounded
    corners, a shadow) use `alphaTest`, never blending. three.js draws opaque objects first, then the splats are
    drawn with the depth test on and no depth write: a splat in front covers the object, one behind is hidden.
    Colors are written raw, as the splats store theirs (no color space on the textures, no tone mapping), so the
    phone's passes treat both alike.
  - `tools/gfxcover.py` reports when something in the scan is in front of an item. It is coarse: look at stills.
  - *Enforced: `src/gfx.ts` (no blended material); `tools/gfxcover.py`.*
- **[gfx-idle] No items, no change, exactly.**
  - Rule: with `src/gfxItems.ts` `items` empty nothing is built or added to the scene. Proved on five frames of a
    street scan: byte-identical PNGs with and without the feature, and again with items present and
    `"debug": { "noGfx": true }`.
  - *Enforced: habit (render one still both ways after touching `src/gfx.ts`).*
- **[gfx-facts] Names and numbers on screen come from the user or from a measurement.**
  - A label that names a thing wrongly, or a height that is 30 cm off, is worse than no label, and the agent cannot
    know what a structure is called from how it looks.
  - Rule: ask what each item should say. Measure every figure in the scan (`tools/vclear.py`,
    `tools/routeground.py`), at two or three points, and write how it was measured beside the number in
    `src/gfxItems.ts`. Show no more figures than the measurements agree on.
  - *Enforced: habit.*
- **[gfx-ground] Lay a route on the ground's own shape, from its center and both edges.**
  - The floor map is smoothed over meters; a curb or a step a few centimeters proud is not in it, and a ribbon laid
    at the map's height sinks into it. A curb that crosses the ribbon at a slant sinks one edge only.
  - Rule: `tools/routeground.py` samples the densest thin layer of opaque splats every 0.25 m under the center line
    and under both edges, and keeps the highest of the three; the ribbon lies 2.5 cm above that.
  - *Enforced: `tools/routeground.py`.*
- **[gfx-look] A flat vector panel reads as an overlay; paint, grain, light and a mount make it an object.**
  - The first, flat versions were correct in depth and still looked laid on top: fills with no variation, edges
    sharper than any splat, colors brighter than anything beside them.
  - Rule: `src/gfxLook.ts`: a plate with uneven shading, grain, a lit top edge and screws; text softened by about a
    pixel of its own texture; every color multiplied by the light of the place (`light` in `src/gfxItems.ts`, set
    by eye against real surfaces beside the item, with a `noGfx` still to compare); thickness, rods, brackets, a
    post with a base plate, and a dithered contact shadow where something stands on the ground.
  - Everything is seeded, so a texture is the same on every frame (`[pure-time]`).
  - Still open: plate edges stay sharper than a strongly blurred scene, and a dithered shadow reads as speckle up
    close.
  - *Enforced: habit.*
- **[gfx-led] A display that belongs to the place reads as real where a designed plate reads as added.**
  - The reviewer on the first textured plates: they looked made by a machine. On an LED ticker hung along a
    structure, with real columns passing in front: "very cool ... in line with what I was requesting."
  - Rule: when the brief is "something in the scene", first offer an object that could really be there (a ticker, a
    sign of the kind the place has) before a floating panel. Build a display as its hardware: one LED per cell,
    whole-column steps, per-LED variation, a few dead and weak LEDs, module seams and a housing. Where an LED is
    smaller than a pixel, draw the message's local average, or the dots alias into noise at a distance.
  - LEDs are lights: do not pull their color toward the light of the place; do pull the housing's.
  - *Enforced: `src/gfxTicker.ts`, `src/pc/gfxTickerPc.ts`.*
- **[gfx-cutout] After multiplying grain over cut-out letters, put their alpha back.**
  - A multiply over a canvas lowers the alpha of what is drawn; `alphaTest` then cuts holes in the letters.
  - Rule: `gfxLook.ts` `wear()` multiplies, then makes every pixel that was at least half there fully opaque again.
    Soften before the wear, not after.
  - *Enforced: `src/gfxLook.ts`.*
- **[gfx-font] Canvas text: load the font yourself and prove a face is loaded; a stretch goes in the shorthand.**
  - A canvas draws a fallback font without a word if the named one is not loaded, and `document.fonts.check()`
    answers true for a family nobody has loaded, so it proves nothing. One engine's page had the brand's fonts (its
    branding layer loads them) and the other's had none.
  - Rule: `src/fonts.ts` takes each family's latin file from `src/fonts/` (Archivo and Source Sans 3 ship with the
    project; any other family comes from Google Fonts and needs the network), registers it under a name of its own
    and stops the render unless a loaded face of that name exists. Every engine then draws the same glyphs.
  - Setting `ctx.font` resets `ctx.fontStretch`: write a width inside the shorthand
    (`semi-condensed 700 252px "Family"`).
  - *Enforced: `src/fonts.ts` (`loadFont`).*
- **[gfx-engines] In the Spark comparison, both adapters matched the walk exactly and the graphics to a hair.**
  - Five 1080p frames of a street scan with two labels, a dimension and a ticker, Remotion against HyperFrames:
    85 to 90 dB; 302 to 713 of 2 million pixels differ, by 3 levels of 255 at most. The same frames without the
    graphics were identical in every pixel, and each engine with no items matched its own frames from before.
  - The differences are not explained: probably the two browsers' canvas text and blur. Don't cut between the
    engines inside one shot of a graphic; anywhere else it will not be seen.
  - HyperFrames freezes the page's timers during a render: build the graphics (fonts, textures) inside the page's
    ready promise, before the first seek, and take each frame's time from the track, never from a timer
    (`[hf-timers]`).
  - PlayCanvas against Remotion with the same items: `[pc-gfx]`.
  - *Enforced: habit (render the same stills in both engines after changing `src/gfx.ts`).*
- **[gfx-contact] Measure whether a piece touches at every mounting point, square to the surface.**
  - On two real scans one good reading hid the fault: a hung board "touched the ceiling" while two of its three rods
    ended in open air, and a board twice as wide as its pillar "touched the wall".
  - A gap taken along a pin that met the surface 26 degrees off square read 0.06 m into a tile it touched.
  - Rule: a rod, foot or pin with no surface near it is a warning. Corners past the edge of the wall are overhang,
    not a gap. Where the splats fit a plane, measure along its normal; with few splats, say "about".
  - *Enforced: `tools/gfxplace.py`, `src/gfxAddPlacement.ts`; `tools/out/gfx/placement.jpg` shows it.*
- **[gfx-module-name] Do not name a module like a component beside it.**
  - On Windows the bundler resolves imports without regard to case and tries `.ts` first: `scenegraphics.ts`
    beside `SceneGraphics.tsx` broke the bundle.
  - Rule: module names differ from every `.tsx` name in the folder by more than case.
  - *Enforced: habit.*
- **[gfx-shutter] Averaging several renders of one frame: blend One/One, not three's additive blending.**
  - three's `AdditiveBlending` multiplies each sample by its alpha as well as the weight given to it, so an average
    of shutter samples comes out too dark wherever alpha is not 1.
  - Rule: a custom blend with source and destination factors both One, each sample scaled by its weight.
  - *Enforced: habit (it applies to any new pass that averages renders).*
