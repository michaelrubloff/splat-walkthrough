import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFilm } from "../src/film.mts";
import { pathToFileURL } from "node:url";
import {
  DIRECTOR_ENGINE_KEY, DIRECTOR_FIXTURE, RADIX_FIXTURE, SLOW, SPARK_FIXTURE, WAIT_MS, directorFixture, removeTempProject,
  tempProject,
} from "./helpers.mts";

const TEST_TIMEOUT = SLOW;

test("the director fixture builds a film with every row the timeline work needs", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const row = (id: string) => film.timeline.rows.find((r) => r.id === id);
    const count = (id: string) => {
      const r = row(id);
      return r && r.kind === "segments" ? r.segments.length : 0;
    };
    assert.equal(count("effects"), 4, "3 EFFECTS + the sign's companion ripple");
    assert.equal(count("graphics"), 3);
    assert.equal(count("looks"), 2);
    assert.equal(count("leans"), 1);
    const portals = row("portals");
    assert.ok(portals && portals.kind === "segments", "a portals row");
    assert.deepEqual(
      portals.segments.map((s) => s.label),
      ["ring opens", "open", "shuts"],
      "one portal clock: ring opens, open, shuts",
    );
    assert.match(portals.segments[1].detail ?? "", /^crossed at /, "the walk goes through the open ring");
    assert.ok(film.track.fx !== undefined, "track.fx is defined");
    assert.equal(film.engineKey, DIRECTOR_ENGINE_KEY);
    const fx = spawnSync(process.execPath, [join(dir, "scripts", "fxcheck.mts")], { cwd: dir, encoding: "utf8", timeout: WAIT_MS });
    assert.equal(fx.status, 0, `fxcheck failed:\n${fx.stdout}\n${fx.stderr}`);
    // the command the fixture README gives, on the copy
    const pc = spawnSync(process.execPath, ["scripts/portalcheck.mts"], { cwd: dir, encoding: "utf8", timeout: WAIT_MS });
    assert.equal(pc.status, 0, `portal check failed:\n${pc.stdout}\n${pc.stderr}`);
    assert.match(pc.stdout, /PASS/, "portalcheck prints PASS");
  } finally {
    removeTempProject(dir);
  }
});

test("the director fixture's graphics pass the check the page's graphics build runs", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const mod = await import(pathToFileURL(join(dir, "src", "gfxItems.ts")).href);
    const items = mod.GFX.items as { kind: string; name: string; anchor?: unknown; post?: unknown }[];
    assert.equal(items.length, 3);
    for (const it of items) {
      // core/src/gfx.ts makeLabel refuses: `label "<name>" needs an anchor or a post` (the build itself needs a GPU)
      if (it.kind === "label") assert.ok(it.anchor || it.post, `label "${it.name}" needs an anchor or a post`);
    }
  } finally {
    removeTempProject(dir);
  }
});

test("a copy of a tracked fixture holds no link back into it", TEST_TIMEOUT, async (t) => {
  for (const fixture of [DIRECTOR_FIXTURE, RADIX_FIXTURE, SPARK_FIXTURE]) {
    const dir = tempProject(fixture);
    t.after(() => removeTempProject(dir));
    const walk = (folder: string): void => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const full = join(folder, entry.name);
        assert.equal(entry.isSymbolicLink(), false, full);
        assert.equal(lstatSync(full).nlink > 1 && entry.isFile(), false, `${full} is a hard link`);
        if (entry.isDirectory()) walk(full);
      }
    };
    walk(dir);
    assert.ok(readFileSync(join(dir, "public/scene.ply")).equals(readFileSync(join(fixture, "public/scene.ply"))));
  }
});

test("a test process that changes a tracked fixture file fails, whatever its tests say", TEST_TIMEOUT, (t) => {
  // A stand-in fixtures folder, so that this test never touches the real one.
  const root = mkdtempSync(join(tmpdir(), "fixture-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "room/public"), { recursive: true });
  mkdirSync(join(root, "room/out"));
  writeFileSync(join(root, "room/public/scene.ply"), "scan");
  writeFileSync(join(root, "room/out/log"), "scratch");
  const helpers = pathToFileURL(join(import.meta.dirname, "helpers.mts")).href;
  const run = (code: string) => spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { guardFixtures } from ${JSON.stringify(helpers)}; import fs from "node:fs"; process.chdir(${JSON.stringify(root)});
     guardFixtures(${JSON.stringify(root)}); ${code}`], { encoding: "utf8", timeout: WAIT_MS });
  assert.equal(run('fs.writeFileSync("room/out/log", "more"); fs.writeFileSync("room/public/scene.ply", "scan");').status, 0);
  const changed = run('fs.writeFileSync("room/public/scene.ply", "scan changed");');
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /tracked fixture.*scene\.ply/);
  assert.equal(run('fs.rmSync("room/public/scene.ply");').status, 1);
});
