import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { blankMorphLabValues, createPageBuild, reviewPhoneSource } from "../src/build.mts";
import { directorFixture, RADIX_FIXTURE, removeTempProject, SLOW, WAIT_MS, replaceEffectsExport, tempProject } from "./helpers.mts";

test("custom Radix modules load when any optical factory is absent", { timeout: 10_000 }, async () => {
  const names = ["makeDof", "refTargetSize", "maxSplatRadius", "createSensorPass", "createIspPass", "createBloom"];
  for (const missing of [...names, null]) {
    const declarations = names.filter(n => n !== missing).map(n => "const " + n + " = () => {};");
    const source = reviewPhoneSource(['export const ENGINE_KIND = "radix";', ...declarations].join("\n"));
    const phone = await import("data:text/javascript," + encodeURIComponent(source));
    assert.equal(phone.ENGINE_KIND, "radix");
    if (missing) assert.equal(phone.reviewOptics, undefined, missing);
    else assert.deepEqual(Object.keys(phone.reviewOptics).sort(), names.toSorted());
  }
});

const CORE_SRC = resolve(import.meta.dirname, "..", "..", "core", "src");

const makeTempDir = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));

// Mirror tools/project_files.py TREES ("src", None, {"generated"}) and new_scan.py placeholders.
const copyCoreSrc = (fromDir: string, toDir: string): void => {
  mkdirSync(toDir, { recursive: true });
  for (const entry of readdirSync(fromDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === "generated") continue;
      copyCoreSrc(join(fromDir, entry.name), join(toDir, entry.name));
    } else if (entry.isFile()) {
      cpSync(join(fromDir, entry.name), join(toDir, entry.name));
    }
  }
};

const writeStarterPlaceholders = (srcDir: string): void => {
  const genDir = join(srcDir, "generated");
  mkdirSync(genDir, { recursive: true });
  writeFileSync(join(genDir, "exposure.json"), '{"ev":[],"wb":[]}');
  writeFileSync(join(genDir, "survey.json"), "[]");
  writeFileSync(join(genDir, "afdepth.json"), '{"fps":30,"frames":0,"checksum":0,"depth":[]}');
  writeFileSync(join(genDir, "floor.json"), '{"res":0.05,"x0":0,"z0":0,"nx":0,"nz":0,"h":[]}');
  writeFileSync(join(genDir, "floors.json"), "[]");
  writeFileSync(
    join(srcDir, "scene.json"),
    JSON.stringify({
      ply: "scene.ply",
      scale: 1,
      flipX: false,
      rot: [0, 0, 0],
      floor: 0,
      room: { C: [0, 0], A: [1, 0], N: [0, 1] },
    }),
  );
};

test("the Radix scan worker is small, independent and optional across rebuilds", SLOW, async t => {
  const dir = tempProject(RADIX_FIXTURE);
  t.after(() => removeTempProject(dir));
  const src = join(dir, "src");
  // Exercise the current engine together with its matching graphics dependencies.
  copyCoreSrc(CORE_SRC, src);
  const build = await createPageBuild(dir);
  try {
    const first = await build.rebuild();
    assert.ok(first.worker);
    assert.match(first.worker.hash, /^[0-9a-f]{64}$/);
    const text = Buffer.from(first.worker.js).toString("utf8");
    assert.match(text, /handlePlyMessage/);
    assert.doesNotMatch(text, /document\.|\bREVISION\s*=|SplatRenderer/);
    assert.ok(first.worker.js.length < first.js.length / 4);
    const entry = join(src, "plyWorker.ts");
    writeFileSync(entry, readFileSync(entry, "utf8") + "\nconsole.log('new worker');\n");
    const changed = await build.rebuild();
    assert.equal(changed.hash, first.hash);
    assert.ok(changed.worker);
    assert.notEqual(changed.worker.hash, first.worker.hash);
    const warn = t.mock.method(console, "warn", () => {});
    writeFileSync(entry, "export const broken = ;");
    const broken = await build.rebuild();
    assert.equal(broken.hash, first.hash);
    assert.equal(broken.worker, undefined);
    assert.match(String(warn.mock.calls.at(-1)?.arguments), /worker/i);
    unlinkSync(entry);
    const absent = await build.rebuild();
    assert.equal(absent.worker, undefined);
    assert.equal(absent.hash, first.hash);
  } finally {
    await build.dispose();
  }
});

test("page bundle for a Radix project holds one copy of three, includes Radix, and omits Spark", SLOW, async (t) => {
  const dir = makeTempDir("review-build-radix-");
  let build: Awaited<ReturnType<typeof createPageBuild>> | undefined;
  t.after(async () => {
    await build?.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const src = join(dir, "src");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fake-radix", type: "module" }));
  copyCoreSrc(CORE_SRC, src);
  writeStarterPlaceholders(src);

  build = await createPageBuild(dir);
  const { js, hash } = await build.rebuild();
  assert.match(hash, /^[0-9a-f]{64}$/);
  const text = Buffer.from(js).toString("utf8");
  assert.equal(text.split('REVISION = "187"').length - 1, 1);
  assert.equal(text.includes("SplatRenderer"), true);
  assert.equal(text.includes("createFx"), true);
  assert.equal(text.includes("class SparkRenderer"), false);
});

test("the viewer page is its own bundle, with no server route, no path of this machine and no place in the review window", SLOW, async t => {
  const dir = tempProject(RADIX_FIXTURE, { name: "MarkerWord" });
  t.after(() => removeTempProject(dir));
  copyCoreSrc(CORE_SRC, join(dir, "src"));
  const text = async (entry?: "stand") => {
    const page = await createPageBuild(dir, entry);
    try {
      const { js, worker } = await page.rebuild();
      return { page: Buffer.from(js).toString("utf8"), worker: Buffer.from(worker!.js).toString("utf8") };
    } finally {
      await page.dispose();
    }
  };
  const stand = await text("stand"), review = await text();
  // Compare the match alone: a failure must not print megabytes of code.
  const found = (code: string, what: RegExp) => what.exec(code)?.[0];
  for (const code of [stand.page, stand.worker]) {
    assert.equal(found(code, /MarkerWord/), undefined);
    assert.equal(found(code, /[A-Za-z]:[\\/]+Users|\/home\/|\.\.\/src\//), undefined);
  }
  assert.equal(found(stand.page, /["'`]\/?api\/[^"'`]*|new EventSource|["'`]\/[a-z][^"'`]{0,40}/), undefined);
  for (const own of ["splat-walkthrough-stand", "SplatRenderer"]) assert.ok(stand.page.includes(own), own);
  assert.ok(!review.page.includes("splat-walkthrough-stand"));
  assert.ok(!stand.page.includes("measure.ts"), "the profiler's import path stays out of the pack");
  const font = readFileSync(join(CORE_SRC, "fonts/archivo-latin-800.woff2")).subarray(0, 18).toString("base64");
  assert.ok(review.page.includes(font), "the review window embeds its graphics fonts");
  assert.ok(!stand.page.includes(font), "a graphics-free pack skips the graphics fonts");
  assert.equal(found(stand.page, /createComparison|__compare|Choose two different versions/), undefined, "the compare page stays out");
});

test("page bundle uses the Radix project's effects and graphics fitting rule", SLOW, async (t) => {
  const dir = makeTempDir("review-build-radix-fxlib-");
  let build: Awaited<ReturnType<typeof createPageBuild>> | undefined;
  t.after(async () => {
    await build?.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const src = join(dir, "src");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fake-radix-fxlib", type: "module" }));
  writeFileSync(
    join(src, "phone.ts"),
    [
      'export const ENGINE_KIND = "radix";',
      "export const getEngine = async () => ({ renderer: { domElement: null }, gpu: { backend: 'webgpu', adapter: '', software: false }, scene: { children: [] }, refCam: {}, rtRef: {}, rtA: {}, cam: {}, clear: 0, noDof: false, layers: [] });",
      "export const renderFrame = async () => undefined;",
    ].join("\n"),
  );
  writeFileSync(
    join(src, "fxlib.ts"),
    'export const createSkyQuad = () => "radix-real-fxlib-marker";\n',
  );
  writeFileSync(join(src, "gfxDesign.ts"), 'export const needsFit = cfg => cfg.project === "project-fit-marker";');

  build = await createPageBuild(dir);
  const { js } = await build.rebuild();
  const text = Buffer.from(js).toString("utf8");
  assert.equal(text.includes("radix-real-fxlib-marker"), true);
  assert.equal(text.includes("project-fit-marker"), true);
});

test("page bundle for a Spark project holds one copy of three, includes Spark, and omits Radix", SLOW, async (t) => {
  const dir = makeTempDir("review-build-spark-");
  let build: Awaited<ReturnType<typeof createPageBuild>> | undefined;
  t.after(async () => {
    await build?.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const src = join(dir, "src");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fake-spark", type: "module" }));
  writeFileSync(
    join(src, "phone.ts"),
    [
      'import * as THREE from "three";',
      'import { SparkRenderer } from "@sparkjsdev/spark";',
      "export const getEngine = async () => ({ renderer: new THREE.WebGLRenderer(), spark: new SparkRenderer({ renderer: null as never }), glRenderer: '', softwareGpu: false, scene: new THREE.Scene(), refCam: new THREE.PerspectiveCamera(), cam: {}, clear: 0, noDof: false, sortGaveUp: 0 });",
      "export const renderFrame = async () => undefined;",
    ].join("\n"),
  );

  build = await createPageBuild(dir);
  const { js, hash, worker } = await build.rebuild();
  assert.equal(worker, undefined);
  assert.match(hash, /^[0-9a-f]{64}$/);
  const text = Buffer.from(js).toString("utf8");
  assert.equal(text.split('REVISION = "187"').length - 1, 1);
  assert.equal(text.split("class SparkRenderer").length - 1, 1);
  assert.equal(text.includes("class SplatRenderer"), false);
});

test("page bundle stubs @project/gfxResolve.ts for older projects that have gfx.ts without gfxResolve.ts", SLOW, async (t) => {
  const dir = makeTempDir("review-build-no-gfxresolve-");
  let build: Awaited<ReturnType<typeof createPageBuild>> | undefined;
  t.after(async () => {
    await build?.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const src = join(dir, "src");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fake-older-gfx", type: "module" }));
  writeFileSync(
    join(src, "phone.ts"),
    [
      'export const ENGINE_KIND = "radix";',
      "export const getEngine = async () => ({ renderer: { domElement: null }, gpu: { backend: 'webgpu', adapter: '', software: false }, scene: { children: [] }, refCam: {}, rtRef: {}, rtA: {}, cam: {}, clear: 0, noDof: false, layers: [] });",
      "export const renderFrame = async () => undefined;",
    ].join("\n"),
  );
  writeFileSync(join(src, "gfxItems.ts"), "export const GFX = { items: [] };\n");
  writeFileSync(
    join(src, "gfx.ts"),
    "export const buildGfx = async () => ({ update() {}, setVisible() {}, objects: [] });\n",
  );

  build = await createPageBuild(dir);
  const { js, hash } = await build.rebuild();
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.ok(js.byteLength > 0);
});

const arrow = '{ kind: "arrow", name: "turn", t0: 1, at: { u: 1, v: 2, y: 1 }, ground: 0, target: "nextTurn" }';

const graphicsProject = async (t: TestContext) => {
  const dir = await directorFixture();
  let build: Awaited<ReturnType<typeof createPageBuild>> | undefined;
  t.after(async () => {
    await build?.dispose();
    removeTempProject(dir);
  });
  // Keep the fixture's arrow-capable gfx.ts, but remove its unrelated sign import from blocking.ts.
  const gfx = join(dir, "src", "gfxItems.ts");
  const setItems = (items: string) => writeFileSync(gfx,
    `export const EXAMPLE = [${arrow}];\nexport const GFX = { items: [${items}] };\n`);
  setItems("");
  build = await createPageBuild(dir);
  return { build, dir, setItems };
};

test("the page bundle leaves motion.ts and blocking.ts out when the film has no arrow", SLOW, async t => {
  const { build, dir } = await graphicsProject(t);
  const before = await build.rebuild();
  assert.deepEqual(before.report, { arrow: false, holds: [] });
  const path = join(dir, "src", "blocking.ts");
  const source = readFileSync(path, "utf8");
  assert.match(source, /LENS_HFOV = 64/);
  writeFileSync(path, source.replace("LENS_HFOV = 64", "LENS_HFOV = 72"));
  assert.equal((await build.rebuild()).hash, before.hash);
});

test("an arrow graphic keeps motion.ts in the bundle, across rebuilds", SLOW, async t => {
  const { build, setItems } = await graphicsProject(t);
  const before = await build.rebuild();
  assert.deepEqual(before.report, { arrow: false, holds: [] });
  setItems(arrow);
  const withArrow = await build.rebuild();
  assert.deepEqual(withArrow.report, { arrow: true, holds: ["src/blocking.ts", "src/motion.ts"] });
  assert.notEqual(withArrow.hash, before.hash);
  setItems("");
  const after = await build.rebuild();
  assert.deepEqual(after.report, before.report);
  assert.equal(after.hash, before.hash);
});

test("arrow detection reads quoted keys in the exported graphics and ignores sign text", async () => {
  const { build } = await import("esbuild");
  const { hasArrowGraphic } = await import("../src/build.mts");
  const detect = async (item: string) => {
    const result = await build({
      stdin: { contents: `const EXAMPLE = [{ kind: "arrow" }]; export const GFX = [${item}];` },
      bundle: true, write: false, format: "esm", target: "es2022", treeShaking: true, minify: false,
    });
    return hasArrowGraphic(result.outputFiles[0].text);
  };
  assert.equal(await detect('{"kind":"arrow"}'), true);
  assert.equal(await detect("{ kind: 'arrow' }"), true);
  assert.equal(await detect(`{kind: "sign", text: 'kind: "arrow"', subkind: "arrow"}`), false);
  assert.equal(await detect('{kind: "sign"}'), false);
  assert.equal(hasArrowGraphic('// kind: "arrow"'), false);
});

test("the template's EXAMPLE array and the bare word do not count as an arrow", SLOW, async t => {
  const { hasArrowGraphic } = await import("../src/build.mts");
  assert.equal(hasArrowGraphic("items: [{ kind: 'arrow' }]"), true);
  const sign = '{ kind: "sign", text: "arrow" }';
  assert.equal(hasArrowGraphic(sign), false);
  const { build, setItems } = await graphicsProject(t);
  setItems(sign);
  assert.deepEqual((await build.rebuild()).report, { arrow: false, holds: [] });
});

test("the motion stub throws a named error when evaluated", { timeout: 30_000 }, async () => {
  const { motionStub } = await import("../src/build.mts");
  await assert.rejects(import("data:text/javascript," + encodeURIComponent(motionStub)), /leaves out/);
});

test("a Morph Lab value edit changes neither compileKey nor the page bundle's hash; a graphic edit changes the hash", { timeout: 240_000 }, async (t) => {
  const dir = await directorFixture();
  let build: Awaited<ReturnType<typeof createPageBuild>> | undefined;
  t.after(async () => {
    await build?.dispose();
    removeTempProject(dir);
  });
  // buildFilm runs once per process (ES modules are cached), so each export is a new process.
  const buildFilm = async (d: string): Promise<{ engineKey: string; compileKey: string }> => {
    const res = spawnSync(process.execPath, [resolve(import.meta.dirname, "..", "review.mts"), "export", d], { encoding: "utf8", timeout: WAIT_MS });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(readFileSync(join(d, "review", "out", "film.json"), "utf8"));
  };
  const file = join(dir, "src", "blocking.ts");
  const original = readFileSync(file, "utf8");
  const edit = (from: string, to: string): void => {
    assert.ok(original.includes(from), `fixture has ${from}`);
    writeFileSync(file, original.replace(from, to));
  };
  build = await createPageBuild(dir);
  const signOnly = await build.rebuild();
  assert.deepEqual(signOnly.report, { arrow: false, holds: ["src/blocking.ts"] });
  assert.equal(signOnly.importer, "src/gfxItems.ts");
  // Morph cues still affect the bundle when an arrow uses the walk.
  const gfx = join(dir, "src", "gfxItems.ts");
  writeFileSync(gfx, readFileSync(gfx, "utf8").replace("signGraphic,", `signGraphic, ${arrow},`));
  const before = { film: await buildFilm(dir), hash: (await build.rebuild()).hash };

  edit("settings: { radiusMeters: 3 }", "settings: { radiusMeters: 4, effectScale: 3 }");
  const value = { film: await buildFilm(dir), hash: (await build.rebuild()).hash };
  assert.notEqual(value.film.engineKey, before.film.engineKey);
  assert.equal(value.film.compileKey, before.film.compileKey);
  assert.equal(value.hash, before.hash, "a slider release must not change the bundle");

  edit("kind: \"pattern\", mode: \"twist\"", "kind: \"pattern\", mode: \"fractalBreathing\"");
  assert.notEqual((await buildFilm(dir)).compileKey, before.film.compileKey);
  assert.equal((await build.rebuild()).hash, before.hash, "a pattern mode change swaps effects");

  const effectsHash = async (array: string) => {
    writeFileSync(file, replaceEffectsExport(original, array));
    return (await build!.rebuild()).hash;
  };
  assert.equal(await effectsHash("[]"), before.hash, "removing all non-morph cues");
  assert.equal(await effectsHash('[{ kind: "night", at: 2 }]'), before.hash, "adding a non-morph cue");
  const morph = '{ kind: "morph", at: 2, to: 1, via: 0, dur: 3, mask: "radial", from: [0, 0, 1.5], radius: 4 }';
  const morphHash = await effectsHash(`[${morph}]`);
  assert.notEqual(morphHash, before.hash, "adding a morph cue changes the bundle hash");
  assert.equal(await effectsHash(`[${morph},\n  { kind: "night", at: 2 },\n]`), morphHash);
  assert.equal(await effectsHash(`[\r\n  { kind: "night", at: 2 },\r\n  ${morph}\r\n]`), morphHash);
  assert.equal(await effectsHash(`[{ kind: "night", at: 2 }, ${morph}, { kind: "snow", at: 5 }]`), morphHash);
  assert.equal(await effectsHash(`[${morph.replace("radius: 4", "radius: 8")}]`), morphHash);

  edit("kind: \"sign\", name: \"Hanging sign\", t0: 2,", "kind: \"sign\", name: \"Hanging sign\", t0: 3,");
  assert.notEqual((await build.rebuild()).hash, before.hash, "a graphic's field is in the bundle");
});

test("adding or removing a non-morph effect leaves the bundle hash unchanged", { timeout: 30_000 }, () => {
  const source = (items: string) => `export const EFFECTS = ([${items}] as const) satisfies readonly FxCue[];`;
  const cue = '{ kind: "pattern", mode: "twist", settings: { radiusMeters: 3 } }';
  assert.equal(blankMorphLabValues(source(cue)), source(""));
  assert.equal(blankMorphLabValues(source(`${cue}, { 'kind': 'night', at: 2 },`)), source(""));
});

test("a non-morph cue added on its own line next to a morph leaves the bundle copy unchanged", { timeout: 30_000 }, () => {
  const morph = '{ kind: "morph", at: 2, dur: 3, radius: 4 }';
  const night = '{ kind: "night", at: 2 }';
  for (const nl of ["\n", "\r\n"]) {
    const source = (array: string) => `// cues${nl}export const EFFECTS = (${array} as const);${nl}export const OTHER = 1;${nl}`;
    const before = blankMorphLabValues(source(`[${morph}]`));
    assert.equal(before, source('[{ kind: "morph", at: 2, dur: 3, radius: 0 }]'));
    assert.equal(blankMorphLabValues(source(`[${morph},${nl}  ${night},${nl}]`)), before);
    assert.equal(blankMorphLabValues(source(`[${nl}  ${night},${nl}  ${morph}${nl}]`)), before);
    const formatted = morph.replace('at: 2, ', `at: 2, // seconds${nl}    `);
    assert.equal(blankMorphLabValues(source(`[${formatted},${nl}  ${night},${nl}]`)), before);
    assert.equal(blankMorphLabValues(source(`[${nl}  ${night},${nl}]`)), source("[]"));
  }
});

test("adding a morph cue changes the bundle hash", { timeout: 30_000 }, () => {
  const cue = '{ kind: "morph", at: 2, dur: 3 }';
  const source = (items: string) => `export const EFFECTS = [${items}];`;
  assert.notEqual(blankMorphLabValues(source(cue)), blankMorphLabValues(source("")));
  const second = '{ "kind": "morph", at: 8, dur: 1 }';
  assert.equal(blankMorphLabValues(source(`${cue}, { kind: "night" }, ${second}`)), source(`${cue}, ${second}`));
});

test("an EFFECTS element that is not a literal keeps the array as it is", { timeout: 30_000 }, () => {
  for (const element of ["...more", "cue", "makeCue()", "{ kind }", "{ kind: pick() }", "{ at: 2 }",
    '{ kind: "night", ...overrides }', '{ kind: "night", [key]: value }']) {
    const source = `export const EFFECTS = [{ kind: "morph", radius: 9 }, { kind: "night" }, ${element}];`;
    assert.equal(blankMorphLabValues(source), source, element);
  }
});

test("blankMorphLabValues keeps only morph cues, blanks their live values and preserves other exports", { timeout: 30_000 }, () => {
  const source = `export const EFFECTS: FxCue[] = [
  { kind: "dissolve", at: 1, speed: 4 },
  { kind: "pattern", mode: "twist", ramp: 2, settings: { radiusMeters: 3 } },
  { kind: "morph", mask: "radial", dur: 2, radius: 5, softness: 0.5, style: "fire" },
];
export const OTHER = [{ kind: "pattern", settings: { a: 1 } }];
`;
  const out = blankMorphLabValues(source);
  assert.equal(out, `export const EFFECTS: FxCue[] = [{ kind: "morph", mask: "radial", dur: 2, radius: 0, softness: 0, style: 0 }];
export const OTHER = [{ kind: "pattern", settings: { a: 1 } }];
`);
  const odd = `export const EFFECTS = makeEffects();`;
  assert.equal(blankMorphLabValues(odd), odd);
});

test("compare uses the project's engine and stays out of the window bundle", SLOW, async t => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  copyCoreSrc(CORE_SRC, join(dir, "src"));
  for (const entry of ["main", "compare"] as const) {
    const build = await createPageBuild(dir, entry);
    try {
      const source = Buffer.from((await build.rebuild()).js).toString();
      if (entry === "main") assert.doesNotMatch(source, /createComparison|compareDraw\.ts|Choose two different versions/);
      else {
        assert.ok(source.includes("createComparison"));
        assert.match(source, /__compare/);
        assert.equal(build.changed?.(), false);
        const file = join(dir, "src/compare.ts");
        writeFileSync(file, readFileSync(file, "utf8") + "\n// updated\n");
        assert.equal(build.changed?.(), true);
      }
    } finally { await build.dispose(); }
  }
});
