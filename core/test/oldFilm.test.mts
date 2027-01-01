/** A film written before an optional line of src/blocking.ts existed must build, export and take a look as it always has. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RADIX_FIXTURE, REVIEW_DIR, SLOW, WAIT_MS, directorFixture, removeTempProject } from "../../review/test/helpers.mts";

const require = createRequire(join(REVIEW_DIR, "package.json"));
const { build } = require("esbuild") as typeof import("esbuild");
const ts = require("typescript") as typeof import("typescript");
const root = join(import.meta.dirname, "../..");

// Every line of the starter's blocking.ts that a film may lack. The others have been needed by the engine for longer.
const OPTIONAL = ["BACKGROUND", "SHAPE", "LENS_MODE", "MOVE", "GLIDE", "RANDOM_DRAWS", "SOUNDS"];
const ADAPTERS = { remotion: "src/index.ts", hyperframes: "src/hf/app.ts", playcanvas: "src/pc/app.ts" };

function without(source: string, names: string[]) {
  const file = ts.createSourceFile("blocking.ts", source, ts.ScriptTarget.Latest);
  for (const s of [...file.statements].reverse()) {
    if (ts.isVariableStatement(s) && s.declarationList.declarations.some(d => names.includes(d.name.getText(file)))) {
      source = source.slice(0, s.getStart(file)) + source.slice(s.end);
    }
  }
  return source;
}

/** What a strict bundler stops at. esbuild only warns that a member read off `import * as` is missing; Remotion's fails. */
async function complaints(dir: string, entry: string) {
  try {
    const { warnings } = await build({ entryPoints: [join(dir, entry)], bundle: true, write: false, outdir: join(dir, "o"),
      format: "esm", jsx: "automatic", packages: "external", loader: { ".woff2": "dataurl" }, logLevel: "silent" });
    return warnings.map(w => w.text);
  } catch (error) {
    return (error as { errors: { text: string }[] }).errors.map(e => e.text);
  }
}

for (const [adapter, entry] of Object.entries(ADAPTERS)) {
  test(`${adapter} bundles a film without the optional lines of blocking.ts`, SLOW, async t => {
    const dir = mkdtempSync(join(tmpdir(), "old-film-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const part of ["core", "adapters/" + adapter]) for (const name of ["src", "scripts", "package.json"]) {
      const from = join(root, part, name);
      if (existsSync(from)) cpSync(from, join(dir, name), { recursive: true });
    }
    mkdirSync(join(dir, "src/generated"), { recursive: true });
    for (const name of ["scene.json", "generated"]) cpSync(join(RADIX_FIXTURE, "src", name), join(dir, "src", name), { recursive: true });
    const file = join(dir, "src/blocking.ts"), full = readFileSync(file, "utf8");
    assert.deepEqual(await complaints(dir, entry), []);
    for (const names of [...OPTIONAL.map(name => [name]), OPTIONAL]) {
      const old = without(full, names);
      assert.notEqual(old, full, names.join());
      writeFileSync(file, old);
      assert.deepEqual(await complaints(dir, entry), [], names.join());
    }
    // The check itself: a read straight off the namespace is what it has to catch.
    writeFileSync(file, without(full, ["BACKGROUND"]));
    writeFileSync(join(dir, "src/probe.ts"), 'import * as B from "./blocking.ts";\nconsole.log((B as { BACKGROUND?: unknown }).BACKGROUND);\n');
    assert.match((await complaints(dir, "src/probe.ts")).join(), /BACKGROUND/);
  });
}

test("a film without a BACKGROUND line exports what it did with null, and takes looks", SLOW, async t => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const file = join(dir, "src/blocking.ts"), full = readFileSync(file, "utf8");
  const run = (script: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [`scripts/${script}.mts`, ...args], { cwd: dir, encoding: "utf8", timeout: WAIT_MS });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return r.stdout;
  };
  const bytes = (name: string) => readFileSync(join(dir, name));
  assert.match(full, /export const BACKGROUND[^=]*= null/);
  writeFileSync(join(dir, "blue.json"), JSON.stringify({ format: "splat-walkthrough-look", version: 1, id: "blue", name: "Blue", view: 4,
    background: { color: [0, 0, 1] }, effects: [{ kind: "snow", grow: 2 }] }));
  writeFileSync(join(dir, "ref.json"), JSON.stringify({ format: "splat-walkthrough-look", version: 1, id: "ref", name: "Ref", view: 4,
    effects: [{ kind: "grade", saturation: 0.5 }] }));
  const said = run("fxcheck");
  run("export-track", "--out", "a.json");
  run("export-track", "--look", "blue.json", "--out", "a-look.json");
  run("export-track", "--look", "ref.json", "--out", "a-ref.json");
  writeFileSync(file, without(full, ["BACKGROUND"]));
  assert.equal(run("fxcheck"), said);
  run("export-track", "--out", "b.json");
  run("export-track", "--look", "blue.json", "--out", "b-look.json");
  run("export-track", "--look", "ref.json", "--out", "b-ref.json");
  run("export-track", "--look", "none", "--out", "none.json");
  assert.ok(bytes("a.json").equals(bytes("b.json")));
  assert.ok(bytes("a-look.json").equals(bytes("b-look.json")));
  assert.ok(bytes("a-ref.json").equals(bytes("b-ref.json")));
  writeFileSync(file, without(full, OPTIONAL));
  run("export-track", "--out", "c.json");
  run("export-look", "blue.json", "--out", "c-look.json");
});
