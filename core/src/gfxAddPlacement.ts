import { filmPixel, type LensFrame } from "./filmLens.ts";
import { contactOf, groundStrip, pylonFoot, type Contact } from "./gfxContact.ts";
import { MAX_BLUR_SHARE, frameRuns, readingFrames, sharpLetters } from "./gfxFocus.ts";
import { faceOf, festoonPoints, neonFrame, readableFacing, world, type GfxItem, type V3 } from "./gfxPlan.ts";
import { projectPoint } from "./gfxResolve.ts";
import { arrowFaceAt, type ArrowWalk } from "./kinds/arrowMotion.ts";
import type { PhoneCam } from "./track.ts";

type Reading = {
  /** normal: square to a plane fitted to the surface. ray: along the mounting direction. mixed: some points each way. */
  by?: "normal" | "ray" | "mixed";
  sparse?: boolean;
  range?: number[];
  along?: number; // m along the mounting direction, beside a reading square to a slanted surface
};
type Gap = Reading & {
  label: string; gap: number | null; limit?: number; inFront?: number; surfaces?: number[];
  beyond?: boolean; // past the edge of the wall the piece hangs on: overhang, not a gap
};
type Side = "left" | "right" | "top" | "bottom";
export type Measurement = Reading & {
  name?: string;
  mode: Contact["mode"];
  points: Gap[];
  gap: number | null;
  worst?: { label: string; gap: number };
  limit?: number;
  behind?: number | null;
  overhang?: Partial<Record<Side, number>>;
  backed?: number; // share of the back with the wall behind it
  backedGap?: number[]; // least and largest gap over that share
};
type Projection = {
  inFrame: number[]; done: number; f1: number;
  caps?: number[]; blurPx?: number[]; endCaps?: number[]; endBlurPx?: number[]; endAt?: string[];
};
const metric = (x: number) => (Math.abs(x) < 0.005 ? 0 : x).toFixed(2);
const meters = (x: number) => metric(x) + " m";
const span = ([a, b]: number[]) => metric(a) === metric(b) ? meters(a) : metric(a) + " to " + meters(b);
/** A distance, or with few splats an approximate one with their spread. `sign` -1 turns a depth into a positive number. */
const distance = (gap: number, { sparse, range }: Reading, sign = 1) => {
  if (!sparse) return meters(sign * gap);
  const spread = range ? span(sign > 0 ? range : range.map(x => -x).reverse()) + ", " : "";
  return "about " + meters(sign * gap) + " (" + spread + "few splats)";
};
const method = ({ by }: Reading) => by === "normal" ? "square to the surface" : by === "ray" ? "along the mounting line"
  : by === "mixed" ? "square to the surface where a plane fits" : "";
const list = (words: string[]) => words.length < 2 ? words.join("") : words.slice(0, -1).join(", ") + " and " + words.at(-1);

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
    const { gap, limit, worst, overhang } = m;
    const points = m.points.filter(p => !p.beyond);
    const missing = points.filter(p => p.gap === null);
    const unclear = points.filter(p => uncertainSurfaces(m.mode, p).length);
    const read = points.filter(p => p.gap !== null && !unclear.includes(p));
    const past = (p: Gap, d: number) => Math.abs(d) > (p.limit ?? limit ?? Infinity);
    const off = read.filter(p => past(p, p.gap!));
    // Few splats whose spread crosses the limit do not settle it. A fitted plane does.
    const unsure = read.filter(p => !off.includes(p) && p.sparse && p.by === "ray" && p.range?.some(d => past(p, d)));
    const each = (ps: Gap[]) => ps.map(p => p.label + " " + distance(p.gap!, p)).join(", ");
    const how = method(m);
    lines.push(...unclear.flatMap(p => uncertainSurfaces(m.mode, p)));
    const floats = !unclear.length && gap !== null && limit !== undefined && Math.abs(gap) > limit;
    if (floats) {
      const where = gap > 0 ? "floats " + distance(gap, m) + " off the " : "sunk " + distance(gap, m, -1) + " into the ";
      const detail = [worst && "worst " + meters(worst.gap) + ", " + worst.label, "limit " + meters(limit), how,
        m.along !== undefined && meters(m.along) + " along the mounting line"].filter(Boolean).join("; ");
      lines.push("WARNING - " + where + surface + " (" + detail + ")");
    } else if (off.length && !overhang) {
      lines.push("WARNING - " + off.length + " of " + points.length + " points off the " + surface + ": " + each(off)
        + " (limit " + meters(off[0].limit ?? limit!) + ")");
    } else if (unsure.length && !missing.length && !overhang) {
      lines.push("WARNING - cannot tell whether it touches the " + surface + ": " + each(unsure));
    } else if (gap === null && !unclear.length && m.mode !== "hang") lines.push("Gap to the " + surface + " not measured");
    else if (!unclear.length && !missing.length && !overhang) {
      lines.push("Touches the " + surface + ": gap " + distance(gap!, m) + (how && ", " + how));
    }
    if (overhang) {
      const sides = (["left", "right", "top", "bottom"] as const).flatMap(side =>
        overhang[side] === undefined ? [] : [meters(overhang[side]) + " " + (side === "left" || side === "right" ? "on" : "at") + " the " + side]);
      lines.push("WARNING - overhangs its support by " + list(sides) + ": " + Math.round(100 * (m.backed ?? 0))
        + " % of its back has the wall behind it" + (m.backedGap ? ", gap " + span(m.backedGap) + " there" : "")
        + (gap === null || floats ? "" : "; middle " + distance(gap, m)));
    }
    if (missing.length) {
      const names = missing.map(p => p.label).join(", ");
      const rest = read.filter(p => !off.includes(p));
      const count = missing.length + " of " + points.length;
      lines.push("WARNING - " + (m.mode === "hang"
        ? names === "ceiling fixing" ? "no captured ceiling within 0.5 m above the fixing"
        : count + (points.length === 1 ? " rod" : " rods") + (missing.length === 1 ? " ends" : " end")
          + " in open air, with no captured surface straight above within 0.5 m: " + names
        : count + " points have no captured surface within 0.5 m: " + names)
        + (rest.length && !floats && !overhang && rest.length < 5 ? "; " + each(rest) : ""));
    }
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
  let face: V3[] | undefined;
  if (it.kind === "route" || it.kind === "paint") {
    const strip = groundStrip(it);
    edge(t => strip(t, 0));
    edge(t => strip(1, t));
    edge(t => strip(1 - t, 1));
    edge(t => strip(0, 1 - t));
  } else if (it.kind === "festoon") {
    const cable = festoonPoints(it);
    for (let i = 1; i < cable.length; i++) line(cable[i - 1], cable[i]);
  } else if (it.kind === "arrow") {
    if (frame.frame === undefined || !motion.FPS || !motion.virtQuatAt || !motion.camPositionAt ||
        !motion.waypointPasses || !motion.FRAME_HFOV) throw new Error("arrow outline needs a timed walk");
    const { bounds } = arrowFaceAt(it, motion as ArrowWalk)(frame.frame / motion.FPS);
    const hull = arrowHull(bounds, frame, cam, size);
    hull.forEach((p, i) => line(p, hull[(i + 1) % hull.length]));
  } else {
    let { corners: [a, b, c, d] } = faceOf(it);
    if (it.kind === "pylon") {
      const { post, at } = pylonFoot(it);
      if (post) {
        // The face runs to the ground at the panel's width. Only the post does.
        c = [c[0], c[1] + post.bottom, c[2]];
        d = [d[0], d[1] + post.bottom, d[2]];
        const [left, right] = [-post.half, post.half];
        line(at(left, post.bottom, post.z), at(left, 0, post.z));
        line(at(left, 0, post.z), at(right, 0, post.z));
        line(at(right, 0, post.z), at(right, post.bottom, post.z));
      }
    }
    face = [a, b, c, d];
    line(a, b);
    line(b, d);
    line(d, c);
    line(c, a);
    const width = Math.hypot(b[0] - a[0], b[2] - a[2]);
    const across = (p: V3) => ((p[0] - a[0]) * (b[0] - a[0]) + (p[2] - a[2]) * (b[2] - a[2])) / (width * width);
    const clamp = (x: number) => Math.max(0, Math.min(1, x));
    for (const { at } of contact.points) {
      if (contact.mode === "hang") line(lerp(a, b, clamp(across(at))), at);
      if (it.kind === "lantern" && it.mount === "wall") line(lerp(a, b, 0.5), at);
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
  return { outline, world: positions, lens: frame.pos, facing: facing(it), dir: contact.dir, face, approximate: it.kind === "title" || it.kind === "lantern" || it.kind === "festoon",
    contacts: contact.points.map(p => ({ ...p, pixel: pixel(p.at) })) };
}
