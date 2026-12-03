import { createPortalFrameEval, portalPoseFromDef, type PortalFrameEval, type Vec3Mut } from "../portalMath.ts";
import type { Asset } from "playcanvas";
import { BoundingBox, Entity, Mat4, Vec3 } from "playcanvas";
import type { FilmDef, FrameInputs, PortalLook } from "../track.ts";

type Portal = FilmDef["portals"][number];
export type SortEntry = {
  resource: { id: number; centers: Float32Array; aabb: BoundingBox };
  node: Entity;
  aabb: BoundingBox;
  intervalOffsets: number[];
  intervals: number[];
};

// The GPU work buffer keeps the captured attributes. Only the sort worker receives
// these resource-local centres, immediately before its sort for the same frame.
function submitCenters(entry: SortEntry, worker: Worker, ring: boolean, frame: PortalFrameEval) {
  if (entry.intervals.length || entry.intervalOffsets.length !== 1)
    throw new Error("[pc-sort] expected one contiguous work-buffer interval");
  const offset = entry.intervalOffsets[0];
  const centers = entry.resource.centers.slice();
  const model = entry.node.getWorldTransform();
  const inverse = new Mat4().copy(model).invert();
  const point = new Vec3();
  const drawn: Vec3Mut = [0, 0, 0];
  const low = entry.resource.aabb.getMin().clone();
  const high = entry.resource.aabb.getMax().clone();
  for (let j = 0; j < centers.length; j += 3) {
    if (ring) {
      frame.ringCenter(j / 3, drawn);
    } else {
      point.set(centers[j], centers[j + 1], centers[j + 2]);
      model.transformPoint(point, point);
      // A fully faded peel keeps its original key and never expands the worker bounds.
      if (!frame.peelCenter(offset + j / 3, point.x, point.y, point.z, drawn, true)) continue;
    }
    point.set(...drawn);
    inverse.transformPoint(point, point);
    low.min(point);
    high.max(point);
    centers[j] = point.x;
    centers[j + 1] = point.y;
    centers[j + 2] = point.z;
  }
  entry.aabb.setMinMax(low, high);
  worker.postMessage({ command: "addCenters", id: entry.resource.id, centers: centers.buffer }, [centers.buffer]);
}

// Each manager owns one worker and one place. A layer change may briefly expose the
// previous allocation. Only submit positions when the allocation describes this frame.
export type PortalSortManager = {
  world: { currentVersion: number; lastWorldStateVersion: number; getState(version: number): { splats: SortEntry[] } | undefined };
  cpuSorter: { worker: Worker } | null;
};
const displaced = new WeakSet<Worker>();
export function preparePortalOrder(manager: PortalSortManager, scene: { captures: Asset[]; ring: Asset },
  inp: FrameInputs, portal: Portal, look: PortalLook) {
  const version = manager.world.lastWorldStateVersion;
  const entries = manager.world.getState(version)?.splats;
  if (!entries?.length || !manager.cpuSorter) return null;
  const worker = manager.cpuSorter.worker;
  const place = inp.film!.place;
  const capture = entries.find(entry => scene.captures.some(asset => asset.resource === entry.resource));
  const ring = entries.find(entry => entry.resource === scene.ring.resource);
  if (!capture) return null;
  const near = capture.resource === scene.captures[place].resource;
  if (near !== !!ring || entries.length !== (near ? 2 : 1)) return null;
  const frame = createPortalFrameEval(portalPoseFromDef(portal), look, inp.film!.t, inp.pos, place === portal.from ? 1 : -1);
  if (ring) submitCenters(ring, worker, true, frame);
  if (near && place === portal.from) {
    submitCenters(capture, worker, false, frame);
    displaced.add(worker);
  } else if (displaced.delete(worker)) {
    // The previously peeled capture is now drawn at its original centres.
    const centers = capture.resource.centers.slice().buffer;
    worker.postMessage({ command: "addCenters", id: capture.resource.id, centers }, [centers]);
    capture.aabb.copy(capture.resource.aabb);
  }
  return version;
}
