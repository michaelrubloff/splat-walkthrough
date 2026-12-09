/** Lower floor splat centers beneath fitted paint and routes, preserving Gaussian shape and coverage. */
import { DataTexture, FloatType, RGFormat } from "three/webgpu";
import { SplatGenerator, TSL, type AnySplatGenerator, type AnySplatObject, type SplatGeneratorContext, type TslNode } from "@sparkjsdev/radix";
import { paintGridSampler, paintLayout, routeDefaults, type PaintGround, type PaintItem, type RouteItem, type UV } from "../gfxPlan.ts";
import { roomToWorld } from "../room.ts";

const MARGIN = 0.30, COLLAR = 0.06, BELOW = 0.08, ABOVE = 0.18, SINK = 0.032;
const { If, float, ivec2, mix, smoothstep, textureLoad, vec2, vec4 } = TSL;

type GroundItem = PaintItem | RouteItem;
type SeatGround = Pick<PaintGround, "origin" | "along" | "across" | "step" | "ns" | "nd" | "hMed" | "hTop" | "holes">;
type Panel = { at: UV; ax: number; ay: number; w: number; h: number; taper?: boolean; ground: SeatGround };

function footprints(it: GroundItem): Panel[] {
  if (it.kind === "paint") {
    const { width, height } = paintLayout(it);
    const len = Math.hypot(it.along.u, it.along.v);
    return [{ at: it.at, ax: it.along.u / len, ay: it.along.v / len, w: width / 2, h: height / 2, ground: it.ground }];
  }
  const R = routeDefaults(it);
  if (R.len <= 0) return [];
  const ax = (it.to.u - it.from.u) / R.len, ay = (it.to.v - it.from.v) / R.len;
  // A route survey supplies one profile from 'from'. Repeat it across the lane for the same bilinear RG lookup
  // as paint. A single height (or routeGround's empty-profile fallback) describes a level floor.
  const row = it.h.length >= 2 ? it.h : [it.h[0] ?? 0, it.h[0] ?? 0];
  const heights = row.concat(row);
  const ground: SeatGround = { origin: [it.from.u, it.from.v], along: [ax, ay], across: [-ay, ax],
    step: it.step, ns: row.length, nd: 2, hMed: heights, hTop: heights, holes: [] };
  const lane = (start: number, end: number, halfWidth: number, taper = false): Panel => {
    const mid = (start + end) / 2;
    return { at: { u: it.from.u + mid * ax, v: it.from.v + mid * ay }, ax, ay,
      w: (end - start) / 2, h: halfWidth, taper, ground };
  };
  switch (it.design) {
    case "paintedLane": return [lane(R.s0, R.len, R.lane / 2)];
    case "lightPath": return [lane(R.s0, R.len, R.lightRadius)];
    case "chevronLane": return [lane(R.s0, R.len, (R.chevronWidth + 0.04) / 2)]; // outer plinth
    default: return [lane(R.s0, R.s1, R.width / 2), lane(R.s1, R.len, R.arrowW / 2, R.arrowLen > 0)];
  }
}

/** Reference in room meters. Overlapping panels test the original center; the deepest eligible result wins. */
export function seatedHeightCpu(items: GroundItem[], u: number, v: number, y: number): number {
  let result = y;
  const weight = (outside: number) => {
    const t = Math.max(0, Math.min(1, outside / MARGIN));
    return 1 - t * t * (3 - 2 * t);
  };
  for (const p of items.flatMap(footprints)) {
    const g = p.ground;
    if (g.holes.some(h => Math.hypot(u - h.u, v - h.v) <= h.r + COLLAR)) return y;
    const du = u - p.at.u, dv = v - p.at.v;
    const along = du * p.ax + dv * p.ay;
    const halfWidth = p.taper ? p.h * Math.max(0, Math.min(1, (p.w - along) / (2 * p.w))) : p.h;
    const blend = weight(Math.abs(along) - p.w) * weight(Math.abs(dv * p.ax - du * p.ay) - halfWidth);
    if (blend === 0) continue;
    const sample = paintGridSampler(g, u, v), median = sample(g.hMed);
    if (y > median - BELOW && y < sample(g.hTop) + ABOVE) {
      result = Math.min(result, y + blend * (median - SINK - y));
    }
  }
  return result;
}

function seatForPlace(panels: Panel[]) {
  // Share one unfiltered RG32F texture across all the panels and all the readers for this capture.
  const offsets = new Map<SeatGround, number>();
  let size = 0;
  for (const { ground: g } of panels) if (!offsets.has(g)) {
    offsets.set(g, size);
    size += g.ns * g.nd;
  }
  const width = Math.ceil(Math.sqrt(size)), height = Math.ceil(size / width);
  const data = new Float32Array(width * height * 2);
  const holes: PaintGround["holes"][number][] = [];
  for (const [g, offset] of offsets) {
    for (let i = 0; i < g.ns * g.nd; ++i) {
      data[2 * (offset + i)] = g.hMed[i];
      data[2 * (offset + i) + 1] = g.hTop[i];
    }
    holes.push(...g.holes);
  }
  const heights = new DataTexture(data, width, height, RGFormat, FloatType);
  heights.needsUpdate = true;
  const read = (index: TslNode) => textureLoad(heights, ivec2(index.mod(width), index.div(width)), 0).rg;
  const origin = roomToWorld(0, 0), uAxis = roomToWorld(1, 0), vAxis = roomToWorld(0, 1);
  const ux = uAxis[0] - origin[0], uz = uAxis[1] - origin[1], vx = vAxis[0] - origin[0], vz = vAxis[1] - origin[1];
  const det = ux * vz - uz * vx;

  function seat(splat: TslNode, ctx: SplatGeneratorContext) {
    const out = splat.toVar(), center = out.get("center");
    const pos = ctx.objectToWorld.mul(vec4(center, 1)).xyz.toVar();
    const xz = pos.xz.sub(vec2(...origin));
    const uv = vec2(xz.dot(vec2(vz / det, -vx / det)), xz.dot(vec2(-uz / det, ux / det))).toVar();
    const lowered = float(pos.y).toVar();
    for (const p of panels) {
      const d = uv.sub(vec2(p.at.u, p.at.v));
      const along = d.dot(vec2(p.ax, p.ay));
      const halfWidth = p.taper ? float(p.w).sub(along).div(2 * p.w).clamp(0, 1).mul(p.h) : p.h;
      const outside = vec2(along, d.dot(vec2(-p.ay, p.ax))).abs().sub(vec2(p.w, halfWidth));
      If(outside.x.max(outside.y).lessThan(MARGIN), () => {
        const g = p.ground, delta = uv.sub(vec2(g.origin[0], g.origin[1]));
        const grid = vec2(delta.dot(vec2(g.along[0], g.along[1])), delta.dot(vec2(g.across[0], g.across[1])))
          .div(g.step).clamp(vec2(0), vec2(g.ns - 1, g.nd - 1));
        const base = ivec2(grid).min(ivec2(g.ns - 2, g.nd - 2));
        const f = grid.sub(vec2(base)), k = base.y.mul(g.ns).add(base.x).add(offsets.get(g)!);
        const road = mix(mix(read(k), read(k.add(1)), f.x), mix(read(k.add(g.ns)), read(k.add(g.ns + 1)), f.x), f.y);
        If(pos.y.greaterThan(road.x.sub(BELOW)).and(pos.y.lessThan(road.y.add(ABOVE))), () => {
          const fade = smoothstep(0, MARGIN, outside).oneMinus();
          lowered.assign(lowered.min(mix(pos.y, road.x.sub(SINK), fade.x.mul(fade.y))));
        });
      });
    }
    let move = lowered.lessThan(pos.y);
    for (const h of holes) {
      const delta = uv.sub(vec2(h.u, h.v));
      move = move.and(delta.dot(delta).greaterThan((h.r + COLLAR) ** 2));
    }
    If(move, () => {
      // Apply a world-vertical displacement in the selected reader's local coordinates, including scan scale/rotation.
      center.addAssign(ctx.objectToWorld.inverse().mul(vec4(0, lowered.sub(pos.y), 0, 0)).xyz);
    });
    return out;
  }

  const objects = new WeakMap<AnySplatObject, AnySplatObject>();
  const readers = new WeakMap<AnySplatGenerator, AnySplatGenerator>();
  function objectFor(source: AnySplatObject) {
    const cached = objects.get(source);
    if (cached) return cached;
    const original = source.generator;
    let reader = readers.get(original);
    if (!reader) {
      reader = original.generateCovSplat ? {
        bind: original.bind, generateCovSplat: (i, ctx = SplatGenerator.context) => seat(original.generateCovSplat!(i, ctx), ctx),
      } : {
        bind: original.bind, generateSplat: (i, ctx = SplatGenerator.context) => seat(original.generateSplat!(i, ctx), ctx),
      };
      readers.set(original, reader);
    }
    const object = { ...source, generator: reader };
    objects.set(source, object);
    return object;
  }
  return { objectFor, dispose: () => heights.dispose() };
}

export type PaintSeat = { enabled: boolean; objectFor(place: number, source: AnySplatObject): AnySplatObject; dispose(): void };

/** Input pieces are fitted. Route coordinates use the first place's room, as in the route mesh builder. */
export function createPaintSeat(items: GroundItem[], places?: { name: string }[]): PaintSeat | undefined {
  const groups = new Map<number, Panel[]>();
  for (const it of items) {
    // Imported surveys can retain an older place name. The paint builder uses the first place's room by default.
    const place = it.kind === "paint" ? Math.max(0, places?.findIndex(p => p.name === it.ground.place) ?? 0) : 0;
    const panels = footprints(it);
    if (!panels.length) continue;
    const group = groups.get(place) ?? [];
    group.push(...panels);
    groups.set(place, group);
  }
  if (!groups.size) return;
  const seats = new Map(Array.from(groups, ([place, group]) => [place, seatForPlace(group)] as const));
  return { enabled: true, objectFor: (place, source) => seats.get(place)?.objectFor(source) ?? source,
    dispose: () => { for (const seat of seats.values()) seat.dispose(); } };
}
