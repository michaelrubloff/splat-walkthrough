import { filmPixel, type LensFrame } from "./filmLens.ts";
import { contactOf, groundStrip, type Contact } from "./gfxContact.ts";
import { MAX_BLUR_SHARE, frameRuns, readingFrames, sharpLetters } from "./gfxFocus.ts";
import { faceOf, neonFrame, readableFacing, world, type GfxItem, type V3 } from "./gfxPlan.ts";
import { projectPoint } from "./gfxResolve.ts";
import { arrowFaceAt, type ArrowWalk } from "./kinds/arrowMotion.ts";
import type { PhoneCam } from "./track.ts";

type Gap = { label: string; gap: number | null; inFront?: number; surfaces?: number[] };
export type Measurement = {
  name?: string;
  mode: Contact["mode"];
  points: Gap[];
  gap: number | null;
  worst?: { label: string; gap: number };
  limit?: number;
  behind?: number | null;
};
type Projection = {
  inFrame: number[]; done: number; f1: number;
  caps?: number[]; blurPx?: number[]; endCaps?: number[]; endBlurPx?: number[]; endAt?: string[];
};
const meters = (x: number) => (Math.abs(x) < 0.005 ? 0 : x).toFixed(2) + " m";

function uncertainSurfaces(mode: Contact["mode"], p: Gap) {
  // Older measurements kept only the unsigned distance to a layer in front.
  const depths = p.surfaces ?? (p.inFront !== undefined && p.gap !== null ? [-p.inFront, p.gap] : []);
  if (depths.length < 2) return [];
  const [first, last] = mode === "hang" ? ["lower", "upper"]
    : mode === "stand" || mode === "lie" ? ["upper", "lower"] : ["front", "rear"];
  const readings = depths.map((d, i) => {
    const side = i === 0 ? first : i === depths.length - 1 ? last : "intermediate";
    return side + " surface " + (d >= 0.005 ? "+" : "") + meters(d);
  });
  return ["WARNING - surface uncertain at " + p.label + ": " + readings.join(", ")];
}

function endWarning(p: Projection, clear: (frame: number) => boolean, fps: number) {
  const { caps, blurPx, endCaps, endBlurPx, endAt } = p;
  if (!caps || !blurPx || !endCaps || !endBlurPx || !endAt) return;
  const read = p.inFrame.map((inside, f) => !!inside && f >= p.done && f < p.f1 && clear(f));
  const passes = (blur: number[], height: number[]) =>
    frameRuns(read.map((ok, f) => ok && sharpLetters(blur[f], height[f])), readingFrames(fps)).length > 0;
  if (!passes(blurPx, caps) || passes(endBlurPx, endCaps)) return;
  let best = -1;
  const share = (f: number) => endBlurPx[f] / endCaps[f];
  for (const [f, ok] of read.entries()) {
    if (ok && endCaps[f] > 0 && (best < 0 || share(f) < share(best))) best = f;
  }
  if (best < 0) return;
  const location = endAt[best] === "middle" ? "middle" : endAt[best] + " end";
  const limit = Number((100 * MAX_BLUR_SHARE).toFixed(6));
  const problem = sharpLetters(endBlurPx[best], endCaps[best])
    ? "lettering lacks 0.5 s of continuous sharp, clear reading time across its width"
    : "soft at its " + location;
  return "WARNING - " + problem + ": blur " + endBlurPx[best].toFixed(1) + " px against "
    + endCaps[best].toFixed(1) + " px capitals (" + (100 * share(best)).toFixed(1) + " %, limit " + limit
    + " %) at " + (best / fps).toFixed(2) + " s, its sharpest clear moment; the middle is at "
    + (100 * blurPx[best] / caps[best]).toFixed(1) + " %";
}

export function placementLines(m?: Measurement, projection?: Projection, clear?: (frame: number) => boolean, fps?: number) {
  const lines: string[] = [];
  if (!m) return lines;
  if (m.mode !== "free") {
    const surface = { wall: "wall", hang: "ceiling", lie: "ground", stand: "ground", pin: "surface" }[m.mode];
    const { gap, limit, worst, points } = m;
    const uncertain = points.flatMap(p => uncertainSurfaces(m.mode, p));
    if (uncertain.length) lines.push(...uncertain);
    else if (gap === null) lines.push("Gap to the " + surface + " not measured");
    else if (limit !== undefined && Math.abs(gap) > limit) {
      const where = gap > 0 ? "floats " + meters(gap) + " off the " : "sunk " + meters(-gap) + " into the ";
      const detail = worst ? "worst " + meters(worst.gap) + ", " + worst.label + "; " : "";
      lines.push("WARNING - " + where + surface + " (" + detail + "limit " + meters(limit) + ")");
    } else lines.push("Touches the " + surface + ": gap " + meters(gap));
    const missing = points.filter(p => p.gap === null);
    if (missing.length) lines.push(missing.length + " of " + points.length + " points have no captured surface within 0.5 m: "
      + missing.map(p => p.label).join(", "));
    if (m.behind != null) lines.push("Plate stands " + meters(m.behind) + " in front of the nearest surface behind it");
  }
  if (projection && clear && fps) {
    const warning = endWarning(projection, clear, fps);
    if (warning) lines.push(warning);
  }
  return lines;
}

type Pixel = [number, number];
type Frame = LensFrame & { frame?: number };
type Walk = Pick<ArrowWalk, "FRAME_SIZE"> & Partial<ArrowWalk> & { FPS?: number };
const lerp = (a: V3, b: V3, t: number): V3 => a.map((v, i) => v + t * (b[i] - v)) as V3;

// The silhouette of the arrow's oriented box. Sort in the reference camera, then
// sample each world edge through the sensor just like the edges of a plate.
function arrowHull(bounds: V3[], frame: Frame, cam: PhoneCam, size: [number, number]) {
  const points = bounds.flatMap(p => {
    const q = projectPoint(p, frame, { hFov: cam.hFov, frameSize: size });
    return q ? [{ ...q, p }] : [];
  }).sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (ordered: typeof points) => {
    const chain: typeof points = [];
    for (const p of ordered) {
      while (chain.length >= 2) {
        const a = chain[chain.length - 2], b = chain[chain.length - 1];
        if ((b.x-a.x)*(p.y-a.y) > (b.y-a.y)*(p.x-a.x)) break;
        chain.pop();
      }
      chain.push(p);
    }
    return chain.slice(0, -1);
  };
  return [...half(points), ...half(points.reverse())].map(q => q.p);
}

function facing(it: GfxItem): V3 | undefined {
  if (it.kind === "arrow" || it.kind === "paint" || it.kind === "route") return;
  if (it.kind === "blade") return neonFrame(it).n;
  const [a, b] = faceOf(it).corners;
  const width = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
  return readableFacing(it) ?? [(a[2] - b[2]) / width, 0, (b[0] - a[0]) / width];
}

/** Sample finished geometry. A supplied pose and raw orientation table suffice for static pieces. */
export function pieceOutline(it: GfxItem, frame: Frame, cam: PhoneCam, motion: Walk) {
  const size = motion.FRAME_SIZE, [w, h] = size;
  const outline: Pixel[][] = [], positions: V3[][] = [];
  const pixel = (p: V3): Pixel | null => {
    const q = filmPixel(p, frame, cam, size);
    return q && q.x >= 0 && q.x <= w && q.y >= 0 && q.y <= h ? [q.x, q.y] : null;
  };
  // Cut visible runs at the actual frame edge. Reproject the boundary in world
  // space so a ray for the next sheet's occlusion test still lands on its pixel.
  function edge(at: (t: number) => V3) {
    let pixels: Pixel[] = [], points: V3[] = [];
    const add = (p: V3, q: Pixel) => { points.push(p); pixels.push(q); };
    const finish = () => {
      if (points.length > 1) { positions.push(points); outline.push(pixels); }
      points = [];
      pixels = [];
    };
    let visible = false;
    for (let i = 0; i <= 16; i++) {
      const t = i / 16, p = at(t), q = pixel(p);
      if (i && visible !== !!q) {
        let inside = visible ? t - 1 / 16 : t, outside = visible ? t : t - 1 / 16;
        for (let k = 0; k < 24; k++) {
          const mid = (inside + outside) / 2;
          if (pixel(at(mid))) inside = mid;
          else outside = mid;
        }
        const boundary = at(inside);
        add(boundary, pixel(boundary)!);
        if (visible) finish();
      }
      if (q) add(p, q);
      visible = !!q;
    }
    finish();
  }
  const line = (a: V3, b: V3) => edge(t => lerp(a, b, t));
  const contact = contactOf(it);
  if (it.kind === "route" || it.kind === "paint") {
    const strip = groundStrip(it);
    edge(t => strip(t, 0));
    edge(t => strip(1, t));
    edge(t => strip(1 - t, 1));
    edge(t => strip(0, 1 - t));
  } else if (it.kind === "arrow") {
    if (frame.frame === undefined || !motion.FPS || !motion.virtQuatAt || !motion.camPositionAt ||
        !motion.waypointPasses || !motion.FRAME_HFOV) throw new Error("arrow outline needs a timed walk");
    const { bounds } = arrowFaceAt(it, motion as ArrowWalk)(frame.frame / motion.FPS);
    const hull = arrowHull(bounds, frame, cam, size);
    hull.forEach((p, i) => line(p, hull[(i + 1) % hull.length]));
  } else {
    const { corners: [a, b, c, d] } = faceOf(it);
    line(a, b);
    line(b, d);
    line(d, c);
    line(c, a);
    const width = Math.hypot(b[0] - a[0], b[2] - a[2]);
    const across = (p: V3) => ((p[0] - a[0]) * (b[0] - a[0]) + (p[2] - a[2]) * (b[2] - a[2])) / (width * width);
    const clamp = (x: number) => Math.max(0, Math.min(1, x));
    for (const { at } of contact.points) {
      if (contact.mode === "hang") line(lerp(a, b, clamp(across(at))), at);
      if (it.kind === "blade") line(lerp(b, d, 0.5), at);
      if (it.kind === "dimension") {
        const pole = world(it.at.u, it.at.v, it.top);
        line(pole, at);
        line(lerp(a, c, 0.5), [pole[0], (a[1] + c[1]) / 2, pole[2]]);
      }
      if (it.kind === "label" && it.post) line(lerp(c, d, 0.5), at);
      if (it.kind === "label" && contact.mode === "pin") {
        let x = it.attach ?? 0.9, y = at[1] > it.at.y ? 0 : 1;
        if (it.design === "callout") {
          // kinds/label.ts:213-220 attaches to the nearest edge.
          x = clamp(across(at));
          y = clamp((a[1] - at[1]) / it.h);
          if (Math.min(x, 1 - x) * width < Math.min(y, 1 - y) * it.h) x = Math.round(x);
          else y = Math.round(y);
        }
        line(lerp(lerp(a, b, x), lerp(c, d, x), y), at);
      }
    }
  }
  return { outline, world: positions, lens: frame.pos, facing: facing(it), approximate: it.kind === "title",
    contacts: contact.points.map(p => ({ ...p, pixel: pixel(p.at) })) };
}
