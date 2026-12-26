import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { Exchange, ImportResult } from "../src/exchange-types.ts";
import { RADIX_FIXTURE, removeTempProject, REVIEW_DIR, tempProject } from "./helpers.mts";

const CLI = resolve(REVIEW_DIR, "review.mts");
const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, "exchange", ...args], { encoding: "utf8", timeout: 90_000 });
  assert.equal(r.error, undefined);
  return r;
};

test("exchange export and import from the command line, in a folder with a space, with a project that prints", { timeout: 180_000 }, (t) => {
  const dir = tempProject(RADIX_FIXTURE, { name: "my film" });
  t.after(() => removeTempProject(dir));
  const blocking = join(dir, "src", "blocking.ts");
  const text = readFileSync(blocking, "utf8") + '\nconsole.log("loading the walk {");\n';
  writeFileSync(blocking, text);

  const file = join(dir, "review", "out", "exchange.json");
  const made = run("export", dir);
  assert.equal(made.status, 0, made.stderr);
  assert.ok(made.stdout.includes(file));
  assert.equal(run("export", dir, "--out", join(dir, "other file.json")).status, 0);
  assert.equal(readFileSync(join(dir, "other file.json"), "utf8"), readFileSync(file, "utf8"));

  const same = run("import", dir, "--file", file, "--apply");
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /Nothing to change/);

  const doc = JSON.parse(readFileSync(file, "utf8")) as Exchange;
  const u = doc.fields.find((f) => f.ref.list === "PATH" && f.ref.index === 1 && f.path[0] === "u")!;
  Object.assign(u, { base: u.value, value: 1.7 });
  const returned = join(dir, "returned.json");
  writeFileSync(returned, JSON.stringify(doc));

  const dry = run("import", dir, "--file", returned);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /PATH\[1\] u 1\.5 -> 1\.7/);
  assert.match(dry.stdout, /--apply/);
  assert.equal(readFileSync(blocking, "utf8"), text);

  const applied = run("import", dir, "--file", returned, "--apply", "--json");
  assert.equal(applied.status, 0, applied.stderr);
  const result = JSON.parse(applied.stdout) as ImportResult;
  assert.deepEqual([result.status, result.changes.map((c) => c.to)], ["applied", [1.7]]);
  assert.equal(readFileSync(blocking, "utf8"), text.replace("u: 1.5", "u: 1.7"));

  const again = run("import", dir, "--file", returned, "--apply"); // made from the film as it was
  assert.equal(again.status, 2);
  assert.match(again.stdout, /was 1\.5 when the file was made and is 1\.7 now/);
  assert.match(again.stdout, /another name \(--out\)/);
  writeFileSync(returned, "{}");
  const refused = run("import", dir, "--file", returned, "--json");
  assert.equal(refused.status, 1);
  assert.equal((JSON.parse(refused.stdout) as ImportResult).status, "refused");
});

test("exchange answers a mistake in one line and exit code 1", { timeout: 120_000 }, (t) => {
  const dir = tempProject(RADIX_FIXTURE, { name: "film" });
  t.after(() => removeTempProject(dir));
  const missing = join(dir, "none.json");
  for (const [args, why] of [
    [[], /exchange export/],
    [["send", dir], /exchange export/],
    [["export", dir, "--file", missing], /unknown option --file/],
    [["import", dir], /--file/],
    [["import", dir, "--file", missing], /none\.json/],
    [["export", join(dir, "public")], /not a film project/],
  ] as [string[], RegExp][]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, why);
  }
  appendFileSync(join(dir, "src", "blocking.ts"), 'throw new Error("the walk is not ready");\n');
  const broken = run("export", dir);
  assert.equal(broken.status, 1);
  assert.equal(broken.stderr.trim(), "exchange: the walk is not ready");
  assert.ok(!existsSync(join(dir, "review", "out", "exchange.json")));
});

test("changes made in the exported file itself survive a second export, and can be replaced once imported", { timeout: 180_000 }, (t) => {
  const dir = tempProject(RADIX_FIXTURE, { name: "film" });
  t.after(() => removeTempProject(dir));
  const file = join(dir, "review", "out", "exchange.json");
  assert.equal(run("export", dir).status, 0);
  const doc = JSON.parse(readFileSync(file, "utf8")) as Exchange;
  const u = doc.fields.find((f) => f.ref.list === "PATH" && f.ref.index === 1 && f.path[0] === "u")!;
  Object.assign(u, { base: u.value, value: 1.70012 });
  const mine = JSON.stringify(doc);
  writeFileSync(file, mine);
  const second = run("export", dir);
  assert.equal(second.status, 1);
  assert.match(second.stderr, /^exchange: .*PATH\[1\] u.*\n$/);
  assert.equal(readFileSync(file, "utf8"), mine);
  const applied = run("import", dir, "--file", file, "--apply");
  assert.equal(applied.status, 0, applied.stdout);
  assert.match(applied.stdout, /scripts\/portalcheck\.mts.*scripts\/fxcheck\.mts/);
  assert.equal(run("export", dir).status, 0);
  const now = JSON.parse(readFileSync(file, "utf8")) as Exchange;
  assert.ok(now.fields.every((f) => !("base" in f)));
  assert.equal(now.fields.find((f) => f.ref.list === "PATH" && f.ref.index === 1 && f.path[0] === "u")!.value, 1.7);
});
