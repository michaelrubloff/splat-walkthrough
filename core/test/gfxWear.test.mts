import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
const review = new URL("../../review/package.json", import.meta.url).href;
registerHooks({ resolve(name, context, next) {
  return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
} });
const limit = { timeout: 20000 };
const DEFAULT_SEED = 7;
test("dark plate option reveals a worn rim and protects the center and light lettering", limit, async () => {
  const { plateWear, wearField, numberOps, f32Ops } = await load();
  const dark = [17, 20, 24].map(v => ((v / 255 + .055) / 1.055) ** 2.4);
  const encoded = (v: number) => 255 * (1.055 * v ** (1 / 2.4) - .055);
  const gray = [.6, .6, .6];
  const edge: number[] = [], face: number[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = (x + .5) / W, v = (y + .5) / H;
    const { factor, grime, depositRust: rust } = wearField(numberOps, u, v, 0, DEFAULT_SEED, { grime: 1, rust: 1 }, true, true);
    assert.ok(rust !== undefined);
    const revised = plateWear(numberOps, dark, factor, grime, rust);
    const shader = plateWear(f32Ops, dark, factor, grime, rust);
    assert.ok(revised.every((c, i) => Math.abs(c - shader[i]) < 1e-6));
    assert.ok(lum(revised) - lum(dark) <= .12);
    assert.deepEqual(plateWear(numberOps, gray, factor, grime, rust), factor.map(k => k * .6));
    const change = Math.abs(encoded(lum(revised)) - encoded(lum(dark)));
    if (Math.min(u, v, 1 - u, 1 - v) < .05) edge.push(change);
    if (Math.abs(u - .5) < .3 && Math.abs(v - .5) < .2) face.push(change);
  }
  const mean = (values: number[]) => values.reduce((s, v) => s + v, 0) / values.length;
  assert.ok(mean(edge) >= 12, String(mean(edge)));
  assert.ok(mean(face) < 3, String(mean(face)));
  assert.deepEqual(plateWear(numberOps, dark, [1, 1, 1], 0, 0), dark);
});
const W = 160, H = 80;

const lum = (f: number[]) => 0.299 * f[0] + 0.587 * f[1] + 0.114 * f[2];
const chroma = (f: number[]) => (Math.max(...f) - Math.min(...f)) / Math.max(...f);

/** Capitals in two rows across the middle of a face, as a sign, label, ticker, board or blade sets them. */
function lettering(u: number, v: number): boolean {
  const rows = [[0.62, 0.8], [0.3, 0.48]];
  if (!rows.some(([a, b]) => v >= a && v <= b) || u < 0.08 || u > 0.92) return false;
  const cell = Math.floor((u - 0.08) / 0.84 * 14);
  return cell % 5 !== 4 && ((u - 0.08) / 0.84 * 14) % 1 < 0.7;
}

/** Wider lettering with no side margin: a banner running nearly edge to edge. */
function wideLettering(u: number, v: number): boolean {
  return v >= 0.4 && v <= 0.6 && u >= 0.03 && u <= 0.97 && ((u - 0.03) / 0.94 * 20) % 1 < 0.7;
}

async function load() { return await import("../src/gfxWear.ts"); }

test("successive dark plate treatments preserve light ink but can lift dark ink near the edges", limit, async t => {
  const { plateWear, wearField, numberOps, f32Ops, WEAR_STRENGTH } = await load();
  const ink = [17, 20, 24].map(v => ((v / 255 + .055) / 1.055) ** 2.4);
  const display = ([r, g, b]: number[]) =>
    255 * (1.055 * (.2126 * r + .7152 * g + .0722 * b) ** (1 / 2.4) - .055);
  // gfxTreat applies one field at a time. Each step sees the albedo left by the preceding treatment.
  for (const ops of [numberOps, f32Ops]) for (const seed of [DEFAULT_SEED, 26]) {
    let samples = 0, afterRust = 0, afterNeglected = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const u = (x + .5) / W, v = (y + .5) / H;
      if (!lettering(u, v) && !wideLettering(u, v)) continue;
      samples++;
      let dark = ink, light = [.6, .6, .6], classic = light;
      for (const treatment of ["grime", "rust", "neglected"] as const) {
        const w = wearField(ops, u, v, 0, seed, WEAR_STRENGTH[treatment], true, true);
        const deposit = w.depositRust ?? w.rust;
        light = plateWear(ops, light, w.factor, w.grime, deposit);
        classic = classic.map((k, i) => ops.mul(k, w.factor[i]));
        assert.deepEqual(light, classic);
        dark = plateWear(ops, dark, w.factor, w.grime, deposit);
        if (Math.abs(display(dark) - display(ink)) > 5) {
          if (treatment === "rust") afterRust++;
          if (treatment === "neglected") afterNeglected++;
        }
      }
    }
    assert.equal(samples, 3600);
    t.diagnostic(`seed ${seed} ${ops === f32Ops ? "f32" : "f64"} dark ink over 5 display levels after grime+rust `
      + `${afterRust}/${samples}, with neglected ${afterNeglected}/${samples}`);
    // A regression bound on dark ink for these fixtures, separate from classic linear attenuation below.
    const baseline = seed === DEFAULT_SEED ? .13 : .17;
    assert.ok(Math.max(afterRust, afterNeglected) / samples <= baseline);
  }
});

test("grime and rust together cover at most 15% of a face's lettering at the default seed", limit, async () => {
  const { wearAt, f32Ops } = await load();
  // Several seeds, f64 and float32 (the GPU's), and lettering that runs close to the edge band (u 0.03..0.97).
  for (const ops of [undefined, f32Ops]) for (const seed of [DEFAULT_SEED, 1, 42, 1234]) for (const up of [0, 0.5, 1]) {
    let letters = 0, covered = 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const u = (i + 0.5) / W, v = (j + 0.5) / H;
      if (!lettering(u, v) && !wideLettering(u, v)) continue;
      letters++;
      if (1 - lum(wearAt(u, v, up, seed, {}, ops).factor) > 0.05) covered++;
    }
    assert.ok(letters > 500);
    assert.ok(covered / letters <= 0.15, `seed ${seed} up ${up}: ${(100 * covered / letters).toFixed(1)}% of the lettering is weathered`);
  }
});

test("a smooth neon backing has seeded rust patches while ordinary plates keep their rivet wear", limit, async () => {
  const { wearField, numberOps } = await load();
  const strength = { grime: 1, rust: 1 };
  const smooth = (u: number, seed: number) => wearField(numberOps, u, 0.5, 0, seed, strength, false).rust;
  const center = 0.5 / 18;
  // The old plate at a rivet center and nearby on its rim (160f7d9).
  for (const [u, v, rust] of [[center, 0.5, 0.9744228868], [0.034, 0.09, 0.0285797623]]) {
    assert.ok(Math.abs(wearField(numberOps, u, v, 0, 7, strength).rust - rust) < 1e-8);
  }
  assert.ok(Math.abs(smooth(center, 7) - smooth(center + 0.01, 7)) < 0.2);
  const edge = (seed: number) => Array.from({ length: 32 }, (_, i) => smooth(i / 400, seed));
  assert.deepEqual(edge(7), edge(7));
  assert.notDeepEqual(edge(7), edge(8));
});

test("float32 evaluation keeps the caps and stays close to f64", limit, async () => {
  const { wearAt, f32Ops } = await load();
  let worst = 1, diff = 0;
  for (const seed of [7, 99999]) for (let j = 0; j < 40; j++) for (let i = 0; i < 80; i++) {
    const u = (i + 0.5) / 80, v = (j + 0.5) / 40;
    const a = wearAt(u, v, 0.5, seed, {}, f32Ops), b = wearAt(u, v, 0.5, seed);
    worst = Math.min(worst, lum(a.factor));
    diff += Math.abs(a.grime - b.grime) + Math.abs(a.rust - b.rust);
    assert.ok(chroma(a.factor) <= 0.3);
  }
  assert.ok(worst >= 0.7 - 1e-6, `f32 darkest ${worst}`);
  assert.ok(diff / 6400 < 0.01, `mean f32/f64 difference ${diff / 6400}`);
});

test("weathering darkens by at most 30% and stays low in chroma, at every seed", limit, async () => {
  const { wearAt } = await load();
  let worst = 1, chromaWorst = 0, rustChroma = 0;
  for (const seed of [1, 7, 42, 1234, 99999]) for (let j = 0; j < 40; j++) for (let i = 0; i < 80; i++) {
    const w = wearAt((i + 0.5) / 80, (j + 0.5) / 40, (i % 3) / 2, seed);
    worst = Math.min(worst, lum(w.factor));
    chromaWorst = Math.max(chromaWorst, chroma(w.factor));
    for (const c of w.factor) assert.ok(c > 0 && c <= 1);
    rustChroma = Math.max(rustChroma, chroma(wearAt((i + 0.5) / 80, 0.02, 0, seed, { grime: false, rust: true }).factor));
  }
  assert.ok(worst >= 0.7 - 1e-9, `darkest luminance factor ${worst}`);
  assert.ok(chromaWorst <= 0.3, `most saturated factor ${chromaWorst}`);
  assert.ok(rustChroma <= 0.3 && rustChroma > 0.05, `rust chroma ${rustChroma}: low-chroma oxide brown, still brown`);
});

test("weathering gathers at edges and bottoms, not in the middle of a face", limit, async () => {
  const { wearAt } = await load();
  const mean = (inside: (u: number, v: number) => boolean) => {
    let s = 0, n = 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const u = (i + 0.5) / W, v = (j + 0.5) / H;
      if (inside(u, v)) { s += 1 - lum(wearAt(u, v, 0.5, DEFAULT_SEED).factor); n++; }
    }
    return s / n;
  };
  const edge = mean((u, v) => Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5)) > 0.45);
  const middle = mean((u, v) => Math.abs(u - 0.5) < 0.3 && Math.abs(v - 0.5) < 0.2);
  assert.ok(edge > 3 * middle, `edge ${edge.toFixed(3)} vs middle ${middle.toFixed(3)}`);
  const bottom = mean((u, v) => v < 0.15 && u > 0.2 && u < 0.8);
  const top = mean((u, v) => v > 0.85 && u > 0.2 && u < 0.8);
  assert.ok(bottom > 1.5 * top, `bottom ${bottom.toFixed(3)} vs top ${top.toFixed(3)}`);
});

test("weathering is seeded: same seed repeats, another seed differs, and it is soft not stepped", limit, async () => {
  const { wearAt } = await load();
  const a = wearAt(0.31, 0.07, 0.4, 7), b = wearAt(0.31, 0.07, 0.4, 7), c = wearAt(0.31, 0.07, 0.4, 8);
  assert.deepEqual(a, b);
  const grid = (seed: number) => Array.from({ length: 200 }, (_, i) => wearAt((i + 0.5) / 200, 0.04, 0, seed).grime);
  assert.notDeepEqual(grid(7), grid(8));
  assert.notDeepEqual(a, c);
  // No hard-edged decal: neighbouring samples (1/400 of the face) never jump by more than 0.15.
  let jump = 0;
  for (let j = 0; j < 400; j++) for (const v of [0.03, 0.5]) {
    jump = Math.max(jump, Math.abs(wearAt(j / 400, v, 0.5, 7).grime - wearAt((j + 1) / 400, v, 0.5, 7).grime));
  }
  assert.ok(jump < 0.15, `largest step ${jump}`);
});

test("rust-only and grime-only requests leave the other out; neither leaves albedo alone", limit, async () => {
  const { wearAt } = await load();
  const none = wearAt(0.02, 0.02, 0, 7, { grime: false, rust: false });
  assert.deepEqual(none.factor, [1, 1, 1]);
  const grimeOnly = wearAt(0.02, 0.02, 0, 7, { grime: true, rust: false });
  assert.ok(Math.abs(grimeOnly.factor[0] - grimeOnly.factor[2]) < 1e-9, "grime is grey");
  assert.ok(grimeOnly.factor[0] < 1);
});

test("dead tubes, flicker and drained colour stay visible", limit, async () => {
  const { deadMask, flickerGain, DRAIN_KEEP } = await import("../src/gfxTreat.ts");
  for (const n of [3, 4, 6, 8]) assert.ok(deadMask(7, n).some(Boolean), `at least one of ${n} is dead`);
  assert.equal(deadMask(7, 100).filter(Boolean).length, 12);
  assert.equal(deadMask(7, 2).filter(Boolean).length, 0, "a pair stays lit");
  let lo = 1, hi = 0;
  for (let t = 0; t < 20; t += 0.01) { const g = flickerGain(t, 1.3); lo = Math.min(lo, g); hi = Math.max(hi, g); }
  assert.ok(lo <= 0.3 && hi <= 1 + 1e-9 && hi > 0.9, `flicker range ${lo}..${hi}`);
  assert.ok(DRAIN_KEEP <= 0.45 && DRAIN_KEEP > 0.2, "drained keeps some colour but clearly less");
});

test("uv sanity: only plate-spanning flat uv gets wear", limit, async () => {
  const { uvSpansPlate } = await load();
  const geo = (type: string, uvs?: number[][]) => ({ type, getAttribute: (n: string) => n === "uv" && uvs ? {
    itemSize: 2, count: uvs.length, getX: (i: number) => uvs[i][0], getY: (i: number) => uvs[i][1] } : undefined });
  const quad = [[0, 0], [1, 0], [0, 1], [1, 1]];
  assert.equal(uvSpansPlate(geo("PlaneGeometry", quad)), true);
  assert.equal(uvSpansPlate(geo("BoxGeometry", quad)), true);
  assert.equal(uvSpansPlate(geo("BufferGeometry")), false, "no uv: neutral");
  assert.equal(uvSpansPlate(geo("TubeGeometry", quad)), false, "tube uv wraps");
  assert.equal(uvSpansPlate(geo("SphereGeometry", quad)), false, "bulb uv wraps");
  assert.equal(uvSpansPlate(geo("BufferGeometry", [[0, 0], [0.2, 0], [0, 0.2], [0.2, 0.2]])), false, "a small corner of uv space");
  assert.equal(uvSpansPlate(geo("BufferGeometry", [[0, 0], [5, 0], [0, 5], [5, 5]])), false, "tiled uv");
});

test("gateWear shuts wear per mesh: a tube or uv-less mesh gets a twin without wear, plates sharing its material keep it", limit, async () => {
  const THREE = await import("three/webgpu");
  const { fittedMaterial, fitSurfaces } = await import("../src/fitLight.ts");
  const { applyTreatments, gateWear } = await import("../src/gfxTreat.ts");
  const { shaderHarness } = await import("./shaderBuilder.mts");
  const cube = new THREE.CubeTexture();
  const { material: steel, setLight } = fittedMaterial({ color: [0.8, 0.8, 0.8], roughness: 0.5, metalness: 0 }, cube);
  applyTreatments(steel, ["grime", "rust"], 7);
  const clean = fittedMaterial({ color: [1, 1, 1], roughness: 0.5, metalness: 0 }, cube).material;
  const tubeGeometry = new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(), new THREE.Vector3(1, 0, 0)), 4, 0.1, 6);
  // one steel material on a plate, a box, a tube and a mesh with no uv, as builders share it between plates and rods
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), steel), box = new THREE.Mesh(new THREE.BoxGeometry(), steel);
  const tube = new THREE.Mesh(tubeGeometry, steel), bare = new THREE.Mesh(new THREE.BufferGeometry(), steel);
  const plain = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), clean);
  const group = new THREE.Group();
  group.add(box, tube);
  const roots = [plate, group, bare, plain];
  const { open, shut } = gateWear(roots);
  assert.deepEqual(open, [plate, box]);
  assert.deepEqual(shut, [tube, bare]);
  assert.equal(plate.material, steel, "the plates keep the worn material");
  assert.equal(box.material, steel);
  assert.equal(steel.userData.wearGate, 1, "and its wear stays open");
  const twin = tube.material as InstanceType<typeof THREE.Material>;
  assert.notEqual(twin, steel);
  assert.equal(bare.material, twin, "one twin a material");
  assert.equal(twin.userData.wearGate, 0, "the twin's wear is shut");
  assert.equal(fitSurfaces.get(twin), fitSurfaces.get(steel), "the twin is the same fitted surface");
  assert.equal(plain.material, clean, "a material with no wear is left alone");
  // asked again it changes nothing and says the same
  assert.deepEqual(gateWear(roots), { open: [plate, box], shut: [tube, bare] });
  assert.equal(tube.material, twin);
  // the gate is a uniform read from each drawn material: the twin builds the same shader, so it costs no new program
  const { build } = shaderHarness("WGSL");
  const camera = new THREE.PerspectiveCamera();
  const shader = (mesh: InstanceType<typeof THREE.Mesh>) => build(new THREE.Mesh(mesh.geometry, mesh.material as typeof steel), camera).fragmentShader;
  assert.equal(shader(new THREE.Mesh(tubeGeometry, twin)), shader(new THREE.Mesh(tubeGeometry, steel)));
  const original = tube.material.colorNode;
  setLight({ time: 1, cues: [{ kind: "grade", weight: 1, grade: {
    tone: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8], amount: 0.7, saturation: 1,
    shadows: [0, 0, 0], mids: [0, 0, 0], highlights: [0, 0, 0],
  } }] });
  assert.notEqual(tube.material.colorNode, original);
  assert.equal(tube.material.colorNode, steel.colorNode);
  assert.equal(shader(tube), shader(new THREE.Mesh(tubeGeometry, steel)));
});

test("the wear gate is the drawn material's userData.wearGate (three's materialReference reads the dotted path)", limit, async () => {
  const THREE = await import("three/webgpu");
  const { materialReference } = await import("three/tsl");
  const { fittedMaterial } = await import("../src/fitLight.ts");
  const { applyTreatments, gateWear } = await import("../src/gfxTreat.ts");
  const { material } = fittedMaterial({ color: [0.8, 0.8, 0.8], roughness: 0.5, metalness: 0 }, new THREE.CubeTexture());
  applyTreatments(material, ["grime"], 7);
  const tube = new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(), new THREE.Vector3(1, 0, 0)), 4, 0.1, 6), material);
  gateWear([tube]);
  // the value three's node frame reads for each drawn object (MaterialReferenceNode.updateReference(frame))
  const gate = materialReference("userData.wearGate", "float");
  const read = (m: unknown) => {
    gate.updateReference({ material: m } as never);
    gate.update({ material: m } as never);
    return (gate.node as unknown as { value: number }).value;
  };
  assert.equal(read(material), 1);
  assert.equal(read(tube.material), 0);
});

test("wearTint is the wear field as canvas bytes: darker at a plate's border than its middle, white without wear", limit, async () => {
  // round 4: the classic sign, drawn without fitting, ignored a horror theme; its plate now takes the same field
  const { wearTint, wearAt } = await import("../src/gfxWear.ts");
  const bytes = wearTint(W, H, DEFAULT_SEED, ["grime", "rust"])!;
  assert.equal(bytes.length, 4 * W * H);
  const at = (x: number, y: number) => [0, 1, 2].map(k => bytes[4 * (y * W + x) + k]);
  const field = wearAt((5 + 0.5) / W, 1 - (H - 3 + 0.5) / H, 0, DEFAULT_SEED, { grime: 1, rust: 0 }).factor
    .map((g, k) => g * wearAt((5 + 0.5) / W, 1 - (H - 3 + 0.5) / H, 0, DEFAULT_SEED, { grime: 0, rust: 1 }).factor[k]);
  assert.deepEqual(at(5, H - 3), field.map(f => Math.round(f * 255)), "row 0 is the top, v up");
  const mean = (pick: (x: number, y: number) => boolean) => {
    let sum = 0, n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (pick(x, y)) { sum += lum(at(x, y)); n++; }
    return sum / n;
  };
  const border = mean((x, y) => x < 4 || y < 4 || x >= W - 4 || y >= H - 4);
  const middle = mean((x, y) => Math.abs(x - W / 2) < W / 8 && Math.abs(y - H / 2) < H / 8);
  assert.ok(border < middle - 20, `border ${border}, middle ${middle}`);
  for (let i = 0; i < W * H; i++) assert.ok(lum([bytes[4 * i], bytes[4 * i + 1], bytes[4 * i + 2]]) >= 255 * 0.7 - 1.5, "at most 30 % darker");
  assert.equal(wearTint(W, H, DEFAULT_SEED, ["flicker", "drained"]), undefined, "nothing that wears");
  assert.ok(wearTint(W, H, DEFAULT_SEED, ["neglected"]), "neglected wears too");
});
