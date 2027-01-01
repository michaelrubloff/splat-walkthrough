import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { ArrowItem, BladeItem, BoardItem, GfxConfig, GfxItem, LabelItem, MarqueeItem, NeonItem, PylonItem, RouteItem, SignItem, TickerItem, TitleItem } from "../src/gfxPlan.ts";

const review = new URL("../../review/package.json", import.meta.url).href;
const coreSrcUrl = new URL("../src/", import.meta.url).href;
const stubJson: Record<string, string> = {
  "stub:scene.json": JSON.stringify({
    scale: 1,
    flipX: false,
    rot: [0, 0, 0],
    floor: 0,
    room: { C: [0, 0], A: [1, 0], N: [0, 1] },
  }),
  "stub:floor.json": JSON.stringify({ res: 0.05, x0: 0, z0: 0, nx: 0, nz: 0, h: [] }),
  "stub:floors.json": "[]",
  "stub:afdepth.json": JSON.stringify({ fps: 30, frames: 0, checksum: 0, depth: [] }),
  "stub:package.json": JSON.stringify({ name: "test-project" }),
};

const hook = registerHooks({
  resolve(name, context, next) {
    if (/^(three(\/|$)|@sparkjsdev\/radix)/.test(name)) {
      return next(name, { ...context, parentURL: review });
    }
    if (context.parentURL?.startsWith(coreSrcUrl)) {
      if (name === "./scene.json") return { url: "stub:scene.json", shortCircuit: true };
      if (name === "./generated/floor.json") return { url: "stub:floor.json", shortCircuit: true };
      if (name === "./generated/floors.json") return { url: "stub:floors.json", shortCircuit: true };
      if (name === "./generated/afdepth.json") return { url: "stub:afdepth.json", shortCircuit: true };
      if (name === "../package.json") return { url: "stub:package.json", shortCircuit: true };
    }
    return next(name, context);
  },
  load(url, context, next) {
    if (url in stubJson) {
      return { format: "json", source: stubJson[url], shortCircuit: true };
    }
    return next(url, context);
  },
});

const {
  COMPANION_DISSOLVE_BACK_S,
  COMPANION_DISSOLVE_REACH,
  COMPANION_DISSOLVE_SPEED,
  COMPANION_RIPPLE_AMP,
  COMPANION_RIPPLE_LIFE,
  COMPANION_RIPPLE_SPEED,
  COMPANION_RIPPLE_WAVE,
  companionCues,
  inFrame,
  inFrameFromFront,
  resolveGfx,
} = await import("../src/gfxResolve.ts");
const fxState = await import("../src/fxState.ts");
const { boardFrame, faceOf, marqueeFrame, neonFrame, readableFacing, screenAxes, tickerFrame, world } = await import("../src/gfxPlan.ts");
await import("../src/kinds/arrow.ts");
hook.deregister();

type FilmCam = import("../src/gfxResolve.ts").FilmCam;

const timeout = { timeout: 10_000 };

// Camera walking along +X at 1 m/s, looking down +X (-90 deg about +Y from local -Z).
const LOOK_POS_X: [number, number, number, number] = [0, -Math.SQRT1_2, 0, Math.SQRT1_2];
const walkAlongX = (seconds = 15, fps = 30, y = 1.6): FilmCam => ({
  fps,
  frames: Math.round(seconds * fps),
  frameSize: [1920, 1080],
  hFov: 64,
  pose: (f) => ({ pos: [f / fps, y, 0], quat: LOOK_POS_X }),
});

const baseCfg = (items: GfxItem[]): GfxConfig => ({
  items,
  light: { exposure: 1, wb: [1, 1, 1] },
  textured: false,
  fonts: { head: "Archivo", headWeight: 800, body: "Source Sans 3", bodyWeight: 500 },
  colors: { plate: "#20242a", accent: "#ff7a29", ink: "#f2f2f2", inkDim: "#b8bec6" },
});

const makeLabel = (name: string, u: number, v = 0, overrides: Partial<LabelItem> = {}): LabelItem => ({
  kind: "label",
  name,
  t0: 0,
  faceToward: { u: u - 5, v },
  at: { u, v, y: 1.6 },
  w: 1.2,
  h: 0.6,
  text: "Marker",
  post: { floor: 0 },
  ...overrides,
});

const makeSign = (name: string, u: number, v = 0, overrides: Partial<SignItem> = {}): SignItem => ({
  kind: "sign",
  name,
  t0: 0,
  faceToward: { u: u - 5, v },
  at: { u, v, y: 2.5 },
  w: 1.4,
  h: 0.6,
  text: "Exit",
  hangTo: 3.5,
  ...overrides,
});

test("within wake resolves t0 to the first frame within distance and respects initial t0", timeout, () => {
  const cam = walkAlongX(15, 30);
  const item = makeLabel("pillar", 10, 0, { t0: 0, wake: { within: 3 } });
  const delayed = makeLabel("delayed", 10, 0, { t0: 8.5, wake: { within: 3 } });
  const resolved = resolveGfx(baseCfg([item, delayed]), cam);

  assert.ok(Math.abs(resolved.items[0].t0 - 7.0) <= 1 / cam.fps, `expected ~7.0 s, got ${resolved.items[0].t0}`);
  assert.equal("wake" in resolved.items[0], false);
  assert.ok(Math.abs(resolved.items[1].t0 - 8.5) <= 1 / cam.fps, `expected ~8.5 s, got ${resolved.items[1].t0}`);
  assert.equal("wake" in resolved.items[1], false);

  const far = makeLabel("off-route", 10, 5, { t0: 0, wake: { within: 3 } });
  assert.throws(() => resolveGfx(baseCfg([far]), cam), {
    message: 'graphic "off-route": its wake never happens in this walk (camera never within 3 m)',
  });
});

test("wake resolved at or after until throws and before until resolves", timeout, () => {
  const cam = walkAlongX(15, 30);
  const tooLate = makeLabel("pillar", 10, 0, { t0: 0, wake: { within: 3 }, until: 5 });
  assert.throws(() => resolveGfx(baseCfg([tooLate]), cam), {
    message: 'graphic "pillar": its wake happens at 7.00 s, after its until (5.00 s)',
  });

  const equal = makeLabel("equal-until", 10, 0, { t0: 0, wake: { within: 3 }, until: 7 });
  assert.throws(() => resolveGfx(baseCfg([equal]), cam), {
    message: 'graphic "equal-until": its wake happens at 7.00 s, after its until (7.00 s)',
  });

  const valid = makeLabel("pillar", 10, 0, { t0: 0, wake: { within: 3 }, until: 9 });
  const resolved = resolveGfx(baseCfg([valid]), cam);
  assert.ok(Math.abs(resolved.items[0].t0 - 7.0) <= 1 / cam.fps);
  assert.equal(resolved.items[0].until, 9);
  assert.equal("wake" in resolved.items[0], false);
});

test("PlayCanvas shows an original ticker at its camera wake on forward and backward seeks", timeout, async t => {
  const adapter = registerHooks({ resolve(name, context, next) {
    if (context.parentURL?.includes("/adapters/playcanvas/src/pc/")) {
      if (name.startsWith("../")) return next(new URL(name.slice(3), coreSrcUrl).href, context);
      if (name === "playcanvas") return { url: "data:text/javascript,export {}", shortCircuit: true };
      if (name === "./gfxTickerPc.ts") return { url: "data:text/javascript,export const makeTicker = () => ({objects:[{}],step() {},metrics:''})", shortCircuit: true };
    }
    return next(name, context);
  } });
  t.after(() => adapter.deregister());
  // The hooks above supply a stub engine and ticker, not the PlayCanvas SDK.
  // Specify just the adapter surface exercised by this isolated wake test.
  const file = new URL("../../adapters/playcanvas/src/pc/gfxPc.ts", import.meta.url);
  const { buildGfx }: {
    buildGfx(engine: Record<string, never>, config: GfxConfig, camera: FilmCam):
      Promise<{ update(t: number): void; objects: { enabled: boolean }[] }>;
  } = await import(file.href);
  assert.equal(typeof buildGfx, "function");
  const previous = globalThis.document;
  t.after(() => { globalThis.document = previous; });
  Object.assign(globalThis, { document: { fonts: ["Gfx Head", "Gfx Body"].map(family => ({ family, status: "loaded" })) } });
  const ticker: TickerItem = { kind: "ticker", name: "display", t0: 1, wake: { within: 1 }, from: { u: 9, v: 0 },
    to: { u: 11, v: 0 }, y: 2, message: "EXIT", faceToward: { u: 0, v: 2 } };
  const gfx = await buildGfx({}, baseCfg([ticker]), walkAlongX());
  for (const time of [1, 9, 8.9]) {
    gfx.update(time);
    assert.equal(gfx.objects[0].enabled, time >= 9);
  }
});

test("inView wake throws when behind the walk and resolves when entering frame", timeout, () => {
  const cam = walkAlongX(15, 30);
  const behind = makeLabel("behind-start", -5, 0, { t0: 0, wake: { inView: true } });
  assert.throws(() => resolveGfx(baseCfg([behind]), cam), {
    message: 'graphic "behind-start": its wake never happens in this walk (never in view)',
  });

  // Placed to the side at (u = 10, v = 3) while camera walks along +X looking straight ahead;
  // it is initially inside the 64 deg horizontal FOV at x = 0 (angle ~16.7 deg < 32 deg),
  // whereas at (u = 2, v = 3) it is at ~56 deg (> 32 deg) at x = 0 and never enters view.
  const ahead = makeLabel("ahead", 10, 0, { t0: 2.0, wake: { inView: true } });
  const resolvedAhead = resolveGfx(baseCfg([ahead]), cam);
  assert.ok(Math.abs(resolvedAhead.items[0].t0 - 2.0) <= 1 / cam.fps);
  assert.equal("wake" in resolvedAhead.items[0], false);

  // Camera turns from looking +Z (away from +X item) to looking +X at t = 4.0 s.
  const LOOK_POS_Z: [number, number, number, number] = [0, 1, 0, 0]; // 180 deg around +Y maps -Z to +Z
  const turningCam: FilmCam = {
    fps: 30,
    frames: 300,
    frameSize: [1920, 1080],
    hFov: 64,
    pose: (f) => ({ pos: [0, 1.6, 0], quat: f < 120 ? LOOK_POS_Z : LOOK_POS_X }),
  };
  const turnedTo = makeLabel("revealed", 6, 0, { t0: 0, wake: { inView: true } });
  const resolvedTurn = resolveGfx(baseCfg([turnedTo]), turningCam);
  assert.equal(resolvedTurn.items[0].t0, 4.0);
});

test("inFrame matches export-gfx rules for labels, routes, and tickers", timeout, () => {
  const cam = walkAlongX(15, 30);
  const pose0 = cam.pose(0);

  const routeAhead: RouteItem = {
    kind: "route",
    name: "walkway",
    t0: 0,
    from: { u: -2, v: 0 }, // behind camera, while middle (7) and far end (16) lie in front and inside vertical FOV
    to: { u: 16, v: 0 },
    step: 1,
    h: Array(19).fill(0),
  };
  assert.equal(inFrame(routeAhead, pose0, cam), true);

  const ticker: TickerItem = {
    kind: "ticker",
    name: "band",
    t0: 0,
    faceToward: { u: 0, v: 0 },
    from: { u: 10, v: -8 },
    to: { u: 10, v: 8 },
    y: 1.6,
    message: "HELLO ",
  };
  assert.equal(inFrame(ticker, pose0, cam), true);
  assert.equal(inFrame(makeLabel("behind", -5, 0), pose0, cam), false);
});

test("resolveGfx is pure and idempotent", timeout, () => {
  const cam = walkAlongX(15, 30);
  const cfg = baseCfg([
    makeLabel("pillar", 10, 0, { t0: 0, wake: { within: 3 } }),
    makeSign("fixed", 8, 0, { t0: 1.5 }),
  ]);
  const snapshot = structuredClone(cfg);

  const once = resolveGfx(cfg, cam);
  const twice = resolveGfx(once, cam);
  const again = resolveGfx(cfg, cam);

  assert.deepEqual(cfg, snapshot);
  assert.deepEqual(once, twice);
  assert.deepEqual(once, again);
  assert.notEqual(once, cfg);
  assert.notEqual(once.items[0], cfg.items[0]);
});

test("ripple companion at land on an arrow produces a ripple cue at landAt and ground height", timeout, () => {
  const arrow: ArrowItem = {
    kind: "arrow",
    name: "drop-pin",
    t0: 2.0,
    at: { u: 10, v: -3, y: 1.4 },
    target: "nextTurn",
    ground: 0,
    fx: [{ kind: "ripple", at: "land" }],
  };
  const cues = companionCues(baseCfg([arrow]));
  assert.deepEqual(cues, [
    {
      kind: "ripple",
      at: 3.1,
      from: [10, -3, 0],
      speed: COMPANION_RIPPLE_SPEED,
      amp: COMPANION_RIPPLE_AMP,
      wave: COMPANION_RIPPLE_WAVE,
      life: COMPANION_RIPPLE_LIFE,
    },
  ]);

  // Wake-resolved t0 drives landAt, and ground height + custom ripple settings flow through.
  const cam = walkAlongX(15, 30);
  const wakeArrow: ArrowItem = {
    kind: "arrow",
    name: "wake-pin",
    t0: 0,
    at: { u: 10, v: 0, y: 1.4 },
    target: "nextTurn",
    ground: 0.25,
    drop: 0.9,
    wake: { within: 3 },
    fx: [{ kind: "ripple", at: "land", amp: 0.15, wave: 2.0, speed: 4.0, life: 2.5 }],
  };
  const resolved = resolveGfx(baseCfg([wakeArrow]), cam);
  const wakeCues = companionCues(resolved);
  assert.deepEqual(wakeCues, [
    {
      kind: "ripple",
      at: 7.9,
      from: [10, 0, 0.25],
      speed: 4.0,
      amp: 0.15,
      wave: 2.0,
      life: 2.5,
    },
  ]);
  // Companion cues resolve cleanly through fxState.resolve.
  const item = fxState.resolve(wakeCues[0], 0);
  assert.equal(item.kind, "ripple");
  assert.equal(item.t0, 7.9);
  assert.deepEqual(item.anchor, [10, 0.25, 0]);
});

test("dissolve companion uses defaults, anchor ground height, and reports errors by graphic and index", timeout, () => {
  const title: TitleItem = {
    kind: "title",
    name: "headline",
    t0: 1.0,
    faceToward: { u: 0, v: 0 },
    at: { u: 4, v: 1 },
    base: 0.12,
    lines: ["HALL"],
    cap: 0.8,
    fx: [{ kind: "dissolve", at: 2.5 }],
  };
  const cues = companionCues(baseCfg([title]));
  assert.deepEqual(cues, [
    {
      kind: "dissolve",
      at: 2.5,
      from: [4, 1, 0.12],
      speed: COMPANION_DISSOLVE_SPEED,
      reach: COMPANION_DISSOLVE_REACH,
      back: 2.5 + COMPANION_DISSOLVE_BACK_S,
    },
  ]);
  const fxItem = fxState.resolve(cues[0], 0);
  assert.equal(fxItem.kind, "dissolve");
  assert.equal(fxItem.t0, 2.5);
  assert.equal(fxItem.tBack, 2.5 + COMPANION_DISSOLVE_BACK_S);

  const missingLand = makeSign("overhead", 5, 0, { fx: [{ kind: "ripple", at: "land" }] });
  assert.throws(() => companionCues(baseCfg([missingLand])), {
    message: 'graphic "overhead" fx[0]: sign has no "land" moment',
  });

  const missingRise = makeSign("overhead", 5, 0, {
    fx: [{ kind: "ripple", at: 1.0 }, { kind: "dissolve", at: "rise" }],
  });
  assert.throws(() => companionCues(baseCfg([missingRise])), {
    message: 'graphic "overhead" fx[1]: sign has no "rise" moment',
  });

  const badBack = makeSign("overhead", 5, 0, {
    fx: [{ kind: "dissolve", at: 3.0, back: 2.0 }],
  });
  assert.throws(() => companionCues(baseCfg([badBack])), /graphic "overhead" fx\[0\]/);
});

test("companionCues of a config with no companions is empty and fxState with no graphics is unchanged", timeout, () => {
  assert.deepEqual(companionCues(baseCfg([])), []);
  assert.deepEqual(companionCues(baseCfg([makeSign("plain", 5, 0)])), []);
  assert.equal(fxState.FX, undefined);
  assert.equal(fxState.FX_CLOCK, false);
  assert.equal(fxState.EFFECTS_COUNT, 0);
  assert.deepEqual(fxState.FX_WINDOWS, []);
});

test("fxState resolves graphic wakes from the walk before appending companion cues", timeout, async () => {
  const { GFX } = await import("../src/gfxItems.ts");
  const wakeArrow: ArrowItem = {
    kind: "arrow",
    name: "starter-pin",
    t0: 0,
    at: { u: 2.0, v: 0.0, y: 1.4 },
    target: "nextTurn",
    ground: 0,
    wake: { within: 0.5 },
    fx: [{ kind: "ripple", at: "land" }],
  };
  GFX.items.push(wakeArrow);
  try {
    const freshFx: typeof fxState = await import(new URL("../src/fxState.ts?with-companion", import.meta.url).href);
    assert.equal(freshFx.EFFECTS_COUNT, 1);
    assert.equal(freshFx.FX_CLOCK, true);
    assert.ok(freshFx.FX);
    assert.equal(freshFx.FX.items.length, 1);
    assert.equal(freshFx.FX.items[0].kind, "ripple");
    // Starter walk dwells at u = 0 for 2 s before moving toward u = 2, so wake t0 > 2 and landAt = t0 + 1.1 > 3.1.
    assert.ok(freshFx.FX.items[0].t0 > 3.1, `expected wake-resolved landAt > 3.1 s, got ${freshFx.FX.items[0].t0}`);
    assert.deepEqual(freshFx.FX_LABELS, ['graphic "starter-pin" fx[0]']);
  } finally {
    GFX.items.length = 0;
  }
});

test("a board's wake resolves like any piece's, and a message too long stops the film at resolve, naming the board", timeout, () => {
  const cam = walkAlongX(15, 30);
  const board = (name: string, message: string[], more: Record<string, unknown> = {}): GfxItem =>
    ({ kind: "board", name, t0: 0, at: { u: 10, v: 0, y: 1.6 }, mount: "wall", normal: { u: -1, v: 0 }, message, wake: { within: 6 }, ...more }) as GfxItem;
  const resolved = resolveGfx(baseCfg([board("gate", ["Gate 7"])]), cam).items[0];
  assert.ok(Math.abs(resolved.t0 - 4) <= 1 / cam.fps, `it wakes 6 m out, at about 4 s: ${resolved.t0}`);
  assert.equal("wake" in resolved, false);
  const hung = resolveGfx(baseCfg([board("hung", ["Gate 7"], { mount: "hang", normal: undefined, hangTo: 3.5, faceToward: { u: 5, v: 0 }, at: { u: 10, v: 0, y: 3 } })]), cam).items[0];
  assert.ok(Math.abs(hung.t0 - 4) <= 1 / cam.fps);
  assert.throws(() => resolveGfx(baseCfg([board("gate", ["A message far too long"])]), cam),
    { message: 'board "gate": line 1 has 22 characters, the board fits 9' });
  assert.throws(() => resolveGfx(baseCfg([board("gate", ["A message far too long"], { wake: undefined })]), cam),
    { message: 'board "gate": line 1 has 22 characters, the board fits 9' }, "with no wake too");
  assert.throws(() => resolveGfx(baseCfg([board("gate", ["Gate 7"], { design: "splitFlap", cols: 5 })]), cam),
    { message: 'board "gate": line 1 has 6 characters, the board fits 5' });
});

test("a board pinned 9 m from the walk, which never comes within 6 m, resolves: the recipe writes no wake", timeout, async () => {
  const { RECIPES } = await import("../src/kinds/recipes.ts");
  const cam = walkAlongX(15, 30); // along u at v = 0, from u 0 to 15: 9 m from a wall at v = 9 at the nearest
  const wall = { at: { u: 5, v: 9, y: 1.6 }, normal: { u: 0, v: -1 }, along: { u: -1, v: 0 }, ground: 0, width: 4, top: 3, rms: 0.01 };
  const input = { name: "note4-board", t0: 2, anchor: { u: 5, v: 9 }, at: wall.at, wall, mount: "wall" as const, ground: 0, text: ["Gate 7"] };
  const far = RECIPES.board.build({ ...input, nearest: 9 }).item as unknown as GfxItem;
  const resolved = resolveGfx(baseCfg([far]), cam).items[0];
  assert.equal(resolved.t0, 2, "it flips at t0");
  assert.equal("wake" in resolved, false);
  // Before, every board had the 6 m wake, and the film stopped on it.
  assert.throws(() => resolveGfx(baseCfg([RECIPES.board.build(input).item as unknown as GfxItem]), cam), /never within 6 m/);
});

test("a pylon registers its rise moment at t0, so a companion dissolve at \"rise\" works and a ripple at \"land\" does not", timeout, () => {
  const pylon: PylonItem = { kind: "pylon", name: "totem", t0: 2.5, at: { u: 6, v: 1 }, ground: 0.2, faceToward: { u: 0, v: 0 },
    lines: ["Exit"], fx: [{ kind: "dissolve", at: "rise" }] };
  const cues = companionCues(baseCfg([pylon]));
  assert.deepEqual(cues, [{ kind: "dissolve", at: 2.5, from: [6, 1, 0.2], speed: COMPANION_DISSOLVE_SPEED,
    reach: COMPANION_DISSOLVE_REACH, back: 2.5 + COMPANION_DISSOLVE_BACK_S }]);
  // after a wake it follows the wake-resolved t0
  const woken = resolveGfx(baseCfg([{ ...pylon, t0: 0, wake: { within: 3 } }]), walkAlongX(15));
  assert.ok(woken.items[0].t0 > 2 && woken.items[0].t0 < 4.5, String(woken.items[0].t0));
  assert.equal(companionCues(woken)[0].at, woken.items[0].t0);
  assert.throws(() => companionCues(baseCfg([{ ...pylon, fx: [{ kind: "ripple", at: "land" }] }])), {
    message: 'graphic "totem" fx[0]: pylon has no "land" moment',
  });
});

test("for the reports a face that reads one way is in frame only from its front; one read from either side from both", timeout, () => {
  // a camera at the origin looking down +x, a pose for each side of the pieces 4 m along
  const front = { pos: [0, 1.6, 0] as [number, number, number], quat: LOOK_POS_X };
  const cam = walkAlongX(15, 30);
  // facing the camera (toward u = -1), and the same plate turned away from it (toward u = 9): its back
  assert.equal(inFrameFromFront(makeLabel("toward", 4, 0, { faceToward: { u: -1, v: 0 } }), front, cam), true);
  assert.equal(inFrameFromFront(makeLabel("away", 4, 0, { faceToward: { u: 9, v: 0 } }), front, cam), false);
  assert.equal(inFrameFromFront(makeSign("away", 4, 0, { faceToward: { u: 9, v: 0 } }), front, cam), false);
  // a wake counts either side, as it did before the front rule (7687ced)
  assert.equal(inFrame(makeLabel("away", 4, 0, { faceToward: { u: 9, v: 0 } }), front, cam), true);
  assert.equal(inFrame(makeSign("away", 4, 0, { faceToward: { u: 9, v: 0 } }), front, cam), true);
  assert.deepEqual(readableFacing(makeLabel("toward", 4, 0, { faceToward: { u: -1, v: 0 } })), world(-1, 0, 0).map((v, i) => v - world(0, 0, 0)[i]));
  // read from either side, from above or from anywhere: no facing
  for (const kind of ["arrow", "route", "paint", "blade", "pylon"]) {
    assert.equal(readableFacing({ kind } as unknown as GfxItem), undefined, kind);
  }
});

test("every kind's readable face: a blank back reads one way; lit tubes and bulbs, and faces both ways, read from either side", timeout, () => {
  const plate = (kind: string) => ({ kind, name: kind, t0: 0, at: { u: 4, v: 0, y: 2 }, faceToward: { u: 4, v: 5 } }) as unknown as GfxItem;
  const toward: [number, number, number] = [0, 0, world(0, 1, 0)[2] - world(0, 0, 0)[2]];
  for (const kind of ["label", "sign", "dimension", "title"]) assert.deepEqual(readableFacing(plate(kind)), toward, kind);
  const ticker: TickerItem = { kind: "ticker", name: "display", t0: 1, from: { u: 9, v: 0 }, to: { u: 11, v: 0 }, y: 2,
    message: "EXIT", faceToward: { u: 10, v: 2 } };
  assert.deepEqual(readableFacing(ticker), tickerFrame(ticker).normal, "ticker: a housing behind its face");
  const screen = { kind: "screen", name: "wall", t0: 1, at: { u: 1, v: 2, y: 1.8 }, mount: "wall", normal: { u: 0, v: 1 }, w: 1.6, src: "clip" } as const;
  assert.deepEqual(readableFacing(screen), screenAxes(screen).n, "screen: a housing behind its picture");
  const board: BoardItem = { kind: "board", name: "info", t0: 2, at: { u: 1, v: 2, y: 1.6 }, mount: "wall", normal: { u: 0, v: 1 }, message: ["Open"] };
  assert.deepEqual(readableFacing(board), boardFrame(board).n, "a board on a wall");
  const hung: BoardItem = { kind: "board", name: "info", t0: 2, at: { u: 1, v: 2, y: 2.4 }, mount: "hang", hangTo: 3, faceToward: { u: 0, v: 5 }, message: ["Open"] };
  assert.equal(readableFacing(hung), undefined, "a hung board: both faces");
  // a neon's tubes and a marquee's bulbs glow toward the walker from behind too: in frame from either side
  for (const kind of ["neon", "marquee"]) {
    const it = { kind, name: kind, t0: 0, at: { u: 4, v: 0, y: 2 }, normal: { u: -1, v: 0 }, text: "OPEN" } as unknown as GfxItem;
    assert.equal(readableFacing(it), undefined, kind);
  }
  // a neon turned away from the camera still counts as in frame (its back shows lit tubes, not a blank)
  const front = { pos: [0, 1.6, 0] as [number, number, number], quat: LOOK_POS_X };
  const away = { kind: "neon", name: "open", t0: 0, at: { u: 6, v: 0, y: 1.8 }, normal: { u: 1, v: 0 }, text: "OPEN" } as GfxItem;
  assert.equal(inFrame(away, front, walkAlongX(15, 30)), true);
  assert.equal(inFrameFromFront(away, front, walkAlongX(15, 30)), true);
});

test("a sign, label, dimension, title or ticker first seen from behind wakes at the frame it did on 7687ced", timeout, () => {
  // the camera stands at the origin looking down +z, and turns to look down +x at 4.0 s (frame 120); every piece
  // stands down +x with its back to the camera (it faces +x, away), so it is first wholly in frame, from behind, then
  const turning: FilmCam = { fps: 30, frames: 300, frameSize: [1920, 1080], hFov: 64,
    pose: (f) => ({ pos: [0, 1.6, 0], quat: f < 120 ? [0, 1, 0, 0] : LOOK_POS_X }) };
  const away = { u: 20, v: 0 }, toward = { u: -5, v: 0 };
  const pieces = (faceToward: { u: number; v: number }): GfxItem[] => [
    makeSign("sign", 7, 0, { faceToward }),
    makeLabel("label", 6, 0, { faceToward }),
    { kind: "dimension", name: "dimension", t0: 0, at: { u: 8, v: 0 }, faceToward, ground: 0, top: 3, caption: "Clear height" },
    { kind: "title", name: "title", t0: 0, at: { u: 7, v: 0 }, faceToward, base: 0, lines: ["West"], cap: 0.6 },
    { kind: "ticker", name: "ticker", t0: 0, faceToward, from: { u: 8, v: -2 }, to: { u: 8, v: 2 }, y: 2, message: "EXIT " },
  ];
  for (const it of pieces(away)) {
    const [resolved] = resolveGfx(baseCfg([{ ...it, wake: { inView: true } } as GfxItem]), turning).items;
    assert.equal(resolved.t0, 4, `${it.kind}: wakes when first wholly in frame, from behind`);
    // the reports and the reading distance count only its front: from here it is never in frame for them
    for (const f of [119, 120, 200, 299]) {
      assert.equal(inFrame(it, turning.pose(f), turning), f >= 120, `${it.kind} at frame ${f}`);
      assert.equal(inFrameFromFront(it, turning.pose(f), turning), false, `${it.kind} at frame ${f}: its back`);
    }
  }
  // turned toward the camera, each wakes at the very same frame: a wake does not ask which side shows
  for (const it of pieces(toward)) {
    const [resolved] = resolveGfx(baseCfg([{ ...it, wake: { inView: true } } as GfxItem]), turning).items;
    assert.equal(resolved.t0, 4, it.kind);
    assert.equal(inFrameFromFront(it, turning.pose(120), turning), true, it.kind);
  }
});

test("faceOf names an unknown design of a wall piece instead of measuring it as another; a marquee's frame is a neon's", timeout, () => {
  const onWall = { t0: 0, at: { u: 1, v: 2, y: 1.6 }, normal: { u: 0, v: 1 } };
  const neon: NeonItem = { kind: "neon", name: "open", text: "OPEN", ...onWall };
  const marquee: MarqueeItem = { kind: "marquee", name: "cinema", text: "CINEMA", ...onWall };
  const blade: BladeItem = { kind: "blade", name: "inn", text: "INN", ...onWall };
  for (const it of [neon, marquee, blade]) {
    assert.doesNotThrow(() => faceOf(it), `${it.kind}: its first design when none is named`);
    assert.throws(() => faceOf({ ...it, design: "neonish" }), new RegExp(`^Error: graphic "${it.name}": no design "neonish" for ${it.kind}; try: `));
  }
  assert.deepEqual(marqueeFrame(marquee), neonFrame(marquee));
});
