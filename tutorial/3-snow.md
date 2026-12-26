# Level 3: snow

## What you will make

Snow starts to fall on Queensboro Plaza as the walker sets off. It settles on the street while the walk goes on.

## Before you start

Open the film with the start command in [the start page](README.md). Your film is `src/blocking.ts` in the
`queensboro-tutorial` folder. Each step below replaces the whole `EFFECTS` line. Save, and look at the window.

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

Keep it as a look, a small file you can use in any film. Copy `tutorial/looks/first-snow.json` into a new folder `src/looks`
in the film. Save this beside it as `looks.json`, to start it at the same moment:

```json
{ "format": "splat-walkthrough-looks", "version": 1,
  "fits": { "first-snow": { "when": { "at": { "a": ["dep", 0], "o": 0.5 } } } } }
```

See what it does to this film, in the film's folder:

```sh
node scripts/export-look.mts first-snow --inspect
```
