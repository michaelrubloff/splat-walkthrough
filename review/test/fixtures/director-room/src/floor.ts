/**
 * The floor under any point: src/generated/floor.json (tools/floormap.py), a 5 cm grid of world heights (the lowest
 * floor = 0). Nearest cell, no interpolation, so stair edges stay sharp. Outside the grid, or before floormap.py has run
 * (a new fork's placeholder has no cells), the floor is 0: a flat floor.
 *
 * In a film of several places (src/places.ts) each place has its own floor: flat at its own datum, or its own map
 * (src/generated/floors.json). Places may overlap in the world, so the floor also depends on which place the walker
 * is in; `place` defaults to the first.
 */
import { floorIn } from "./places.ts";

export const floorAt = (x: number, z: number, place = 0): number => floorIn(place, x, z);

// Slope of the floor ahead (radians, + = rising), a least-squares fit over 0.4-2.4 m along `yaw` (world, 0 = +X,
// 90° = +Z), so single stair edges don't make it jump.
export const floorSlopeAhead = (x: number, z: number, yaw: number, dist = 2.4, place = 0): number => {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  let n = 0;
  let sd = 0;
  let sy = 0;
  let sdd = 0;
  let sdy = 0;
  for (let k = 0; k <= 10; k++) {
    const d = 0.4 + ((dist - 0.4) * k) / 10;
    const y = floorAt(x + c * d, z + s * d, place);
    n++;
    sd += d;
    sy += y;
    sdd += d * d;
    sdy += d * y;
  }
  return Math.atan((n * sdy - sd * sy) / (n * sdd - sd * sd));
};
