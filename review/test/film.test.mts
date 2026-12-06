import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { FilmDoc } from "../src/film-types.ts";
import { TEST_GLIDE, TEST_PROJECT, removeTempProject, tempProject } from "./helpers.mts";

const REVIEW_CLI = resolve(import.meta.dirname, "..", "review.mts");
const skipMsg = TEST_PROJECT ? undefined : "set REVIEW_TEST_PROJECT to a project folder";
const glideSkipMsg = TEST_GLIDE ? undefined : "set REVIEW_TEST_GLIDE to a glide project folder";

const runExport = (projectDir: string, outFile?: string) => {
  const args = [REVIEW_CLI, "export", projectDir];
  if (outFile) args.push("--out", outFile);
  return spawnSync(process.execPath, args, { encoding: "utf8" });
};

const exportFilm = (projectDir: string, outFile?: string): FilmDoc => {
  const res = runExport(projectDir, outFile);
  assert.equal(res.status, 0, `review.mts export failed (status ${res.status}):\n${res.stderr}\n${res.stdout}`);
  const file = outFile ?? join(projectDir, "review", "out", "film.json");
  return JSON.parse(readFileSync(file, "utf8")) as FilmDoc;
};

const cleanupTempProject = (dir: string): void => {
  try {
    removeTempProject(dir);
  } catch (err) {
    console.warn(`warning: failed to remove temp project ${dir}: ${err instanceof Error ? err.message : String(err)}`);
  }
};

const cleanupDir = (dir: string): void => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    console.warn(`warning: failed to remove temp dir ${dir}: ${err instanceof Error ? err.message : String(err)}`);
  }
};

test("export writes a film whose track equals the project's own export-track output", { skip: skipMsg }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "review-film-track-"));
  try {
    const trackOut = join(tmp, "track.json");
    const filmOut = join(tmp, "film.json");
    const tr = spawnSync(process.execPath, ["scripts/export-track.mts", "--out", trackOut], {
      cwd: TEST_PROJECT!,
      encoding: "utf8",
    });
    assert.equal(tr.status, 0, `export-track.mts failed:\n${tr.stderr}\n${tr.stdout}`);

    const film = exportFilm(TEST_PROJECT!, filmOut);
    const track = JSON.parse(readFileSync(trackOut, "utf8"));

    assert.deepEqual(film.track, track);
    assert.equal(film.format, "splat-walkthrough-film");
    assert.equal(film.version, 1);
    assert.equal(film.timeline.frames, film.track.frameCount);
    assert.equal(film.perFrame.length, film.track.frameCount);
    assert.equal(film.move, "walk");
    assert.equal(film.background, null);
    assert.deepEqual(
      film.timeline.rows.map((r) => r.id).slice(0, 3),
      ["walk", "looks", "leans"],
    );
  } finally {
    cleanupDir(tmp);
  }
});

test("film from a path with a space", { skip: skipMsg }, () => {
  const p = tempProject(TEST_PROJECT!, { name: "has a space" });
  try {
    assert.equal(p.includes(" "), true);
    const film = exportFilm(p);
    assert.equal(film.timeline.frames > 0, true);
  } finally {
    cleanupTempProject(p);
  }
});

test("older project: no fxState.ts, gfxItems.ts, portalState.ts", { skip: skipMsg }, () => {
  const p = tempProject(TEST_PROJECT!, { drop: ["src/fxState.ts", "src/gfxItems.ts", "src/portalState.ts"] });
  try {
    const film = exportFilm(p);
    assert.equal(film.track.fx, undefined);
    assert.equal(film.supports.background, false);
    assert.equal(
      film.timeline.rows.some((r) => r.id === "effects" || r.id === "graphics" || r.id === "portals"),
      false,
    );
  } finally {
    cleanupTempProject(p);
  }
});

test("the engine key ignores the walk and follows the lens", { skip: skipMsg }, () => {
  const p = tempProject(TEST_PROJECT!);
  try {
    const film0 = exportFilm(p);
    const blockingPath = join(p, "src", "blocking.ts");
    const orig = readFileSync(blockingPath, "utf8");

    const withWalkEdit = orig.replace(/("a":\s*\["dep",\s*1\],\s*"o":\s*)0\b/, "$10.8");
    assert.notEqual(withWalkEdit, orig, 'expected to modify a LOOKS "o" value in blocking.ts');
    writeFileSync(blockingPath, withWalkEdit, "utf8");
    const film1 = exportFilm(p);
    assert.notEqual(film1.track.checksum, film0.track.checksum);
    assert.equal(film1.engineKey, film0.engineKey);

    const withLensEdit = withWalkEdit.replace(/export const LENS_HFOV\s*=\s*64\b/, "export const LENS_HFOV = 70");
    assert.notEqual(withLensEdit, withWalkEdit, "expected to modify LENS_HFOV from 64 to 70 in blocking.ts");
    writeFileSync(blockingPath, withLensEdit, "utf8");
    const film2 = exportFilm(p);
    assert.notEqual(film2.engineKey, film0.engineKey);
  } finally {
    cleanupTempProject(p);
  }
});

test("stale sound: a walk that no longer matches tools/out/timeline.json says so", { skip: skipMsg }, () => {
  const p = tempProject(TEST_PROJECT!);
  try {
    const tlRes = spawnSync(process.execPath, ["scripts/export-timeline.mts"], {
      cwd: p,
      encoding: "utf8",
    });
    assert.equal(tlRes.status, 0, `export-timeline.mts failed:\n${tlRes.stderr}\n${tlRes.stdout}`);
    assert.equal(exportFilm(p).stale.sound, null);

    const blockingPath = join(p, "src", "blocking.ts");
    const orig = readFileSync(blockingPath, "utf8");
    let count = 0;
    const edited = orig.replace(/"speed":\s*[0-9.]+/g, (m) => {
      count += 1;
      return count === 2 ? '"speed": 0.8' : m;
    });
    assert.notEqual(edited, orig, "expected to change PATH[1].speed in blocking.ts");
    writeFileSync(blockingPath, edited, "utf8");

    const staleSound = exportFilm(p).stale.sound;
    assert.equal(typeof staleSound, "string");
    assert.match(staleSound!, /earlier walk/);
  } finally {
    cleanupTempProject(p);
  }
});

test("a project that fails to build exits 1 and prints the error, and writes no file", { skip: skipMsg }, () => {
  const p = tempProject(TEST_PROJECT!, { drop: ["review"] });
  try {
    const blockingPath = join(p, "src", "blocking.ts");
    writeFileSync(blockingPath, `${readFileSync(blockingPath, "utf8")}\nexport const X = ;\n`, "utf8");
    const res = runExport(p);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /blocking\.ts/);
    assert.equal(existsSync(join(p, "review", "out", "film.json")), false);
  } finally {
    cleanupTempProject(p);
  }
});

test("tempProject rejects drop entries into linked directories or outside the copy", { skip: skipMsg }, () => {
  assert.throws(() => tempProject(TEST_PROJECT!, { drop: ["public/scene.ply"] }), /public/);
  assert.throws(() => tempProject(TEST_PROJECT!, { drop: ["node_modules/three"] }), /node_modules/);
  assert.throws(() => tempProject(TEST_PROJECT!, { drop: ["../outside.txt"] }), /escapes/);
  assert.equal(existsSync(join(TEST_PROJECT!, "public", "scene.ply")), true);
});

test("supports.background requires bgSky in phone.ts, createSkyQuad in fxlib.ts, and a real BACKGROUND statement", { skip: skipMsg }, () => {
  const p = tempProject(TEST_PROJECT!, { name: "supports bg" });
  try {
    const phonePath = join(p, "src", "phone.ts");
    const blockingPath = join(p, "src", "blocking.ts");
    writeFileSync(phonePath, `${readFileSync(phonePath, "utf8")}\n// bgSky marker\n`, "utf8");
    const origBlocking = readFileSync(blockingPath, "utf8");

    // A comment mentioning export const BACKGROUND must not count.
    writeFileSync(blockingPath, `${origBlocking}\n// export const BACKGROUND = null;\n`, "utf8");
    assert.equal(exportFilm(p).supports.background, false);

    // A real statement enables supports.background and exports track.background when non-null.
    writeFileSync(blockingPath, `${origBlocking}\nexport const BACKGROUND = { color: [0.2, 0.3, 0.4] };\n`, "utf8");
    const film = exportFilm(p);
    assert.equal(film.supports.background, true);
    assert.deepEqual(film.background, { color: [0.2, 0.3, 0.4] });
    assert.deepEqual(film.track.background, { color: [0.2, 0.3, 0.4] });
  } finally {
    cleanupTempProject(p);
  }
});

test("a glide film says so, has no steps row, and its speed row is flat", { skip: glideSkipMsg }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "review-film-glide-"));
  try {
    const filmOut = join(tmp, "film.json");
    const film = exportFilm(TEST_GLIDE!, filmOut);
    assert.equal(film.move, "glide");
    assert.deepEqual(film.glide, { speed: 0.5, height: 1.5, ease: 0 });
    assert.equal(
      film.timeline.rows.some((r) => r.id === "steps"),
      false,
    );

    const walk = film.timeline.rows.find((r) => r.id === "walk");
    assert.equal(walk?.kind, "segments");
    const middle = walk.segments.slice(1, -1);
    const moving = middle.filter((s) => s.t1 > s.t0);
    assert.equal(moving.length > 0, true);
    for (const seg of middle) {
      if (seg.t1 === seg.t0) {
        assert.match(seg.label, /^stop /);
      } else {
        assert.equal(seg.label.startsWith("glide"), true, `expected glide segment, got ${seg.label}`);
      }
    }

    const speedRow = film.timeline.rows.find((r) => r.id === "speed");
    assert.equal(speedRow?.kind, "graph");
    const targetSpeed = film.glide!.speed;
    for (const seg of moving) {
      const f0 = Math.ceil(seg.t0 * film.timeline.fps);
      const f1 = Math.floor(seg.t1 * film.timeline.fps);
      const vals = speedRow.values.slice(f0, f1);
      assert.equal(vals.length > 0, true);
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      assert.equal(max - min < 0.005, true, `expected flat speed over [${f0}, ${f1}), got ${min}..${max}`);
      assert.equal(
        Math.abs(min - targetSpeed) < 0.01 && Math.abs(max - targetSpeed) < 0.01,
        true,
        `expected speed near ${targetSpeed} over [${f0}, ${f1}), got ${min}..${max}`,
      );
    }
  } finally {
    cleanupDir(tmp);
  }
});
