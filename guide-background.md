# The background

Part of the splat-walkthrough process. `SKILL.md` has the stages, "Working habits" and the rules this file
refers to; read this file only when the film needs it.

`BACKGROUND` in `src/blocking.ts` sets what is drawn behind the splats where the scan has nothing. One background
applies to the whole film (it does not change mid-film; for a day-to-night sky transition, use a `night` effect's
`sky` instead). The default is `null` (black), matching every film made before this setting.

Two kinds are supported, with every RGB channel from 0 to 1 (`scripts/fxcheck.mts` checks the range):

    export const BACKGROUND: Background | null = { color: [0.95, 0.95, 0.96] };                       // one flat color
    export const BACKGROUND: Background | null = { sky: { top: [0.25, 0.45, 0.9], low: [0.8, 0.86, 0.95] } }; // zenith to horizon

- **Flip and save in the review window:** On any paused frame, flip between black, white, gray, magenta, a custom
  color, or a sky gradient (top and horizon pickers; `B` flips the last two) without reloading the scan. Click
  **Use for this film** to write the choice into `src/blocking.ts` (updates in place with no reload), or **Note it**
  to pin a note at the current frame with `background: <literal>`. On older projects whose picture code predates
  `bgSky`, flat colors still flip while Sky and **Use for this film** stay disabled with the reason.
- **Meter again:** The background is part of the rendered picture. After changing `BACKGROUND`, run the metering pass
  and `tools/exposure.py` again before rendering a final master (`[background]`).
- **Engine and effect limits:** Remotion and HyperFrames draw both flat colors and sky gradients; PlayCanvas draws a
  flat `BACKGROUND.color` only (use Remotion or HyperFrames for `BACKGROUND.sky`). A film whose `night` effect has a
  `sky` of its own cannot also set `BACKGROUND` (`scripts/fxcheck.mts` fails if both are set). Diagnostic
  `debug.clear`, when given, replaces `BACKGROUND` (including a sky).
