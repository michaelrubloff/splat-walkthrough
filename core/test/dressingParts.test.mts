import assert from "node:assert/strict";
import { test } from "node:test";
import type { FestoonItem, LanternItem, V3 } from "../src/gfxPlan.ts";
import { cablePath, dropParts, endParts, SHANK } from "../src/kinds/festoonParts.ts";
import { FESTOON, FESTOON_DESIGN_IDS, festoonDrop, festoonLayout } from "../src/kinds/festoonPlan.ts";
import { lanternSolids, ROSE_UP } from "../src/kinds/lanternParts.ts";
import { LANTERN_DESIGN_IDS, lanternLayout } from "../src/kinds/lanternPlan.ts";
import { merged, tube, type Part } from "../src/kinds/parts.ts";
import { floating, gapBetween, problemsOf } from "./partChecks.mts";

const limit = { timeout: 60_000 };
const festoon = (more: Partial<FestoonItem> = {}): FestoonItem =>
  ({ kind: "festoon", name: "string", t0: 1, from: { u: 0, v: 0, y: 3.5 }, to: { u: 5, v: 0, y: 3.2 }, ...more });
const lantern = (mount: string, more: Record<string, unknown> = {}) => ({ kind: "lantern", name: "lamp", t0: 1, at: { u: 0, v: 0, y: 4 }, mount,
  ...(mount === "wall" ? { normal: { u: 0, v: 1 } } : { faceToward: { u: 0, v: 9 } }), ...more }) as LanternItem;
const every = (p: Part, k: number) => p.position.filter((_, i) => i % 3 === k);
const shift = (parts: Part[], by: V3) => parts.map(p => ({ ...p, position: p.position.map((v, i) => v + by[i % 3]) }));

test("every solid of a drop is closed, and none of them floats", limit, () => {
  for (const design of FESTOON_DESIGN_IDS) {
    const { halo, ...solid } = dropParts(design), parts = Object.values(solid).flat();
    for (const [i, p] of [...parts, ...halo].entries()) assert.deepEqual(problemsOf(p), [], `${design} part ${i}`);
    assert.deepEqual(floating([tube([[-0.2, 0, 0], [0.2, 0, 0]], FESTOON[design].cable, 8), ...parts], 0.002), [], design);
    assert.ok(Math.abs(Math.min(...every(merged(parts), 1)) + festoonDrop(design)) < 1e-6, `${design}: the planned drop`);
    assert.ok(Math.abs(Math.max(...every(merged(parts), 0)) - FESTOON[design].half) < 0.002, `${design}: the planned width`);
    assert.ok(solid.glass.length === 1 && (design === "opal" || solid.filament.length === 1), "a bulb has a body");
  }
});

test("each end is a bolt through its pin, joined piece by piece to the cable", limit, () => {
  for (const it of [festoon(), festoon({ design: "shaded", sag: 0.8 }), festoon({ to: { u: 1, v: 0, y: 4.4 } })]) for (const end of [0, 1] as const) {
    for (const normal of [null, [end ? -1 : 1, 0, 0], [end ? -0.6 : 0.6, 0, 0.8]] as (V3 | null)[]) {
      const parts = endParts(it, end, normal), pin = festoonLayout(it).cable.at(end ? -1 : 0)!;
      for (const [i, p] of parts.entries()) assert.deepEqual(problemsOf(p), [], `end ${end} part ${i}`);
      const cable = tube(cablePath(it), FESTOON[festoonLayout(it).design].cable, 8);
      assert.deepEqual(problemsOf(cable), []);
      assert.deepEqual(floating([...parts, cable], 0.002), [], `end ${end} ${normal}`);
      const [bolt, ...others] = parts, out = normal ?? undefined;
      const along = (p: Part, n: V3) => every(p, 0).map((x, i) => (x - pin[0]) * n[0] + (every(p, 1)[i] - pin[1]) * n[1] + (every(p, 2)[i] - pin[2]) * n[2]);
      if (out) {
        assert.ok(Math.abs(Math.min(...along(bolt, out)) + SHANK) < 1e-6 && Math.max(...along(bolt, out)) > 0.015, "solid on both sides of the pin");
        assert.ok(Math.min(...others.flatMap(p => along(p, out))) > -0.005, "nothing but the shank behind the wall");
        assert.ok(Math.abs(Math.min(...along(others[0], out))) < 1e-9, "the plate is on the wall");
      } else {
        const x = every(bolt, 0).map(v => v - pin[0]);
        assert.ok(Math.min(...x) < -0.03 && Math.max(...x) > 0.015 || Math.max(...x) > 0.03 && Math.min(...x) < -0.015, "solid on both sides of the pin");
      }
    }
  }
});

test("a lantern of every design, mount and size is closed, holds together and stands on its fixing", limit, () => {
  for (const design of LANTERN_DESIGN_IDS) for (const mount of ["wall", "hang"]) for (const more of [{}, { size: 0.2 }, { size: 1.2, drop: 0.1 }, { drop: 1.13 }]) {
    const it = lantern(mount, { design, ...more }), name = `${design} ${mount} ${JSON.stringify(more)}`;
    const { fixing, halo, ...rest } = lanternSolids(it), { pivot, h, w, top } = lanternLayout(it), hung = Object.values(rest).flat();
    for (const [i, p] of [...fixing, ...hung, ...halo].entries()) assert.deepEqual(problemsOf(p), [], `${name} part ${i}`);
    const all = [...fixing, ...shift(hung, pivot)];
    assert.deepEqual(floating(all, 0.002), [], `${name}: a part floats`);
    const y = shift(hung, pivot).flatMap(p => every(p, 1)), x = hung.flatMap(p => every(p, 0));
    assert.ok(Math.abs(Math.min(...y) - (top[1] - h)) < 0.02 * h, `${name}: ends at ${Math.min(...y)}, planned ${top[1] - h}`);
    assert.ok(Math.max(...x) <= w / 2 * 1.02 && Math.max(...x) > 0.4 * w, `${name}: half as wide as ${Math.max(...x)}, planned ${w / 2}`);
    if (mount === "hang") {
      assert.ok(Math.abs(Math.max(...fixing.flatMap(p => every(p, 1))) - ROSE_UP) < 1e-9 && ROSE_UP > 0.05, "the rose goes into the underside past what the measurement rounds off");
    } else {
      const z = (p: Part) => Math.min(...every(p, 2)), behind = fixing.filter(p => z(p) < -0.001);
      assert.ok(Math.abs(z(fixing[0])) < 0.005, "the plate reaches the wall");
      assert.equal(behind.length, 2, "only the two bolts' shanks are behind the wall");
      assert.ok(Math.min(...all.slice(fixing.length).flatMap(p => every(p, 2))) > 0.05, "the lantern clears the wall");
    }
  }
});

test("the check for floating parts finds one", limit, () => {
  const a = tube([[0, 0, 0], [1, 0, 0]], 0.01, 8), b = tube([[0.5, 0.025, 0], [0.5, 1, 0]], 0.01, 8);
  assert.ok(Math.abs(gapBetween(a, b, 0.05) - 0.015) < 0.001);
  assert.deepEqual(floating([a, b], 0.002), [1]);
  assert.deepEqual(floating([a, tube([[0.5, -1, 0], [0.5, 1, 0]], 0.01, 8)], 0.002), []);
});
