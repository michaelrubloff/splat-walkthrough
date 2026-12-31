# Level 4: night

## What you will make

Night falls on Queensboro Plaza during the walk. Stars come out, and one green street sign across the avenue stays lit.

## Before you start

Open the film from [the start page](README.md). In `queensboro-tutorial/src/blocking.ts`, replace the whole
`EFFECTS` and `BACKGROUND` declarations at each step, including any snow from [level 3](3-snow.md). Save and play.

## With your agent

```
In my queensboro-tutorial film, do level 4 from tutorial/4-night.md. Make one change at a time and wait for me to look.
Run node scripts/fxcheck.mts in the film's folder after each change.
```

## By hand

**1. Give the sky to the night.** This cue supplies both skies. Set `BACKGROUND` to `null` in the same edit.

```ts
export const EFFECTS: FxCue[] = [{ kind: "night", at: { a: ["dep", 0], o: 1 }, fall: 3,
  sky: { day: [[0.25, 0.45, 0.9], [0.8, 0.86, 0.95]], night: [[0.01, 0.02, 0.06], [0.04, 0.06, 0.12]] } }];
export const BACKGROUND: Background | null = null;
```

**2. Add stars and light the sign.** The `pick` selects a narrow range of greens around the sign's color.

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
| `pick` | selects colors within `tol` of `rgb`, at least `above` meters up. Here `facing` sets an upright plane through `at`. Matching points up to `half` meters on either side light up. |

**3. Change one number.** Try `fall: 8`, then `reach: 20`, which throws the sign's light farther.

## What to look for

- The sky changes from the day's colors to the night's with no jump.
- At eight seconds, look for the small green sign near the center. Other greens in the same slice can light up too.

## If it looks wrong

- **Too much stays lit.** Lower `tol`, or raise `above`.
- **`keep one`** from the check means `BACKGROUND` is still set. Make it `null`.

## Go further

Restore `EFFECTS` and `BACKGROUND` from [the starter film](film/blocking.ts). Copy [blue-night.json](looks/blue-night.json)
into the film's `src/looks` folder, creating it if needed. If `looks.json` is already there, keep the existing
entries inside `"fits"` and add just the `"blue-night"` entry alongside them. Separate entries with a comma.
Otherwise save the whole block below as `looks.json` beside `blue-night.json`.

```json
{ "format": "splat-walkthrough-looks", "version": 1, "fits": { "blue-night": {
  "when": { "at": { "a": ["dep", 0], "o": 1 } },
  "set": { "effects.0.pick": { "rgb": [0.34, 0.74, 0.63], "tol": 0.3, "at": [1.31, -23.18, 4.64], "above": 4, "facing": [1, 0],
    "half": 0.6, "gain": 3, "reach": 8 }, "effects.0.stars.radius": 400 } } } }
```

Check the look in the film's folder.

```sh
node scripts/export-look.mts blue-night --inspect
```

[Compare with daylight](README.md#compare-with-daylight) at `/compare?a=film&b=blue-night&t=8`.
