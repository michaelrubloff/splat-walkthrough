import * as pc from "playcanvas";
import {
  createFxPlaceEval,
  createNightStarEval,
  createSnowFlakeEval,
  type Vec3Mut,
} from "../fxMath.ts";
import type { FrameInputs, FxDef } from "../track.ts";
import type { FxScene } from "./fx-scene.ts";
import type { PortalSortManager, SortEntry } from "./portal-sort.ts";

const displaced = new WeakSet<object>();

function submitCaptureCenters(
  entry: SortEntry,
  worker: Worker,
  worldCenters: Float32Array,
  maxScales: Float32Array | null,
  captureCenter: (
    index: number,
    px: number,
    py: number,
    pz: number,
    out: Vec3Mut,
    visibleOnly?: boolean,
    maxScale?: number,
  ) => boolean,
): void {
  const centers = entry.resource.centers.slice();
  const inv = new pc.Mat4().copy(entry.node.getWorldTransform()).invert();
  const d = inv.data;
  const m0 = d[0], m1 = d[1], m2 = d[2];
  const m4 = d[4], m5 = d[5], m6 = d[6];
  const m8 = d[8], m9 = d[9], m10 = d[10];
  const m12 = d[12], m13 = d[13], m14 = d[14];
  const minV = entry.resource.aabb.getMin();
  const maxV = entry.resource.aabb.getMax();
  let lx0 = minV.x, ly0 = minV.y, lz0 = minV.z;
  let lx1 = maxV.x, ly1 = maxV.y, lz1 = maxV.z;
  const drawn: Vec3Mut = [0, 0, 0];
  const count = centers.length / 3;

  for (let i = 0, j = 0; i < count; i++, j += 3) {
    // Invisible splats keep their captured sort key and never expand worker bounds.
    if (!captureCenter(i, worldCenters[j], worldCenters[j + 1], worldCenters[j + 2], drawn, true, maxScales ? maxScales[i] : 0)) {
      continue;
    }
    const dx = drawn[0], dy = drawn[1], dz = drawn[2];
    const nx = m0 * dx + m4 * dy + m8 * dz + m12;
    const ny = m1 * dx + m5 * dy + m9 * dz + m13;
    const nz = m2 * dx + m6 * dy + m10 * dz + m14;
    if (nx < lx0) lx0 = nx;
    if (nx > lx1) lx1 = nx;
    if (ny < ly0) ly0 = ny;
    if (ny > ly1) ly1 = ny;
    if (nz < lz0) lz0 = nz;
    if (nz > lz1) lz1 = nz;
    centers[j] = nx;
    centers[j + 1] = ny;
    centers[j + 2] = nz;
  }

  entry.aabb.setMinMax(new pc.Vec3(lx0, ly0, lz0), new pc.Vec3(lx1, ly1, lz1));
  worker.postMessage({ command: "addCenters", id: entry.resource.id, centers: centers.buffer }, [centers.buffer]);
}

function submitProcCenters(
  entry: SortEntry,
  worker: Worker,
  seedCenters: Float32Array,
  seedAabb: pc.BoundingBox,
  centerEval: (index: number, out: Vec3Mut, visibleOnly?: boolean) => boolean,
): void {
  const centers = seedCenters.slice();
  const minV = seedAabb.getMin();
  const maxV = seedAabb.getMax();
  let lx0 = minV.x, ly0 = minV.y, lz0 = minV.z;
  let lx1 = maxV.x, ly1 = maxV.y, lz1 = maxV.z;
  const drawn: Vec3Mut = [0, 0, 0];
  const count = centers.length / 3;

  for (let i = 0, j = 0; i < count; i++, j += 3) {
    if (!centerEval(i, drawn, true)) continue;
    const x = drawn[0], y = drawn[1], z = drawn[2];
    if (x < lx0) lx0 = x;
    if (x > lx1) lx1 = x;
    if (y < ly0) ly0 = y;
    if (y > ly1) ly1 = y;
    if (z < lz0) lz0 = z;
    if (z > lz1) lz1 = z;
    centers[j] = x;
    centers[j + 1] = y;
    centers[j + 2] = z;
  }

  entry.aabb.setMinMax(new pc.Vec3(lx0, ly0, lz0), new pc.Vec3(lx1, ly1, lz1));
  worker.postMessage({ command: "addCenters", id: entry.resource.id, centers: centers.buffer }, [centers.buffer]);
}

/**
 * Update CPU sort keys and bounds for active moving effects and procedural clouds before the frame's sort.
 * Restores captured/seed centres once when an effect ends so non-moving frames cost zero CPU sort work.
 */
export function prepareFxOrder(
  manager: PortalSortManager,
  device: pc.GraphicsDevice,
  scene: FxScene,
  inp: FrameInputs,
  fx: FxDef,
): number | null {
  const version = manager.world.lastWorldStateVersion;
  const entries = manager.world.getState(version)?.splats;
  if (!entries?.length || !manager.cpuSorter) return null;

  const capture = entries.find((e) => e.resource === scene.capture.resource);
  if (!capture) return null;
  if (capture.intervals.length || capture.intervalOffsets.length !== 1) {
    throw new Error("[pc-sort] expected one contiguous work-buffer interval");
  }
  const cloudEntries: SortEntry[] = [];
  for (const cloud of scene.clouds) {
    const entry = entries.find((e) => e.resource === cloud.asset.resource);
    if (!entry) return null;
    if (entry.intervals.length || entry.intervalOffsets.length !== 1) {
      throw new Error("[pc-sort] expected one contiguous work-buffer interval");
    }
    cloudEntries.push(entry);
  }

  // Keep GPU splat.index - fxCapOffset aligned with CPU PLY vertex index 0..N-1.
  device.scope.resolve("fxCapOffset").setValue(capture.intervalOffsets[0]);

  const t = inp.t ?? inp.film?.t;
  if (t === undefined || !Number.isFinite(t)) {
    throw new Error(`[pc-fx] frame ${inp.frame}: no clock for a film with effects (export the track again)`);
  }

  const worker = manager.cpuSorter.worker;
  const placeEval = createFxPlaceEval(fx.items, 0, t);
  if (placeEval.anyMoving) {
    submitCaptureCenters(capture, worker, scene.worldCenters!, scene.maxScales, placeEval.captureCenter);
    displaced.add(capture.resource);
  } else if (displaced.delete(capture.resource)) {
    const restored = capture.resource.centers.slice().buffer;
    worker.postMessage({ command: "addCenters", id: capture.resource.id, centers: restored }, [restored]);
    capture.aabb.copy(capture.resource.aabb);
  }

  for (let k = 0; k < scene.clouds.length; k++) {
    const cloud = scene.clouds[k];
    const entry = cloudEntries[k];
    const ev =
      cloud.item.kind === "snow"
        ? createSnowFlakeEval(cloud.item, t, inp.pos)
        : createNightStarEval(cloud.item, t, inp.pos);
    if (ev.active) {
      submitProcCenters(entry, worker, cloud.seedCenters, cloud.seedAabb, ev.center);
      displaced.add(entry.resource);
    } else if (displaced.delete(entry.resource)) {
      const restored = cloud.seedCenters.slice().buffer;
      worker.postMessage({ command: "addCenters", id: entry.resource.id, centers: restored }, [restored]);
      entry.aabb.copy(cloud.seedAabb);
    }
  }

  return version;
}
