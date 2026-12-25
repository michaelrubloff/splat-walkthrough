import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { formatExchange, importExchange, planImport, toExchange } from "../src/exchange.mts";
import type { Exchange, ExchangeField } from "../src/exchange-types.ts";
import { runExportChild } from "../src/watch.mts";
import { directorFixture, RADIX_FIXTURE, removeTempProject, stripBackgroundExport, tempProject } from "./helpers.mts";

const T = { timeout: 120_000 };
const sample = JSON.parse(readFileSync(join(import.meta.dirname, "contract", "exchange.json"), "utf8")) as Exchange;
const copyOf = (doc: Exchange): Exchange => structuredClone(doc);
const blocking = (dir: string) => join(dir, "src", "blocking.ts");
const gfxItems = (dir: string) => join(dir, "src", "gfxItems.ts");

/** The project's exchange as it is now, built in a child so it can be asked for again after a change. */
const exchangeOf = async (dir: string): Promise<Exchange> => {
  const { film } = await runExportChild(dir);
  return toExchange(film, {
    "src/blocking.ts": readFileSync(blocking(dir), "utf8"),
    ...(existsSync(gfxItems(dir)) ? { "src/gfxItems.ts": readFileSync(gfxItems(dir), "utf8") } : {}),
  });
};
const director = async (t: TestContext): Promise<string> => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  return dir;
};
const radix = (t: TestContext, edit: (s: string) => string): string => {
  const dir = tempProject(RADIX_FIXTURE, { name: "film" });
  t.after(() => removeTempProject(dir));
  writeFileSync(blocking(dir), edit(readFileSync(blocking(dir), "utf8")));
  return dir;
};
const save = (dir: string, doc: unknown): string => {
  const file = join(dir, "returned.json");
  writeFileSync(file, typeof doc === "string" ? doc : formatExchange(doc as Exchange));
  return file;
};
const find = (doc: Exchange, list: string, id: number | string, path: string): ExchangeField => {
  const f = doc.fields.find((x) => x.ref.list === list && (("index" in x.ref && x.ref.index === id) || ("name" in x.ref && x.ref.name === id)) && x.path.join(".") === path);
  assert.ok(f, `${list} ${id} ${path}`);
  return f;
};
const change = (f: ExchangeField, value: number): void => {
  f.base = f.value;
  f.value = value;
};
const stamp = (dir: string) => [blocking(dir), gfxItems(dir)].filter(existsSync).map((f) => [readFileSync(f, "utf8"), statSync(f).mtimeMs]);
const leftovers = () => readdirSync(tmpdir()).filter((n) => n.startsWith("exchange-") && existsSync(join(tmpdir(), n, "src", "import-test-mark.ts")));

/** Every position through the world and 32-bit floats, as a program that keeps single precision returns it. */
const through32 = (doc: Exchange): Exchange => {
  const out = copyOf(doc);
  const { C, A, N } = doc.room;
  const det = A[0] * N[1] - A[1] * N[0];
  const world = (u: number, v: number) => [C[0] + u * A[0] + v * N[0], C[1] + u * A[1] + v * N[1]].map(Math.fround);
  for (const list of ["PATH", "SUBJ"] as const) {
    for (const f of out.fields.filter((x) => x.ref.list === list && x.path[0] === "u")) {
      const id = f.ref.list === "PATH" ? f.ref.index : (f.ref as { name: string }).name;
      const v = find(out, list, id, "v");
      const [x, z] = world(f.value as number, v.value as number);
      change(f, ((x - C[0]) * N[1] - (z - C[1]) * N[0]) / det);
      change(v, ((z - C[1]) * A[0] - (x - C[0]) * A[1]) / det);
      if (list === "SUBJ") {
        const y = find(out, list, id, "y");
        change(y, Math.fround(y.value as number));
      }
    }
  }
  return out;
};

test("a round trip with nothing moved writes nothing: a walk with everything, a glide and an old film", T, async (t) => {
  const dirs = [
    await director(t),
    radix(t, (s) => s.replace('MOVE: Move = "walk"', 'MOVE: Move = "glide"').replace("u: 1.5, v: 0.2", "u: 1.4837, v: 0.2119")),
    radix(t, (s) => stripBackgroundExport(s).replace(/^export const (SHAPE|LENS_MODE|MOVE|GLIDE)\b.*\r?\n/gm, "")),
  ];
  for (const dir of dirs) {
    const before = stamp(dir);
    const doc = await exchangeOf(dir);
    for (const back of [doc, through32(doc)]) {
      const result = await importExchange(dir, save(dir, back), { apply: true });
      assert.deepEqual([result.status, result.changes, result.conflicts, result.refusals, result.ignored], ["unchanged", [], [], [], []]);
      assert.deepEqual(stamp(dir), before);
    }
    assert.ok(!existsSync(join(dir, "review", "out", "exchange-before")));
  }
});

const EVERY_KIND: [string, number | string, string, number][] = [
  ["PATH", 1, "u", 1.7], ["PATH", 1, "v", -0.1], ["PATH", 1, "dwell", 1], ["PATH", 2, "speed", 0.6],
  ["SUBJ", "ahead", "u", 4.25], ["SUBJ", "frame", "v", -1.9], ["SUBJ", "frame", "y", 1.5],
  ["LOOKS", 1, "o", 0.5], ["LOOKS", 1, "dur", 1.4],
  ["LEANS", 0, "o", 0.2], ["LEANS", 0, "fwd", 0.15], ["LEANS", 0, "down", 0.1], ["LEANS", 0, "inDur", 0.6], ["LEANS", 0, "hold", 0.8], ["LEANS", 0, "outDur", 0.7],
  ["EFFECTS", 0, "at", 1.5], ["EFFECTS", 0, "back", 7.5], ["EFFECTS", 1, "at.o", 0.9],
  ["PORTAL_KEYS", 0, "ignite.o", 1.2], ["PORTAL_KEYS", 0, "openS", 1.3], ["PORTAL_KEYS", 0, "close.o", 4.1], ["PORTAL_KEYS", 0, "closeS", 1.1],
  ["GFX", 0, "t0", 2.5], ["GFX", 1, "t0", 1.25], ["GFX", 1, "until", 6.5],
];

test("one number of every kind: a dry run writes nothing, --apply writes exactly those, and the opposite import restores them", T, async (t) => {
  const dir = await director(t);
  const doc = await exchangeOf(dir);
  const original = stamp(dir).map(([text]) => text as string);
  const back = copyOf(doc);
  for (const [list, id, path, to] of EVERY_KIND) change(find(back, list, id, path), to);
  const file = save(dir, back);

  const before = stamp(dir);
  const dry = await importExchange(dir, file);
  assert.equal(dry.status, "planned", JSON.stringify(dry.refusals));
  assert.equal(dry.changes.length, EVERY_KIND.length);
  assert.ok(dry.changes.some((c) => c.line === "PATH[1] u 1.5 -> 1.7"));
  assert.deepEqual(stamp(dir), before);
  assert.ok(!existsSync(join(dir, "review", "out", "exchange-before")));

  const done = await importExchange(dir, file, { apply: true });
  assert.equal(done.status, "applied");
  const now = await exchangeOf(dir);
  const wanted = copyOf(doc).fields;
  for (const [list, id, path, to] of EVERY_KIND) find({ ...doc, fields: wanted }, list, id, path).value = to;
  assert.deepEqual(now.fields, wanted);
  assert.equal(done.film?.durationS, now.film.durationS);
  assert.deepEqual(done.film?.stops, now.stops);
  // the source differs only in those numbers
  const bare = (s: string) => s.replace(/-?\d+(\.\d+)?/g, "#");
  stamp(dir).forEach(([text], i) => {
    assert.notEqual(text, original[i]);
    assert.equal(bare(text as string), bare(original[i]));
  });
  assert.ok(done.saved);
  assert.equal(readFileSync(join(done.saved, "blocking.ts.before"), "utf8"), original[0]);
  assert.equal(readFileSync(join(done.saved, "gfxItems.ts.before"), "utf8"), original[1]);

  const opposite = copyOf(now);
  for (const [list, id, path] of EVERY_KIND) change(find(opposite, list, id, path), find(doc, list, id, path).value as number);
  assert.equal((await importExchange(dir, save(dir, opposite), { apply: true })).status, "applied");
  assert.deepEqual((await exchangeOf(dir)).fields, doc.fields);
  // numbers in their shortest form come back byte for byte; this fixture writes a few as 0.0 or -8.0, none of them changed here but u and v
  const shortest = (s: string) => s.replace(/\d+\.\d+/g, (n) => String(Number(n)));
  stamp(dir).forEach(([text], i) => assert.equal(shortest(text as string), shortest(original[i])));
});

test("a speed that is not written can be added", T, async (t) => {
  const dir = radix(t, (s) => s.replace("dwell: 0.8, speed: 0.65", "dwell: 0.8"));
  const doc = await exchangeOf(dir);
  const speed = find(doc, "PATH", 1, "speed");
  assert.deepEqual([speed.value, speed.edit], [null, true]);
  change(speed, 0.7);
  const result = await importExchange(dir, save(dir, doc), { apply: true });
  assert.deepEqual([result.status, result.changes[0]?.line], ["applied", "PATH[1] speed unset -> 0.7"]);
  assert.match(readFileSync(blocking(dir), "utf8"), /dwell: 0\.8, speed: 0\.7 \}/);
});

test("planImport: noise is dropped, a step is rounded, a stale value without a base is only reported", T, () => {
  const back = copyOf(sample);
  change(find(back, "PATH", 1, "u"), 1.5004);
  change(find(back, "PATH", 1, "v"), 0.21249);
  find(back, "LOOKS", 1, "o").value = 0.9;
  const plan = planImport(sample, back);
  assert.deepEqual(plan.changes.map((c) => c.line), ["PATH[1] v 0.2 -> 0.212"]);
  assert.equal(plan.ignored.length, 1);
  assert.match(plan.ignored[0], /^LOOKS\[1\] o /);
});

test("planImport refuses what an import does not do, and takes nothing from such a file", T, () => {
  const raw = (edit: (doc: Exchange, field: ExchangeField) => void): unknown => {
    const doc = copyOf(sample);
    change(find(doc, "LOOKS", 1, "o"), 0.5); // a good change beside the bad one
    edit(doc, find(doc, "PATH", 1, "u"));
    return doc;
  };
  const own = (o: object, key: string, value: unknown) => Object.defineProperty(o, key, { value, enumerable: true, configurable: true, writable: true });
  const cases: [string, unknown, RegExp][] = [
    ["no object", [], /not an exchange file/],
    ["wrong version", raw((d) => own(d, "version", 2)), /version 2/],
    ["unknown top key", raw((d) => own(d, "run", 1)), /unknown key "run"/],
    ["__proto__ at the top", raw((d) => own(d, "__proto__", {})), /unknown key "__proto__"/],
    ["__proto__ in a field", raw((_, f) => own(f, "__proto__", {})), /unknown key "__proto__"/],
    ["__proto__ in a ref", raw((_, f) => own(f.ref, "__proto__", {})), /other keys/],
    ["unknown list", raw((_, f) => own(f.ref, "list", "BACKGROUND")), /unknown list/],
    ["a list name every object has", raw((_, f) => own(f.ref, "list", "constructor")), /unknown list/],
    ["unknown number", raw((_, f) => own(f, "path", ["a"])), /unknown number/],
    ["number as text", raw((_, f) => own(f, "value", "NaN")), /value that is not a number/],
    ["no value", raw((_, f) => { f.base = f.value; f.value = null; }), /cannot remove/],
    ["repeated", raw((d, f) => d.fields.push(f)), /twice/],
    ["read-only made open in the file", raw((d) => { const f = find(d, "GFX", 2, "t0"); f.edit = true; delete f.why; change(f, 5); }), /cannot be changed here/],
    ["negative length", raw((d) => change(find(d, "PATH", 1, "dwell"), -1)), /0 or more/],
    ["a lean with no way in", raw((d) => change(find(d, "LEANS", 0, "inDur"), 0)), /LEANS\[0\] inDur must be above 0/],
    ["a ring that opens in no time", raw((d) => change(find(d, "PORTAL_KEYS", 0, "openS"), 0)), /PORTAL_KEYS\[0\] openS must be above 0/],
    ["a ring that shuts in no time", raw((d) => change(find(d, "PORTAL_KEYS", 0, "closeS"), 0)), /PORTAL_KEYS\[0\] closeS must be above 0/],
    ["speed 0", raw((d) => change(find(d, "PATH", 1, "speed"), 0)), /above 0/],
    ["far away", raw((_, f) => change(f, 20_000)), /within 10000 m/],
    ["until before t0", raw((d) => change(find(d, "GFX", 1, "t0"), 6)), /until must be after t0/],
  ];
  for (const [name, doc, why] of cases) {
    const plan = planImport(sample, doc);
    assert.match(plan.refusals.join("\n"), why, name);
    assert.deepEqual(plan.changes, [], name);
  }
});

test("planImport names a conflict: a number that moved on, and another list of fields", T, () => {
  const back = copyOf(sample);
  change(find(back, "PATH", 1, "u"), 2);
  const moved = copyOf(sample);
  find(moved, "PATH", 1, "u").value = 1.8;
  assert.match(planImport(moved, back).conflicts.join(), /PATH\[1\] u was 1\.5 .* is 1\.8 now/);
  const shorter = { ...copyOf(sample), fields: sample.fields.slice(1) };
  assert.match(planImport(shorter, back).conflicts.join(), /PATH\[0\] u is not in the film any more/);
  assert.match(planImport(sample, { ...back, fields: back.fields.slice(1) }).conflicts.join(), /PATH\[0\] u is in the film and not in the file/);
  assert.deepEqual(planImport(moved, back).changes, []);
});

test("a file that is not JSON or is over the limit is refused before the project is read", T, async (t) => {
  const dir = await director(t);
  const file = save(dir, "{");
  assert.match((await importExchange(dir, file)).refusals[0], /not valid JSON/);
  truncateSync(file, 33 * 1024 * 1024);
  assert.match((await importExchange(dir, file)).refusals[0], /larger than 32 MB/);
});

test("a change that breaks the film, hangs it, or reaches a second number is refused, and the temporary folder is gone", T, async (t) => {
  const dir = radix(t, (s) => s
    .replace("ahead: at(4.0, 0.0, 1.4)", "ahead: at(4.0, 0.0, 1.4), twin: at(1, 1, 1)")
    .concat('\nif (PATH[1].u > 100) throw new Error("the walk leaves the room");\nwhile (PATH[1].u < -100) {}\nif (PATH[1].u === 2) SUBJ.twin.u = 9;\n'));
  writeFileSync(join(dir, "src", "import-test-mark.ts"), "export {};\n");
  const before = stamp(dir);
  const doc = await exchangeOf(dir);
  const run = (u: number, timeoutMs?: number) => {
    const back = copyOf(doc);
    change(find(back, "PATH", 1, "u"), u);
    return importExchange(dir, save(dir, back), { apply: true, timeoutMs });
  };
  const broken = await run(200);
  assert.equal(broken.status, "refused");
  assert.match(broken.refusals[0], /^The film does not build with these changes: .*the walk leaves the room/);
  assert.ok(!broken.refusals[0].includes("\n"));
  const hung = await run(-200, 15_000);
  assert.match(hung.refusals[0], /timed out/);
  const twice = await run(2);
  assert.match(twice.refusals.join(), /SUBJ twin u would become 9, not 1/);
  assert.deepEqual(stamp(dir), before);
  assert.deepEqual(leftovers(), []);
});

test("a film that changes between the plan and the write keeps its own bytes", T, async (t) => {
  // The changed copy, while it is built, adds a line to the real file: the moment another program saves it.
  const dir = radix(t, (s) => s);
  const real = JSON.stringify(blocking(dir));
  const text = `import { appendFileSync } from "node:fs";\n${readFileSync(blocking(dir), "utf8")}\nif (PATH[1].u === 2) appendFileSync(${real}, "// saved by another program\\n");\n`;
  writeFileSync(blocking(dir), text);
  const doc = await exchangeOf(dir);
  change(find(doc, "PATH", 1, "u"), 2);
  const result = await importExchange(dir, save(dir, doc), { apply: true });
  assert.equal(result.status, "conflict");
  assert.match(result.conflicts[0], /changed during the import/);
  assert.equal(readFileSync(blocking(dir), "utf8"), text + "// saved by another program\n");
});

test("a dry run never writes through a link in the project: a linked film file and a linked folder", T, async (t) => {
  const dir = await director(t);
  const src = join(dir, "src");
  const day = join(src, "blocking.day.ts");
  const items = join(src, "gfxItems.day.ts");
  renameSync(blocking(dir), day);
  renameSync(gfxItems(dir), items);
  try {
    symlinkSync("blocking.day.ts", blocking(dir), "file");
    symlinkSync(items, gfxItems(dir), "file");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
    t.skip("this account may not make file links");
    return;
  }
  symlinkSync(src, join(src, "loop"), "junction"); // a folder that holds itself: copied once, not without end
  const targets = [day, items];
  const read = () => targets.map((f) => [readFileSync(f, "utf8"), statSync(f).mtimeMs]);
  const before = read();
  const doc = await exchangeOf(dir);
  change(find(doc, "PATH", 1, "u"), 1.7);
  change(find(doc, "GFX", 0, "t0"), 2.5);
  const file = save(dir, doc);
  const dry = await importExchange(dir, file);
  assert.deepEqual([dry.status, dry.changes.length], ["planned", 2], JSON.stringify(dry.refusals));
  assert.deepEqual(read(), before);
  assert.ok(lstatSync(blocking(dir)).isSymbolicLink() && lstatSync(gfxItems(dir)).isSymbolicLink());

  const done = await importExchange(dir, file, { apply: true });
  assert.equal(done.status, "applied");
  assert.equal(readFileSync(join(done.saved!, "blocking.ts.before"), "utf8"), before[0][0]);
  assert.equal(find(await exchangeOf(dir), "PATH", 1, "u").value, 1.7);
});

test("portal and effect times out of order are refused by name; one that was so before does not block another change", T, async (t) => {
  const dir = await director(t);
  const before = stamp(dir);
  const doc = await exchangeOf(dir);
  const run = (from: Exchange, list: string, index: number, path: string, to: number) => {
    const back = copyOf(from);
    change(find(back, list, index, path), to);
    return importExchange(dir, save(dir, back));
  };
  for (const [list, path, to, why] of [
    ["PORTAL_KEYS", "close.o", -57, /^PORTAL_KEYS\[0\] would start to shut at -\d+\.\d\d s, before its ring is open at \d+\.\d\d s\.$/],
    ["EFFECTS", "back", 0.5, /^EFFECTS\[0\] would end at 0\.50 s, not after its start at 1\.00 s\.$/],
    ["EFFECTS", "at", 7, /^EFFECTS\[0\] would end at 7\.00 s, not after its start at 7\.00 s\.$/],
  ] as [string, string, number, RegExp][]) {
    const result = await run(doc, list, 0, path, to);
    assert.equal(result.status, "refused", `${list} ${path}`);
    assert.deepEqual(result.changes, []);
    assert.equal(result.refusals.length, 1);
    assert.match(result.refusals[0], why);
  }
  assert.deepEqual(stamp(dir), before);

  writeFileSync(blocking(dir), readFileSync(blocking(dir), "utf8").replace("reach: 4, back: 7", "reach: 4, back: 0.5"));
  const odd = await exchangeOf(dir);
  assert.equal(find(odd, "EFFECTS", 0, "back").value, 0.5);
  assert.equal((await run(odd, "LOOKS", 1, "o", 0.5)).status, "planned");
});

test("a portal whose stop the changed walk no longer reaches is refused in one line", T, async (t) => {
  const dir = await director(t);
  // stands in for a walk cut short at its longest length: a time tied to a stop it does not reach is not a number
  writeFileSync(blocking(dir), readFileSync(blocking(dir), "utf8") + '\nif (PATH[1].dwell === 100) (PORTAL_KEYS[0].close as { a: unknown }).a = ["dep", 9];\n');
  const doc = await exchangeOf(dir);
  change(find(doc, "PATH", 1, "dwell"), 100);
  const result = await importExchange(dir, save(dir, doc));
  assert.deepEqual([result.status, result.refusals], ["refused", ["PORTAL_KEYS[0] would have no time: the walk does not reach the stop it is tied to."]]);
});

test("a build that fails names the numbers that were tried", T, async (t) => {
  const dir = radix(t, (s) => s + '\nif (PATH[1].u > 100) throw new Error("the walk leaves the room");\n');
  const doc = await exchangeOf(dir);
  change(find(doc, "PATH", 1, "u"), 200);
  change(find(doc, "PATH", 1, "v"), 0.4);
  const result = await importExchange(dir, save(dir, doc));
  assert.match(result.refusals[0], /the walk leaves the room.* Tried: PATH\[1\] u 1\.5 -> 200, PATH\[1\] v 0\.2 -> 0\.4\.$/);
});
