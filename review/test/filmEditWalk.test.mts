import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { applyEdit, applyToSources, EditRefusedError, fileVersion, readLiteral } from "../src/filmEdit.mts";
import type { WalkOp } from "../src/filmEdit-types.ts";
import { startServer } from "../src/server.mts";
import { directorFixture, removeTempProject } from "./helpers.mts";

const T = { timeout: 30_000 };
const blocking = "src/blocking.ts";
const text = [
  'import { at, atPlace, wpPlace, type WP } from "./room.ts";',
  "export const SUBJ = {",
  "  gate: at(7.8, 5.6, 1.25), floor: at(7.3, -5.6, 0.0), // the dark",
  "  other: atPlace(1, 2, 3, 4), sum: at(2 * 3, 1, 1),",
  "};",
  "export const PATH: WP[] = [",
  "  { u: 4.0, v: -6.10, dwell: 0.35 }, // 0: start",
  "  // the run",
  "  { u: 4.3, /* across */ v: 2 * 3, speed: 0.62 },",
  "  wpPlace(1, 2, 3),",
  "];",
  "",
].join("\r\n");
const sources = Object.freeze({ [blocking]: text });
const path = (index: number, key: "u" | "v" | "dwell" | "speed", value: number): WalkOp => ({ op: "set", ref: { list: "PATH", index }, path: [key], value });
const subj = (name: string, key: "u" | "v" | "y", value: number): WalkOp => ({ op: "set", ref: { list: "SUBJ", name }, path: [key], value });
const edited = (op: WalkOp) => applyToSources(sources, op);
const refusal = (op: WalkOp, src = text) => assert.throws(() => applyToSources({ [blocking]: src }, op), EditRefusedError);

test("one walk number changes and every other byte stays", T, () => {
  const cases: [WalkOp, string, string, string][] = [
    [path(0, "u", 4.512), "u: 4.0", "u: 4.512", "PATH[0] u 4 \u2192 4.512"],
    [path(0, "v", 6.1), "v: -6.10", "v: 6.1", "PATH[0] v -6.1 \u2192 6.1"],
    [path(0, "dwell", 1), "dwell: 0.35", "dwell: 1", "PATH[0] dwell 0.35 \u2192 1"],
    [path(1, "u", -1), "u: 4.3", "u: -1", "PATH[1] u 4.3 \u2192 -1"], // its v is computed: only that number is closed
    [subj("floor", "v", -5), "at(7.3, -5.6, 0.0)", "at(7.3, -5, 0.0)", "floor v -5.6 \u2192 -5"],
    [subj("gate", "y", 2), "at(7.8, 5.6, 1.25)", "at(7.8, 5.6, 2)", "gate y 1.25 \u2192 2"],
  ];
  for (const [op, from, to, label] of cases) {
    const result = edited(op);
    assert.equal(result.sources[blocking], text.replace(from, to));
    assert.equal(result.label, label);
  }
});

test("a missing speed is added; a missing dwell is not, because it would renumber the stops", T, () => {
  assert.equal(edited(path(0, "speed", 1.2)).sources[blocking], text.replace("dwell: 0.35 }", "dwell: 0.35, speed: 1.2 }"));
  assert.throws(() => edited(path(1, "dwell", 1)), /new stop/);
});

test("a number that is not written out, a wrong name and a wrong value are refused", T, () => {
  refusal(path(1, "v", 1));
  refusal(path(2, "u", 1));
  refusal(path(9, "u", 1));
  refusal(subj("other", "u", 1));
  refusal(subj("sum", "u", 1));
  refusal(subj("nobody", "u", 1));
  refusal(subj("toString", "u", 1));
  refusal(path(0, "u", NaN));
  refusal({ ...path(0, "u", 1), value: "1" } as unknown as WalkOp);
  refusal({ ...path(0, "u", 1), path: ["a", 0] } as unknown as WalkOp);
  refusal({ op: "delete", ref: { list: "PATH", index: 0 } } as unknown as WalkOp);
  refusal(path(0, "u", 1), "export const PATH = VAR.path ?? PATH_A;");
  refusal(path(1, "u", 1), "export const PATH = [...START, { u: 1, v: 2 }];");
  refusal(path(0, "u", 1), "export const PATH = [{ ...START, u: 1, v: 2 }];");
  refusal(path(0, "u", 1), "const PATH = [{ u: 1, v: 2 }];");
  refusal(subj("a", "u", 1), "export const PATH = [];");
  // an `at` of the film's own may mean something else
  refusal(subj("a", "u", 1), "const at = (u, v, y) => ({ u: v, v: u, y });\nexport const SUBJ = { a: at(1, 2, 3) };");
  refusal(subj("a", "u", 1), 'import { atPlace as at } from "./room.ts";\nexport const SUBJ = { a: at(1, 2, 3) };');
});

test("readLiteral gives the number, null for a speed that can be added, or the reason", T, () => {
  assert.deepEqual(readLiteral(sources, { list: "PATH", index: 0 }, ["u"]), { value: 4 });
  assert.deepEqual(readLiteral(sources, { list: "PATH", index: 0 }, ["speed"]), { value: null });
  assert.deepEqual(readLiteral(sources, { list: "SUBJ", name: "floor" }, ["v"]), { value: -5.6 });
  const computed = readLiteral(sources, { list: "PATH", index: 1 }, ["v"]);
  assert.ok("why" in computed && !computed.why.includes("\n"));
  const list = { [blocking]: 'export const LOOKS = [{ a: ["arr", 0], o: -0.7 }, { a: ["arr", K], o: 1 }];\nexport const EFFECTS = [{ at: { a: ["dep", 0], o: 0.5 } }];' };
  assert.deepEqual(readLiteral(list, { list: "LOOKS", index: 0 }, ["o"]), { value: -0.7 });
  assert.deepEqual(readLiteral(list, { list: "EFFECTS", index: 0 }, ["at", "o"]), { value: 0.5 });
  assert.deepEqual(readLiteral(list, { list: "EFFECTS", index: 0 }, ["back"]), { value: null });
  assert.ok("why" in readLiteral(list, { list: "LOOKS", index: 1 }, ["o"])); // the edit refuses such an entry too
});

test("applyEdit writes walk and timeline numbers together", T, (t: TestContext) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "review-walk-edit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(join(dir, "src"));
  const src = text + 'export const LOOKS = [{ a: ["arr", 0], o: 0 }];\r\n';
  fs.writeFileSync(join(dir, blocking), src);
  const done = applyEdit(dir, [path(0, "u", 5), { op: "set", ref: { list: "LOOKS", index: 0 }, path: ["o"], value: 0.4 }], { [blocking]: fileVersion(dir, blocking) });
  assert.deepEqual(done.files, [blocking]);
  assert.equal(fs.readFileSync(join(dir, blocking), "utf8"), src.replace("u: 4.0", "u: 5").replace("o: 0 }", "o: 0.4 }"));
});

test("the window's edit route still refuses the walk", { timeout: 90_000 }, async (t) => {
  const dir = await directorFixture();
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    await server?.close();
    removeTempProject(dir);
  });
  server = await startServer({ projectDir: dir, res: "preview", open: false });
  for (const op of [path(0, "u", 5), subj("ahead", "u", 5)]) {
    const res: Response = await fetch(server.url + "/api/v1/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op, base: { [blocking]: fileVersion(dir, blocking) } }),
      signal: AbortSignal.timeout(20_000),
    });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: string }).error, /op\.ref\.list must be one of/);
  }
});
