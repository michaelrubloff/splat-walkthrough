# Experimental weather in Review

Use a local, single-place Radix project. Start with a usable camera track and a plain comparison frame. Keep your existing settings and derived assets in a separate project while trying variations. None of the controls below turn on by default.

## Prepare cover and compare falling snow

With the walk ready, run these commands in the project folder. The air map tool writes `public/air.json` and a diagnostic PNG. Regenerate them when the scan or walk changes. Look at `tools/out/airmap.png` before rendering. The path appears in red. Ground height is on the left and cover is on the right.

```powershell
node scripts/export-track.mts
python -I tools/airmap.py
```

Try this entry in `EFFECTS` in `src/blocking.ts`. Compare `shelter: 0` with `shelter: 1` at the same time and camera. Re-export the track and reload Review after editing blocking.

```ts
{ kind: "snow", at: .5, grow: 3, flakes: 20000, fog: .003, shelter: 1 }
```

Shelter fades falling flakes below measured roofs in proportion to cover. It leaves the procedural mist and ground coverage alone. A positive value requires the map. To compare looks, open the film with the map loaded before selecting sheltered snow. If Compare asks for a fresh map, reload the scene with shelter enabled. The PlayCanvas adapter refuses sheltered snow. Thin roof edges, open-sided structures and scan gaps can fool the estimate. Inspect transitions on both sides of the threshold.

## Try deeper shadows on tire tracks and curbs

The ground builder takes `--relief` between 0 and 1. Start with two new output folders and the same tire paths. Replace these example coordinates with two points in the project's room coordinates in meters.

```powershell
python -I tools/snowbuild.py --depth .10 --tires=-4,2:4,2 --out tools/out/flat
python -I tools/snowbuild.py --depth .10 --tires=-4,2:4,2 --relief 1 --out tools/out/shaded
```

Check both reports and plan views. The extra shading darkens compressed tracks and the low sides of steps. The same geometric surface, depth and coverage rules apply. Follow the existing built snow setup to install a chosen overlay in a test project and use a `builtSnow` cue to reveal it. There is no automatic installation in these examples.

## Add rain, a wet floor or directional warmth

The WebGPU fog pass can use the same air map. Use a scene without graphics, including fitted graphics. Compare a plain fog cue to the same cue with one or more of the three controls enabled. Each accepts a value from 0 to 1 and follows the cue's fade.

```ts
{ kind: "fog", at: .5, grow: 3, amount: .2, low: .15, halo: .12, reach: 70,
  rain: .9, wet: .9, sun: .75 }
```

Rain samples three layers of moving streaks in front of scene depth. Wet darkens the measured floor band and adds a changing grazing highlight. Sun adds directional warmth with distance. Cover reduces all three. These effects approximate wet surfaces and light with the depth and color available in the shot. Check steps, water edges, signs, fast turns, sky gaps and covered areas. A missing air map leaves the fog pass with a flat floor and open sky. WebGL2 lacks the depth output for this pass. Try shelter with the ordinary snow effect separately on that backend.
