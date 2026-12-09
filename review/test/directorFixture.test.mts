import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { buildFilm } from "../src/film.mts";
import { DIRECTOR_ENGINE_KEY, directorFixture, removeTempProject } from "./helpers.mts";

const TEST_TIMEOUT = { timeout: 60_000 };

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
    const fx = spawnSync(process.execPath, [join(dir, "scripts", "fxcheck.mts")], { cwd: dir, encoding: "utf8", timeout: 50_000 });
    assert.equal(fx.status, 0, `fxcheck failed:\n${fx.stdout}\n${fx.stderr}`);
    // the command the fixture README gives, on the copy
    const pc = spawnSync("node scripts/export-timeline.mts && node scripts/portalcheck.mts", { cwd: dir, encoding: "utf8", timeout: 50_000, shell: true });
    assert.equal(pc.status, 0, `portal check failed:\n${pc.stdout}\n${pc.stderr}`);
    assert.match(pc.stdout, /PASS/, "portalcheck prints PASS");
  } finally {
    removeTempProject(dir);
  }
});
