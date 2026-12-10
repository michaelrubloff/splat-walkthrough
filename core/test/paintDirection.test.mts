import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { PaintGround, PaintItem } from "../src/gfxPlan.ts";
import { RECIPES } from "../src/kinds/recipes.ts";

// Paint from a note, seen in the world under two room frames, one of each handedness, turned 30 degrees off the world
// axes. Each loads its own src/gfxPlan.ts (and the room.ts and scene it reads) through a "?hand=" query that the hook
// passes on to every module of core/src it imports.
const turn = Math.PI / 6, c = Math.cos(turn), s = Math.sin(turn);
const rooms: Record<string, { C: number[]; A: number[]; N: number[] }> = {
  "1": { C: [0.7, -0.4], A: [c, s], N: [-s, c] }, // A x N > 0
  "-1": { C: [0.7, -0.4], A: [c, s], N: [s, -c] }, // mirrored
};
const review = new URL("../../review/package.json", import.meta.url).href;
const coreSrc = new URL("../src/", import.meta.url).href;
const stub: Record<string, string> = {
  "stub:floor.json": JSON.stringify({ res: 0.05, x0: 0, z0: 0, nx: 0, nz: 0, h: [] }),
  "stub:floors.json": "[]",
};
const hook = registerHooks({
  resolve(name, context, next) {
    if (/^(three(\/|$)|@sparkjsdev\/radix)/.test(name)) return next(name, { ...context, parentURL: review });
    const parent = context.parentURL;
    const hand = parent?.startsWith(coreSrc) ? new URL(parent).searchParams.get("hand") : null;
    if (hand === null) return next(name, context);
    if (name === "./scene.json") return { url: `stub:scene.json?hand=${hand}`, shortCircuit: true };
    if (name === "./generated/floor.json") return { url: "stub:floor.json", shortCircuit: true };
    if (name === "./generated/floors.json") return { url: "stub:floors.json", shortCircuit: true };
    const resolved = next(name, context);
    return resolved.url.startsWith(coreSrc) ? { ...resolved, url: `${resolved.url.split("?")[0]}?hand=${hand}` } : resolved;
  },
  load(url, context, next) {
    const scene = /^stub:scene\.json\?hand=(-?1)$/.exec(url);
    if (scene) {
      const source = JSON.stringify({ scale: 1, flipX: false, rot: [0, 0, 0], floor: 0, room: rooms[scene[1]] });
      return { format: "json", source, shortCircuit: true };
    }
    if (url in stub) return { format: "json", source: stub[url], shortCircuit: true };
    return next(url, context);
  },
});
type Plan = typeof import("../src/gfxPlan.ts");
const plans: Record<string, Plan> = {};
for (const hand of Object.keys(rooms)) plans[hand] = await import(`../src/gfxPlan.ts?hand=${hand}`) as Plan;
hook.deregister();

const timeout = { timeout: 10_000 };
const flat: PaintGround = {
  name: "note2-paint", place: "first", note: "flat", from: [-20, 0], to: [20, 0], origin: [-20, -20], along: [1, 0],
  across: [0, 1], step: 40, ns: 2, nd: 2, hMed: [0, 0, 0, 0], hTop: [0, 0, 0, 0], light: Array(12).fill(1), sun: [0, 0, 0, 0],
  holes: [],
};

test("paint from a note reads across the walk toward the walker in either room handedness", timeout, () => {
  const from = { u: 1, v: 2 }, to = { u: 4, v: 6 };
  for (const [key, plan] of Object.entries(plans)) {
    const hand = Number(key) as 1 | -1;
    assert.equal(plan.roomHand(), hand);
    const item = { ...RECIPES.paint.build({ name: "note2-paint", t0: 1, anchor: from, ground: 0, line: { from, to },
      groundImport: "note2_paint_ground", glyphs: ["straight", "right", "left"], hand }).item, ground: flat } as unknown as PaintItem;
    const { room } = plan.paintLayout(item);
    // Directions in the world's floor plane (x, z), as the walker sees them.
    const flatOf = (p: number[]) => [p[0], p[2]];
    const unit = (a: number[], b: number[]) => {
      const d = [b[0] - a[0], b[1] - a[1]], len = Math.hypot(d[0], d[1]);
      return [d[0] / len, d[1] / len];
    };
    const page = (x: number, y: number) => unit(flatOf(plan.world(...room(0, 0), 0)), flatOf(plan.world(...room(x, y), 0)));
    const ahead = unit(flatOf(plan.world(from.u, from.v, 0)), flatOf(plan.world(to.u, to.v, 0)));
    const right = [-ahead[1], ahead[0]]; // forward x up, with y up: (-fz, fx); a camera looking down -z has +x on its right
    const near = (a: number[], b: number[], what: string) =>
      assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9, `hand ${hand}: ${what} ${a}, wanted ${b}`);
    // src/kinds/paint.ts arrowStamp: "straight" points up the page, "right" to its right, "left" to its left.
    near(page(0, -1), ahead, "a straight glyph points");
    near(page(1, 0), right, "a right glyph (and the reading direction) points");
    near(page(-1, 0), [-right[0], -right[1]], "a left glyph points");
    near(page(0, 1), [-ahead[0], -ahead[1]], "the foot of the letters points");
  }
});

test("the paint recipe takes the project's room handedness when it is not given", timeout, () => {
  // gfx-add passes none: the recipe loads src/gfxPlan.ts for it, as a project has its scene. Here that is the
  // mirrored room above, loaded once more without the query (a recipe that took 1 for granted would fail).
  const input = { name: "note2-paint", t0: 1, anchor: { u: 0, v: 0 }, ground: 0, line: { from: { u: 0, v: 0 }, to: { u: 0, v: 3 } },
    groundImport: "note2_paint_ground", text: ["GO"] };
  const again = registerHooks({
    resolve(name, context, next) {
      if (/^(three(\/|$)|@sparkjsdev\/radix)/.test(name)) return next(name, { ...context, parentURL: review });
      if (context.parentURL?.startsWith(coreSrc)) {
        if (name === "./scene.json") return { url: "stub:scene.json?hand=-1", shortCircuit: true };
        if (name === "./generated/floor.json") return { url: "stub:floor.json", shortCircuit: true };
        if (name === "./generated/floors.json") return { url: "stub:floors.json", shortCircuit: true };
      }
      return next(name, context);
    },
    load(url, context, next) {
      if (url === "stub:scene.json?hand=-1") {
        return { format: "json", source: JSON.stringify({ scale: 1, flipX: false, rot: [0, 0, 0], floor: 0, room: rooms["-1"] }), shortCircuit: true };
      }
      if (url in stub) return { format: "json", source: stub[url], shortCircuit: true };
      return next(url, context);
    },
  });
  try {
    assert.deepEqual(RECIPES.paint.build(input).item.along, RECIPES.paint.build({ ...input, hand: -1 }).item.along);
    assert.notDeepEqual(RECIPES.paint.build(input).item.along, RECIPES.paint.build({ ...input, hand: 1 }).item.along);
  } finally {
    again.deregister();
  }
});
