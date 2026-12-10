import { Quaternion, Vector3 } from "three";
import { faceOf, paintGridSampler, routeDefaults, routeGround, world, type GfxItem, type PaintItem, type RouteItem, type V3 } from "./gfxPlan.ts";
import { arrowFaceAt, type ArrowWalk } from "./kinds/arrowMotion.ts";
import { projectPoint, type FilmCam } from "./gfxResolve.ts";
import { groundAreaPx, type Box, type Polygon } from "./gfxAddReport.ts";

function perimeter(item: PaintItem | RouteItem): V3[] {
  if (item.kind === "paint") {
    const [a, b, c, d] = faceOf(item).corners;
    return [a, b, d, c];
  }
  const { len, lane } = routeDefaults(item);
  const du = (item.from.v - item.to.v) * lane / (2 * len);
  const dv = (item.to.u - item.from.u) * lane / (2 * len);
  const corner = (end: boolean, side: number) => {
    const p = end ? item.to : item.from;
    const u = p.u + side * du, v = p.v + side * dv;
    const y = item.ground ? paintGridSampler(item.ground, u, v)(item.ground.hTop) : routeGround(item, end ? len : 0);
    return world(u, v, y);
  };
  return [corner(false, -1), corner(true, -1), corner(true, 1), corner(false, 1)];
}

// Clip a polygon to one half-space, retaining the intersections of crossing edges.
function clip(points: V3[], distance: (p: V3) => number): V3[] {
  const inside: V3[] = [];
  if (!points.length) return inside;
  let a = points[points.length - 1];
  for (const b of points) {
    const da = distance(a), db = distance(b);
    if ((da < 0) !== (db < 0)) {
      const k = da / (da - db);
      inside.push([a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1]), a[2] + k * (b[2] - a[2])]);
    }
    if (db >= 0) inside.push(b);
    a = b;
  }
  return inside;
}

function visible(corners: V3[], cam: FilmCam, frame: number) {
  const [width, height] = cam.frameSize;
  const pose = cam.pose(frame);
  const ahead = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...pose.quat));
  const near = clip(corners, ([x, y, z]) => (x - pose.pos[0]) * ahead.x +
    (y - pose.pos[1]) * ahead.y + (z - pose.pos[2]) * ahead.z - 0.010001);
  let pixels = near.map((p): V3 => {
    const { x, y } = projectPoint(p, pose, cam)!;
    return [x, y, 0];
  });
  pixels = clip(clip(pixels, p => p[0]), p => width - p[0]);
  return clip(clip(pixels, p => p[1]), p => height - p[1]);
}

function referencePixels(points: V3[], [width, height]: [number, number]): Polygon {
  return points.map(([x, y]) => [x * 1920 / width, y * 1080 / height]);
}

function bounds(poly: Polygon): Box {
  const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
  return poly.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : [0, 0, 0, 0];
}

export function otherPieceBoxes(items: GfxItem[], name: string, frame: number, cam: FilmCam, motion: ArrowWalk): Box[] {
  const boxes: Box[] = [];
  const t = frame / cam.fps;
  for (const it of items) {
    if (it.name === name || t < it.t0 || (it.until !== undefined && t >= it.until)) continue;
    let faces: V3[][];
    if (it.kind === "arrow") {
      const corners = arrowFaceAt(it, motion)(t).bounds;
      faces = [[0,1,3,2], [4,5,7,6], [0,1,5,4], [2,3,7,6], [0,2,6,4], [1,3,7,5]].map(face => face.map(i => corners[i]));
    } else if (it.kind === "route" || it.kind === "paint") faces = [perimeter(it)];
    else {
      const [a,b,c,d] = faceOf(it).corners;
      faces = [[a,b,d,c]];
    }
    const poly = referencePixels(faces.flatMap(face => visible(face, cam, frame)), cam.frameSize);
    if (poly.length) boxes.push(bounds(poly));
  }
  return boxes;
}

export function measureFootprint(item: PaintItem | RouteItem, cam: FilmCam, done: number, until: number) {
  const corners = perimeter(item);
  let frame: number | undefined;
  let best: V3[] = [];
  let area = 0;
  for (let f = Math.max(0, done); f < Math.min(until, cam.frames); f++) {
    const points = visible(corners, cam, f);
    const projectedArea = groundAreaPx(points.map(([x, y]) => ({ x, y })));
    if (frame === undefined || projectedArea > area) {
      frame = f;
      area = projectedArea;
      best = points;
    }
  }
  // gfxstills accepts boxes in a fixed 1920x1080 space, including for portrait films.
  const poly = referencePixels(best, cam.frameSize);
  return { frame, area, box: bounds(poly), poly };
}
