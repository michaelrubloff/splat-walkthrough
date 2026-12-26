import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { autoFrames, defaultCases, editSource, parseCases, parseOptions } from "../scripts/cases.mts";
import { blockingEdits, draftBackup } from "../scripts/edits.mts";
import { compare, decode, encode } from "../scripts/frames.mts";
import { gpuMemory, memoryGrowth } from "../scripts/gpuMemory.mts";
import { chainEnded, counterScript } from "../scripts/liveWindow.mts";
import { addDraft } from "../src/drafts.mts";
import type { FilmDoc } from "../src/film-types.ts";
import { makeDraft } from "../scripts/time-edits.mts";

const bounded = { timeout: 10_000 };
const args = ["project", "--port", "3456", "--out", "dir"];
const film = {
  track: { frames: Array.from({ length: 60 }, (_, frame) => ({ frame, pos: [0, 1, 0], t: frame / 30 })) },
  perFrame: [], room: { C: [0, 0], A: [1, 0], N: [0, 1] },
  timeline: { durationS: 2, fps: 30, rows: [] },
} as unknown as FilmDoc;
const src = 'export const EFFECTS: FxCue[] = [/* ] */ { from: [1,2,3] },];\nexport const LENS_HFOV = 64;\n';

test("CLI selects checks, bounds ports and timeout, and rejects typos", bounded, () => {
  const opts = parseOptions([...args, "--legacy-port", "3457", "--checks", "cases,legacy", "--dxc", "--timeout", "0.5"]);
  assert.deepEqual(opts.checks, ["cases", "legacy"]);
  assert.equal(opts.timeout, 500);
  assert.equal(opts.legacyPort, 3457);
  assert.equal(opts.dxc, true);
  for (const extra of [["--port", "0"], ["--legacy-port", "65536"], ["--legacy-port", "3456"],
    ["--checks", "case"], ["--timeout", "Infinity"], ["--timeout", "0"], ["--oops"], ["two"]]) {
    assert.throws(() => parseOptions([...args, ...extra]));
  }
  assert.throws(() => parseOptions(["p", "--port", "1"]));
});

test("case schema accepts each edit and rejects ambiguous edits and invalid frames", bounded, () => {
  const good = { name: "mix", setup: [{ effects: [] }], change: [
    { appendLibrary: "snow", t: 0 }, { blocking: { find: "64", replace: "65" } },
  ], frames: "auto", expect: "reload" };
  assert.deepEqual(parseCases([good]), [good]);
  for (const bad of [{ frames: [] }, { frames: [-1] }, { frames: [1.2] }, { expect: "other" },
    { change: [] }, { change: [{ effects: [{}] }] }, { change: [{ effects: [], appendLibrary: "night", t: 1 }] },
    { change: [{ appendLibrary: "snow", t: -1 }] }, { change: [{ blocking: { find: "", replace: "" } }] }]) {
    assert.throws(() => parseCases([{ ...good, ...bad }]));
  }
  assert.throws(() => parseCases([good, good]));
});

test("blocking edits use the array literal, page drop, and literal replacement only", bounded, () => {
  const next = editSource(src, [{ effects: [] }, { appendLibrary: "snow", t: 0.25 },
    { blocking: { find: "64", replace: "$&" } }], film);
  assert.ok(next.includes(JSON.stringify(makeDraft(film, "snow", 0.25).cue)));
  assert.ok(next.endsWith("= $&;\n"));
  assert.ok(!next.includes("from"));
  for (const find of ["missing", "export"]) {
    assert.throws(() => editSource(src, [{ blocking: { find, replace: "x" } }], film));
  }
  assert.throws(() => editSource("const EFFECTS = fn();", [{ effects: [] }], film));
});

test("auto frames include zero, clamp long windows and stay strictly inside narrow windows", bounded, () => {
  assert.deepEqual(autoFrames({ ...film, fxWindows: [[0, 50], [1, 1.04], [1.5, 2], [3, 5]] }), [0, 30, 31, 53]);
  assert.throws(() => autoFrames({ ...film, fxWindows: [[0.001, 0.002]] }));
});

test("defaults include skipped point drops, a concrete pattern, sky, both glow directions and camera", bounded, () => {
  const cases = defaultCases(film, src);
  assert.ok(cases.some(c => c.skip && c.name.includes("dissolve")));
  for (const token of ["pattern", "sky", "glow on", "glow off"]) {
    assert.ok(cases.some(c => !c.skip && c.name.includes(token)), token);
  }
  // The lens case expects what the page does: resize without graphics, remount with them, reload with an arrow.
  const lensExpect = (doc: typeof film) => defaultCases(doc, src).find(c => c.name === "camera LENS_HFOV")?.expect;
  const withGraphics = (kinds: string[]) => ({ ...film, values: { ...film.values!, graphics: kinds.map(kind => ({ kind })) } }) as typeof film;
  assert.equal(lensExpect(withGraphics([])), "resize");
  assert.equal(lensExpect(withGraphics(["sign"])), "remount");
  assert.equal(lensExpect(withGraphics(["sign", "arrow"])), "reload");
});

test("guarded restoration handles multiple writes and avoids overwriting intervening edits", bounded, t => {
  const root = mkdtempSync(join(tmpdir(), "check-live-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src"));
  const path = join(root, "src/blocking.ts");
  writeFileSync(path, src);
  const edits = blockingEdits(root);
  edits.write(src + "a");
  edits.write(src + "b");
  edits.restore();
  assert.equal(readFileSync(path, "utf8"), src);
  edits.write(src + "a");
  writeFileSync(path, "concurrent");
  assert.throws(() => edits.restore());
  assert.equal(readFileSync(path, "utf8"), "concurrent");
  const drafts = draftBackup(root);
  const draft = makeDraft(film, "night", 0);
  drafts.own(draft.key!);
  addDraft(root, draft);
  drafts.restore();
  assert.throws(() => readFileSync(join(root, "review/drafts.json")), /ENOENT/);
  const other = draftBackup(root);
  addDraft(root, draft);
  assert.throws(() => other.restore());
});

test("PNG round trip and RGBA metrics including strict share boundary, PSNR and alpha", bounded, () => {
  const a = { width: 1001, height: 1, pixels: Buffer.alloc(4004) };
  assert.deepEqual(decode(encode(a)), a);
  const b = structuredClone(a);
  assert.equal(compare(a, b).metrics.psnr, "Infinity");
  b.pixels[3] = 2;
  const { metrics, diff } = compare(a, b);
  assert.equal(metrics.pass, true);
  assert.equal(metrics.equalBytes, false);
  assert.equal(metrics.maxChannelDiff, 2);
  assert.equal(metrics.differingPixels, 1);
  assert.equal(metrics.share, 1 / 1001);
  assert.equal(metrics.psnr, 10 * Math.log10(255 ** 2 * 1001));
  assert.ok(diff.pixels[0]);
  b.pixels[0] = 3;
  assert.equal(compare(a, b).metrics.pass, false);
  const c = { width: 1000, height: 1, pixels: a.pixels.subarray(0, 4000) };
  const d = structuredClone(c);
  d.pixels[0] = 1;
  assert.equal(compare(c, d).metrics.pass, false);
  assert.throws(() => compare(a, c));
});

test("GPU memory is optional: absent from the start is skipped, lost partway is an error", bounded, async () => {
  const missing = Object.assign(Error("spawn nvidia-smi ENOENT"), { code: "ENOENT" });
  const answer = (value: string | Error) => async () => { if (value instanceof Error) throw value; return value; };
  assert.deepEqual(await gpuMemory(answer("512\r\n2048\r\n")), [512, 2048]);
  assert.equal(await gpuMemory(answer(missing)), null);
  await assert.rejects(gpuMemory(answer(Error("timed out"))), /timed out/);
  for (const bad of ["", "[N/A]\n"]) await assert.rejects(gpuMemory(answer(bad)), /Invalid GPU memory reading/);

  const MiB = 2 ** 20;
  const sample = (swap: number, gpuMiB: number[] | null, heap = 0) => ({ swap, gpuMiB, heapBytes: heap * MiB });
  assert.deepEqual(memoryGrowth([sample(10, null), sample(20, null, 3)]),
    [{ swap: 10, heap: 0, gpu: null }, { swap: 20, heap: 3, gpu: null }]);
  assert.deepEqual(memoryGrowth([sample(10, [5, 6]), sample(20, [9, 6], 1)])[1], { swap: 20, heap: 1, gpu: [4, 0] });
  assert.throws(() => memoryGrowth([sample(10, [5]), sample(20, null)]), /GPU memory reading was lost/);
  assert.throws(() => memoryGrowth([sample(10, null), sample(20, [5])]), /GPU count changed/);
  assert.throws(() => memoryGrowth([sample(10, [5]), sample(20, [5, 6])]), /GPU count changed/);
});

test("the one-shot swap fault is inert unless explicitly enabled", bounded, async () => {
  // Only the browser bundle supplies @project. Stub its exports to import the real hook in Node.
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (!specifier.startsWith("@project/")) return next(specifier, context);
    return { shortCircuit: true, url: "data:text/javascript,export const renderFrame=0,GFX=0,needsFit=0,buildGfx=0,resolveGfx=0" };
  } });
  try {
    const { swapFault } = await import("../src/page/view.ts");
    for (const query of ["", "?timing=1", "?test-fail-swap=0", "?test-fail-swap=10", "?test-validation=1"]) {
      assert.equal(swapFault(query), undefined);
    }
    const trigger = swapFault("?timing=1&test-fail-swap=1")!;
    assert.throws(() => trigger(), /forced/i);
    assert.doesNotThrow(() => trigger());
    let buffers = 0;
    const device = { createBuffer({ usage }: { usage: number }) {
      assert.equal(usage, 5);
      buffers++;
      return { destroy() {} };
    } };
    const validation = swapFault("?test-fail-swap=1&test-validation=1")!;
    validation({ renderer: { getContext: () => ({ getConfiguration: () => ({ device }) }) } } as never);
    validation();
    assert.equal(buffers, 1);
  } finally {
    hooks.deregister();
  }
});

test("settling waits through warm, restarts and fallback reload", bounded, () => {
  const steps = ["event", "decision:swap", "swap-done", "frame-in-window"];
  assert.equal(chainEnded(steps), false);
  steps.push("warm-done");
  assert.equal(chainEnded(steps), true);
  steps.push("decision:reload", "reload-start");
  assert.equal(chainEnded(steps), false);
  steps.push("scan-loaded");
  assert.equal(chainEnded(steps), true);
  steps.push("event", "decision:remount");
  assert.equal(chainEnded(steps), false);
  steps.push("remount-done");
  assert.equal(chainEnded(steps), true);
  assert.ok(chainEnded(["event", "decision:none"]));
});

test("the injected program counters preserve receiver, return values and async methods", bounded, async () => {
  const lines: string[] = [];
  class Device {
    createShaderModule(x: string) { return [this, x]; }
    createRenderPipeline() {}
    async createRenderPipelineAsync() { return this; }
    createComputePipeline() {}
    async createComputePipelineAsync() {}
  }
  runInNewContext(counterScript, { GPUDevice: Device, console: { debug: (s: string) => lines.push(s) } }, { timeout: 10_000 });
  const device = new Device();
  assert.deepEqual(device.createShaderModule("shader"), [device, "shader"]);
  assert.equal(await device.createRenderPipelineAsync(), device);
  device.createComputePipeline();
  device.createRenderPipeline();
  await device.createComputePipelineAsync();
  assert.deepEqual(lines, ["[build] createShaderModule", "[build] createRenderPipelineAsync",
    "[build] createComputePipeline", "[build] createRenderPipeline", "[build] createComputePipelineAsync"]);
});

test("look checks cycle valid ids and write fitted effects, glow and background for the fresh load", bounded, async () => {
  const { lookSource, lookCycle } = await import("../scripts/cases.mts");
  assert.equal(parseOptions([...args, "--checks", "looks,memory", "--with-looks"]).withLooks, true);
  const doc = { ...film, values: { effects: [{}, { look: "old" }] }, looks: [
    { id: "blue", cues: [{ kind: "night" }], fx: { glow: 0.3 }, background: { color: [0, 0, 1] } },
    { id: "bad", problem: "broken" }, { id: "snow" },
  ] } as unknown as FilmDoc;
  assert.deepEqual(lookCycle(doc), ["blue", "snow"]);
  const next = lookSource(src.replace("},];", "}, {look:'old'}];") +
    "export const BACKGROUND: Background | null = null;\nexport const FX_LOOK: FxLook = { glow: 1, glowKey: 1 };\n", doc, doc.looks![0]);
  assert.match(next, /from: \[1,2,3\]/);
  assert.doesNotMatch(next, /old/);
  assert.match(next, /night/);
  assert.match(next, /glow.*0\.3/);
  assert.match(next, /color/);
});

test("the temporary look write marks fitted cues so a film event cannot preview them twice", bounded, async () => {
  const { lookSource } = await import("../scripts/cases.mts");
  const blue = { id: "blue", cues: [{ kind: "night" }], background: null } as never;
  assert.match(lookSource(src, film, blue), /"look":"blue"/);
});

test("a single valid look alternates with the film for exactly fifty memory switches", bounded, async () => {
  const { lookCycle } = await import("../scripts/cases.mts");
  assert.deepEqual(lookCycle({ ...film, looks: [{ id: "blue" }] } as FilmDoc), ["blue", null]);
});

test("looks are checked only when asked for, so a plain run keeps its list", bounded, () => {
  assert.deepEqual(parseOptions(args).checks, ["cases", "pick", "memory", "failure", "legacy", "apply"]);
  assert.equal(parseOptions(args).withLooks, false);
  assert.deepEqual(parseOptions([...args, "--checks", "looks"]).checks, ["looks"]);
});

test("a look with a background is skipped, with the reason, on a film that has no line to write it into", bounded, async () => {
  const { lookSkip } = await import("../scripts/cases.mts");
  const look = (background: unknown, problem: string | null = null) => ({ id: "blue", cues: [], background, problem }) as never;
  const color = { color: [0, 0, 1] };
  assert.match(lookSkip(src, look(color))!, /src\/blocking\.ts has no BACKGROUND line/);
  assert.equal(lookSkip(src, look(null)), undefined);
  assert.equal(lookSkip(src + "export const BACKGROUND: Background | null = null;\n", look(color)), undefined);
  assert.equal(lookSkip(src, look(color, "broken")), "broken");
});
