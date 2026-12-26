import {
  boardFrame, faceOf, festoonFrame, lanternFrame, neonFrame, paintGridSampler, paintLayout, pylonFrame, readableFacing, roomHand, routeDefaults, routeGround,
  routeUV, screenAxes, signFacing, tickerFrame, world, type GfxItem, type PaintItem, type PylonItem, type RouteItem, type V3,
} from "./gfxPlan.ts";
import { cablePath } from "./kinds/festoonParts.ts";
import { boardSpan } from "./kinds/boardPlan.ts";
import { pylonLayout } from "./kinds/pylonPlan.ts";
import { screenSpan } from "./kinds/screenPlan.ts";
import { BLADE_PLATE_W, bladeLettering, bladePanel, type BladeDesign } from "./kinds/bladePlan.ts";

export type Contact = {
  mode: "wall" | "hang" | "stand" | "lie" | "pin" | "free";
  dir: V3 | null;
  points: { label: string; at: V3; dir?: V3 }[];
  behind?: { at: V3; dir: V3 };
};
const down: V3 = [0, -1, 0];
const opposite = ([x, y, z]: V3): V3 => [-x, -y, -z];
const point = (label: string, at: V3) => ({ label, at });
const shift = (o: V3, axis: V3, distance: number): V3 =>
  [o[0] + axis[0] * distance, o[1] + axis[1] * distance, o[2] + axis[2] * distance];

/** Normalized coordinates along and across the strip, on the measured ground before the drawing lift. */
export function groundStrip(it: RouteItem | PaintItem) {
  if (it.kind === "paint") {
    const { room, width, height } = paintLayout(it);
    return (s: number, d: number) => {
      const [u, v] = room((s - 0.5) * width, (d - 0.5) * height);
      return world(u, v, paintGridSampler(it.ground, u, v)(it.ground.hTop));
    };
  }
  const { s0, len, lane } = routeDefaults(it);
  const across = roomHand() * lane / (len || 1);
  return (s: number, d: number) => {
    const distance = s0 + (len - s0) * s;
    const [a, b] = routeUV(it, distance);
    const u = a - (it.to.v - it.from.v) * across * (d - 0.5);
    const v = b + (it.to.u - it.from.u) * across * (d - 0.5);
    const y = it.ground ? paintGridSampler(it.ground, u, v)(it.ground.hTop) : routeGround(it, distance);
    return world(u, v, y);
  };
}

function rods(o: V3, n: V3, y: number, xs: number[], zs = [0]): Contact {
  const right: V3 = [n[2], 0, -n[0]];
  const points = xs.flatMap((x, i) => zs.map(z => {
    const side = xs.length === 1 ? "pole" : i === 0 ? "left rod" : i === xs.length - 1 ? "right rod"
      : xs.length === 3 ? "middle rod" : "rod " + (i + 1);
    const label = zs.length === 1 ? side : (z < 0 ? "back " : "front ") + side;
    return point(label, shift(shift([o[0], y, o[2]], right, x), n, z));
  }));
  return { mode: "hang", dir: [0, 1, 0], points };
}

/** What a pylon stands on: base plates or a plinth, and the single post under a panel that stops above the ground. */
export function pylonFoot(it: PylonItem) {
  const { o, n, right } = pylonFrame(it);
  const { w, rows, cap } = pylonLayout(it);
  const at = (x: number, y: number, z = 0): V3 => shift(shift([o[0], o[1] + y, o[2]], right, x), n, z);
  const feet = (half: number, z = 0) => [point("middle", at(0, 0, z)), point("left", at(-half, 0, z)), point("right", at(half, 0, z))];
  switch (it.design ?? "transitEnamel") {
    // kinds/pylon.ts makeEnamel: a 0.1 m post on a 0.4 m plate behind a slab that ends 0.45 m up.
    case "transitEnamel": {
      const z = -(0.006 + 2 * 0.011) - 0.05;
      return { points: feet(0.2, z), post: { half: 0.05, bottom: 0.45, z }, at };
    }
    // makeTimber: a 0.14 m post on a 0.21 m plate, the lowest finger board 1.8 capitals tall.
    case "parkTimber":
      return { points: feet(0.105), post: { half: 0.07, bottom: rows[rows.length - 1].y - 0.9 * cap, z: 0 }, at };
    // makeGlass: an upright on its own plate at each side, nothing in the middle.
    case "glassSteel": return { points: feet(w / 2 + 0.0225).slice(1), at };
    // makeDigital: a plinth the width of the cabinet.
    default: return { points: feet(w / 2 + 0.08), at };
  }
}

/** Local left and right. A two-sided piece can reverse their order on screen. */
export function letterEnds(it: GfxItem): [V3, V3] | undefined {
  if (it.kind === "festoon" || it.kind === "lantern" || it.kind === "arrow" || it.kind === "route" || it.kind === "ticker" || it.kind === "paint") return;
  const { center, corners } = faceOf(it);
  if (it.kind === "blade") {
    const design = (it.design ?? "enamelShop") as BladeDesign;
    const half = bladeLettering(it, design).room / 2;
    const { n } = neonFrame(it);
    center[1] += bladePanel(it, design).center;
    return [shift(center, n, half), shift(center, n, -half)];
  }
  const end = (p: V3): V3 => [p[0], center[1], p[2]];
  return [end(corners[0]), end(corners[1])];
}

export function contactOf(it: GfxItem): Contact {
  const free: Contact = { mode: "free", dir: null, points: [] };
  switch (it.kind) {
    case "arrow": return free;
    case "lantern": {
      const { o, n } = lanternFrame(it);
      return it.mount === "hang" ? { mode: "hang", dir: [0, 1, 0], points: [point("ceiling fixing", o)] }
        : { mode: "wall", dir: opposite(n), points: [point("bracket", o)] };
    }
    case "festoon": {
      // Each bolt goes into its own surface, square to a plate or along the cable at that end (endParts).
      const { o, along } = festoonFrame(it), path = cablePath(it);
      const points = [it.from, it.to].map(({ u, v, y }, i) => {
        const at = world(u, v, y), wall = it.walls?.[i];
        const [x, dy] = i ? path.at(-1)! : path[0];
        const start = shift([o[0], o[1] + dy, o[2]], along, x);
        const delta = at.map((v, j) => v - start[j]);
        const dir = wall ? opposite(neonFrame({ at: it.from, normal: wall }).n) : delta.map(v => v / Math.hypot(...delta)) as V3;
        return { ...point(i ? "second bolt" : "first bolt", at), dir };
      });
      return { mode: "pin", dir: points[0].dir, points };
    }
    case "route":
    case "paint": {
      const strip = groundStrip(it);
      const points = ["start", "quarter", "middle", "three quarters", "end"].flatMap((row, i) =>
        ["left", "center", "right"].map((side, j) => point(row + " " + side, strip(i / 4, j / 2))));
      return { mode: "lie", dir: down, points };
    }
    case "pylon": return { mode: "stand", dir: down, points: pylonFoot(it).points };
    case "title": {
      const { corners: [, , left, right] } = faceOf(it);
      const mid = world(it.at.u, it.at.v, it.base);
      return { mode: "stand", dir: down, points: [point("middle", mid), point("left", left), point("right", right)] };
    }
    case "dimension":
    case "label": {
      const floor = it.kind === "dimension" ? it.ground : it.post?.floor;
      if (floor !== undefined) return { mode: "stand", dir: down, points: [point("foot", world(it.at.u, it.at.v, floor))] };
      if (it.kind !== "label" || !it.anchor) return free;
      const at = world(it.anchor.u, it.anchor.v, it.anchor.y), center = faceOf(it).center;
      const delta = at.map((x, i) => x - center[i]);
      const length = Math.hypot(...delta);
      const facing = readableFacing(it);
      if (!length || !facing) throw new Error(it.name + ": undefined pin direction");
      return { mode: "pin", dir: delta.map(x => x / length) as V3, points: [point("anchor", at)],
        behind: { at: center, dir: opposite(facing) } };
    }
    case "sign": {
      // kinds/sign.ts makeClassic, lightbox scaffold and enamel chain holes.
      const x = it.design === "enamel" ? it.w / 2 - 0.045
        : it.design === "lightbox" ? Math.min(0.42 * it.w, it.w / 2 - 0.06) : 0.42 * it.w;
      const z = it.design === "enamel" ? -0.012 : it.design === "lightbox" ? -0.06 : -0.035;
      return rods(world(it.at.u, it.at.v, it.at.y), signFacing(it), it.hangTo, [-x, x], [z]);
    }
    case "ticker": {
      if (!it.rods) return free;
      // kinds/ticker.ts:281-292 and gfxTicker.ts:200-211 use the LED-rounded width.
      const { center, normal, w } = tickerFrame(it);
      const count = Math.max(2, Math.floor(w / Math.max(0.5, it.rods.every)) + 1);
      const xs = Array.from({ length: count }, (_, i) => (w - 0.3) * (i / (count - 1) - 0.5));
      const depth = it.design === "newsCrawl" ? 0.075 : it.design === "fullColor" ? 0.12 : 0.16;
      return rods(center, normal, it.rods.toY, xs, [-depth / 2]);
    }
    case "screen":
    case "board":
    case "neon":
    case "marquee":
    case "blade": {
      if ((it.kind === "board" || it.kind === "screen") && it.mount === "hang") {
        const { o, n } = it.kind === "board" ? boardFrame(it) : screenAxes(it);
        // kinds/board.ts hangMount and kinds/screen.ts LED flying bar: a third rod above 2.4 m.
        const w = it.kind === "board" ? boardSpan(it).w : screenSpan(it).w;
        if (it.kind === "screen") {
          // screen.ts:370,438-459: the bezel pole is behind the body. CRT rods use the shelf mounts.
          const { depth, design } = screenSpan(it);
          if (design === "bezel") return rods(o, n, it.hangTo, [0], [-depth / 2 - 0.03]);
          if (design === "crtStack") {
            const x = w / 2 - 0.03, z = depth / 2 - 0.01;
            return rods(o, n, it.hangTo, [-x, x], [-z, z]);
          }
        }
        const x = Math.min(0.4 * w, w / 2 - (it.kind === "board" ? 0.06 : 0.08));
        return rods(o, n, it.hangTo, w > 2.4 ? [-x, 0, x] : [-x, x]);
      }
      const { o, n, right } = neonFrame(it);
      const points = [point("middle", o)];
      if (it.kind === "blade") {
        points.push(point("left", shift(o, right, -BLADE_PLATE_W / 2)), point("right", shift(o, right, BLADE_PLATE_W / 2)));
      } else {
        const { center, corners } = faceOf(it);
        const labels = ["top left", "top right", "bottom left", "bottom right"];
        corners.forEach((p, i) => points.push(point(labels[i], p.map((x, j) => o[j] + (x - center[j])) as V3)));
      }
      return { mode: "wall", dir: opposite(n), points };
    }
  }
}
