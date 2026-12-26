# Level 4: night

## What you will make

Night falls on Queensboro Plaza during the walk. Stars come out, and one green street sign across the avenue stays lit.

## Before you start

Do [level 3](3-snow.md) first. Your film is `src/blocking.ts` in the `queensboro-tutorial` folder.

## With your agent

```
In my queensboro-tutorial film, do level 4 from tutorial/4-night.md. Make one change at a time and wait for me to look.
Run node scripts/fxcheck.mts in the film's folder after each change.
```

## By hand

**1. Give the sky to the night.** A night has its own sky, by day and by night, and a film cannot also have a `BACKGROUND`.
Replace both lines together. `day` holds the colors the film had:

```ts
export const EFFECTS: FxCue[] = [{ kind: "night", at: { a: ["dep", 0], o: 1 }, fall: 3,
  sky: { day: [[0.25, 0.45, 0.9], [0.8, 0.86, 0.95]], night: [[0.01, 0.02, 0.06], [0.04, 0.06, 0.12]] } }];
export const BACKGROUND: Background | null = null;
```

**2. Add stars, and choose what stays lit.** Without `pick`, everything goes dark. It lights one color, here the sign's:

```ts
export const EFFECTS: FxCue[] = [{ kind: "night", at: { a: ["dep", 0], o: 1 }, fall: 3,
  sky: { day: [[0.25, 0.45, 0.9], [0.8, 0.86, 0.95]], night: [[0.01, 0.02, 0.06], [0.04, 0.06, 0.12]] },
  stars: { count: 2500, radius: 400 },
  pick: { rgb: [0.34, 0.74, 0.63], tol: 0.3, at: [1.31, -23.18, 4.64], above: 4, facing: [1, 0], half: 0.6, gain: 3, reach: 8 } }];
export const BACKGROUND: Background | null = null;
```

| Number | What it does |
|---|---|
| `fall` | seconds from day to night |
| `stars` | how many, and how far out in meters |
| `pick` | what stays lit: a color (`rgb`, within `tol`), at least `above` meters up, within `half` meters of `at` |

**3. Change one number.** Try `fall: 8`, then `reach: 20`, which throws the sign's light farther.

## What to look for

- The sky changes from the day's colors to the night's with no jump.
- The sign keeps its green while the street around it goes dark.

## If it looks wrong

- **Too much stays lit.** Lower `tol`, or raise `above`.
- **`keep one`** from the check means `BACKGROUND` is still set. Make it `null`.

## Go further

Keep it as a look: copy `tutorial/looks/blue-night.json` into the film's `src/looks`, and save this there as `looks.json`. A look
sets the sky by itself, so put `BACKGROUND` and `EFFECTS` back first.

```json
{ "format": "splat-walkthrough-looks", "version": 1, "fits": { "blue-night": {
  "when": { "at": { "a": ["dep", 0], "o": 1 } },
  "set": { "effects.0.pick": { "rgb": [0.34, 0.74, 0.63], "tol": 0.3, "at": [1.31, -23.18, 4.64], "above": 4, "facing": [1, 0],
    "half": 0.6, "gain": 3, "reach": 8 }, "effects.0.stars.radius": 400 } } } }
```
