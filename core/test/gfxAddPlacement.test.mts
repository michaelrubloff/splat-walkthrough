import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { fnv1a32 } from "../src/gfxDesign.ts";
import { MAX_BLUR_SHARE, sharpLetters } from "../src/gfxFocus.ts";
import { PHONE } from "../src/track.ts";
import { QTAB } from "../src/camera-sim.ts";
import { bladeLettering } from "../src/kinds/bladePlan.ts";
import type { GfxItem, V3 } from "../src/gfxPlan.ts";

const timeout = { timeout: 120_000 };
const review = fileURLToPath(new URL("../../review/", import.meta.url));
const fixture = join(review, "test/fixtures/radix-room/src");
const at = { u: 0, v: -5, y: 1.6 }, faceToward = { u: 0, v: 0 }, normal = { u: 0, v: 1 };
const base = { at, t0: 0 }, plate = { ...base, faceToward, w: 1.5, h: 0.6, text: "HALL" };
const grid = { name: "test", place: "", note: "", from: [], to: [], origin: [-5, -10], along: [1, 0],
  across: [0, 1], step: 10, ns: 2, nd: 2, hTop: [0, 1, 0, 1], hMed: [], light: [], sun: [], holes: [] };
const examples = {
  sign: { ...plate, name: "sign", kind: "sign", hangTo: 3 },
  label: { ...plate, name: "label", kind: "label", anchor: { u: 1, v: -6, y: 1.6 } },
  dimension: { ...base, name: "dimension", kind: "dimension", faceToward, ground: 0, top: 3, caption: "Height" },
  title: { ...base, name: "title", kind: "title", faceToward, base: 0, lines: ["HALL"], cap: 0.4 },
  pylon: { ...base, name: "pylon", kind: "pylon", faceToward, ground: 0, lines: ["EXIT"] },
  route: { name: "route", kind: "route", t0: 0, from: faceToward, to: at, step: 5, h: [0, 1], s0: 1 },
  paint: { ...base, name: "paint", kind: "paint", lines: ["HI"], along: { u: 1, v: 0 }, ground: grid },
  arrow: { ...base, name: "arrow", kind: "arrow", target: faceToward, ground: 0 },
  ticker: { name: "ticker", kind: "ticker", t0: 0, from: at, to: { ...at, u: 3 }, faceToward, y: 2, message: "HI" },
  neon: { ...base, name: "neon", kind: "neon", normal, text: "HI" },
  marquee: { ...base, name: "marquee", kind: "marquee", normal, text: "HI" },
  blade: { ...base, name: "blade", kind: "blade", normal, text: "UPTOWN EXPRESS", design: "lightbox" },
  board: { ...base, name: "board", kind: "board", mount: "wall", normal, message: ["HALL"] },
  screen: { ...base, name: "screen", kind: "screen", mount: "wall", normal, w: 1.5, src: "demo" },
  festoon: { name: "string", kind: "festoon", t0: 0, from: at, to: { ...at, u: 3 } },
  lantern: { ...base, name: "lamp", kind: "lantern", mount: "hang", faceToward },
} satisfies { [K in GfxItem["kind"]]: Extract<GfxItem, { kind: K }> };

function project(t: TestContext, items: GfxItem[]) {
  const root = mkdtempSync(join(review, ".placement-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  cpSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  for (const file of ["export-gfx.mts", "gfx-add.mts"]) {
    cpSync(new URL("../scripts/" + file, import.meta.url), join(root, "scripts", file));
  }
  const write = (file: string, text: string) => writeFileSync(join(root, file), text);
  const read = (file: string) => readFileSync(join(root, file), "utf8");
  write("package.json", JSON.stringify({ type: "module", dependencies: { remotion: "*" } }));
  write("src/gfxItems.ts", "export const GFX = " + JSON.stringify({ items, fit: true }));
  write("src/motion.ts", `
    import { Quaternion, Vector3 } from "three";
    export const FPS = 4, FRAME_HFOV = 64, FRAME_SIZE = [1920,1080], DURATION_IN_FRAMES = 20, SHAPE = "16:9";
    export const waypointPasses = [], camPositionAt = () => new Vector3(0,1.6,0);
    export const rawQuatAt = () => new Quaternion(), virtQuatAt = rawQuatAt;
    export const focusAt = () => 2, pupilAt = () => 6;
  `);
  const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", timeout: 60_000 });
  return { root, write, read, run };
}

test("real export preserves every old field and stdout for the original kinds and adds world contacts", timeout, t => {
  const { lantern, festoon, ...originals } = examples;
  const p = project(t, Object.values(originals));
  const result = p.run("scripts/export-gfx.mts");
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(p.read("tools/out/gfx_projection.json"));
  const contacts = data.items.map((it: Record<string, unknown>) => {
    const contact = it.contact;
    for (const key of ["contact", "endAt", "endCaps", "endBlurPx"]) delete it[key];
    return contact;
  });
  // Snapshots of the original export on this fixed walk, including caps, blurPx and sharpRuns.
  const checksum = () => fnv1a32(JSON.stringify(data, (_, v) => typeof v === "number" ? +v.toFixed(6) : v));
  const original = checksum();
  assert.deepEqual([fnv1a32(result.stdout.replaceAll("\r\n", "\n")), original], [1620238670, 4245858975]);
  data.items[0].caps[0] += 1e-12;
  assert.equal(checksum(), original, "ignore floating-point noise between Node versions");
  assert.equal(contacts.length, 14);
  assert.deepEqual(contacts[12].points[0].at, [0, 1.6, -5]);
});

test("export checks the cable, both bolts and the lantern fixing, with no lettering", timeout, t => {
  const p = project(t, [examples.festoon, examples.lantern]);
  const result = p.run("scripts/export-gfx.mts");
  assert.equal(result.status, 0, result.stderr);
  const [string, lamp] = JSON.parse(p.read("tools/out/gfx_projection.json")).items;
  assert.equal(string.coveragePoints.length, 9);
  assert.ok(string.coveragePoints[4][1] < at.y);
  assert.deepEqual(string.contact.points.map((p: { at: V3 }) => p.at), [[0, at.y, -5], [3, at.y, -5]]);
  assert.ok(string.contact.points[0].dir[0] < 0 && string.contact.points[1].dir[0] > 0);
  assert.deepEqual(lamp.contact.points, [{ label: "ceiling fixing", at: [0, at.y, -5] }]);
  for (const item of [string, lamp]) assert.equal(item.endCaps, undefined);
});

async function modules() {
  const a = Math.PI / 6, c = Math.cos(a), s = Math.sin(a);
  const hook = registerHooks({ resolve(id, ctx, next) {
    if (id === "three") return next(id, { ...ctx, parentURL: new URL("../../review/package.json", import.meta.url).href });
    if (id === "./scene.json") return { url: "stub:scene", shortCircuit: true };
    if (id.startsWith("./generated/")) return next(new URL("../../review/test/fixtures/radix-room/src/" + id, import.meta.url).href, ctx);
    return next(id, ctx);
  }, load(url, ctx, next) {
    if (url === "stub:scene") return { format: "json", shortCircuit: true, source: JSON.stringify({
      ...JSON.parse(readFileSync(join(fixture, "scene.json"), "utf8")), room: { C: [2, 3], A: [c, s], N: [-s, c] },
    }) };
    return next(url, ctx);
  } });
  try {
    return { ...await import("../src/gfxContact.ts"), ...await import("../src/gfxPlan.ts"),
      ...await import("../src/kinds/boardPlan.ts"), ...await import("../src/gfxAddPlacement.ts"),
      ...await import("../src/filmLens.ts"), ...await import("three") };
  } finally { hook.deregister(); }
}

const close = (a: V3, b: V3) => assert.ok(Math.hypot(...a.map((x, i) => x - b[i])) < 1e-8, a + " vs " + b);
test("all 16 kinds, post priority, pins, free pieces and measured ground in a turned room", timeout, async () => {
  const { contactOf, world } = await modules();
  const modes = { sign: "hang", label: "pin", dimension: "stand", title: "stand", pylon: "stand", route: "lie",
    paint: "lie", arrow: "free", ticker: "free", neon: "wall", marquee: "wall", blade: "wall", board: "wall",
    screen: "wall", festoon: "pin", lantern: "hang" } satisfies Record<GfxItem["kind"], string>;
  for (const item of Object.values(examples)) {
    const { mode, dir, points } = contactOf(item);
    assert.equal(mode, modes[item.kind]);
    if (mode === "free") assert.equal(points.length, 0);
    else assert.ok(Math.abs(Math.hypot(...dir!) - 1) < 1e-9);
    if (mode === "lie") {
      assert.equal(points.length, 15);
      assert.ok(points[0].at[1] < points[14].at[1]);
    }
  }
  const wall = contactOf({ ...base, name: "lamp", kind: "lantern", mount: "wall", normal });
  close(wall.points[0].at, world(0, -5, 1.6));
  close(wall.dir!, [0.5, 0, -Math.sqrt(3)/2]);
  const string = contactOf({ ...examples.festoon, walls: [null, normal] });
  close(string.points[1].dir!, wall.dir!);
  const pin = contactOf(examples.label);
  close(pin.points[0].at, world(1, -6, 1.6));
  close(pin.behind!.dir, [0.5, 0, -Math.sqrt(3)/2]);
  const post = contactOf({ ...examples.label, post: { floor: 1 } });
  assert.equal(post.mode, "stand");
  assert.equal(post.behind, undefined);
  close(post.points[0].at, world(0, -5, 1));
  assert.equal(contactOf({ ...examples.label, anchor: undefined }).mode, "free");
});

test("wall corners are on the back plane and blade points span the bracket", timeout, async () => {
  const { contactOf, faceOf, world } = await modules();
  const o = world(0, -5, 1.6);
  for (const it of [examples.neon, examples.marquee, examples.screen, examples.board, examples.blade]) {
    const { points, dir } = contactOf(it);
    close(dir!, [0.5, 0, -Math.sqrt(3)/2]);
    close(points[0].at, o);
    const depth = (p: V3) => dir!.reduce((sum, x, i) => sum + x * (p[i] - o[i]), 0);
    assert.ok(depth(faceOf(it).center) < 0);
    assert.equal(points.length, it.kind === "blade" ? 3 : 5);
    for (const p of points) assert.ok(Math.abs(depth(p.at)) < 1e-9);
    if (it.kind === "blade") close(points[2].at, world(0.1, -5, 1.6));
  }
});

test("rod tops follow scaled housings, ticker spacing and each screen mount", timeout, async () => {
  const { contactOf, boardSpan, world } = await modules();
  const hang = { mount: "hang" as const, hangTo: 3, faceToward };
  const board = contactOf({ ...examples.board, ...hang, scale: 2.5 / boardSpan(examples.board).w });
  assert.equal(board.points.length, 3);
  board.points.forEach((p, i) => close(p.at, world(i - 1, -5, 3)));
  const ticker = contactOf({ ...examples.ticker, rods: { toY: 3.5, every: 1 } });
  assert.equal(ticker.points.length, 3);
  assert.ok(ticker.points.every(p => p.at[1] === 3.5));
  for (const [design, count] of Object.entries({ ledWall: 2, bezel: 1, crtStack: 4 })) {
    const screen = contactOf({ ...examples.screen, ...hang, design });
    assert.equal(screen.mode, "hang");
    assert.equal(screen.points.length, count);
    assert.ok(screen.points.every(p => p.at[1] === 3));
  }
});

test("letter ends span the blade's usable panel and a board's full face", timeout, async () => {
  const { letterEnds, faceOf } = await modules();
  const [a, b] = letterEnds(examples.blade)!;
  assert.ok(Math.abs(Math.hypot(...a.map((x, i) => x - b[i])) - bladeLettering(examples.blade).room) < 1e-9);
  const board = faceOf(examples.board);
  letterEnds(examples.board)!.forEach((p, i) => close(p, [board.corners[i][0], board.center[1], board.corners[i][2]]));
});

function angledWalk(motion: string) {
  const pupil = MAX_BLUR_SHARE * 8000 * bladeLettering(examples.blade, "lightbox").cap / 2;
  return motion
    .replace("new Vector3(0,1.6,0)", "new Vector3(side(t)*2,1.6,0)")
    .replace("camPositionAt = ()", "side = t => t < 2.5 ? 1 : -1, camPositionAt = (t)")
    .replace("rawQuatAt = () => new Quaternion()", "rawQuatAt = t => new Quaternion().setFromAxisAngle(new Vector3(0,1,0),side(t)*Math.atan(2/4.45))")
    .replace("pupilAt = () => 6", "pupilAt = () => " + pupil);
}

test("an angled blade fails at the far end only, reversing reader side across the street", timeout, t => {
  const p = project(t, [examples.blade, { ...examples.blade, design: "edgeLit", name: "etched" }]);
  p.write("src/motion.ts", angledWalk(p.read("src/motion.ts")));
  const result = p.run("scripts/export-gfx.mts");
  assert.equal(result.status, 0, result.stderr);
  const [blade, etched] = JSON.parse(p.read("tools/out/gfx_projection.json")).items;
  assert.equal(etched.endAt, undefined);
  for (const f of [8, 12]) {
    assert.equal(blade.inFrame[f], 1);
    assert.equal(sharpLetters(blade.blurPx[f], blade.caps[f]), true);
    assert.equal(sharpLetters(blade.endBlurPx[f], blade.endCaps[f]), false);
    assert.equal(blade.endAt[f], f === 8 ? "right" : "left");
  }
});

test("a square board ties at the middle, ticker and paint retain their own depths", timeout, t => {
  const p = project(t, [examples.board, examples.ticker, examples.paint]);
  const result = p.run("scripts/export-gfx.mts");
  assert.equal(result.status, 0, result.stderr);
  const [board, ticker, paint] = JSON.parse(p.read("tools/out/gfx_projection.json")).items;
  assert.deepEqual(board.endCaps, board.caps);
  assert.deepEqual(board.endBlurPx, board.blurPx);
  assert.deepEqual(board.endAt, Array(board.caps.length).fill("middle"));
  for (const item of [ticker, paint]) assert.ok(item.blurPx && !item.endAt && !item.endCaps && !item.endBlurPx);
});

const wall = { name: "board", mode: "wall" as const, gap: 0.06, limit: 0.03, worst: { label: "top left", gap: 0.11 },
  points: ["middle", "top left", "bottom left", "top right", "bottom right"].map((label, i) => ({ label, gap: i >= 3 ? null : 0.06 })) };
const warning = "WARNING - floats 0.06 m off the wall (worst 0.11 m, top left; limit 0.03 m)";
test("placement lines distinguish air, sinking, missing samples, ground and plate distance", timeout, async () => {
  const { placementLines } = await modules();
  assert.deepEqual(placementLines(undefined), []);
  assert.deepEqual(placementLines(wall), [warning,
    "WARNING - 2 of 5 points have no captured surface within 0.5 m: top right, bottom right"]);
  const single = { mode: "stand" as const, gap: -0.01, limit: 0.03, points: [{ label: "foot", gap: -0.01 }] };
  assert.deepEqual(placementLines(single), ["Touches the ground: gap -0.01 m"]);
  assert.match(placementLines({ ...single, gap: -0.09 })[0], /WARNING.*sunk.*0.09 m.*ground/);
  assert.equal(placementLines({ ...single, mode: "pin", behind: 0.84 })[1],
    "Plate stands 0.84 m in front of the nearest surface behind it");
  assert.match(placementLines({ mode: "pin", gap: null, points: [{ label: "anchor", gap: null }] })[0], /not measured/);
  assert.deepEqual(placementLines({ mode: "hang", gap: null, points: [{ label: "pole", gap: null }] }),
    ["WARNING - 1 of 1 rod ends in open air, with no captured surface straight above within 0.5 m: pole"]);
});

test("Touches needs every bearing point measured and within the limit", timeout, async () => {
  const { placementLines } = await modules();
  assert.deepEqual(placementLines({ mode: "hang", gap: null, points: [{ label: "ceiling fixing", gap: null }] }),
    ["WARNING - no captured ceiling within 0.5 m above the fixing"]);
  const rods = (left: number | null, middle: number, right: number | null) => ({ mode: "hang" as const, gap: middle, limit: 0.03,
    points: [{ label: "left rod", gap: left }, { label: "middle rod", gap: middle }, { label: "right rod", gap: right }] });
  assert.deepEqual(placementLines(rods(0, 0.01, 0.02)), ["Touches the ceiling: gap 0.01 m"]);
  assert.deepEqual(placementLines(rods(null, 0.01, null)), ["WARNING - 2 of 3 rods end in open air, "
    + "with no captured surface straight above within 0.5 m: left rod, right rod; middle rod 0.01 m"]);
  const face = { mode: "wall" as const, gap: 0.01, limit: 0.03,
    points: ["middle", "top left", "top right", "bottom left", "bottom right"].map(label => ({ label, gap: 0.01 as number | null })) };
  assert.deepEqual(placementLines(face), ["Touches the wall: gap 0.01 m"]);
  face.points[1].gap = 0.09;
  assert.deepEqual(placementLines(face), ["WARNING - 1 of 5 points off the wall: top left 0.09 m (limit 0.03 m)"]);
  face.points[1].gap = null;
  assert.match(placementLines(face)[0], /^WARNING - 1 of 5 points have no captured surface/);
  const strip = { mode: "lie" as const, gap: 0, limit: 0.03, points: [{ label: "start", gap: 0 }, { label: "end", gap: null }] };
  assert.deepEqual(placementLines(strip), ["WARNING - 1 of 2 points have no captured surface within 0.5 m: end; start 0.00 m"]);
  // One rod between two surfaces does not hide another that floats.
  const mixed = { mode: "hang" as const, gap: 0.4, limit: 0.03,
    points: [{ label: "left rod", gap: 0.02, surfaces: [-0.13, 0.02] }, { label: "right rod", gap: 0.4 }] };
  assert.match(placementLines(mixed).join("\n"), /uncertain at left rod.*\nWARNING - 1 of 2 points off the ceiling: right rod 0.40 m/);
});

test("overhang is named by side with the share that is backed, and its corners are not gaps", timeout, async () => {
  const { placementLines } = await modules();
  const neon = { mode: "wall" as const, gap: 0.019, limit: 0.03, worst: { label: "top left", gap: 0.065 }, by: "normal" as const,
    overhang: { right: 0.4 }, backed: 0.69, backedGap: [0.005, 0.069],
    points: [{ label: "middle", gap: 0.019 }, { label: "top left", gap: 0.065 }, { label: "top right", gap: 0.334, beyond: true },
      { label: "bottom left", gap: 0.066 }, { label: "bottom right", gap: null, beyond: true }] };
  assert.deepEqual(placementLines(neon), ["WARNING - overhangs its support by 0.40 m on the right: "
    + "69 % of its back has the wall behind it, gap 0.01 to 0.07 m there; middle 0.02 m"]);
  const board = placementLines({ ...neon, gap: 0.06, overhang: { left: 0.35, right: 0.75, top: 0.1 } });
  assert.match(board[0], /^WARNING - floats 0.06 m off the wall/);
  assert.match(board[1], /by 0.35 m on the left, 0.75 m on the right and 0.10 m at the top: 69 %.*there$/);
  assert.equal(board.length, 2);
});

test("few splats give an approximate distance with its spread, and the method is named", timeout, async () => {
  const { placementLines } = await modules();
  const steel = { mode: "pin" as const, gap: 0.105, limit: 0.03, worst: { label: "anchor", gap: 0.105 }, by: "normal" as const,
    sparse: true, range: [0.105, 0.125], along: 0.192, points: [{ label: "anchor", gap: 0.105, limit: 0.03 }] };
  assert.match(placementLines(steel)[0], /^WARNING - floats about 0.1[01] m \(0.1[01] to 0.1[23] m, few splats\) off the surface/);
  assert.match(placementLines(steel)[0], /square to the surface; 0.19 m along the mounting line\)$/);
  assert.match(placementLines({ ...steel, gap: -0.08, range: [-0.08, -0.05] })[0], /sunk about 0.08 m \(0.05 to 0.08 m, few splats\) into/);
  const rod = (high: number) => ({ mode: "hang" as const, gap: 0.01, limit: 0.03, by: "ray" as const, sparse: true, range: [0.01, high],
    points: [{ label: "pole", gap: 0.01, limit: 0.03, by: "ray" as const, sparse: true, range: [0.01, high] }] });
  assert.deepEqual(placementLines(rod(0.02)),
    ["Touches the ceiling: gap about 0.01 m (0.01 to 0.02 m, few splats), along the mounting line"]);
  assert.deepEqual(placementLines(rod(0.06)),
    ["WARNING - cannot tell whether it touches the ceiling: pole about 0.01 m (0.01 to 0.06 m, few splats)"]);
});

test("a pylon stands on its own feet and its outline narrows to the post", timeout, async () => {
  const { contactOf, pylonFoot, pieceOutline, world, Vector3, Quaternion } = await modules();
  const pylon = (design: string) => ({ ...examples.pylon, design }) as Extract<GfxItem, { kind: "pylon" }>;
  const width = (design: string) => {
    const { points } = contactOf(pylon(design));
    const [a, b] = points.slice(-2);
    for (const p of points) assert.equal(p.at[1], 0);
    return Math.hypot(a.at[0] - b.at[0], a.at[2] - b.at[2]);
  };
  assert.ok(Math.abs(width("transitEnamel") - 0.4) < 1e-9);
  assert.ok(Math.abs(width("parkTimber") - 0.21) < 1e-9);
  assert.ok(width("glassSteel") > 0.6 && width("digital") > 0.65);
  // Two uprights and nothing in the middle.
  assert.deepEqual(contactOf(pylon("glassSteel")).points.map(p => p.label), ["left", "right"]);
  const cam = { ...PHONE, hFov: 64 }, pos = new Vector3(...world(0, 0, 1.2)).toArray() as V3;
  const quat = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 6).toArray() as [number, number, number, number];
  const frame = { pos, quat, qTab: Array(QTAB).fill([0, 0, 0, 1]).flat() };
  for (const design of ["transitEnamel", "parkTimber", "glassSteel", "digital"]) {
    const it = pylon(design), { post } = pylonFoot(it), low = pieceOutline(it, frame, cam, { FRAME_SIZE: [1920, 1080] }).world
      .flat().filter(p => p[1] < 0.01);
    const across = Math.max(...low.flatMap(p => low.map(q => Math.hypot(p[0] - q[0], p[2] - q[2]))));
    if (post) assert.ok(Math.abs(across - 2 * post.half) < 1e-6, design + " " + across);
    else assert.ok(across > 0.5, design + " " + across);
  }
});

test("a rod between two surfaces reports both signed gaps without claiming contact", timeout, async () => {
  const { placementLines } = await modules();
  for (const [lower, upper] of [[-0.20, 0.10], [-0.13, 0.02], [-0.01, 0.14]]) {
    const gap = Math.abs(lower) < upper ? lower : upper;
    const points = [{ label: "left rod", gap, surfaces: [lower, upper] }];
    const lines = placementLines({ mode: "hang", gap, limit: 0.03, points });
    assert.deepEqual(lines, ["WARNING - surface uncertain at left rod: lower surface " + lower.toFixed(2)
      + " m, upper surface +" + upper.toFixed(2) + " m"]);
  }
  const points = [{ label: "middle", gap: 0.01, inFront: 0.19 }];
  assert.deepEqual(placementLines({ mode: "wall", gap: 0.01, limit: 0.03, points }),
    ["WARNING - surface uncertain at middle: front surface -0.19 m, rear surface +0.01 m"]);
});

test("worst-end warning uses continuous clear time, sharpest share and the imported limit", timeout, async () => {
  const { placementLines } = await modules();
  const n = 550, fps = 30;
  const middle = MAX_BLUR_SHARE * 0.92, bestEnd = MAX_BLUR_SHARE * 1.5;
  const p = { done: 532, f1: n, inFrame: Array(n).fill(1), blurPx: Array(n).fill(25 * middle), caps: Array(n).fill(25),
    endBlurPx: Array(n).fill(25.3 * MAX_BLUR_SHARE * 1.6), endCaps: Array(n).fill(25.3), endAt: Array(n).fill("right") };
  p.endBlurPx[534] = 25.3 * bestEnd;
  p.endBlurPx[532] = 0;
  const lines = () => placementLines(wall, p, f => f !== 532, fps);
  assert.equal(lines()[2], "WARNING - soft at its right end: blur " + (25.3 * bestEnd).toFixed(1)
    + " px against 25.3 px capitals (" + (100 * bestEnd).toFixed(1) + " %, limit "
    + Number((MAX_BLUR_SHARE * 100).toFixed(6)) + " %) at 17.80 s, its sharpest clear moment; the middle is at "
    + (100 * middle).toFixed(1) + " %");
  p.inFrame[540] = 0;
  assert.equal(lines().length, 2);
  p.inFrame[540] = 1;
  p.blurPx.fill(25 * MAX_BLUR_SHARE);
  assert.equal(lines().length, 2);
  p.blurPx.fill(0);
  p.endBlurPx.fill(0);
  assert.equal(lines().length, 2);
});

test("direct board projection bends its top, keeps world pairs, draws rods and clips a route at the lens", timeout, async () => {
  const { pieceOutline, world, filmPixel, Vector3, Quaternion } = await modules();
  const cam = { ...PHONE, hFov: 64 };
  const motion = { FRAME_SIZE: [1920, 1080] as [number, number], FPS: 30, FRAME_HFOV: 64,
    waypointPasses: [], camPositionAt: () => new Vector3(...world(0, 1, 1.6)),
    virtQuatAt: () => new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 6) };
  const frame = { frame: 100, pos: motion.camPositionAt().toArray(), quat: motion.virtQuatAt().toArray(),
    qTab: Array(QTAB).fill([0, 0, 0, 1]).flat() };
  const board = { ...examples.board, at: { ...at, u: 2.5, y: 3.2 } };
  const out = pieceOutline(board, frame, cam, motion);
  const top = out.outline[0];
  assert.equal(top.length, 17);
  assert.ok(Math.abs(top[8][1] - (top[0][1] + top[16][1]) / 2) > 0.4);
  assert.equal(out.contacts.length, 5);
  const hung = pieceOutline({ ...board, mount: "hang", faceToward, hangTo: 3.5 }, frame, cam, motion);
  assert.equal(hung.outline.length, 6);
  const route = pieceOutline({ ...examples.route, from: { u: 0, v: 2 }, s0: 0 }, frame, cam, motion);
  assert.ok(route.outline.length >= 2);
  assert.ok(route.outline.flat().some(([, y]) => Math.abs(y - 1080) < 0.01));
  const string = pieceOutline(examples.festoon, frame, cam, motion);
  const lantern = pieceOutline(examples.lantern, frame, cam, motion);
  assert.equal(string.contacts.length, 2);
  assert.ok(string.world.flat().some(p => p[1] < at.y - 0.1));
  assert.equal(lantern.contacts.length, 1);
  for (const shape of [out, route, hung, string, lantern, pieceOutline(examples.arrow, frame, cam, motion)]) {
    assert.ok(shape.outline.length);
    shape.outline.forEach((line, i) => line.forEach(([x, y], j) => {
      const q = filmPixel(shape.world[i][j], frame, cam, motion.FRAME_SIZE)!;
      assert.ok(Math.hypot(x-q.x, y-q.y) < 0.01);
      assert.ok(x >= 0 && x <= 1920 && y >= 0 && y <= 1080);
    }));
  }
});

function checkedProject(t: TestContext, items: GfxItem[]) {
  const p = project(t, items);
  mkdirSync(join(p.root, "tools/out/gfx"), { recursive: true });
  p.write("tools/out/gfx/pieces.json", JSON.stringify(Object.fromEntries(items.map(it => [it.name, {}]))));
  const source = "tools/out/gfx_placement.json", output = "tools/out/gfx/placement.json";
  p.write(source, JSON.stringify({ error: "stale" }));
  // Leave export-gfx real. Only the Python tools are doubles, so no renderer is started.
  p.write("fake.cjs", `
    const cp = require("node:child_process"), fs = require("node:fs"), run = cp.execFileSync;
    cp.execFileSync = (cmd,args,opts) => {
      if (cmd === process.execPath) return run(cmd,args,{...opts,timeout:50000});
      if (args[1] === "-c") return "";
      if (args[1] !== "tools/gfxcover.py") throw Error(args.join(" "));
      const {items,fps} = JSON.parse(fs.readFileSync("tools/out/gfx_projection.json"));
      fs.writeFileSync(args[3], JSON.stringify({fps,step:1,items:items.map(({name,kind,inFrame}) =>
        ({name,kind,ground:kind==="route",rows:inFrame.map((_,i)=>[i/fps,0])}))}));
      if (fs.existsSync("new.json")) fs.copyFileSync("new.json","tools/out/gfx_placement.json");
      return "";
    };
    cp.spawn = (cmd,args) => {
      if (args[1] !== "tools/gfxstills.py") throw Error(args.join(" "));
      const child = new (require("node:events").EventEmitter)();
      child.stdout = require("node:stream").Readable.from(["sheet tools/out/gfx/sheet.jpg\\n"]);
      child.stdout.on("end", () => setImmediate(() => child.emit("close",0)));
      return child;
    };
    require("node:module").syncBuiltinESMExports();
  `);
  const run = (...args: string[]) => p.run("--require", "./fake.cjs", "scripts/gfx-add.mts", "--python", "fixture",
    ...(args.length ? args : ["--stills-only"]));
  return { p, run, source, output };
}

test("--no-stills removes both stale placement files", timeout, t => {
  const { p, run, source, output } = checkedProject(t, []);
  p.write(output, "old");
  p.write("src/place.json", JSON.stringify({ name: "Station", measured: { palette: [], brightness: 0.5, kelvin: 5600, keyLight: null } }));
  p.write("src/gfxItems.ts", readFileSync(new URL("../src/gfxItems.ts", import.meta.url), "utf8"));
  p.write("src/motion.ts", p.read("src/motion.ts").replace("waypointPasses = []", "waypointPasses = [{passedAt: 4}]"));
  const result = run("--at", "0,-5", "--t0", "0", "--kind", "title", "--text", "HI", "--ground", "0", "--no-stills");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.ok(!existsSync(join(p.root, source)));
  assert.ok(!existsSync(join(p.root, output)));
});

test("one broken piece leaves the next piece's gap, blur warning and outline intact", timeout, t => {
  const label = { ...examples.label, faceToward: at };
  const { p, run, output } = checkedProject(t, [label, examples.blade]);
  p.write("src/motion.ts", angledWalk(p.read("src/motion.ts")).replace("[1920,1080]", "[3840,2160]"));
  for (const bad of [{ name: "label", error: "label: undefined\npin direction" },
    { ...wall, name: "label" }]) {
    p.write("new.json", JSON.stringify({ items: [bad, { ...wall, name: "blade" }] }));
    const result = run();
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, "error" in bad ? /label\r?\n[^]*?  placement not measured: .*undefined pin direction\r?\nblade/
      : /label\r?\n[^]*?  not in placement\.jpg: .*undefined pin direction\r?\nblade/);
    assert.equal(result.stdout.match(/placement not measured|not in placement\.jpg/g)?.length, 1);
    // A gap that was measured keeps its warning when only the picture fails.
    assert.equal(result.stdout.split(warning).length - 1, "error" in bad ? 1 : 2, result.stdout);
    assert.match(result.stdout, /WARNING - soft at its (left|right) end/);
    assert.deepEqual(JSON.parse(p.read(output)).items.map((r: { name: string }) => r.name), ["blade"]);
  }
});

test("finish discards stale measurements, preserves tiles and status, writes done outlines and isolates errors",
  timeout, t => {
    const { p, run, source, output } = checkedProject(t, [examples.board, examples.route, examples.title]);
    const before = run();
    assert.equal(before.status, 0, before.stderr + before.stdout);
    assert.doesNotMatch(before.stdout, /stale|placement|floats/);
    assert.ok(!existsSync(join(p.root, source)) && !existsSync(join(p.root, output)));
    const tiles = p.read("tools/out/gfx/tiles.json");
    p.write("new.json", JSON.stringify({ items: [wall,
      { name: "route", mode: "lie", gap: 0, limit: 0.03, points: [] },
      { name: "title", mode: "stand", gap: -0.01, limit: 0.03, points: [] }] }));
    const after = run();
    assert.equal(after.status, 0, after.stderr);
    t.diagnostic(after.stdout);
    assert.ok(after.stdout.includes(warning));
    assert.equal(p.read("tools/out/gfx/tiles.json"), tiles);
    const data = JSON.parse(p.read(output));
    assert.deepEqual(data.size, [1920, 1080]);
    assert.equal(data.items.length, 3);
    for (const row of data.items) {
      assert.equal(row.frame, JSON.parse(tiles).find((tile: { role: string; piece: string }) =>
        tile.role === "done" && tile.piece === row.name).frame);
      assert.equal(row.approximate, row.name === "title");
      assert.deepEqual(row.lens, [0, 1.6, 0]);
      assert.equal(row.outline.length, row.world.length);
    }
    p.write("new.json", JSON.stringify({ error: "bad\nsurface" }));
    const failed = run();
    assert.equal(failed.status, 0, failed.stderr);
    assert.equal(failed.stdout.replace(/.*placement not measured: bad surface\r?\n/, ""), before.stdout);
    assert.ok(failed.stdout.includes("placement not measured: bad surface"));
    assert.ok(!existsSync(join(p.root, output)));
  });

test("changing the imported blur limit changes the printed percentage", timeout, async () => {
  await modules();
  const limit = MAX_BLUR_SHARE * 0.8;
  const url = new URL("../src/gfxAddPlacement.ts?limit", import.meta.url).href;
  const focus = new URL("../src/gfxFocus.ts", import.meta.url).href;
  // Replace only this instance's imported binding, in memory. Both limits classify
  // zero blur as sharp and a whole capital of blur as soft.
  const hook = registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL === url && id === "./gfxFocus.ts") {
      const source = 'export * from "' + focus + '"; export const MAX_BLUR_SHARE = ' + limit;
      return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
    }
    return next(id, ctx);
  } });
  try {
    const { placementLines } = await import(url) as typeof import("../src/gfxAddPlacement.ts");
    const line = placementLines(wall, { inFrame: [1], done: 0, f1: 1, caps: [24], blurPx: [0],
      endCaps: [24], endBlurPx: [24], endAt: ["left"] }, () => true, 2).at(-1)!;
    assert.ok(line.includes("limit " + Number((limit * 100).toFixed(6)) + " %"), line);
  } finally { hook.deregister(); }
});

test("gfx-add asks for the placement sheet only with picture data, and clears an old one", timeout, t => {
  const { p, run, output } = checkedProject(t, [examples.board, examples.route]);
  const old = ["placement.jpg", "placement-2.jpg"].map(name => "tools/out/gfx/" + name), kept = "tools/out/gfx/placement-mine.jpg";
  p.write("fake.cjs", p.read("fake.cjs").replace("const child =", 'fs.writeFileSync("spawn.json",JSON.stringify(args)); const child ='));
  for (const name of [...old, kept]) p.write(name, "old");
  const without = run();
  assert.equal(without.status, 0, without.stderr + without.stdout);
  assert.deepEqual(JSON.parse(p.read("spawn.json")),
    ["-I", "tools/gfxstills.py", "--tiles-file", "tools/out/gfx/tiles.json", "--out", "tools/out/gfx/sheet.jpg"]);
  for (const name of old) assert.ok(!existsSync(join(p.root, name)), name);
  assert.equal(p.read(kept), "old");
  p.write("new.json", JSON.stringify({ items: [wall, { name: "route", mode: "lie", gap: 0, limit: 0.03, points: [] }] }));
  const placed = run();
  assert.equal(placed.status, 0, placed.stderr + placed.stdout);
  assert.deepEqual(JSON.parse(p.read("spawn.json")).slice(-2), ["--placement", output]);
  // What the side cut needs: which way the piece is fixed, and its face.
  const [board, route] = JSON.parse(p.read(output)).items;
  assert.equal(board.face.length, 4);
  assert.ok(Math.abs(Math.hypot(...board.dir) - 1) < 1e-9 && board.dir[1] === 0);
  assert.deepEqual(route.dir, [0, -1, 0]);
  assert.equal(route.face, undefined);
});
