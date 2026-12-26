import assert from "node:assert/strict";
import { test } from "node:test";
import { birdAt, FLOCK_DESIGN_IDS, FLOCK_STEPS, flockTable, inFilled, wingAt, type Airspace, type FlockInput } from "../src/kinds/flockPlan.ts";

const timeout = { timeout: 60_000 };
type V3 = [number, number, number];
const dist = (a: readonly number[], b: readonly number[]) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);

/** A ledge 8 m long and 4 m up; they pass over the walker at the origin and end on the ground beyond. */
const flight = (design: string, over: Partial<FlockInput> = {}): FlockInput =>
  ({ design, seed: 5, ledge: [[-10, 4, -4], [-10, 4, 4]], through: [0, 3.7, 0], to: [12, 0.1, 3], seconds: 9, ...over });

/** A hall 30 x 8 x 16 m of 0.5 m cells: floor filled, and a wall across it at x = -4 with a gap on one side. */
function hall(gap = true): Airspace {
  const size: V3 = [60, 16, 32], origin: V3 = [-15, -0.5, -8], filled = new Uint8Array(size[0] * size[1] * size[2]);
  for (let y = 0; y < size[1]; y++) for (let z = 0; z < size[2]; z++) for (let x = 0; x < size[0]; x++) {
    const wall = x === 22 && !(gap && z >= 22 && z < 30 && y >= 2 && y < 14);
    const shell = y === 0 || y === size[1] - 1 || x === 0 || x === size[0] - 1 || z === 0 || z === size[2] - 1;
    if (wall || shell) filled[x + size[0] * (z + size[2] * y)] = 1;
  }
  return { origin, cell: 0.5, size, filled };
}
/**
 * What a voxelized station looks like: 22 x 5 x 16 m of 0.25 m cells, with columns, a wall whose only openings are a
 * doorway and a slot under the ceiling, clutter on the floor and loose cells in the air, a rough ledge, and a second wall to land behind. `n` picks the clutter.
 */
function station(n: number, columns = true): Airspace {
  const size: V3 = [88, 20, 64], origin: V3 = [-11, -0.25, -8], filled = new Uint8Array(size[0] * size[1] * size[2]);
  let state = n;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const fill = (x: number, y: number, z: number) => { if (x >= 0 && y >= 0 && z >= 0 && x < size[0] && y < size[1] && z < size[2]) filled[x + size[0] * (z + size[2] * y)] = 1; };
  for (let y = 0; y < size[1]; y++) for (let z = 0; z < size[2]; z++) for (let x = 0; x < size[0]; x++) {
    const shell = y === 0 || y === size[1] - 1 || x === 0 || x === size[0] - 1 || z === 0 || z === size[2] - 1;
    const wall = x === 40 && !(z >= 40 && z < 46 && y < 10) && !(z >= 14 && z < 34 && y >= 14 && y < 18);
    const column = columns && x % 14 < 2 && z % 16 < 2 && x > 4;
    if (shell || wall || column) fill(x, y, z);
  }
  for (let k = 0; k < 40; k++) { // benches, bins, hanging signs
    const [x, z] = [6 + Math.floor(random() * 50), 2 + Math.floor(random() * 58)], hung = random() < 0.4;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) for (let h = 0; h < 3; h++) fill(x + i, hung ? 15 + h : 1 + h, z + j);
  }
  for (let k = 0; k < 150; k++) fill(Math.floor(random() * size[0]), Math.floor(random() * size[1]), Math.floor(random() * size[2]));
  for (let z = 14; z <= 42; z++) for (let y = 0; y < 13; y++) { for (let x = 5; x < 9; x++) filled[x + size[0] * (z + size[2] * y)] = x === 5 && y < 9 ? 1 : 0; } // the ledge, open before it
  for (let z = 14; z <= 42; z++) { if (random() < 0.5) fill(5, 9, z); if (random() < 0.5) fill(6, 9 + Math.floor(random() * 3), z); } // its rough edge
  for (let y = 0; y < 14; y++) for (let z = 0; z < 48; z++) fill(58, y, z); // a stall's back wall before where they land, open at one end and over it
  return { origin, cell: 0.25, size, filled };
}
/** The nearest any two birds come, at the steps and between them, where a frame may fall. */
function nearest(table: ReturnType<typeof flockTable>) {
  let least = Infinity, last: V3[] | undefined;
  eachStep(table, (_, at) => {
    const now = Array.from({ length: table.birds }, (_, b) => at(b)), was = last ?? now;
    const order = now.map((_, b) => b).sort((a, b) => now[a][0] - now[b][0]);
    order.forEach((a, i) => {
      for (let j = i + 1; j < order.length && now[order[j]][0] - now[a][0] < 0.8; j++) {
        const b = order[j], from = was[a].map((v, c) => v - was[b][c]), by = now[a].map((v, c) => v - now[b][c] - from[c]);
        const long = by.reduce((sum, v) => sum + v * v, 0), k = long ? Math.min(1, Math.max(0, -from.reduce((sum, v, c) => sum + v * by[c], 0) / long)) : 0;
        least = Math.min(least, Math.hypot(...from.map((v, c) => v + k * by[c])));
      }
    });
    last = now;
  });
  return least;
}
const eachStep = (table: ReturnType<typeof flockTable>, visit: (step: number, at: (bird: number) => V3) => void) => {
  for (let k = 0; k < table.steps; k++) visit(k, b => {
    const i = 3 * (k * table.birds + b);
    return [table.pos[i], table.pos[i + 1], table.pos[i + 2]];
  });
};

for (const design of FLOCK_DESIGN_IDS) {
  test(`${design}: two builds are equal, a bird's place at 6 s does not depend on what was asked before`, timeout, () => {
    const table = flockTable("birds", flight(design)), again = flockTable("birds", flight(design));
    assert.deepEqual(table.pos, again.pos);
    assert.deepEqual(table.dir, again.dir);
    assert.deepEqual(table.bank, again.bank);
    const fresh = birdAt(table, 3, 6);
    birdAt(table, 3, 9); birdAt(table, 3, 2);
    assert.deepEqual(birdAt(table, 3, 6), fresh);
    assert.deepEqual(birdAt(again, 3, 6), fresh);
    assert.notDeepEqual(flockTable("birds", flight(design, { seed: 6 })).pos, table.pos);
    assert.ok(table.pos.every(Number.isFinite) && table.dir.every(Number.isFinite) && table.bank.every(Number.isFinite));
  });

  test(`${design}: no two birds come within 0.15 m, and none jumps`, timeout, () => {
    const table = flockTable("birds", flight(design));
    let last: V3[] | undefined, fastest = 0;
    eachStep(table, (_, at) => {
      const now = Array.from({ length: table.birds }, (_, b) => at(b));
      last?.forEach((p, b) => { fastest = Math.max(fastest, dist(p, now[b]) * FLOCK_STEPS); });
      last = now;
    });
    assert.ok(nearest(table) >= 0.15, `${nearest(table).toFixed(3)} m apart`);
    assert.ok(fastest < 25, `${fastest.toFixed(1)} m/s`);
  });

  test(`${design}: the flock passes its through point, and leans into its turns, never past 60 degrees`, timeout, () => {
    const table = flockTable("birds", flight(design));
    let closest = Infinity, steepest = 0, change = 0;
    eachStep(table, (_, at) => {
      const middle: V3 = [0, 0, 0];
      for (let b = 0; b < table.birds; b++) at(b).forEach((v, i) => { middle[i] += v / table.birds; });
      closest = Math.min(closest, dist(middle, [0, 3.7, 0]));
    });
    for (let i = 0; i < table.bank.length; i++) {
      steepest = Math.max(steepest, Math.abs(table.bank[i]));
      if (i >= table.birds) change = Math.max(change, Math.abs(table.bank[i] - table.bank[i - table.birds]));
    }
    assert.ok(closest < 2, `the middle of the flock came no nearer than ${closest.toFixed(2)} m`);
    assert.ok(steepest <= Math.PI / 3 + 1e-6 && steepest > 0.05, `banked up to ${steepest}`);
    assert.ok(change < 0.1, `rolls ${change} in one step`);
  });

  test(`${design}: no bird enters what the scan fills, away from where it perches, and they find the gap in a wall`, timeout, () => {
    const air = hall(), input = flight(design, { ledge: [[-12, 1.5, -4], [-12, 1.5, 4]], through: [2, 3.5, 0], to: [11, 0.1, 3] });
    const table = flockTable("birds", input, air);
    let through = 0;
    eachStep(table, (k, at) => {
      for (let b = 0; b < table.birds; b++) {
        const p = at(b);
        if (inFilled(air, p) && dist(p, table.rest[b].from) > 0.8 && dist(p, table.rest[b].to) > 0.8) {
          assert.fail(`bird ${b} is in a filled cell at ${p.map(v => v.toFixed(2))}, ${(k / FLOCK_STEPS).toFixed(2)} s`);
        }
        if (k === table.steps - 1 && p[0] > -4) through++;
      }
    });
    assert.ok(through > 0.9 * table.birds, `${through} of ${table.birds} got past the wall`);
  });
}

test("perching birds stay on the ledge until they take off, and land apart and still", timeout, () => {
  const table = flockTable("birds", flight("pigeons", { seconds: 14 }));
  for (let b = 0; b < table.birds; b++) {
    const start = birdAt(table, b, -1);
    assert.deepEqual(start, birdAt(table, b, 0));
    assert.ok(Math.abs(start.pos[0] + 10) < 1e-6 && Math.abs(start.pos[1] - 4) < 1e-6 && Math.abs(start.pos[2]) <= 4 + 1e-6);
    assert.equal(start.bank, 0);
    assert.equal(wingAt(table, b, -1), 0, "wings folded");
    const end = birdAt(table, b, 14), before = birdAt(table, b, 13.5);
    assert.deepEqual(end.pos, before.pos, "standing");
    assert.ok(Math.abs(end.pos[1] - 0.1) < 1e-6 && dist(end.pos, [12, 0.1, 3]) < 3);
    assert.equal(wingAt(table, b, 14), 0);
  }
  assert.notEqual(birdAt(table, 0, 1.5).pos[0], -10);
});

test("a turn to the right banks right, a turn to the left banks left, a straight flight hardly at all", timeout, () => {
  const lean = (to: V3) => {
    const table = flockTable("birds", flight("gulls", { ledge: [[-20, 5, 0]], through: [0, 5, 0], to, seconds: 6 }));
    let sum = 0;
    for (const bank of table.bank.subarray(0, 4 * FLOCK_STEPS * table.birds)) sum += bank;
    return sum / (4 * FLOCK_STEPS * table.birds);
  };
  // flying along +x with +y up, +z is to the right
  assert.ok(lean([4, 5, 18]) > 0.03);
  assert.ok(lean([4, 5, -18]) < -0.03);
  assert.ok(Math.abs(lean([40, 5, 0])) < 0.03);
});

test("wings beat at the design's rate from the time alone, gulls mostly gliding", timeout, () => {
  const beats = (design: string) => {
    const table = flockTable("birds", flight(design));
    let moving = 0, n = 0;
    for (let b = 0; b < 5; b++) for (let s = 2; s < 5; s += 1 / 60) {
      const w = wingAt(table, b, s);
      assert.ok(Math.abs(w) <= 1.2);
      moving += Math.abs(wingAt(table, b, s + 1 / 60) - w); n++;
    }
    return moving / n;
  };
  const pigeons = beats("pigeons"), gulls = beats("gulls"), crows = beats("crows");
  assert.ok(gulls < 0.3 * pigeons && crows < pigeons && gulls > 0, `${[pigeons, gulls, crows]}`);
  const table = flockTable("birds", flight("crows")), w = wingAt(table, 2, 3.3);
  wingAt(table, 2, 9);
  assert.equal(wingAt(table, 2, 3.3), w);
});

test("a flight the place does not allow is refused, naming the piece and the point", timeout, () => {
  const air = hall(), inside = { ledge: [[-12, 1.5, -4], [-12, 1.5, 4]] as V3[], through: [2, 3.5, 0] as V3, to: [11, 0.1, 3] as V3 };
  const refuse = (over: Partial<FlockInput>, why: RegExp, space: Airspace | undefined = air) =>
    assert.throws(() => flockTable("birds", flight("pigeons", { ...inside, ...over }), space), (e: Error) => {
      assert.match(e.message, /graphic "birds"/);
      assert.match(e.message, why);
      return true;
    });
  refuse({ through: [-3.9, 3, 0] }, /through point \(-3\.90, 3\.00, 0\.00\) is inside/);
  refuse({ ledge: [[-12, 6.4, -4], [-12, 6.4, 4]] }, /take off/);
  refuse({ to: [-3.9, 3, 0] }, /land/);
  refuse({}, /no free way/, hall(false));
  refuse({ ledge: [[-12, 1.5, 0], [-12, 1.5, 1]] }, /ledge holds 5 birds and it needs 24/);
  refuse({ ledge: [] }, /ledge/);
  refuse({ design: "constructor" }, /pigeons, murmuration, gulls, crows/);
  refuse({ count: 401 }, /count/);
  refuse({ seconds: 0 }, /seconds/);
  refuse({ through: [Number.NaN, 0, 0] }, /through/);
  assert.equal(flockTable("birds", flight("pigeons", { ...inside, count: 4 }), air).birds, 4);
});

for (const design of ["pigeons", "crows", "murmuration"]) {
  test(`${design} in a cluttered station: none stuck, none in the scan, never nearer than 0.15 m, and those that land all land`, timeout, () => {
    for (const n of [1, 2, 3]) {
      const lands = design !== "murmuration", air = station(n, lands); // no circle fits between the columns
      const table = flockTable("birds", {
        design, seed: n, count: lands ? undefined : 120, seconds: 18, through: [-3, 3, 2.6], to: lands ? [6.5, 0, 1.5] : [0.5, 2.4, 2],
        ledge: lands ? [[-9.6, 2, -4], [-9.6, 2, 2]] : [[-7.6, 3.2, 1]],
      }, air);
      assert.ok(nearest(table) >= 0.15, `station ${n}: ${nearest(table).toFixed(3)} m apart`);
      if (lands) assert.deepEqual([...table.stand].filter(s => s === Infinity), [], `station ${n}: birds left in the air`);
      const spot = Array.from({ length: table.birds }, (_, b) => birdAt(table, b, 0).pos), since = new Float64Array(table.birds);
      eachStep(table, (k, at) => {
        for (let b = 0; b < table.birds; b++) {
          const p = at(b), t = k / FLOCK_STEPS;
          if (inFilled(air, p) && !(lands && (dist(p, table.rest[b].from) < 0.85 || dist(p, table.rest[b].to) < 0.85))) assert.fail(`station ${n}: bird ${b} is in the scan at ${t.toFixed(2)} s`);
          if (dist(p, spot[b]) > 0.2 || t < table.leave[b] || t >= table.stand[b]) { spot[b] = p; since[b] = t; }
          assert.ok(t - since[b] < 3.1, `station ${n}: bird ${b} hangs in the air at ${p.map(v => v.toFixed(2))} from ${since[b].toFixed(1)} s`);
        }
      });
    }
  });
}

test("birds land at the ground's own height on stairs, and not where it was not measured or drops away", timeout, () => {
  // steps 0.17 m high and 0.3 m deep up from x = 12; a drop past z = 4.5; nothing measured before z = 1.5
  const groundAt = (x: number, z: number) => z < 1.5 ? undefined : z > 4.5 ? -3 : 0.1 + 0.17 * Math.max(0, Math.floor((x - 12) / 0.3));
  const table = flockTable("birds", flight("pigeons", { seconds: 20, groundAt, count: 16 }));
  let steps = 0;
  for (let b = 0; b < table.birds; b++) {
    const { pos: [x, y, z] } = birdAt(table, b, 20);
    assert.ok(z >= 1.5 && z <= 4.5, `bird ${b} stands at z = ${z}`);
    assert.ok(Math.abs(y - groundAt(table.rest[b].to[0], z)!) < 1e-5, `bird ${b} stands at ${y} m where the ground is at ${groundAt(x, z)}`);
    if (y > 0.2) steps++;
  }
  assert.ok(steps > 2, `${steps} on the steps`);
  assert.throws(() => flockTable("birds", flight("pigeons", { groundAt: () => undefined })), /graphic "birds": only 0 of its 24 birds find room to land/);
});

test("birds perch where the ledge has free air over it, and a flight that cannot end well is refused by name", timeout, () => {
  const air = station(1), [nx, , nz] = air.size, input: FlockInput = { design: "crows", seed: 2, ledge: [[-9.6, 2, -4], [-9.6, 2, 2]], through: [-3, 3, 2.6], to: [6.5, 0, 1.5], seconds: 18, count: 8 };
  for (let y = 9; y < 14; y++) for (let z = 16; z < 26; z++) air.filled[5 + nx * (z + nz * y)] = 1; // a sign over the ledge's near part
  const table = flockTable("birds", input, air);
  for (const { from } of table.rest) assert.ok(from[2] >= -1.5, `a bird starts at z = ${from[2]}, under the sign`);
  const refuse = (over: Partial<FlockInput>, why: RegExp) => assert.throws(() => flockTable("birds", { ...input, ...over }, air), why);
  refuse({ count: 20 }, /graphic "birds": it cannot take off: only \d+ of its 20 birds find a place on the ledge/);
  const ceiling = { ...input, count: undefined, ledge: [[-7.6, 3.2, 1]] as V3[] };
  refuse({ ...ceiling, design: "gulls", to: [1, 2, 6] }, /graphic "birds": it cannot circle at \(1\.00, 2\.00, 6\.00\)/);
});
