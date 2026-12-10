import * as THREE from "three";
import { arrowDefaults, clamp01, world, type ArrowItem, type UV, type V3 } from "../gfxPlan.ts";
import { registerMoments } from "../gfxResolve.ts";

export const landAt = (it: ArrowItem) => it.t0 + arrowDefaults(it).drop;
registerMoments("arrow", { landAt });

type Waypoint = UV & { passedAt: number };
export type ArrowWalk = Pick<typeof import("../motion.ts"),
  "waypointPasses" | "camPositionAt" | "virtQuatAt" | "FRAME_SIZE" | "FRAME_HFOV">;
const smooth = (u: number) => u * u * (3 - 2 * u);

/** World heading in radians, from +X toward +Z. Each turn starts from the previous turn sampled at the switch. */
export function arrowHeading(it: ArrowItem, path: readonly Waypoint[]) {
  const bearing = (origin: UV, target: UV, fallback: number) => {
    const [x, , z] = world(origin.u, origin.v, 0);
    const [tx, , tz] = world(target.u, target.v, 0);
    return tx === x && tz === z ? fallback : Math.atan2(tz - z, tx - x);
  };
  const initial = bearing(it.at, it.target === "nextTurn" ? path[0] : it.target, 0);
  type Turn = { start: number; from: number; delta: number; duration: number };
  const angle = (turn: Turn, t: number) =>
    turn.from + turn.delta * smooth(clamp01((t - turn.start) / turn.duration));
  const turns: Turn[] = [];
  const headingAt = (t: number) => {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].start <= t) return angle(turns[i], t);
    }
    return initial;
  };
  const turnTo = (start: number, origin: UV, target: UV) => {
    const from = headingAt(start);
    const diff = bearing(origin, target, from) - from;
    const delta = Math.atan2(Math.sin(diff), Math.cos(diff));
    turns.push({ start, from, delta, duration: Math.max(1, 1.5 * Math.abs(delta) / (Math.PI / 2)) });
  };
  if (it.target === "nextTurn" && path.length >= 2) {
    const last = path[path.length - 1];
    const previous = path[path.length - 2];
    for (let i = 1; i < path.length; i++) {
      const start = path[i - 1].passedAt;
      if (!Number.isFinite(start)) return headingAt;
      turnTo(start, it.at, path[i]);
    }
    if (it.t0 >= last.passedAt) {
      const final = bearing(previous, last, headingAt(last.passedAt));
      return () => final;
    }
    if (Number.isFinite(last.passedAt)) turnTo(last.passedAt, previous, last);
  }
  return headingAt;
}

/** The local +X axis points at the target. The painted +Z face rolls toward the lens about that axis. */
export function arrowPose(it: ArrowItem, walk: ArrowWalk) {
  const heading = arrowHeading(it, walk.waypointPasses);
  const { size, drop, bob } = arrowDefaults(it);
  const landing = landAt(it);
  const hover = new THREE.Vector3(...world(it.at.u, it.at.v, it.at.y));
  const intoView = walk.virtQuatAt(it.t0).invert();
  const start = hover.clone().sub(walk.camPositionAt(it.t0)).applyQuaternion(intoView);
  const entrance = new THREE.Vector3(0, 1, 0);
  const up = entrance.clone().applyQuaternion(intoView);
  const tanV = Math.tan(walk.FRAME_HFOV * Math.PI / 360) * walk.FRAME_SIZE[1] / walk.FRAME_SIZE[0];
  // Signed distance above the top frustum plane, with room for the entire piece.
  const rise = up.y + tanV * up.z;
  const clearance = size * Math.hypot(1, tanV) - (start.y + tanV * start.z);
  // Looking nearly straight up, the drop enters along screen up to clear the same plane.
  if (rise <= 0.1) entrance.applyQuaternion(intoView.clone().invert());
  entrance.multiplyScalar(Math.max(2.5 * size, clearance / (rise > 0.1 ? rise : 1)));
  return (t: number) => {
    const elapsed = t - it.t0;
    const u = drop > 0 ? clamp01(elapsed / drop) : 1;
    const sinceLand = Math.max(0, t - landing);
    const position = hover.clone().addScaledVector(entrance, 1 - smooth(u));
    position.y += bob * smooth(clamp01(sinceLand / 0.35)) * Math.sin(sinceLand * Math.PI);
    const yaw = heading(t);
    const axis = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
    const face = walk.camPositionAt(t).sub(position);
    face.addScaledVector(axis, -axis.dot(face));
    if (face.lengthSq() < 1e-12) face.set(-axis.z, 0, axis.x);
    face.normalize();
    const across = new THREE.Vector3().crossVectors(face, axis);
    const rotation = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(axis, across, face));
    return { position, rotation };
  };
}

/** Oriented face bounds for framing and the nine coverage sight lines. */
export function arrowFaceAt(it: ArrowItem, walk: ArrowWalk) {
  const poseAt = arrowPose(it, walk);
  const { size } = arrowDefaults(it);
  const across = it.design === "chevronEdge" ? 0.44 : 0.31;
  return (t: number) => {
    const { position, rotation } = poseAt(t);
    const corner = (x: number, y: number, z = 0): V3 => new THREE.Vector3(x * size, y * size, z * size)
      .applyQuaternion(rotation).add(position).toArray();
    const rect = (z: number) => [corner(-0.5, across, z), corner(0.5, across, z),
      corner(-0.5, -across, z), corner(0.5, -across, z)];
    return { center: position.toArray(), corners: rect(0), bounds: [...rect(-0.07), ...rect(0.07)], capM: 0 };
  };
}
