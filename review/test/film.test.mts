import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { FilmDoc } from "../src/film-types.ts";
import { compileKeyOf, engineKeyOf, renameWithRetry } from "../src/film.mts";
import * as keys from "../src/film.mts";
import {
  RADIX_FIXTURE,
  SLOW,
  SPARK_FIXTURE,
  TEST_GLIDE,
  TEST_PROJECT,
  WAIT_MS,
  directorFixture,
  editLookOffset,
  editPathTiming,
  editProjectLensFov,
  ensureTempNodeModules,
  removeProjectNodeModules,
  removeTempProject,
  stripBackgroundExport,
  tempProject,
} from "./helpers.mts";

const REVIEW_CLI = resolve(import.meta.dirname, "..", "review.mts");
const TEST_TIMEOUT = SLOW;

const runExport = (projectDir: string, outFile?: string) => {
  const args = [REVIEW_CLI, "export", projectDir];
  if (outFile) args.push("--out", outFile);
  return spawnSync(process.execPath, args, { encoding: "utf8", timeout: WAIT_MS });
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

test("export switches perFrame.place at the end of a morph without a disc crossing", TEST_TIMEOUT, () => {
  const dir = tempProject(RADIX_FIXTURE, { name: "film-morph" });
  try {
    cpSync(resolve(import.meta.dirname, "../../core/src"), join(dir, "src"), { recursive: true });
    const path = join(dir, "src/scene.json");
    const first = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...first, places: [{ ...first, file: "second.ply" }],
      portals: [{ from: 0, to: 1, morphOnly: true, radius: 1, center: 1, entry: { at: [80, 0], face: [1, 0] },
        exit: { at: [2, 3], see: [0, 1] } }] }));
    const blocking = join(dir, "src/blocking.ts");
    writeFileSync(blocking, readFileSync(blocking, "utf8") +
      '\nEFFECTS.push({ kind: "morph", mask: "radial", at: 1, dur: 2, from: [0, 0, 1], to: 1, via: 0 });\n');
    const doc = exportFilm(dir);
    const mapped = doc.track.film!.places[1].matrix;
    // The target's [2, 1, 3] exit is the source's [80, 1, 0] entry in the shared world.
    const exit = [0, 1, 2].map(i => 2 * mapped[i] + mapped[4+i] + 3 * mapped[8+i] + mapped[12+i]);
    assert.ok(exit.every((n, i) => Math.abs(n - [80, 1, 0][i]) < 1e-8));
    assert.ok(doc.track.frames.at(-1)!.film!.t > 3);
    for (const [i, frame] of doc.track.frames.entries()) {
      assert.equal(doc.perFrame[i].place, Number(frame.film!.t >= 3));
      assert.equal(frame.film!.morph, frame.film!.t >= 1 && frame.film!.t < 3 ? 0 : undefined);
    }
    ensureTempNodeModules(dir);
    cpSync(resolve(import.meta.dirname, "../../core/scripts/portalcheck.mts"), join(dir, "scripts/portalcheck.mts"));
    const check = spawnSync(process.execPath, ["scripts/portalcheck.mts"], { cwd: dir, encoding: "utf8", timeout: WAIT_MS });
    assert.equal(check.status, 0, check.stdout + check.stderr);
  } finally { cleanupTempProject(dir); }
});

test("a walk and a glide without a morph retain every original camera frame", TEST_TIMEOUT, () => {
  const dir = tempProject(RADIX_FIXTURE, { name: "film-morph-idle" });
  try {
    const motion = join(dir, "src/motion.ts");
    const blocking = join(dir, "src/blocking.ts");
    const walk = readFileSync(blocking, "utf8");
    for (const move of ["walk", "glide"]) {
      writeFileSync(blocking, walk.replace(/(export const MOVE\b[^=]*=\s*)"walk"/, `$1"${move}"`));
      cpSync(join(RADIX_FIXTURE, "src/motion.ts"), motion);
      const before = exportFilm(dir);
      assert.equal(before.move, move);
      cpSync(resolve(import.meta.dirname, "../../core/src/motion.ts"), motion);
      const after = exportFilm(dir);
      assert.deepEqual(after.track.frames, before.track.frames);
      assert.deepEqual(after.steps, before.steps);
    }
  } finally { cleanupTempProject(dir); }
});

test("export writes a film whose track equals the project's own export-track output", TEST_TIMEOUT, () => {
  const tmp = mkdtempSync(join(tmpdir(), "review-film-track-"));
  let tempCopy: string | null = null;
  try {
    const trackOut = join(tmp, "track.json");
    const filmOut = join(tmp, "film.json");
    // If TEST_PROJECT has no node_modules and is not under review/, export-track.mts needs a temp copy with review's node_modules.
    let projectForTrack = TEST_PROJECT;
    if (!existsSync(join(TEST_PROJECT, "node_modules")) && !resolve(TEST_PROJECT).startsWith(resolve(import.meta.dirname, ".."))) {
      tempCopy = tempProject(TEST_PROJECT, { name: "film-track-nm" });
      ensureTempNodeModules(tempCopy);
      projectForTrack = tempCopy;
    }

    const tr = spawnSync(process.execPath, ["scripts/export-track.mts", "--out", trackOut], {
      cwd: projectForTrack,
      encoding: "utf8",
      timeout: WAIT_MS,
    });
    assert.equal(tr.status, 0, `export-track.mts failed:\n${tr.stderr}\n${tr.stdout}`);

    const film = exportFilm(projectForTrack, filmOut);
    const track = JSON.parse(readFileSync(trackOut, "utf8")) as Record<string, unknown>;

    if (existsSync(join(projectForTrack, "src", "shape.ts"))) {
      assert.deepEqual(film.track, track);
    } else {
      // Pre-shape legacy projects omit shape/size/lensFov/lensMode and used British spelling in conventions.
      for (const key of ["format", "version", "source", "fps", "frameCount", "checksum", "focusSource", "camera", "qTab", "scene", "frames"] as const) {
        assert.deepEqual(film.track[key], track[key], `track.${key} mismatch`);
      }
    }

    assert.equal(film.format, "splat-walkthrough-film");
    assert.equal(film.version, 1);
    assert.equal(film.timeline.frames, film.track.frameCount);
    assert.equal(film.perFrame.length, film.track.frameCount);
    assert.equal(film.move === "walk" || film.move === "glide", true);
    const rowIds = film.timeline.rows.map((r) => r.id);
    assert.deepEqual(rowIds.slice(0, 2), ["walk", "looks"]);
    if (TEST_PROJECT === RADIX_FIXTURE) {
      assert.equal(film.move, "walk");
      assert.equal(film.background, null);
      assert.deepEqual(rowIds.slice(0, 3), ["walk", "looks", "leans"]);
    }
  } finally {
    if (tempCopy) cleanupTempProject(tempCopy);
    cleanupDir(tmp);
  }
});

test("film from a path with a space", TEST_TIMEOUT, () => {
  const p = tempProject(TEST_PROJECT, { name: "has a space" });
  try {
    assert.equal(p.includes(" "), true);
    const film = exportFilm(p);
    assert.equal(film.timeline.frames > 0, true);
  } finally {
    cleanupTempProject(p);
  }
});

test("buildFilm falls back to review's three when the project has no node_modules", TEST_TIMEOUT, () => {
  const p = tempProject(TEST_PROJECT, { name: "film-no-nm" });
  try {
    removeProjectNodeModules(p);
    assert.equal(existsSync(join(p, "node_modules")), false);
    const film = exportFilm(p);
    assert.equal(film.format, "splat-walkthrough-film");
    assert.equal(film.timeline.frames > 0, true);
  } finally {
    cleanupTempProject(p);
  }
});

test("a film file linked from outside the project: the export still runs and leaves out sourceVersions", TEST_TIMEOUT, (t) => {
  const p = tempProject(TEST_PROJECT, { name: "film-linked" });
  const outside = mkdtempSync(join(tmpdir(), "film-linked-out-"));
  try {
    const scene = join(p, "src", "scene.json");
    const moved = join(outside, "scene.json");
    cpSync(scene, moved);
    rmSync(scene);
    try {
      symlinkSync(moved, scene, "file");
    } catch (err) {
      t.skip(`this system refused to make a file link, so the check did not run: ${(err as Error).message}`);
      return;
    }
    const film = exportFilm(p);
    assert.equal(film.timeline.frames > 0, true);
    assert.equal("sourceVersions" in film, false, "no version for a file outside the project");
  } finally {
    cleanupTempProject(p);
    cleanupDir(outside);
  }
});

test("older project: no fxState.ts, gfxItems.ts, portalState.ts", TEST_TIMEOUT, () => {
  const p = tempProject(TEST_PROJECT, {
    drop: ["src/fxState.ts", "src/gfxItems.ts", "src/portalState.ts", "src/reviewMarks.ts"],
  });
  try {
    const film = exportFilm(p);
    assert.equal(film.track.fx, undefined);
    assert.equal(film.track.film, undefined);
    assert.equal(
      film.timeline.rows.some((r) => r.id === "effects" || r.id === "graphics" || r.id === "portals"),
      false,
    );
  } finally {
    cleanupTempProject(p);
  }

  // A pre-background Spark project without those optional files also reports supports.background === false.
  const sparkCopy = tempProject(SPARK_FIXTURE, { name: "older-spark" });
  try {
    const sparkFilm = exportFilm(sparkCopy);
    assert.equal(sparkFilm.track.fx, undefined);
    assert.equal(sparkFilm.supports.background, false);
    assert.equal(
      sparkFilm.timeline.rows.some((r) => r.id === "effects" || r.id === "graphics" || r.id === "portals"),
      false,
    );
  } finally {
    cleanupTempProject(sparkCopy);
  }
});

test("the engine key ignores the walk and follows the lens", TEST_TIMEOUT, () => {
  const p = tempProject(TEST_PROJECT);
  try {
    const film0 = exportFilm(p);
    const blockingPath = join(p, "src", "blocking.ts");
    const orig = readFileSync(blockingPath, "utf8");

    const withWalkEdit = editLookOffset(orig, 0.8, 1);
    assert.notEqual(withWalkEdit, orig, "expected to modify a LOOKS offset in blocking.ts");
    writeFileSync(blockingPath, withWalkEdit, "utf8");
    const film1 = exportFilm(p);
    assert.notDeepEqual(film1.timeline, film0.timeline);
    const looksRow = film0.timeline.rows.find((r) => r.id === "looks");
    if (looksRow?.kind === "segments" && looksRow.segments.length >= 2) {
      assert.notEqual(film1.track.checksum, film0.track.checksum);
    }
    assert.equal(film1.engineKey, film0.engineKey);

    editProjectLensFov(p);
    const film2 = exportFilm(p);
    assert.notEqual(film2.engineKey, film0.engineKey);
  } finally {
    cleanupTempProject(p);
  }
});

test("stale sound: a walk that no longer matches tools/out/timeline.json says so", TEST_TIMEOUT, () => {
  const p = tempProject(TEST_PROJECT);
  try {
    ensureTempNodeModules(p);
    const tlRes = spawnSync(process.execPath, ["scripts/export-timeline.mts"], {
      cwd: p,
      encoding: "utf8",
      timeout: WAIT_MS,
    });
    assert.equal(tlRes.status, 0, `export-timeline.mts failed:\n${tlRes.stderr}\n${tlRes.stdout}`);
    assert.equal(exportFilm(p).stale.sound, null);

    const blockingPath = join(p, "src", "blocking.ts");
    const orig = readFileSync(blockingPath, "utf8");
    const edited = editPathTiming(orig);
    assert.notEqual(edited, orig, "expected to change a PATH timing field in blocking.ts");
    writeFileSync(blockingPath, edited, "utf8");

    const staleSound = exportFilm(p).stale.sound;
    assert.equal(typeof staleSound, "string");
    assert.match(staleSound!, /earlier walk/);
  } finally {
    cleanupTempProject(p);
  }
});

test("a project that fails to build exits 1 and prints the error, and writes no file", TEST_TIMEOUT, () => {
  const p = tempProject(TEST_PROJECT, { drop: ["review"] });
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

test("tempProject rejects drop entries into linked directories or outside the copy", TEST_TIMEOUT, () => {
  assert.throws(() => tempProject(TEST_PROJECT, { drop: ["public/scene.ply"] }), /public/);
  assert.throws(() => tempProject(TEST_PROJECT, { drop: ["node_modules/three"] }), /node_modules/);
  assert.throws(() => tempProject(TEST_PROJECT, { drop: ["../outside.txt"] }), /escapes/);
  assert.equal(existsSync(join(TEST_PROJECT, "public", "scene.ply")), true);
});

test("supports.background requires bgSky in phone.ts, createSkyQuad in sky module, and a real BACKGROUND statement", TEST_TIMEOUT, () => {
  // Spark checks createSkyQuad in fxlib.ts; Radix checks createSkyQuad in glow.tsl.ts.
  for (const donor of [SPARK_FIXTURE, TEST_PROJECT]) {
    const p = tempProject(donor, { name: "supports bg" });
    try {
      const phonePath = join(p, "src", "phone.ts");
      const blockingPath = join(p, "src", "blocking.ts");
      const phoneText = readFileSync(phonePath, "utf8");
      const isRadix = /\bENGINE_KIND\s*=\s*["']radix["']/.test(phoneText);
      if (!phoneText.includes("bgSky")) {
        writeFileSync(phonePath, `${phoneText}\n// bgSky marker\n`, "utf8");
      }
      const skyFile = join(p, "src", isRadix ? "glow.tsl.ts" : "fxlib.ts");
      if (!existsSync(skyFile) || !readFileSync(skyFile, "utf8").includes("createSkyQuad")) {
        const prev = existsSync(skyFile) ? readFileSync(skyFile, "utf8") : "";
        writeFileSync(skyFile, `${prev}\n// createSkyQuad marker\n`, "utf8");
      }

      const withoutBg = stripBackgroundExport(readFileSync(blockingPath, "utf8"));

      // A comment mentioning export const BACKGROUND must not count.
      writeFileSync(blockingPath, `${withoutBg}\n// export const BACKGROUND = null;\n`, "utf8");
      assert.equal(exportFilm(p).supports.background, false);

      // A real statement enables supports.background and exports track.background when non-null.
      writeFileSync(blockingPath, `${withoutBg}\nexport const BACKGROUND = { color: [0.2, 0.3, 0.4] };\n`, "utf8");
      const film = exportFilm(p);
      assert.equal(film.supports.background, true);
      assert.deepEqual(film.background, { color: [0.2, 0.3, 0.4] });
      assert.deepEqual(film.track.background, { color: [0.2, 0.3, 0.4] });
    } finally {
      cleanupTempProject(p);
    }
  }
});

test("a glide film says so, has no steps row, and its speed row is flat", TEST_TIMEOUT, () => {
  const tmp = mkdtempSync(join(tmpdir(), "review-film-glide-"));
  let syntheticGlide: string | null = null;
  try {
    let glideProject = TEST_GLIDE;
    if (!glideProject) {
      syntheticGlide = tempProject(RADIX_FIXTURE, { name: "glide-fixture" });
      const blockingPath = join(syntheticGlide, "src", "blocking.ts");
      const orig = readFileSync(blockingPath, "utf8");
      const updated = orig
        .replace(/^export const MOVE\b[^;\n]*;/m, 'export const MOVE: Move = "glide";')
        .replace(/^export const GLIDE\b[^;\n]*;/m, "export const GLIDE: Glide = { speed: 0.5, height: 1.5, ease: 0 };");
      assert.notEqual(updated, orig, "expected MOVE and GLIDE declarations in fixture blocking.ts");
      writeFileSync(blockingPath, updated, "utf8");
      glideProject = syntheticGlide;
    }

    const filmOut = join(tmp, "film.json");
    const film = exportFilm(glideProject, filmOut);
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
    if (syntheticGlide) cleanupTempProject(syntheticGlide);
    cleanupDir(tmp);
  }
});

test("voice row checks folder name first, then package name when the two differ", TEST_TIMEOUT, () => {
  const p = tempProject(TEST_PROJECT, { name: "Voice Folder" });
  try {
    const folderName = basename(p);
    const pkgPath = join(p, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
    pkg.name = "different-pkg-name";
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");
    assert.notEqual(folderName, pkg.name);

    const outDir = join(p, "out");
    mkdirSync(outDir, { recursive: true });
    const folderSrt = join(outDir, `${folderName}_vo.srt`);
    const pkgSrt = join(outDir, `${pkg.name}_vo.srt`);
    const makeSrt = (line: string) => `1\n00:00:01,000 --> 00:00:03,000\n${line}\n`;

    writeFileSync(folderSrt, makeSrt("from folder"), "utf8");
    writeFileSync(pkgSrt, makeSrt("from package"), "utf8");
    const filmBoth = exportFilm(p);
    const voiceBoth = filmBoth.timeline.rows.find((r) => r.id === "voice");
    assert.equal(voiceBoth?.kind, "segments");
    assert.deepEqual(voiceBoth.segments, [{ t0: 1, t1: 3, label: "from folder" }]);

    rmSync(folderSrt, { force: true });
    const filmFallback = exportFilm(p);
    const voiceFallback = filmFallback.timeline.rows.find((r) => r.id === "voice");
    assert.equal(voiceFallback?.kind, "segments");
    assert.deepEqual(voiceFallback.segments, [{ t0: 1, t1: 3, label: "from package" }]);
  } finally {
    cleanupTempProject(p);
  }
});

test("review.mts export and notes suppress MODULE_TYPELESS_PACKAGE_JSON on a typeless package.json", TEST_TIMEOUT, () => {
  const p = tempProject(TEST_PROJECT, { name: "typeless-pkg", drop: ["review"] });
  try {
    const pkgPath = join(p, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
    delete pkg.type;
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");

    const expRes = runExport(p);
    assert.equal(expRes.status, 0, `export failed:\n${expRes.stderr}\n${expRes.stdout}`);
    assert.equal(expRes.stderr.includes("MODULE_TYPELESS_PACKAGE_JSON"), false, expRes.stderr);

    const notesRes = spawnSync(process.execPath, [REVIEW_CLI, "notes", p], {
      encoding: "utf8",
      timeout: WAIT_MS,
    });
    assert.equal(notesRes.status, 0, `notes failed:\n${notesRes.stderr}\n${notesRes.stdout}`);
    assert.equal(notesRes.stderr.includes("MODULE_TYPELESS_PACKAGE_JSON"), false, notesRes.stderr);
  } finally {
    cleanupTempProject(p);
  }
});

test("renameWithRetry retries transient EPERM and EBUSY errors and stops on other errors", () => {
  const codes = ["EPERM", "EBUSY", "EACCES"];
  let calls = 0;
  renameWithRetry("a.tmp", "a.json", {
    timeoutMs: 10_000,
    intervalMs: 1,
    rename: () => {
      const code = codes[calls++];
      if (code) {
        const err = new Error(code) as NodeJS.ErrnoException;
        err.code = code;
        throw err;
      }
    },
  });
  assert.equal(calls, 4);

  let nonRetryCalls = 0;
  assert.throws(
    () =>
      renameWithRetry("a.tmp", "a.json", {
        timeoutMs: 10_000,
        intervalMs: 1,
        rename: () => {
          nonRetryCalls += 1;
          const err = new Error("ENOENT") as NodeJS.ErrnoException;
          err.code = "ENOENT";
          throw err;
        },
      }),
    { code: "ENOENT" },
  );
  assert.equal(nonRetryCalls, 1);
});

test("director fixture: every block names the entry an edit of it changes", SLOW, async () => {
  const { buildFilm } = await import("../src/film.mts");
  const { DIRECTOR_ENGINE_KEY, directorFixture } = await import("./helpers.mts");
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    assert.equal(film.engineKey, DIRECTOR_ENGINE_KEY);
    // the fixture has a pattern and a morph, whose uniform-only fields the compile key leaves out
    assert.match(film.compileKey, /^[0-9a-f]{64}$/);
    assert.notEqual(film.compileKey, film.engineKey);
    const segs = (id: string) => {
      const r = film.timeline.rows.find((x) => x.id === id);
      assert.ok(r && r.kind === "segments", `row ${id}`);
      return r.segments;
    };
    const fx = segs("effects");
    assert.deepEqual(fx[0].ref, { list: "EFFECTS", index: 0 });
    assert.equal(fx[0].anchor, null);
    assert.deepEqual(fx[1].ref, { list: "EFFECTS", index: 1 });
    assert.deepEqual(fx[1].anchor, { a: ["dep", 0], o: 0.5 });
    assert.deepEqual(fx[2].ref, { list: "EFFECTS", index: 2 });
    assert.deepEqual(fx[3].ref, { list: "GFX", index: 0, name: "Hanging sign" }, "the companion ripple belongs to the sign");
    assert.equal(fx[3].fxIndex, 0);
    assert.deepEqual([fx[0].endAnchor, fx[0].endAt], [null, 7], "the dissolve's back is a clock time");
    assert.equal(fx[1].endAt, undefined, "a ripple has no back");
    const gfxSegs = segs("graphics");
    assert.deepEqual([gfxSegs[1].endAnchor, gfxSegs[1].endAt], [null, 6]);
    assert.deepEqual(segs("portals")[1].endAt, segs("portals")[2].t0, "open ends where shuts starts (close)");
    assert.deepEqual(segs("portals")[1].endAnchor, { a: ["dep", 1], o: 4 });
    assert.deepEqual(segs("looks").map((s) => s.ref), [{ list: "LOOKS", index: 0 }, { list: "LOOKS", index: 1 }]);
    assert.deepEqual(segs("looks")[1].anchor, { a: ["dep", 0], o: 0.3 });
    assert.deepEqual(segs("leans")[0].ref, { list: "LEANS", index: 0 });
    assert.deepEqual(segs("leans")[0].anchor, { a: ["arr", 2], o: 0.1 });
    const portals = segs("portals");
    assert.equal(portals.length, 3);
    for (const s of portals) assert.deepEqual(s.ref, { list: "PORTAL_KEYS", index: 0 });
    assert.deepEqual(portals[0].anchor, { a: ["dep", 0], o: 1 });
    assert.deepEqual(portals[2].anchor, { a: ["dep", 1], o: 4 });
    const g = segs("graphics");
    assert.deepEqual(g.map((s) => s.ref), [
      { list: "GFX", index: 0, name: "Hanging sign" },
      { list: "GFX", index: 1, name: "Pedestal label" },
      { list: "GFX", index: 2, name: "Panel label" },
    ]);
    assert.equal(g[1].t1, 6, "an until graphic ends at until");
    assert.equal(g[0].t1, film.timeline.durationS);
    assert.deepEqual(g.map((s) => s.wake === true), [false, false, true], "wake read from the raw items");
    for (const id of ["walk", "voice"]) for (const s of film.timeline.rows.find((x) => x.id === id)?.kind === "segments" ? segs(id) : []) assert.equal(s.ref, undefined);
  } finally {
    removeTempProject(dir);
  }
});

test("a word gathered from the scan shows on the timeline by its name, as the graphic an edit of it changes", { timeout: 60_000 }, async () => {
  const { buildFilm } = await import("../src/film.mts");
  const { directorFixture } = await import("./helpers.mts");
  const { retimeOps } = await import("../src/retime.ts");
  const dir = await directorFixture();
  try {
    const items = join(dir, "src", "gfxItems.ts");
    const word = `{ kind: "gather", name: "Uptown word", t0: 3, until: 7, at: { u: 2, v: 0, y: 1.8 }, faceToward: { u: 2, v: 5 },
      figure: { lines: ["Uptown"] }, w: 2.7, h: 0.5, source: { at: { u: 2, v: 0, y: 1 }, radius: 1 } }`;
    writeFileSync(items, readFileSync(items, "utf8") + `\n(GFX.items as unknown[]).unshift(${word});\n`);
    const film = await buildFilm(dir);
    const row = film.timeline.rows.find((r) => r.id === "effects");
    assert.ok(row && row.kind === "segments");
    const seg = row.segments.at(-1)!;
    assert.deepEqual([seg.label, seg.detail, seg.t0, seg.t1, seg.endAt], ["formation", "Uptown word", 3, 9.5, 7]);
    assert.deepEqual(seg.ref, { list: "GFX", index: 0, name: "Uptown word" });
    assert.equal(seg.fxIndex, undefined);
    assert.deepEqual(row.segments[3].ref, { list: "GFX", index: 1, name: "Hanging sign" }, "a companion keeps its own graphic");
    // its block runs past `until`, while the splats go home: an end dragged to 10.5 leaves at 8
    assert.deepEqual(retimeOps(seg, [], "end", 10.5), [{ op: "set", ref: seg.ref!, path: ["until"], value: 8 }]);
    assert.deepEqual(retimeOps(seg, [], "start", 4), [{ op: "set", ref: seg.ref!, path: ["t0"], value: 4 }]);
  } finally {
    removeTempProject(dir);
  }
});

// ---- Task 9: effect drafts in the window's own film --------------------------------------------------------------

const draftOf = (over: Record<string, unknown> = {}) => ({
  item: { group: "Effects", id: "dissolve", name: "Dissolve" },
  cue: { kind: "dissolve", at: 3, from: [-8, 0, 3], speed: 4, reach: 4, back: 6 },
  text: "",
  t: 3,
  frame: 90,
  anchor: null,
  where: { u: 0, v: 0, y: 1.5, place: 0, world: [0, 1.5, 0] },
  point: null,
  active: { walk: null, effects: [], graphics: [], speed: 0 },
  ...over,
});

const treeHash = async (dir: string): Promise<string> => {
  const { createHash } = await import("node:crypto");
  const { readdirSync, lstatSync } = await import("node:fs");
  const h = createHash("sha256");
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      if (name === "node_modules" || name === "review") continue;
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) h.update(p.slice(dir.length) + "\0").update(readFileSync(p));
    }
  };
  walk(dir);
  return h.digest("hex");
};

test("director fixture without drafts: the track is the project's own export, the engine key unchanged", SLOW, async () => {
  const { DIRECTOR_ENGINE_KEY, directorFixture } = await import("./helpers.mts");
  const dir = await directorFixture();
  const tmp = mkdtempSync(join(tmpdir(), "review-film-d9-"));
  try {
    const trackOut = join(tmp, "track.json");
    const tr = spawnSync(process.execPath, ["scripts/export-track.mts", "--out", trackOut], { cwd: dir, encoding: "utf8", timeout: 60_000 });
    assert.equal(tr.status, 0, `export-track.mts failed:\n${tr.stderr}\n${tr.stdout}`);
    const film = exportFilm(dir, join(tmp, "film.json"));
    assert.deepEqual(film.track, JSON.parse(readFileSync(trackOut, "utf8")));
    assert.equal(film.engineKey, DIRECTOR_ENGINE_KEY);
    assert.deepEqual(film.drafts, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    removeTempProject(dir);
  }
});

test("a dissolve draft plays: an item marked draft, a block with its id, the project's files untouched", SLOW, async () => {
  const { DIRECTOR_ENGINE_KEY, directorFixture } = await import("./helpers.mts");
  const { addDraft, checkNewDraft } = await import("../src/drafts.mts");
  const dir = await directorFixture();
  const tmp = mkdtempSync(join(tmpdir(), "review-film-d9-"));
  try {
    const before = await treeHash(dir);
    const made = addDraft(dir, checkNewDraft(draftOf()));
    const draftsText = readFileSync(join(dir, "review", "drafts.json"), "utf8");
    const film = exportFilm(dir, join(tmp, "film.json"));
    const items = film.track.fx!.items as unknown as { kind: string; draft?: boolean; draftId?: number }[];
    const marked = items.filter((i) => i.draft === true);
    assert.equal(marked.length, 1);
    assert.equal(marked[0].kind, "dissolve");
    assert.equal(marked[0].draftId, made.id);
    assert.equal(items.length, 5, "the film's own four effects and the draft");
    const row = film.timeline.rows.find((r) => r.id === "effects");
    assert.ok(row && row.kind === "segments");
    const seg = row.segments.filter((s) => s.draftId === made.id);
    assert.equal(seg.length, 1);
    assert.equal(seg[0].t0, 3);
    assert.ok(seg[0].t1 > seg[0].t0);
    assert.equal(seg[0].ref, undefined, "a draft block is not an entry of the film files");
    assert.deepEqual(film.drafts, [{ id: made.id, preview: "playing", why: null }]);
    assert.notEqual(film.engineKey, DIRECTOR_ENGINE_KEY, "the page reloads to take the effect");
    assert.equal(readFileSync(join(dir, "review", "drafts.json"), "utf8"), draftsText, "the export never writes drafts.json");
    assert.equal(await treeHash(dir), before, "the project's files hash the same");
    // a done draft and a draft whose cue the engine refuses do not break the export
    addDraft(dir, checkNewDraft(draftOf({ cue: { kind: "dissolve", at: 3 }, key: "bad" })));
    const again = exportFilm(dir, join(tmp, "film2.json"));
    assert.equal(again.drafts.length, 2);
    assert.equal(again.drafts[1].preview, "marker");
    assert.match(again.drafts[1].why ?? "", /^from must be/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    removeTempProject(dir);
  }
});

test("an engine without resolve, a morph and a graphic show a marker; the export succeeds", SLOW, async () => {
  const { addDraft, checkNewDraft } = await import("../src/drafts.mts");
  const dir = tempProject(RADIX_FIXTURE, { name: "d9-older" });
  ensureTempNodeModules(dir);
  const tmp = mkdtempSync(join(tmpdir(), "review-film-d9-"));
  try {
    const a = addDraft(dir, checkNewDraft(draftOf()));
    const b = addDraft(dir, checkNewDraft(draftOf({ cue: { kind: "morph", at: 3, to: 1, via: 0 }, key: "m" })));
    const c = addDraft(dir, checkNewDraft(draftOf({ item: { group: "Graphics", id: "ticker", name: "Ticker" }, cue: null, key: "g" })));
    const film = exportFilm(dir, join(tmp, "film.json"));
    assert.deepEqual(film.drafts, [
      { id: a.id, preview: "marker", why: "older engine: run python tools/engine_sync.py" },
      { id: b.id, preview: "marker", why: "morph" },
      { id: c.id, preview: "marker", why: "graphic" },
    ]);
    assert.equal(film.track.fx, undefined, "nothing was added to the film");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    removeTempProject(dir);
  }
});

test("a film with no effects of its own plays a draft with the project's glow", SLOW, async () => {
  const { addDraft, checkNewDraft } = await import("../src/drafts.mts");
  const { directorFixture } = await import("./helpers.mts");
  const dir = await directorFixture();
  const tmp = mkdtempSync(join(tmpdir(), "review-film-d9-"));
  try {
    const bl = join(dir, "src", "blocking.ts");
    const text = readFileSync(bl, "utf8");
    // no effects of its own: an empty EFFECTS list and no companion effect on the sign
    const start = text.indexOf("export const EFFECTS: FxCue[] = [");
    const end = text.indexOf("\n];", start);
    const emptied = text.slice(0, start) + "export const EFFECTS: FxCue[] = [" + text.slice(end + 1);
    const fxLine = /\n {2}fx: \[\{ kind: "ripple"[^\n]*\n/;
    assert.ok(fxLine.test(emptied));
    writeFileSync(bl, emptied.replace(fxLine, "\n"));
    const plain = exportFilm(dir, join(tmp, "plain.json"));
    assert.equal(plain.track.fx, undefined);
    addDraft(dir, checkNewDraft(draftOf()));
    const film = exportFilm(dir, join(tmp, "film.json"));
    assert.equal(film.track.fx!.items.length, 1);
    assert.equal(film.track.fx!.glow, 0.5);
    assert.equal(film.track.fx!.glowKey, 1.05);
    assert.ok(film.track.frames.every((f) => typeof f.t === "number"), "frames carry the film's clock");
    assert.equal(plain.track.frames[0].t, undefined);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    removeTempProject(dir);
  }
});

const FAKE_PATTERN = {
  kind: "pattern", place: 0, t0: 1, tBack: 1e9, ramp: 4, mode: 3, center: [0, 0, 0],
  settings: { radiusMeters: 12, frequency: 4, axis: "y", debugTint: false },
};
const FAKE_MORPH = {
  kind: "morph", place: 0, to: 1, via: 0, t0: 1, dur: 2, mask: 1, style: 0, center: [0, 0, 0], radius: 10, softness: 0.5,
};
const fakeTrack = (items: unknown[]) =>
  ({ scene: { a: 1 }, camera: { hFov: 70 }, size: [10, 10], film: null, fx: { items, glow: 1, glowKey: 1 } }) as unknown as FilmDoc["track"];
const keysOf = (items: unknown[]) => {
  const track = fakeTrack(items);
  return { engine: engineKeyOf(track, "k"), compile: compileKeyOf(track, "k") };
};

test("render and effect keys include a finish even without other effects", () => {
  const track = { ...fakeTrack([]), fx: undefined };
  const painted = (color: string) => ({ ...track, repaint: { binding: "same", paint: { color } } }) as unknown as FilmDoc["track"];
  const a = painted("#86b8ea"), b = painted("#337599");
  for (const key of [keys.fxKeyOf, keys.sceneKeyOf, compileKeyOf, engineKeyOf]) {
    assert.notEqual(key(a, "k"), key(track, "k"));
    assert.notEqual(key(a, "k"), key(b, "k"));
    assert.match(key(a, "k"), /^[0-9a-f]{64}$/);
  }
  assert.equal(keys.viewKeyOf(a), keys.viewKeyOf(track));
});

test("a draft and the same item applied give the same fxKey", TEST_TIMEOUT, () => {
  const snow = { kind: "snow", t0: 3 };
  const applied = fakeTrack([FAKE_PATTERN, snow]);
  const draft = fakeTrack([FAKE_PATTERN, { ...snow, draft: true, draftId: 3 }]);
  assert.notEqual(compileKeyOf(draft, "k"), compileKeyOf(applied, "k"));
  assert.equal(keys.fxKeyOf(draft), keys.fxKeyOf(applied));
  assert.notEqual(keys.fxKeyOf(draft), keys.fxKeyOf(fakeTrack([FAKE_PATTERN])));
  assert.equal(keys.fxKeyOf({ ...draft, fx: undefined }), keys.fxKeyOf({ ...applied, fx: undefined }));
});

test("the first effect keeps its fxKey when the project supplies the same glow after apply", TEST_TIMEOUT, () => {
  const cue = { kind: "night", t0: 2 };
  const draft = fakeTrack([{ ...cue, draft: true, draftId: 1 }]);
  // With no base FX, the exporter starts from FX_LOOK and appends items last.
  draft.fx = { glow: 1, glowKey: 1, items: draft.fx!.items };
  const applied = fakeTrack([cue]);
  assert.equal(keys.fxKeyOf(draft), keys.fxKeyOf(applied));
  applied.fx!.glow++;
  assert.notEqual(keys.fxKeyOf(draft), keys.fxKeyOf(applied));
});

const walkTrack = () => ({
  ...fakeTrack([]), fps: 30,
  frames: [{ pos: [0, 1, 2], quat: [0, 0, 0, 1], ev: 0 }],
} as FilmDoc["track"]);

test("a route change moves only the walkKey", TEST_TIMEOUT, () => {
  const a = walkTrack(), b = walkTrack();
  b.frames[0].pos[0]++;
  assert.notEqual(keys.walkKeyOf(a), keys.walkKeyOf(b));
  assert.equal(keys.viewKeyOf(a), keys.viewKeyOf(b));
  assert.equal(keys.sceneKeyOf(a, "k"), keys.sceneKeyOf(b, "k"));
  assert.equal(keys.fxKeyOf(a), keys.fxKeyOf(b));
});

test("an exposure-only change moves no key", TEST_TIMEOUT, () => {
  const a = walkTrack(), b = walkTrack();
  b.frames[0].ev++;
  assert.equal(keys.walkKeyOf(a), keys.walkKeyOf(b));
  assert.equal(keys.viewKeyOf(a), keys.viewKeyOf(b));
  assert.equal(keys.sceneKeyOf(a, "k"), keys.sceneKeyOf(b, "k"));
  assert.equal(keys.fxKeyOf(a), keys.fxKeyOf(b));
});

test("a LENS_MODE change moves the viewKey", TEST_TIMEOUT, () => {
  const a = walkTrack(), b = walkTrack();
  a.lensMode = "diagonal";
  b.lensMode = "horizontal";
  assert.notEqual(keys.viewKeyOf(a), keys.viewKeyOf(b));
});

test("walk and preview keys include rotation, frame rate, lens angle and shape", TEST_TIMEOUT, () => {
  const a = walkTrack(), b = walkTrack();
  b.frames[0].quat = [0, 1, 0, 0];
  assert.notEqual(keys.walkKeyOf(a), keys.walkKeyOf(b));
  assert.notEqual(keys.walkKeyOf(a), keys.walkKeyOf({ ...a, fps: 60 }));
  assert.notEqual(keys.viewKeyOf(a), keys.viewKeyOf({ ...a, lensFov: 65 }));
  assert.notEqual(keys.viewKeyOf(a), keys.viewKeyOf({ ...a, shape: "9:16" }));
});

test("a camera change moves only the viewKey", TEST_TIMEOUT, () => {
  const a = fakeTrack([]);
  const b = fakeTrack([]);
  b.camera.hFov++;
  assert.notEqual(keys.viewKeyOf(a), keys.viewKeyOf(b));
  assert.equal(keys.sceneKeyOf(a, null), keys.sceneKeyOf(b, undefined));
  assert.equal(keys.fxKeyOf(a), keys.fxKeyOf(b));
});

test("a portal timing change moves only the sceneKey", TEST_TIMEOUT, () => {
  const a = fakeTrack([]);
  a.film = {
    far: 1000, extSplats: false, places: [], look: null,
    portals: [{ from: 0, to: 1, radius: 1, ground: 0, matrix: [], clock: { ignite: 1, openS: 2, close: 4, closeS: 1 } }],
  };
  const b = structuredClone(a);
  b.film!.portals[0].clock.close++;
  assert.notEqual(keys.sceneKeyOf(a, "k"), keys.sceneKeyOf(b, "k"));
  assert.equal(keys.viewKeyOf(a), keys.viewKeyOf(b));
  assert.equal(keys.fxKeyOf(a), keys.fxKeyOf(b));
});

test("a Morph Lab slider value moves no key", TEST_TIMEOUT, () => {
  const a = fakeTrack([FAKE_PATTERN]);
  const b = fakeTrack([{ ...FAKE_PATTERN, settings: { ...FAKE_PATTERN.settings, frequency: 12 } }]);
  assert.equal(keys.viewKeyOf(a), keys.viewKeyOf(b));
  assert.equal(keys.sceneKeyOf(a, "k"), keys.sceneKeyOf(b, "k"));
  assert.equal(keys.fxKeyOf(a), keys.fxKeyOf(b));
  assert.notEqual(keys.fxKeyOf(a), keys.fxKeyOf(fakeTrack([{ ...FAKE_PATTERN, mode: 4 }])));
});

test("scanStamps names every loaded file", TEST_TIMEOUT, async (t) => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  // Private test scans in place of the copied one.
  const publicDir = join(dir, "public");
  rmSync(publicDir, { recursive: true });
  mkdirSync(publicDir);
  const names = ["scene.ply", "annex.ply", "sky.ply"];
  for (const name of names) writeFileSync(join(publicDir, name), name);
  const path = join(dir, "src/scene.json");
  const scene = JSON.parse(readFileSync(path, "utf8"));
  scene.sky = "missing.ply";
  scene.places[0].file = "annex.ply";
  scene.places[0].sky = "sky.ply";
  writeFileSync(path, JSON.stringify(scene));
  const film = exportFilm(dir);
  assert.equal(film.track.film!.places.length, 2);
  assert.equal(film.fxWindows?.length, film.track.fx!.items.length);
  assert.deepEqual(Object.keys(film.scanStamps).sort(), names.sort());
  for (const name of names) {
    const stat = statSync(join(publicDir, name));
    assert.match(film.scanStamps[name], /^\d+-\d+(\.\d+)?$/);
    assert.equal(film.scanStamps[name], `${stat.size}-${stat.mtimeMs}`);
  }
  for (const key of [film.viewKey, film.sceneKey, film.fxKey, film.walkKey]) assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(film.walkKey, keys.walkKeyOf(film.track));
});

test("compileKey ignores a pattern's settings and a morph's radius, softness and style; engineKey does not", () => {
  const base = keysOf([FAKE_PATTERN, FAKE_MORPH]);
  const tweaked = keysOf([
    { ...FAKE_PATTERN, settings: { ...FAKE_PATTERN.settings, radiusMeters: 30, axis: "x", debugTint: true } },
    { ...FAKE_MORPH, radius: 99, softness: 2, style: 2 },
  ]);
  assert.equal(tweaked.compile, base.compile);
  assert.notEqual(tweaked.engine, base.engine);
});

test("compileKey changes with a pattern's mode, its timing and a morph's mask or duration", () => {
  const base = keysOf([FAKE_PATTERN, FAKE_MORPH]).compile;
  for (const items of [
    [{ ...FAKE_PATTERN, mode: 4 }, FAKE_MORPH],
    [{ ...FAKE_PATTERN, t0: 2 }, FAKE_MORPH],
    [{ ...FAKE_PATTERN, ramp: 5 }, FAKE_MORPH],
    [FAKE_PATTERN, { ...FAKE_MORPH, mask: 2 }],
    [FAKE_PATTERN, { ...FAKE_MORPH, dur: 3 }],
  ]) assert.notEqual(keysOf(items).compile, base);
});

test("compileKey equals engineKey when the film has no pattern or morph", () => {
  const none = keysOf([{ kind: "snow", place: 0, t0: 1 }]);
  assert.equal(none.compile, none.engine);
  const empty = engineKeyOf({ ...fakeTrack([]), fx: undefined }, undefined);
  assert.equal(compileKeyOf({ ...fakeTrack([]), fx: undefined }, undefined), empty);
});

test("export: a pattern setting changes engineKey but not compileKey; the mode changes both", TEST_TIMEOUT, () => {
  const exportWith = (cue: string) => {
    const dir = tempProject(RADIX_FIXTURE, { name: "film-compile-key" });
    try {
      cpSync(resolve(import.meta.dirname, "../../core/src"), join(dir, "src"), { recursive: true });
      const blocking = join(dir, "src/blocking.ts");
      writeFileSync(blocking, readFileSync(blocking, "utf8") + `\nEFFECTS.push(${cue});\n`);
      return exportFilm(dir);
    } finally {
      cleanupTempProject(dir);
    }
  };
  const cue = (mode: string, radius: number) =>
    `{ kind: "pattern", mode: "${mode}", at: 1, from: [0, 0, 1], settings: { radiusMeters: ${radius} } }`;
  const a = exportWith(cue("fractalBreathing", 12));
  const b = exportWith(cue("fractalBreathing", 20));
  const c = exportWith(cue("hexKaleidoscopicIfs", 12));
  assert.notEqual(a.engineKey, b.engineKey);
  assert.equal(a.compileKey, b.compileKey);
  assert.notEqual(a.compileKey, a.engineKey);
  assert.notEqual(a.compileKey, c.compileKey);
  assert.notEqual(a.engineKey, c.engineKey);
});

test("compileKey changes with a pattern's reveal field (settings.pattern is compiled into the shader)", () => {
  const withPattern = (pattern: string) => [{ ...FAKE_PATTERN, settings: { ...FAKE_PATTERN.settings, pattern } }, FAKE_MORPH];
  const a = keysOf(withPattern("girihTiles"));
  const b = keysOf(withPattern("hexKaleidoscopicIfs"));
  assert.notEqual(a.compile, b.compile);
  assert.notEqual(a.engine, b.engine);
});

test("look exports isolate errors, keep film keys and append drafts after the fitted stack", SLOW, async t => {
  const dir = await directorFixture();
  t.after(() => cleanupTempProject(dir));
  const folder = join(dir, "src/looks");
  const original = exportFilm(dir);
  assert.ok(!("looks" in original));
  mkdirSync(folder);
  writeFileSync(join(folder, "broken.json"), "{");
  writeFileSync(join(folder, "blue.json"), JSON.stringify({ format: "splat-walkthrough-look", version: 1,
    id: "blue", name: "Blue", view: 4, effects: [{ kind: "night", fall: 2 }] }));
  const doc = exportFilm(dir);
  for (const key of ["engineKey", "compileKey", "viewKey", "sceneKey", "walkKey", "fxKey"] as const)
    assert.equal(doc[key], original[key]);
  assert.deepEqual(doc.looks?.map(l => l.id), ["blue", "broken"]);
  assert.ok(doc.looks![1].problem);
  const { addDraft, checkNewDraft } = await import("../src/drafts.mts");
  addDraft(dir, checkNewDraft(draftOf()));
  const look = exportFilm(dir).looks![0];
  assert.equal(look.problem, null);
  assert.equal(look.fx!.items.length, original.track.fx!.items.length + 2);
  assert.ok("draft" in look.fx!.items.at(-1)!);
  assert.equal(look.fxWindows!.length, look.fx!.items.length);
  unlinkSync(join(dir, "scripts/lookFiles.mts"));
  assert.ok(exportFilm(dir).looks!.every(l => l.problem === keys.OLDER_ENGINE_WHY));
});

test("looks supply a clock on a plain film and none removes a marked effect", SLOW, async t => {
  const dir = await directorFixture();
  t.after(() => cleanupTempProject(dir));
  const file = join(dir, "src/blocking.ts");
  const source = readFileSync(file, "utf8");
  writeFileSync(file, source.replace(/(export const EFFECTS: FxCue\[\] = )\[[^]*?\n\];/, "$1[];"));
  writeFileSync(join(dir, "src/gfxItems.ts"), "export const GFX = { items: [] };\n");
  mkdirSync(join(dir, "src/looks"));
  writeFileSync(join(dir, "src/looks/white.json"), JSON.stringify({ format: "splat-walkthrough-look", version: 1,
    id: "white", name: "White", view: 4, effects: [{ kind: "snow", grow: 2 }] }));
  const doc = exportFilm(dir);
  assert.ok(!doc.track.fx && doc.track.frames.every(f => typeof f.t === "number"));
  writeFileSync(file, source.replace('kind: "dissolve", at: 1, from: [-8.0', 'look: "white", kind: "dissolve", at: 1, from: [-8.0'));
  const none = exportFilm(dir).looks?.find(l => l.id === "none");
  assert.equal(none?.fx?.items.length, 2);
});

test("a background-only applied look offers none, and adding looks leaves the rest of film.json byte-identical", SLOW, async t => {
  const dir = await directorFixture();
  t.after(() => cleanupTempProject(dir));
  const file = join(dir, "review/out/film.json");
  exportFilm(dir);
  const original = readFileSync(file, "utf8");
  mkdirSync(join(dir, "src/looks"));
  writeFileSync(join(dir, "src/looks/looks.json"), JSON.stringify({ format: "splat-walkthrough-looks", version: 1,
    fits: {}, applied: { id: "blue", before: { background: { color: [1, 0, 0] }, glow: 0.5 },
      wrote: { background: null, glow: 0.5 } } }));
  const { looks, ...rest } = exportFilm(dir);
  assert.equal(JSON.stringify(rest), original);
  assert.deepEqual(looks?.map(l => l.id), ["none"]);
  assert.deepEqual(looks![0].background, { color: [1, 0, 0] });
});

test("a double extension in src/looks cannot select a different file from the working directory", TEST_TIMEOUT, async t => {
  const dir = await directorFixture();
  t.after(() => cleanupTempProject(dir));
  mkdirSync(join(dir, "src/looks"));
  writeFileSync(join(dir, "src/looks/blue.json.json"), "{}");
  const [look] = exportFilm(dir).looks!;
  assert.match(look.problem!, /invalid id.*blue\.json/);
});
