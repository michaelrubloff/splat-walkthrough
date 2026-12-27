/** Project-dependent inputs to the pure fitter. Keep the survey and camera conventions here. */
import { CatmullRomCurve3, Vector3 } from "three";
import { DURATION_S, MOVE, ROUTE, anchorTime, camPositionAt, focusAt, virtQuatAt } from "./motion.ts";
import { FAR, PLACES, floorIn } from "./places.ts";
import { placeAt } from "./portalState.ts";
import { atPlace } from "./room.ts";
import SCENE from "./scene.json" with { type: "json" };
import type { WalkFacts } from "./lookFit.ts";

export function skyLimits(index: number) {
  const place = PLACES[index];
  const entry = (index === 0 ? SCENE : (SCENE as { places?: unknown[] }).places?.[index - 1]) as
    { skyNear?: number; scale?: number } | undefined;
  const skyNear = entry?.skyNear === undefined ? undefined : Math.round(entry.skyNear * (entry.scale ?? 1));
  const sky = place.files.length > 1 + (place.added?.length ?? 0);
  let lensOut = 0;
  if (sky) {
    const origin = new Vector3().applyMatrix4(place.matrix);
    for (let t = 0; t <= DURATION_S; t += 0.5) lensOut = Math.max(lensOut, camPositionAt(t).distanceTo(origin));
  }
  return { name: place.name, sky, skyNear, lensOut };
}

export function lookWalk(): WalkFacts {
  // Use arc length along the same centripetal curve as motion, so a long stop cannot move the midpoint.
  const curve = new CatmullRomCurve3(ROUTE.map(([x, z]) => new Vector3(x, 0, z)), false, "centripetal");
  if (MOVE === "glide") curve.arcLengthDivisions = (ROUTE.length - 1) * 200;
  return {
    duration: DURATION_S, far: FAR, places: PLACES.map(p => skyLimits(p.index)),
    lens: camPositionAt, gaze: t => new Vector3(0, 0, -1).applyQuaternion(virtQuatAt(t)),
    route: curve.getPointAt(0.5), direction: curve.getTangentAt(0.5),
    focusAt, placeAt, floorIn, atPlace, anchorTime,
  };
}
