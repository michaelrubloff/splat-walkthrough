# Set dressing: string lights and lanterns

Pieces that dress a place and light it. They carry no words. `guide-graphics.md` has the steps, the helper's rules and
the report; this page adds what is different here. They need Radix on WebGPU (Remotion or HyperFrames).

| Kind | What it is | User must say | Helper flags |
|---|---|---|---|
| `festoon` | string lights on a cable between two notes (`filament`, `shaded`, `opal`) | where each end goes: one note on the structure at each end | `--to-note <N>` |
| `lantern` | one lantern overhead or on a wall bracket (`carriage`, `opalGlobe`, `paper`) | the spot: on a wall, or on (or under) what it hangs from | `--mount wall\|hang` |

```
node scripts/gfx-add.mts --note 3 --kind festoon --to-note 4 --design filament --t0 0 --set note3-festoon.on=4
node scripts/gfx-add.mts --note 5 --kind lantern --design carriage --mount hang
```

## Pinning a string

- Pin each end on the thing that holds it: a column, a pole, a beam or a wall, 3 m up or more, 1 to 15 m apart. The
  helper refuses an end that holds on nothing. Ask for another pin; never move one yourself.
- A wall end gets a plate, any other an eye bolt.
- The helper picks the sag so that a walker passes under the lowest glass (2.1 m). It warns when something in the scan
  is in the way, when the glass still hangs low (a wall lantern's too: pin one 2.8 m up or more), or when the ground
  was not captured: pass its fix on.
- One string joins two notes. For a canopy, add several, each with its own pair of notes. A film draws eight lights;
  the closest strings share one after that.
- In a tall 9:16 frame a string is rarely whole. The checks count it as seen with a third of it in view.

## The lights come on

`on` is the number of seconds after `t0` when the lamps start to light. With `t0: 0` the piece is there, dark, from the
first frame, as if it had been scanned with the place. Set `on` to a beat of the sound, or to the moment a `night` effect
(`guide-effects.md`) has made the place dark. By day the light on the walls is slight, as it is in life. Offer the user
`night` when they want the glow; do not raise the brightness instead.

Without `on`, a string draws out from its first note with the bulbs lighting behind it, and a lantern lights once it is in
place. `wind` runs from 0 (still, for indoors) to 1; 0.3 is a light breeze. Themes act on both: `horror` (a failing bulb,
dead ones, grime), `winter`, `festive`, `abandoned`.

If a lit string or lantern leaves the floor dark at night, try `--set note3-festoon.nightDownReach=3.6` with your
piece's name. This sets the distance in meters straight down from each bulb's center (0.1 to 6). The light fades to
zero at that distance, so choose a value greater than the height above the floor. The extra reach tapers off toward
the horizontal. The ceiling, bulb brightness and daylight stay the same. Omit the setting to use the design's usual reach.

## Contact sheet questions

Answer these with the ones in `guide-graphics.md`:

- What is each end fixed to? The bolt or plate must meet the structure, not stand in the air beside it.
- Does a bulb look like glass with a lamp in it, or like a dot?
- Does it light anything near it?
- Would you believe it was there when the place was scanned?
