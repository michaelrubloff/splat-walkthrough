import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { checkFrames, firstCapture, firstPictureProblems, parseFirstPictureOptions, watchScript, type Seen } from "../scripts/check-first-picture.mts";
import { launchChrome, type Chrome } from "../scripts/cdp.mts";
import { frameList, median, openingProblem, parseSpeedOptions, percentile, plan, rowLine, stats, table, type Row } from "../scripts/speed-cases.mts";
import { measureFrames, type MeasureTarget } from "../src/page/measure.ts";
import { readStoredSize } from "../src/page/previewShape.ts";
import { measureOptions } from "../src/page/timing.ts";

const bounded = { timeout: 10_000 };
const ports = ["--window", "plain=4101", "--window", "signs=4102", "--window", "large=4103"];
const parse = (...args: string[]) => parseSpeedOptions([...ports, "--out", "speed.jsonl", ...args]);

test("every case of the study is there with its window, sizes and settings", bounded, () => {
  const { runs, skipped } = plan(parse("--cases", "all", "--runs", "1"));
  assert.deepEqual(skipped, []);
  const brief = runs.map(r => [r.id, r.window, r.port, r.size, r.label].join(" | "));
  assert.deepEqual(brief, [
    "A1 | plain | 4101 | 720p | full",
    "A1 | plain | 4101 | 1080p | full",
    "A1 | plain | 4101 | 4K | full",
    "A2 | plain | 4101 | 720p | light",
    "A2 | plain | 4101 | 1080p | light",
    "A2 | plain | 4101 | 4K | light",
    "A3 | plain | 4101 | 1080p | light, small splats culled",
    "A3 | plain | 4101 | 1080p | light, small splats culled, splats drawn to 2.4 sigma",
    "A4 | signs | 4102 | 1080p | full",
    "A5 | signs | 4102 | 1080p | light",
    "A6 | signs | 4102 | 1080p | full, no light thrown on the scan",
    "A7 | signs | 4102 | 1080p | full, pieces hidden",
    "A8 | signs | 4102 | 1080p | full, jump from 564 to 505",
    "A9 | plain | 4101 | 1080p | light on and off",
    "A10 | large | 4103 | 1080p | full",
    "A10 | large | 4103 | 1080p | light",
    "B1 | plain | 4101 | 1080p | whole scan before the first picture, new browser profile",
    "B1 | plain | 4101 | 1080p | base color first, new browser profile",
    "B2 | plain | 4101 | 1080p | whole scan before the first picture, used browser profile",
    "B2 | plain | 4101 | 1080p | base color first, used browser profile",
    "B3 | large | 4103 | 1080p | whole scan before the first picture, new browser profile",
    "B3 | large | 4103 | 1080p | base color first, new browser profile",
    "B4 | large | 4103 | 1080p | whole scan before the first picture, used browser profile",
    "B4 | large | 4103 | 1080p | base color first, used browser profile",
    "B5 | plain | 4101 | 1080p | view-dependent color left out, used browser profile",
    "B6 | large | 4103 | 1080p | view-dependent color left out, used browser profile",
    "C1 | plain | 4101 | 1080p | full, WebGL2",
  ]);
  const spec = (id: string, n = 0) => runs.filter(r => r.id === id)[n].spec;
  const frames = Array.from({ length: 60 }, (_, i) => 505 + i);
  assert.deepEqual(spec("A1"), { frames, passes: 2, light: false });
  assert.deepEqual(spec("A2"), { frames, passes: 2, light: true });
  const culls = { minPixelRadius: 1, minContribution: 0.75, minAlpha: 1 / 255 };
  assert.deepEqual(spec("A3"), { frames, passes: 2, light: true, params: culls });
  assert.deepEqual(spec("A3", 1), { frames, passes: 2, light: true, params: { ...culls, maxStdDev: 2.4 } });
  assert.deepEqual(spec("A6"), { frames, passes: 2, light: false, noSpill: true });
  assert.deepEqual(spec("A7"), { frames, passes: 2, light: false, hidePieces: true });
  assert.deepEqual(spec("A8"), { frames: [564, 505], passes: 3, light: false, gpu: false });
  assert.deepEqual(spec("A9"), { frames: [505], passes: 0, light: false, switches: 10 });
  assert.deepEqual(spec("C1"), spec("A1"));
  const query = (id: string) => runs.filter(r => r.id === id).map(r => r.query);
  assert.deepEqual(query("B1"), ["timing=1&firstpicture=0", "timing=1"]);
  assert.deepEqual(query("B4"), query("B1"));
  assert.deepEqual(query("B5"), ["timing=1&measure=1&rest=hold"]);
  assert.deepEqual(query("C1"), ["timing=1&measure=1&backend=webgl2"]);
  assert.deepEqual(query("A5"), ["timing=1&measure=1"]);
});

test("opens repeat --runs times, --from moves the frames and a case can be picked twice", bounded, () => {
  const { runs } = plan(parse("--cases", "b2, A8,B2", "--runs", "3", "--from", "20"));
  assert.deepEqual(runs.map(r => r.id + "/" + r.run), ["A8/1", "B2/1", "B2/1", "B2/2", "B2/2", "B2/3", "B2/3"]);
  assert.equal(runs[0].label, "full, jump from 79 to 20");
  assert.deepEqual(runs[0].spec!.frames, [79, 20]);
});

test("the two ways of opening take turns, and neither is the first to read the scan from the disk", bounded, () => {
  const { runs } = plan(parse("--cases", "B1,B2,B3,B5", "--runs", "2"));
  const of = (id: string) => runs.filter(r => r.id === id);
  for (const id of ["B1", "B2", "B3"]) {
    assert.deepEqual(of(id).map(r => [r.run, r.query]),
      [[1, "timing=1&firstpicture=0"], [1, "timing=1"], [2, "timing=1&firstpicture=0"], [2, "timing=1"]]);
  }
  // One open that is not recorded comes before the first run of each warm-up name.
  const ways = (id: string) => new Set(of(id).map(r => r.warmUp));
  assert.ok(runs.every(r => r.warmUp));
  assert.equal(ways("B1").size, 1);
  assert.equal(ways("B2").size, 2); // A used profile also holds each way's compiled GPU programs.
  assert.equal(ways("B3").size, 1);
  assert.equal(new Set(runs.map(r => r.warmUp)).size, 5);
  assert.ok(plan(parse("--cases", "A1")).runs.every(r => r.warmUp === undefined));
});

test("an open that did not do what its label says is a failure, not a time", bounded, () => {
  const hit = ["[timing] open:cache scene.ply hit"], held = "timing=1&measure=1&rest=hold";
  assert.equal(openingProblem(held, { "first-frame": 1 }, hit), undefined);
  assert.match(openingProblem(held, { "first-frame": 1, "exact-frame": 1 }, hit)!, /view-dependent color was not left out/);
  assert.equal(openingProblem("timing=1", { "first-frame": 1, "exact-frame": 2 }, hit), undefined);
  assert.match(openingProblem("timing=1", { "first-frame": 1 }, [])!, /no saved copy/);
  assert.match(openingProblem("timing=1", { "first-frame": 1 }, [...hit, "[timing] open:cache b.ply miss"])!, /no saved copy/);
});

test("a case without its window is listed as not run", bounded, () => {
  const { runs, skipped } = plan(parseSpeedOptions(["--window", "plain=4101", "--out", "x", "--cases", "A1,A4,A10,B6"]));
  assert.deepEqual([...new Set(runs.map(r => r.id))], ["A1"]);
  assert.deepEqual(skipped, ["A4: not run: no window for signs", "A10: not run: no window for large", "B6: not run: no window for large"]);
});

test("each wrong option is refused by name", bounded, () => {
  for (const [args, message] of [
    [["--cases", "A1,A11"], /unknown case A11/i],
    [["--window", "other=4000"], /unknown window other/i],
    [["--window", "plain=0"], /port.*plain=0/i],
    [["--window", "plain=99999"], /port.*plain=99999/i],
    [["--window", "plain"], /plain/],
    [["--runs", "0"], /--runs/], [["--from", "-1"], /--from/], [["--timeout", "x"], /--timeout/],
  ] as const) assert.throws(() => parse(...args), message);
  assert.throws(() => parseSpeedOptions(["--window", "plain=4101", "--window", "signs=4101", "--out", "x"]), /plain and signs.*4101/);
  assert.throws(() => parseSpeedOptions(["--window", "plain=4101"]), /--out/);
  assert.throws(() => parseSpeedOptions(["--out", "x"]), /--window/);
  assert.equal(parseSpeedOptions(["--list"]).list, true);
});

test("median and 90th percentile leave out the first frame of each pass", bounded, () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(percentile([10, 1, 2, 3, 4, 5, 6, 7, 8, 9], 0.9), 9);
  assert.equal(percentile([5], 0.9), 5);
  assert.equal(median([]), null);
  assert.equal(percentile([], 0.9), null);
  assert.deepEqual(stats([[900, 1, 2, 3], [500, 4, 5, 6]]), { firstMs: [900, 500], medianMs: 3.5, p90Ms: 6 });
  assert.deepEqual(frameList(505).at(-1), 564);
});

test("a row is one JSON line that reads back, and the table names it", bounded, () => {
  const row: Row = { case: "A1", run: 1, window: "plain", size: "4K", settings: "full", frames: 60, firstMs: [12, 9], medianMs: 8.25,
    p90Ms: 9, gpu: null, splats: 10, backend: "webgpu", adapter: "line\nbreak", browser: "Chrome/1" };
  const line = rowLine(row);
  assert.ok(line.endsWith("\n") && line.indexOf("\n") === line.length - 1);
  assert.deepEqual(JSON.parse(line), row);
  const opened: Row = { case: "B2", run: 2, window: "plain", size: "1080p", settings: "base color first", marks: { "first-frame": 2900, "exact-frame": 4000 } };
  const text = table([row, opened, { ...opened, error: "no saved copy" }]);
  assert.match(text, /A1 .*4K .*full.*8\.3.*9\.0/);
  assert.match(text, /B2 .*2900.*4000/);
  assert.match(text, /no saved copy/);
});

test("the measuring parameters work only with measure=1", bounded, () => {
  assert.equal(measureOptions("?rest=hold&backend=webgl2"), undefined);
  assert.equal(measureOptions("?measure=0&rest=hold"), undefined);
  assert.deepEqual(measureOptions("?measure=1"), { holdRest: false });
  assert.deepEqual(measureOptions("?measure=1&rest=hold&backend=webgl2"), { holdRest: true, backend: "webgl2" });
  assert.deepEqual(measureOptions("?measure=1&rest=x&backend=x"), { holdRest: false });
});

test("Chrome starts as before by default, and profile and headed change only what they say", bounded, async t => {
  const launches: string[][] = [];
  t.mock.method(childProcess, "spawn", (_: string, args: string[]) => {
    launches.push(args);
    // Already gone: close() then has nothing to stop.
    return Object.assign(new EventEmitter(), { exitCode: 0, signalCode: null, once(name: string, fn: () => void) {
      if (name === "close") queueMicrotask(fn);
    } });
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const kept = mkdtempSync(join(tmpdir(), "speed-profile-"));
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  const dirOf = (args: string[]) => args.find(a => a.startsWith("--user-data-dir="))!.slice(16);
  const start = async (options = {}) => {
    await (launchChrome("chrome", "about:blank", options) as Chrome).close();
    return launches.at(-1)!;
  };
  const plain = await start();
  assert.ok(!existsSync(dirOf(plain)));
  const angle = ({ win32: "d3d11", darwin: "metal", linux: "gl-egl" } as Record<string, string>)[process.platform];
  assert.deepEqual(plain, ["--headless", "--enable-unsafe-webgpu", "--disable-dawn-features=use_dxc", "--ignore-gpu-blocklist",
    "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--enable-gpu-rasterization", "--use-gl=angle",
    "--use-angle=" + angle, "--disable-software-rasterizer", "--user-data-dir=" + dirOf(plain), "about:blank"]);
  // A port file from the last launch would send the next one to a dead browser.
  writeFileSync(join(kept, "DevToolsActivePort"), "1\n/old");
  writeFileSync(join(kept, "cache"), "programs");
  const used = await start({ profile: kept });
  assert.deepEqual(used, plain.map(a => a.startsWith("--user-data-dir=") ? "--user-data-dir=" + kept : a));
  assert.ok(existsSync(join(kept, "cache")));
  assert.ok(!existsSync(join(kept, "DevToolsActivePort")));
  const shown = await start({ headed: true });
  assert.deepEqual(shown.filter(a => !a.startsWith("--user-data-dir=")), plain.filter(a => a !== "--headless" && !a.startsWith("--user-data-dir=")));
});

test("the same-picture check reads its options and refuses each wrong one", bounded, () => {
  const args = ["--port", "4101", "--out", "dir", "--expect", "staged"];
  const o = parseFirstPictureOptions([...args, "--size", "4K", "--timeout", "30"]);
  assert.deepEqual([o.port, o.expect, o.size, o.timeout], [4101, "staged", "4K", 30_000]);
  assert.equal(parseFirstPictureOptions(args).size, "1080p");
  for (const [extra, message] of [[["--port", "0"], /--port/], [["--expect", "both"], /--expect/], [["--size", "8K"], /--size 8K/],
    [["--out", " "], /--out/], [["--timeout", "0"], /--timeout/]] as const) {
    assert.throws(() => parseFirstPictureOptions([...args, ...extra]), message);
  }
  assert.throws(() => parseFirstPictureOptions(["--port", "4101", "--out", "dir"]), /--expect/);
  assert.deepEqual(checkFrames(600), [0, 300, 599]);
  assert.deepEqual(checkFrames(1), [0]);
});

test("the check picks the size the window reads, and notes each badge state once in order", bounded, () => {
  const stored = new Map<string, string>();
  const localStorage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } };
  const badge = { dataset: { status: "loading" } };
  let change!: () => void;
  const window: { __badgeStates?: string[] } = {};
  runInNewContext(watchScript("4K"), { window, localStorage, document: { getElementById: () => badge },
    addEventListener: (_: string, start: () => void) => start(),
    MutationObserver: class { constructor(fn: () => void) { change = fn; } observe() {} } });
  assert.equal(readStoredSize(localStorage as unknown as Storage), "4K");
  for (const status of ["loading", "sharpening", "sharpening", "drawing", "exact"]) {
    badge.dataset.status = status;
    change();
  }
  assert.deepEqual([...window.__badgeStates!], ["loading", "sharpening", "drawing", "exact"]);
});

test("the first capture asks for the picture, a still and a thumbnail at once, and notes what the badge said", bounded, async () => {
  let polls = 0;
  const asked: string[] = [], open: (() => void)[] = [];
  const reader = (name: string) => () => {
    asked.push(name);
    return new Promise<string>(resolve => open.push(() => resolve(name)));
  };
  const window = { __review: { canvasPng: reader("png"), still: reader("still"), thumbnail: reader("thumbnail"),
    state: () => ({ ready: ++polls > 2, exact: open.length ? "exact" : "sharpening", frame: 7 }) } };
  const result = runInNewContext(firstCapture, { window, setTimeout, Error }) as Promise<object>;
  for (let i = 0; i < 200 && asked.length < 3; i++) await new Promise(resolve => setTimeout(resolve, 5));
  open.forEach(fn => fn());
  assert.deepEqual({ ...await result }, { status: "sharpening", frame: 7, png: "png", still: "still", thumbnail: "thumbnail" });
});

test("the check fails unless the first capture was asked for while the scan was sharpening", bounded, () => {
  const seen = (more: Partial<Seen> = {}): Seen => ({ frame: 0, status: "exact", badge: ["loading", "exact"], still: "a", thumbnail: "b", ...more });
  const staged = seen({ status: "sharpening", badge: ["loading", "sharpening", "exact"] });
  assert.deepEqual(firstPictureProblems("staged", seen(), staged), []);
  assert.deepEqual(firstPictureProblems("plain", seen(), seen()), []);
  const one = (expect: "staged" | "plain", whole: Seen, usual: Seen, message: RegExp) => {
    const problems = firstPictureProblems(expect, whole, usual);
    assert.equal(problems.length, 1, problems.join("; "));
    assert.match(problems[0], message);
  };
  one("staged", seen(), { ...staged, status: "exact" }, /asked for while the badge read exact/);
  one("staged", seen(), { ...staged, still: "x" }, /still/);
  one("staged", seen(), { ...staged, thumbnail: "x" }, /thumbnail/);
  one("staged", seen(), { ...staged, frame: 3 }, /different frames/);
  one("plain", seen(), staged, /badge read sharpening/);
  one("staged", staged, staged, /firstpicture=0/);
  assert.match(firstPictureProblems("staged", seen(), seen()).join(), /never read sharpening/);
});

function measured(t: { mock: { fn: typeof test.mock.fn } }, timestamps = true) {
  const log: string[] = [];
  let pass = "";
  const profiler = {
    label: "other", active: false, beginFrame() {},
    phase<T>(name: string, fn: () => T) { const was = pass; pass = name; try { return fn(); } finally { pass = was; } },
    async collect() { return timestamps ? { gpu: { splats: 6, sensor: 0.5 }, cpu: {}, frames: 1 } : undefined; },
  };
  const quad = (name: string) => ({ quad: { render: Object.assign(() => { log.push(name + ":" + pass); }, {}) } });
  const engine = {
    renderer: { inspector: profiler },
    splats: { params: { minAlpha: 0.5, maxStdDev: 2.8 }, objectParams: { minPixelRadius: 0, minContribution: 0 },
      collection: { count: 42 }, phase: undefined },
    passA: quad("sensor"), passB: quad("isp"),
    glow: Object.assign((k: number) => { log.push("glow" + k + ":" + pass); }, { dispose() {} }),
    fit: { prepare() { log.push("prepare:" + pass); }, composite() { log.push("composite:" + pass); } },
    rtRef: { width: 30, height: 20 }, gpu: { backend: "webgpu", adapter: "stand-in" },
  };
  const target = {
    engine, gfx: { setVisible: t.mock.fn((_: boolean) => {}) },
    light: t.mock.fn(async (_: boolean) => {}), restore: t.mock.fn(async () => {}),
    draw: async (_: number) => {
      engine.fit.prepare(); engine.fit.composite(); engine.glow(1); engine.passA.quad.render(); engine.passB.quad.render();
      return { ms: 3, updateMs: 1 };
    },
  };
  // Everything a run may change, by value and by whether the key is there at all.
  const settings = () => [engine, engine.splats, engine.fit, engine.passA.quad, engine.passB.quad]
    .map(o => Object.entries(o)).concat(Object.entries({ ...engine.splats.params, ...engine.splats.objectParams }) as never,
      [["label", profiler.label], ["active", profiler.active]] as never);
  return { target: target as unknown as MeasureTarget, raw: target, engine, profiler, log, settings };
}
const spec = { frames: [5, 6, 7], passes: 2, light: true, noSpill: true, hidePieces: true,
  params: { minPixelRadius: 1, minContribution: 0.75, minAlpha: 1 / 255, maxStdDev: 2.4 } };

test("the hook times each pass, names the GPU steps and puts every setting back", bounded, async t => {
  const m = measured(t);
  const before = m.settings();
  let during: unknown;
  const { draw } = m.raw;
  m.raw.draw = async frame => {
    during = { ...m.engine.splats.params, ...m.engine.splats.objectParams, noSpill: (m.engine as { debugNoSpill?: boolean }).debugNoSpill };
    return draw(frame);
  };
  const result = await measureFrames(m.target, spec);
  assert.deepEqual(during, { ...spec.params, noSpill: true });
  assert.deepEqual(result.frameMs, [[3, 3, 3], [3, 3, 3]]);
  assert.deepEqual(result.updateMs, [[1, 1, 1], [1, 1, 1]]);
  assert.deepEqual(result.gpu, { splats: 6, sensor: 0.5 });
  assert.deepEqual([result.splats, result.backend, result.adapter, result.reference], [42, "webgpu", "stand-in", [30, 20]]);
  // Two plain passes, then one with timestamps.
  assert.deepEqual(m.log.slice(0, 5), ["prepare:", "composite:", "glow1:", "sensor:", "isp:"]);
  assert.deepEqual(m.log.slice(-5), ["prepare:graphics", "composite:graphics", "glow1:glow", "sensor:sensor", "isp:isp"]);
  assert.equal(m.log.length, 9 * 5);
  assert.deepEqual(m.raw.light.mock.calls.map(c => c.arguments[0]), [true]);
  assert.deepEqual(m.raw.gfx.setVisible.mock.calls.map(c => c.arguments[0]), [false, true]);
  assert.equal(m.raw.restore.mock.callCount(), 1);
  assert.deepEqual(m.settings(), before);
});

test("the hook restores everything after a run that throws, and still reports the first error", bounded, async t => {
  for (const at of [1, 8]) {
    const m = measured(t);
    const before = m.settings();
    let left = at;
    m.raw.draw = async () => {
      if (!left--) throw Error("lost device");
      return { ms: 1, updateMs: 0 };
    };
    m.raw.restore.mock.mockImplementation(async () => { throw Error("restore failed too"); });
    await assert.rejects(measureFrames(m.target, spec), /lost device/);
    assert.equal(m.raw.restore.mock.callCount(), 1);
    assert.deepEqual(m.settings(), before);
    assert.deepEqual(m.raw.gfx.setVisible.mock.calls.at(-1)!.arguments, [true]);
  }
});

test("no timestamps means null, not zero, and light can be switched on and off", bounded, async t => {
  const m = measured(t, false);
  assert.equal((await measureFrames(m.target, { frames: [1], passes: 1, light: false })).gpu, null);
  const idle = measured(t);
  (idle.profiler as { collect: unknown }).collect = async () => ({ gpu: { splats: 0 }, cpu: {}, frames: 1 });
  assert.equal((await measureFrames(idle.target, { frames: [1], passes: 1, light: false })).gpu, null);
  const plain = measured(t);
  plain.engine.renderer = {} as never;
  assert.equal((await measureFrames(plain.target, { frames: [1], passes: 1, light: false })).gpu, null);
  const s = measured(t);
  const { switchMs, frameMs } = await measureFrames(s.target, { frames: [1], passes: 0, light: false, switches: 3 });
  assert.deepEqual(frameMs, []);
  assert.deepEqual([switchMs!.on.length, switchMs!.off.length], [3, 3]);
  assert.deepEqual(s.raw.light.mock.calls.map(c => c.arguments[0]), [false, true, false, true, false, true, false]);
});
