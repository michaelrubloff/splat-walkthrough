/** Lettering cut from a measured road mesh. Coordinates in the artwork are meters right and down the page. */
import * as THREE from "three/webgpu";
import { attribute, float, fwidth, mix, mx_noise_float, smoothstep, texture, uniform, varying, vec2, vec3 } from "three/tsl";
import type { Built, Ctx } from "../gfx.ts";
import { designOf, registerDesigns, type DesignInfo } from "../gfxDesign.ts";
import { paintGroundAt, paintLayout, paintLineWidth, paintState, world, type PaintItem, type V3 } from "../gfxPlan.ts";
import { rng } from "../gfxLook.ts";
import { deadMask } from "../gfxTreat.ts";
import type { PieceLight } from "../fitShade.ts";

export const PAINT_DESIGNS: DesignInfo[] = [
  { kind: "paint", id: "thermoplastic", name: "Worn thermoplastic",
    tags: { setting: ["street", "crossing"], materials: ["asphalt", "concrete"], themes: ["grime", "neglected"] } },
  { kind: "paint", id: "sprayStencil", name: "Spray stencil",
    tags: { era: ["industrial"], setting: ["garage", "warehouse"], materials: ["concrete", "steel"] } },
  { kind: "paint", id: "lightStrip", name: "Inlaid floor light",
    tags: { era: ["contemporary"], setting: ["station", "concourse", "gallery"], materials: ["terrazzo", "marble"], themes: ["deadBulbs", "flicker"] } },
  { kind: "paint", id: "chalk", name: "Pavement chalk",
    tags: { setting: ["plaza", "courtyard", "market"], materials: ["stone", "brick"], themes: ["festive"] } },
];
registerDesigns("paint", PAINT_DESIGNS);

type Stamp = {
  left: number; right: number; top: number; bottom: number;
  distance(x: number, y: number): number; // positive inside the stroke, in meters
};
type Point = [number, number];
type Glyph = NonNullable<PaintItem["glyphs"]>[number];
type Vertex = { x: number; y: number; d: number };

function arrowStamp(glyph: Glyph, cap: number): Stamp {
  // Trace the two concentric bends of the U-turn so the return leg reads even at a grazing angle.
  let poly: Point[] = [[-0.5, -0.115], [0.05, -0.115], [0.05, -0.39], [0.5, 0],
    [0.05, 0.39], [0.05, 0.115], [-0.5, 0.115]];
  if (glyph === "uturn") {
    poly = [[-0.41, 0.5]];
    const arc = (r: number, reverse: boolean) => {
      for (let k = 0; k <= 24; k++) {
        const a = Math.PI * (reverse ? k / 24 : 1 - k / 24);
        poly.push([r * Math.cos(a), -0.09 - r * Math.sin(a)]);
      }
    };
    arc(0.41, false);
    poly.push([0.41, 0.15], [0.5, 0.15], [0.31, 0.47], [0.09, 0.15], [0.21, 0.15]);
    arc(0.21, true);
    poly.push([-0.21, 0.5]);
  }
  const contour = poly.map(([x, y]): Point => {
    if (glyph === "straight") return [y * cap, -x * cap];
    return [(glyph === "left" ? -x : x) * cap, y * cap];
  });
  return { left: -cap / 2, right: cap / 2, top: -cap / 2, bottom: cap / 2, distance(x, y) {
    let square = Infinity, inside = false;
    for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
      const [ax, ay] = contour[j], [bx, by] = contour[i];
      const dx = bx - ax, dy = by - ay;
      const k = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
      square = Math.min(square, (x - ax - dx * k) ** 2 + (y - ay - dy * k) ** 2);
      if ((ay > y) !== (by > y) && x < ax + dx * (y - ay) / dy) inside = !inside;
    }
    return (inside ? 1 : -1) * Math.sqrt(square);
  } };
}

/** Rasterize the loaded film face once. A two-pass chamfer distance field preserves counters and kerning,
 * and gives the mesh a rounded shoulder, a stencil spray margin or a metal channel around those same strokes. */
function wordStamp(line: string, font: string, cap: number): Stamp {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const fontAt = (px: number) => font.replace("$", String(px));
  ctx.font = fontAt(160);
  const probe = ctx.measureText("H"), metrics = ctx.measureText(line);
  const capPx = probe.actualBoundingBoxAscent;
  const intendedWidth = paintLineWidth(line, cap);
  const inkWidth = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight;
  // Road markings fit the measured layout. Keep the face's vertical metrics, including lowercase descenders.
  const ppm = Math.min(160 / cap, 8000 / intendedWidth);
  const sx = intendedWidth * ppm / Math.max(1, inkWidth), sy = cap * ppm / capPx;
  const pad = 5;
  canvas.width = Math.ceil(intendedWidth * ppm) + 2 * pad;
  canvas.height = Math.ceil((metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent) * sy) + 2 * pad;
  ctx.font = fontAt(160);
  ctx.setTransform(sx, 0, 0, sy, pad + metrics.actualBoundingBoxLeft * sx, pad + metrics.actualBoundingBoxAscent * sy);
  ctx.fillText(line, 0, 0);
  const w = canvas.width, h = canvas.height, pixels = ctx.getImageData(0, 0, w, h).data;
  const field = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const k = j * w + i, a = pixels[4 * k + 3], inside = a >= 128;
    const boundary = (a > 0 && a < 255) || [k - 1, k + 1, k - w, k + w].some(n => (pixels[4 * n + 3] >= 128) !== inside);
    field[k] = boundary ? Math.abs(a / 255 - 0.5) : w + h;
  }
  for (const dir of [1, -1]) {
    for (let j = dir > 0 ? 1 : h - 2; j >= 1 && j < h - 1; j += dir) {
      for (let i = dir > 0 ? 1 : w - 2; i >= 1 && i < w - 1; i += dir) {
        const k = j * w + i, prev = k - dir * w;
        field[k] = Math.min(field[k], field[k - dir] + 1, field[prev] + 1,
          field[prev - 1] + Math.SQRT2, field[prev + 1] + Math.SQRT2);
      }
    }
  }
  for (let k = 0; k < field.length; k++) if (pixels[4 * k + 3] < 128) field[k] *= -1;
  const left = -intendedWidth / 2 - pad / ppm, top = cap / 2 - (pad + metrics.actualBoundingBoxAscent * sy) / ppm;
  return { left, top, right: left + w / ppm, bottom: top + h / ppm, distance(x, y) {
    const fx = (x - left) * ppm - 0.5, fy = (y - top) * ppm - 0.5;
    const i = Math.floor(fx), j = Math.floor(fy);
    if (i < 0 || j < 0 || i >= w - 1 || j >= h - 1) return -Math.max(pad / ppm, 0.04);
    const a = fx - i, b = fy - j, k = j * w + i;
    return ((1 - b) * ((1 - a) * field[k] + a * field[k + 1])
      + b * ((1 - a) * field[k + w] + a * field[k + w + 1])) / ppm;
  } };
}

// Clip a convex polygon against a half-plane. Keep its signed stroke distance through each intersection.
function clip(poly: Vertex[], side: (p: Vertex) => number): Vertex[] {
  const result: Vertex[] = [];
  let prev = poly[poly.length - 1], a = side(prev);
  for (const p of poly) {
    const b = side(p);
    if ((a < 0 && b > 0) || (a > 0 && b < 0)) {
      const t = a / (a - b);
      result.push({ x: prev.x + t * (p.x - prev.x), y: prev.y + t * (p.y - prev.y), d: prev.d + t * (p.d - prev.d) });
    }
    if (b >= 0) result.push(p);
    prev = p; a = b;
  }
  return result;
}

function cover(x: number, y: number, r: number) {
  // Each side is tangent to the disk. A circumscribed polygon keeps even the middle of every chord off the iron.
  const sides = Math.max(24, Math.ceil(Math.PI / Math.acos(r / (r + 0.0006))));
  const planes = Array.from({ length: sides }, (_, k) => {
    const c = Math.cos(k * 2 * Math.PI / sides), s = Math.sin(k * 2 * Math.PI / sides);
    return (p: Vertex) => c * (p.x - x) + s * (p.y - y) - r - 0.000002;
  });
  const bound = (r + 0.000002) / Math.cos(Math.PI / sides);
  function subtract(poly: Vertex[]): Vertex[][] {
    if (poly.every(p => p.x < x - bound) || poly.every(p => p.x > x + bound)
      || poly.every(p => p.y < y - bound) || poly.every(p => p.y > y + bound)) return [poly];
    if (planes.some(side => poly.every(p => side(p) >= 0))) return [poly];
    if (poly.every(p => (p.x - x) ** 2 + (p.y - y) ** 2 <= r * r)) return [];
    const outside = [];
    let rest = poly;
    for (const side of planes) {
      if (rest.every(p => side(p) <= 0)) continue;
      const piece = clip(rest, side);
      if (piece.length >= 3) outside.push(piece);
      rest = clip(rest, p => -side(p));
      if (rest.length < 3) break;
    }
    return outside;
  }
  return { x, y, r, subtract };
}

export function buildPaintGeometry(it: PaintItem, font: string) {
  const { cap, room, height, pitch, glyphPitch } = paintLayout(it);
  const design = designOf(it).id;
  if (!(Number.isFinite(it.ground.step) && it.ground.step > 0 && it.ground.ns >= 2 && it.ground.nd >= 2)) {
    throw new Error(`paint "${it.name}" needs a measured grid with positive spacing and at least two samples on each axis`);
  }
  const right = room(1, 0), down = room(0, 1);
  const holes = it.ground.holes.map(h => {
    const u = h.u - it.at.u, v = h.v - it.at.v;
    return cover(u * (right[0] - it.at.u) + v * (right[1] - it.at.v),
      u * (down[0] - it.at.u) + v * (down[1] - it.at.v), h.r);
  });
  const position: number[] = [], coord: number[] = [], edge: number[] = [], glyph: number[] = [];
  const light: number[] = [], sun: number[] = [], index: number[] = [];
  const step = Math.min(0.045, it.ground.step, cap / 64);
  const fringe = design === "sprayStencil" ? Math.min(0.028, cap * 0.03) : 0;
  const lift = design === "thermoplastic" ? 0.0065 : design === "lightStrip" ? 0.004 : design === "chalk" ? 0.0012 : 0.0008;
  function add(stamp: Stamp, cx: number, cy: number, isGlyph: boolean) {
    const vertices = new Map<string, number>();
    const vertex = (p: Vertex) => {
      const key = Math.round(p.x * 1e7) + "/" + Math.round(p.y * 1e7);
      const cached = vertices.get(key);
      if (cached !== undefined) return cached;
      const i = edge.length;
      const [u, v] = room(p.x, p.y), ground = paintGroundAt(it.ground, u, v);
      let d = p.d;
      for (const h of holes) d = Math.min(d, Math.hypot(p.x - h.x, p.y - h.y) - h.r);
      const shoulder = Math.min(1, Math.max(0, d / Math.min(0.023, cap * 0.04)));
      position.push(...world(u, v, ground.y + 0.0009 + lift * shoulder));
      coord.push(p.x, p.y);
      edge.push(d); glyph.push(Number(isGlyph)); light.push(...ground.light); sun.push(ground.sun);
      vertices.set(key, i);
      return i;
    };
    const triangle = (a: Vertex, b: Vertex, c: Vertex) => {
      if (Math.max(a.d, b.d, c.d) <= -fringe) return;
      const tri = [a, b, c];
      let pieces = [tri.every(p => p.d >= -fringe) ? tri : clip(tri, p => p.d + fringe)];
      for (const h of holes) pieces = pieces.flatMap(h.subtract);
      for (const poly of pieces) for (let k = 1; k + 1 < poly.length; k++) {
        const [p, q, r] = [poly[0], poly[k], poly[k + 1]];
        if (Math.abs((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)) < 1e-10) continue;
        index.push(vertex(p), vertex(q), vertex(r));
      }
    };
    const pad = fringe + step;
    const w = stamp.right - stamp.left + 2 * pad, h = stamp.bottom - stamp.top + 2 * pad;
    const nx = Math.ceil(w / step), ny = Math.ceil(h / step);
    let prev: Vertex[] = [];
    for (let j = 0; j <= ny; j++) {
      const y = stamp.top - pad + j * h / ny;
      const row = Array.from({ length: nx + 1 }, (_, i) => {
        const x = stamp.left - pad + i * w / nx;
        return { x: cx + x, y: cy + y, d: stamp.distance(x, y) };
      });
      if (j) for (let i = 0; i < nx; i++) {
        triangle(prev[i], row[i], prev[i + 1]);
        triangle(prev[i + 1], row[i], row[i + 1]);
      }
      prev = row;
    }
  }
  const rowY = (n: number) => -height / 2 + cap / 2 + pitch * n;
  const lines = it.lines ?? [], glyphs = it.glyphs ?? [];
  lines.forEach((line, i) => { if (line.trim()) add(wordStamp(line, font, cap), 0, rowY(i), false); });
  glyphs.forEach((g, i) => add(arrowStamp(g, cap), (i - (glyphs.length - 1) / 2) * glyphPitch, rowY(lines.length), true));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("paintCoord", new THREE.Float32BufferAttribute(coord, 2));
  geometry.setAttribute("paintEdge", new THREE.Float32BufferAttribute(edge, 1));
  geometry.setAttribute("paintGlyph", new THREE.Float32BufferAttribute(glyph, 1));
  geometry.setAttribute("paintLight", new THREE.Float32BufferAttribute(light, 3));
  geometry.setAttribute("paintSun", new THREE.Float32BufferAttribute(sun, 1));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

const color = (rgb: readonly number[]) => vec3(rgb[0], rgb[1], rgb[2]);

export function makePaint(x: Ctx, it: PaintItem): Built {
  if (!x.fitted) throw new Error(`graphic "${it.name}" (paint) requires fitting`);
  const geometry = buildPaintGeometry(it, x.head);
  const design = designOf(it).id, { width, cap } = paintLayout(it), pour = it.pour ?? 3.6;
  const coord = varying(attribute("paintCoord", "vec2"), "vPaintCoord");
  const edge = varying(attribute("paintEdge", "float"), "vPaintEdge");
  const groundLight = varying(attribute("paintLight", "vec3"), "vRoadLight");
  const sun = varying(attribute("paintSun", "float"), "vRoadSun");
  const pigment = mix(color(x.c.ink), color(x.c.accent), varying(attribute("paintGlyph", "float")));
  const rand = rng(x.seed), seed = vec2(rand() * 37, rand() * 37);
  const noise = (sx: number, sy: number, offset: number) =>
    mx_noise_float(coord.mul(vec2(sx, sy)).add(seed).add(offset));
  const time = uniform(0), front = uniform(0);
  const footprint = fwidth(coord).length();
  const fine = smoothstep(0.009, 0.055, footprint).oneMinus();
  const aggregate = noise(39, 39, 8).mul(fine);
  const fleck = noise(13, 13, 3);
  const road = mix(vec3(0.88, 0.90, 0.94), groundLight, 0.56);
  const run = coord.x.div(width).add(0.5).clamp(0, 1);
  const arrival = run.add(noise(6.5, 6.5, 1).mul(0.085 / width)).clamp(0, 1);
  const wet = smoothstep(0, 0.42, time.sub(arrival.mul(pour))).oneMinus();
  let show = front.greaterThanEqual(arrival);
  let albedo = pigment.mul(road);
  let roughness: THREE.Node<"float"> = float(0.9), metalness: THREE.Node<"float"> = float(0);
  let emission: THREE.Node<"vec3"> = vec3(0);
  let keep = edge.greaterThan(fleck.mul(0.006));
  const lights: PieceLight[] = [];

  if (design === "thermoplastic") {
    // Fractures follow the substrate, widening as the roll front cools. Aggregate opens first in scuff tracks.
    const warp = vec2(noise(1.3, 1.3, 5), noise(1.3, 1.3, 17)).mul(0.28);
    const cracked = coord.add(seed).add(warp);
    const seam = mx_noise_float(cracked.mul(vec2(0.67, 1.18))).abs()
      .min(mx_noise_float(cracked.mul(vec2(1.26, 0.57)).add(8)).abs().mul(1.6));
    const activity = smoothstep(-0.4, 0.35, noise(0.83, 0.83, 21));
    const open = activity.mul(mix(0.016, 0.004, wet));
    const track = smoothstep(-0.1, 0.55, noise(0.75, 5, 9));
    const worn = fleck.mul(0.54).add(aggregate.mul(0.46));
    const threshold = mix(0.65, 0.35, track).add(wet.mul(0.19));
    keep = keep.and(seam.greaterThan(open)).and(worn.lessThan(threshold));
    const lip = smoothstep(open, open.add(0.034), seam);
    albedo = albedo.mul(mix(0.72, 1, lip)).mul(fleck.mul(0.065).add(0.97))
      .mul(mix(0.78, 1, smoothstep(0, 0.014, edge)));
    // Probe reflection sharpens on the warm, wet leading edge and on sunlit glass beads in the cured paint.
    roughness = mix(float(0.57).sub(sun.mul(0.22)).add(track.mul(0.12)), 0.08, wet);
    metalness = sun.mul(smoothstep(0.3, 0.68, aggregate)).mul(0.12).add(wet.mul(0.17));
  } else if (design === "sprayStencil") {
    // Two narrow interruptions per cap hold the stencil islands. Mist beads extend beyond the hard aperture.
    const bridge = coord.x.add(coord.y.mul(0.12)).div(cap * 0.52).add(0.23).fract().sub(0.5).abs();
    const mist = smoothstep(-Math.min(0.028, cap * 0.03), 0.012, edge);
    keep = bridge.greaterThan(0.022).and(mist.add(noise(110, 110, 7).mul(fine).mul(0.48)).greaterThan(0.55));
    albedo = albedo.mul(mix(0.65, 0.99, mist)).mul(fleck.mul(0.13).add(0.95));
    roughness = float(0.91);
  } else if (design === "chalk") {
    // The side of a chalk stick skips across high grains in overlapping diagonal strokes.
    const stroke = mx_noise_float(vec2(coord.x.add(coord.y.mul(0.37)).mul(64), coord.y.mul(3)).add(seed));
    const powder = stroke.mul(fine).mul(0.45).add(fleck.mul(0.35)).add(aggregate.mul(0.2));
    keep = edge.greaterThan(fleck.mul(0.016).add(0.006)).and(powder.greaterThan(-0.23));
    albedo = mix(albedo, road, 0.18).mul(powder.mul(0.36).add(0.85));
    roughness = float(1);
  } else {
    // Each length of opal diffuser sits inside a narrow metal lip with a dark expansion joint at both ends.
    const count = Math.max(1, Math.ceil(width / 0.52));
    const section = run.mul(count).min(count - 0.00001), segment = section.floor();
    const age = time.sub(segment.div(count).mul(pour));
    show = age.greaterThanEqual(0);
    const lens = smoothstep(cap * 0.007, cap * 0.018, edge);
    const gap = section.fract().sub(0.5).abs();
    const diffuser = lens.mul(smoothstep(0.474, 0.492, gap).oneMinus());
    const dead = x.deadBulbSeed === undefined ? Array<boolean>(count).fill(false) : deadMask(x.deadBulbSeed, count);
    const data = Uint8Array.from(dead, off => off ? 0 : 255);
    const bank = new THREE.DataTexture(data, count, 1, THREE.RedFormat);
    bank.needsUpdate = true;
    const live = texture(bank, vec2(segment.add(0.5).div(count), 0.5)).r;
    const lamp = mix(color(x.c.accent), vec3(1), 0.23);
    const flutes = coord.y.mul(520).sin().mul(fine).mul(0.045).add(0.955);
    albedo = mix(color(x.c.steel).mul(road), mix(pigment, vec3(0.75), 0.55).mul(road), diffuser);
    emission = lamp.mul(diffuser).mul(flutes).mul(live).mul(smoothstep(0, 0.15, age)).mul(1.18);
    roughness = mix(0.31, 0.23, diffuser);
    metalness = mix(0.78, 0.02, diffuser);
    keep = edge.greaterThanEqual(0);

    // One spill per inscription. Pick a point actually inside a live diffuser, even when the center is a counter or a cover.
    const uv = geometry.getAttribute("paintCoord"), dist = geometry.getAttribute("paintEdge");
    let nearest = Infinity, chosen = -1, sectionOn = 0;
    for (let i = 0; i < uv.count; ++i) {
      const u = uv.getX(i), v = uv.getY(i);
      const s = Math.max(0, Math.min(count - 0.00001, (u / width + 0.5) * count)), k = Math.floor(s);
      if (dead[k] || dist.getX(i) <= cap * 0.018 || Math.abs(s - k - 0.5) > 0.474) continue;
      if (u * u + v * v < nearest) { nearest = u * u + v * v; chosen = i; sectionOn = pour * k / count; }
    }
    if (chosen >= 0) {
      const p = geometry.getAttribute("position"), at: V3 = [p.getX(chosen), p.getY(chosen) + 0.09, p.getZ(chosen)];
      lights.push({ name: it.name, at, color: x.c.accent.map(c => c * 0.77 + 0.23), radius: 1.25, power(t) {
        if (t < it.t0 || t >= (it.until ?? Infinity)) return 0;
        const k = Math.max(0, Math.min(1, (t - it.t0 - sectionOn) / 0.15));
        return 0.75 * k * k * (3 - 2 * k);
      } });
    }
  }

  const material = x.fitted({ color: x.c.ink, albedoNode: albedo, emissionNode: emission, roughness, metalness,
    elementMask: design === "lightStrip" });
  material.opacityNode = show.and(keep).select(1, 0);
  material.alphaTest = 0.5;
  const mesh = new THREE.Mesh(geometry, material);
  x.e.scene.add(mesh);
  return { objects: [mesh], lights,
    metrics: `paint "${it.name}" ${design}, ${cap.toFixed(2)} m capitals, ${width.toFixed(2)} m across, ${pour} s pour`,
    step(s) { time.value = s; front.value = paintState(s, it); },
  };
}
