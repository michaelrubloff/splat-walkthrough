# Level 3: snow

## What you will make

Snow starts to fall on Queensboro Plaza as the walker sets off. It settles on the street while the walk goes on.

## Before you start

Open the film from [the start page](README.md). Your film is `src/blocking.ts` in the `queensboro-tutorial` folder.
If you tried night first, restore the `BACKGROUND` line from [the starter film](film/blocking.ts) when adding
snow. Each step replaces the whole `EFFECTS` declaration. Save and play.

## With your agent

```
In my queensboro-tutorial film, do level 3 from tutorial/3-snow.md. Make one change at a time and wait for me to look.
Run node scripts/fxcheck.mts in the film's folder after each change.
```

## By hand

**1. Let it snow.** One second in, snow begins:

```ts
export const EFFECTS: FxCue[] = [{ kind: "snow", at: 1, grow: 4 }];
```

**2. Change one number, look, then change the next.**

| Number | What it does | Try |
|---|---|---|
| `grow` | seconds until the ground is covered | 2, then 8 |
| `flakes` | how many are in the air (26000 if you leave it out) | 8000, then 40000 |
| `fog` | how fast far things fade to white (0.012 if you leave it out) | 0, then 0.03 |

```ts
export const EFFECTS: FxCue[] = [{ kind: "snow", at: 1, grow: 8, fog: 0.03, flakes: 40000 }];
```

**3. Tie it to the walk.** A clock time goes wrong when the walk changes. `["dep", 0]` is the moment the walker leaves stop
0, and `o` adds seconds to it:

```ts
export const EFFECTS: FxCue[] = [{ kind: "snow", at: { a: ["dep", 0], o: 0.5 }, grow: 4, fog: 0.015, flakes: 20000 }];
```

## What to look for

- The start of the snow follows the walker's first step. Change stop 0's `dwell` in `PATH` to see it move.
- White gathers on what faces up: the road, the tops of cars, ledges.
- Far buildings fade, near columns do not.

## If it looks wrong

- **Snow falls under the deck too.** That is a known limit: the effect does not know about roofs yet.
- **Nothing falls.** Move past the start of the snow on the timeline.
- **An error.** Run `node scripts/fxcheck.mts` in the film's folder. It names the line and the reason.

## Go further

Save the example as a look. Copy [first-snow.json](looks/first-snow.json) to the film's `src/looks` folder,
creating it if needed. If `looks.json` is already there, add just the `"first-snow"` entry inside `"fits"`.
Separate entries with a comma. Otherwise save the whole block as `looks.json` beside `first-snow.json`.

```json
{ "format": "splat-walkthrough-looks", "version": 1,
  "fits": { "first-snow": { "when": { "at": { "a": ["dep", 0], "o": 0.5 } } } } }
```

Restore the original `EFFECTS` and `BACKGROUND` from [the starter film](film/blocking.ts) so snow runs only once.
Check the look in the film's folder.

```sh
node scripts/export-look.mts first-snow --inspect
```

[Compare with daylight](README.md#compare-with-daylight) at `/compare?a=film&b=first-snow&t=8`.
Next, try [night](4-night.md).
