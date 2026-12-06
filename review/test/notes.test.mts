import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  addNote,
  deleteNote,
  formatNotes,
  loadNotes,
  updateNote,
  type Note,
} from "../src/notes.mts";
import { SAMPLE_NOTE as n, TEST_PROJECT, removeTempProject, tempProject } from "./helpers.mts";

const REVIEW_CLI = resolve(import.meta.dirname, "..", "review.mts");
const NOTES_MOD_URL = pathToFileURL(resolve(import.meta.dirname, "..", "src", "notes.mts")).href;
const HELPERS_MOD_URL = pathToFileURL(resolve(import.meta.dirname, "helpers.mts")).href;
const skipMsg = TEST_PROJECT ? undefined : "set REVIEW_TEST_PROJECT to a project folder";

test("ids rise and are never reused", () => {
  const d = mkdtempSync(join(tmpdir(), "notes "));
  try {
    const a = addNote(d, n);
    const b = addNote(d, n);
    deleteNote(d, b.id);
    const c = addNote(d, n);
    assert.deepEqual([a.id, b.id, c.id], [1, 2, 3]);
    assert.deepEqual(
      loadNotes(d).map((x) => x.id),
      [1, 3],
    );
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("done and reopen", () => {
  const d = mkdtempSync(join(tmpdir(), "notes"));
  try {
    const a = addNote(d, n);
    assert.equal(updateNote(d, a.id, { status: "done", reply: "gaze key moved 0.3 s" }).status, "done");
    assert.equal(loadNotes(d)[0].reply, "gaze key moved 0.3 s");
    assert.equal(updateNote(d, a.id, { status: "open" }).status, "open");
    assert.equal(loadNotes(d)[0].status, "open");
    assert.throws(() => updateNote(d, 99, { status: "done" }), /no note 99/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("a thumb is written beside the notes", () => {
  const d = mkdtempSync(join(tmpdir(), "notes"));
  try {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const a = addNote(d, n, jpeg);
    assert.equal(a.thumb, "review/thumbs/1.jpg");
    assert.equal(existsSync(join(d, a.thumb!)), true);
    assert.deepEqual(new Uint8Array(readFileSync(join(d, a.thumb!))), jpeg);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("formatNotes: the exact text the assistant reads", () => {
  const note: Note = { ...n, id: 3, status: "open", made: "2026-12-05T18:02:11", reply: null, thumb: null };
  assert.equal(
    formatNotes([note], { durationS: 20, frames: 600 }),
    [
      "1 open note · film 20.00 s, 600 frames · review/notes.json",
      "#3  0:13.40  frame 402  open",
      "    look left sooner",
      "    lens u -2.10 v 5.20 y 3.40 · looking yaw 172 pitch -8 at below · 1.50 m/s",
      "    walk: walk 1.50 m/s · effects: snow · graphics: ticker",
      "    point: u 1.60 v 5.30 y 1.00",
    ].join("\n"),
  );
});

test("formatNotes: done notes only with all; a note past the end says so; none open says so", () => {
  const done: Note = { ...n, id: 1, status: "done", made: "x", reply: "fixed", thumb: null };
  const late: Note = { ...n, id: 2, t: 25, frame: 750, status: "open", made: "x", reply: null, thumb: null };
  assert.equal(
    formatNotes([done], { durationS: 20, frames: 600 }),
    "0 open notes · film 20.00 s, 600 frames · review/notes.json",
  );
  assert.match(
    formatNotes([done], { durationS: 20, frames: 600 }, { all: true }),
    /#1 {2}0:13\.40 {2}frame 402 {2}done\n {4}look left sooner\n {4}reply: fixed/,
  );
  assert.match(
    formatNotes([late], { durationS: 20, frames: 600 }),
    /#2 {2}0:25\.00 {2}frame 750 {2}open {2}\(past the end of the film\)/,
  );
});

test("formatNotes: omits point when null and prints background literal when set", () => {
  const noPoint: Note = {
    ...n,
    id: 4,
    point: null,
    background: { color: [0.05, 0.06, 0.08] },
    status: "open",
    made: "x",
    reply: null,
    thumb: null,
  };
  const out = formatNotes([noPoint], { durationS: 20, frames: 600 });
  assert.doesNotMatch(out, /point:/);
  assert.match(out, /\n {4}background: \{ color: \[0\.05, 0\.06, 0\.08\] \}$/);

  const skyNote: Note = {
    ...noPoint,
    id: 5,
    background: { sky: { top: [0.1, 0.2, 0.4], low: [0.6, 0.7, 0.8] } },
  };
  const skyOut = formatNotes([skyNote], { durationS: 20, frames: 600 });
  assert.match(
    skyOut,
    /\n {4}background: \{ sky: \{ top: \[0\.1, 0\.2, 0\.4\], low: \[0\.6, 0\.7, 0\.8\] \} \}$/,
  );
});

test("two writers: neither note is lost", async () => {
  const d = mkdtempSync(join(tmpdir(), "notes-race-"));
  try {
    const script = [
      `import { addNote } from ${JSON.stringify(NOTES_MOD_URL)};`,
      `import { SAMPLE_NOTE } from ${JSON.stringify(HELPERS_MOD_URL)};`,
      `addNote(process.argv[1], SAMPLE_NOTE);`,
    ].join("\n");

    const runOne = () =>
      new Promise<void>((res, rej) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script, d], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stderr = "";
        child.stderr.on("data", (chunk) => {
          stderr += String(chunk);
        });
        child.on("error", rej);
        child.on("close", (code) => {
          if (code === 0) res();
          else rej(new Error(`child exited ${code}: ${stderr}`));
        });
      });

    await Promise.all(Array.from({ length: 8 }, () => runOne()));
    const notes = loadNotes(d);
    assert.equal(notes.length, 8);
    assert.deepEqual(
      notes.map((x) => x.id).sort((a, b) => a - b),
      [1, 2, 3, 4, 5, 6, 7, 8],
    );
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("review.mts notes CLI: done, reopen, json", () => {
  const d = mkdtempSync(join(tmpdir(), "notes-cli-"));
  try {
    addNote(d, n);
    addNote(d, { ...n, text: "second note" });

    const doneRes = spawnSync(
      process.execPath,
      [REVIEW_CLI, "notes", d, "--done", "1", "gaze key moved 0.3 s"],
      { encoding: "utf8" },
    );
    assert.equal(doneRes.status, 0, doneRes.stderr);

    const openJson = spawnSync(process.execPath, [REVIEW_CLI, "notes", d, "--json"], { encoding: "utf8" });
    assert.equal(openJson.status, 0, openJson.stderr);
    const openList = JSON.parse(openJson.stdout) as Note[];
    assert.deepEqual(
      openList.map((x) => x.id),
      [2],
    );

    const allJson = spawnSync(process.execPath, [REVIEW_CLI, "notes", d, "--all", "--json"], {
      encoding: "utf8",
    });
    assert.equal(allJson.status, 0, allJson.stderr);
    const allList = JSON.parse(allJson.stdout) as Note[];
    assert.equal(allList.length, 2);
    assert.equal(allList[0].status, "done");
    assert.equal(allList[0].reply, "gaze key moved 0.3 s");

    const reopenRes = spawnSync(process.execPath, [REVIEW_CLI, "notes", d, "--reopen", "1"], {
      encoding: "utf8",
    });
    assert.equal(reopenRes.status, 0, reopenRes.stderr);
    assert.equal(loadNotes(d)[0].status, "open");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("review.mts notes CLI: prints formatted notes with film length", { skip: skipMsg }, () => {
  const p = tempProject(TEST_PROJECT!, { drop: ["review"] });
  try {
    addNote(p, n);
    const res = spawnSync(process.execPath, [REVIEW_CLI, "notes", p], { encoding: "utf8" });
    assert.equal(res.status, 0, `${res.stderr}\n${res.stdout}`);
    assert.match(res.stdout, /^1 open note · film \d+\.\d{2} s, \d+ frames · review\/notes\.json\n#1 {2}0:13\.40/);
  } finally {
    removeTempProject(p);
  }
});
