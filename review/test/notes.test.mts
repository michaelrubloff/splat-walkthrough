import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  addNote,
  checkNewNote,
  checkNotePatch,
  checkNoteThumb,
  deleteNote,
  formatNotes,
  loadNotes,
  mutateNotes,
  updateNote,
  type Note,
} from "../src/notes.mts";
import { DEAD_PID, SAMPLE_NOTE as n, SLOW, TEST_PROJECT, WAIT_MS, removeTempProject, tempProject } from "./helpers.mts";

const REVIEW_CLI = resolve(import.meta.dirname, "..", "review.mts");
const NOTES_MOD_URL = pathToFileURL(resolve(import.meta.dirname, "..", "src", "notes.mts")).href;
const HELPERS_MOD_URL = pathToFileURL(resolve(import.meta.dirname, "helpers.mts")).href;
const TEST_TIMEOUT = SLOW;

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
      "    > look left sooner",
      "    lens u -2.10 v 5.20 y 3.40 · looking yaw 172 pitch -8 at below · 1.50 m/s",
      "    walk: walk 1.50 m/s · effects: snow · graphics: ticker",
      "    point: u 1.60 v 5.30 y 1.00",
    ].join("\n"),
  );
});

test("formatNotes: prefixes every line of note text with > so it cannot look like a field line", () => {
  const note: Note = {
    ...n,
    id: 7,
    text: "first line\nreply: not a reply\npoint: not a point\nbackground: { color: [1, 0, 0] }",
    status: "open",
    made: "x",
    reply: "real reply",
    thumb: null,
  };
  assert.equal(
    formatNotes([note], { durationS: 20, frames: 600 }),
    [
      "1 open note · film 20.00 s, 600 frames · review/notes.json",
      "#7  0:13.40  frame 402  open",
      "    > first line",
      "    > reply: not a reply",
      "    > point: not a point",
      "    > background: { color: [1, 0, 0] }",
      "    reply: real reply",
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
  const allOut = formatNotes([done], { durationS: 20, frames: 600 }, { all: true });
  assert.equal(allOut.split("\n")[0], "0 open notes · film 20.00 s, 600 frames · review/notes.json");
  assert.match(allOut, /#1 {2}0:13\.40 {2}frame 402 {2}done\n {4}> look left sooner\n {4}reply: fixed/);
  assert.match(
    formatNotes([late], { durationS: 20, frames: 600 }),
    /#2 {2}0:25\.00 {2}frame 750 {2}open {2}\(past the end of the film\)/,
  );
  const noFilmOut = formatNotes([late], null);
  assert.equal(noFilmOut.split("\n")[0], "1 open note · review/notes.json");
  assert.doesNotMatch(noFilmOut, /past the end/);
  assert.equal(formatNotes([], null), "0 open notes · review/notes.json");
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

test("formatNotes: prints dist on the point line when present and keeps old format without dist", () => {
  const withDist: Note = {
    ...n,
    id: 6,
    point: { u: 0.53, v: 0.65, y: 0.69, world: [0.53, 0.69, 0.65], dist: 2.0 },
    status: "open",
    made: "x",
    reply: null,
    thumb: null,
  };
  const outWithDist = formatNotes([withDist], { durationS: 20, frames: 600 });
  assert.match(outWithDist, /\n {4}point: u 0\.53 v 0\.65 y 0\.69 · 2\.0 m from the lens$/);

  const withoutDist: Note = {
    ...withDist,
    point: { u: 0.53, v: 0.65, y: 0.69, world: [0.53, 0.69, 0.65] },
  };
  const outWithoutDist = formatNotes([withoutDist], { durationS: 20, frames: 600 });
  assert.match(outWithoutDist, /\n {4}point: u 0\.53 v 0\.65 y 0\.69$/);
});

test("two writers: neither note is lost", TEST_TIMEOUT, async (t) => {
  const d = mkdtempSync(join(tmpdir(), "notes-race-"));
  const children: ReturnType<typeof spawn>[] = [];
  t.after(() => {
    for (const c of children) {
      if (c.exitCode === null && c.signalCode === null) {
        try {
          c.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }
    rmSync(d, { recursive: true, force: true });
  });
  const script = [
    `import { addNote } from ${JSON.stringify(NOTES_MOD_URL)};`,
    `import { SAMPLE_NOTE } from ${JSON.stringify(HELPERS_MOD_URL)};`,
    // A writer that waited its 2 s for the others is told so, and has written nothing: it asks again, as its user would.
    `const end = performance.now() + ${WAIT_MS};`,
    `for (;;) try { addNote(process.argv[1], SAMPLE_NOTE); break; } catch (err) {`,
    `  if (!/another process is writing/.test(err.message) || performance.now() > end) throw err;`,
    `}`,
  ].join("\n");

  const runOne = () =>
    new Promise<void>((res, rej) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script, d], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.push(child);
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
  assert.equal(existsSync(join(d, "review", "notes.lock")), false);
});

test("stale lock: dead pid is cleared; live pid throws", TEST_TIMEOUT, () => {
  const d = mkdtempSync(join(tmpdir(), "notes-lock-"));
  const lockPath = join(d, "review", "notes.lock");
  try {
    mkdirSync(join(d, "review"), { recursive: true });
    assert.throws(() => process.kill(DEAD_PID, 0), { code: "ESRCH" });

    writeFileSync(lockPath, `${DEAD_PID}\n`, "utf8");
    const added = addNote(d, n);
    assert.equal(added.id, 1);
    assert.equal(existsSync(lockPath), false);

    writeFileSync(lockPath, `${process.pid}\n`, "utf8");
    assert.throws(
      () => addNote(d, n),
      /another process is writing review\/notes\.json; if none is, delete review\/notes\.lock/,
    );
  } finally {
    rmSync(lockPath, { force: true });
    rmSync(d, { recursive: true, force: true });
  }
});

test("damaged or non-notes file throws and leaves the file unchanged", () => {
  const cases: { text: string; pattern: RegExp }[] = [
    { text: "not json", pattern: /review\/notes\.json is damaged: fix it or move it away/ },
    { text: "{}", pattern: /review\/notes\.json is not a notes file: fix it or move it away/ },
    { text: "null", pattern: /review\/notes\.json is not a notes file: fix it or move it away/ },
    {
      text: '{"format":"splat-walkthrough-notes","version":1,"notes":{}}',
      pattern: /review\/notes\.json is not a notes file: fix it or move it away/,
    },
    {
      text: '{"format":"splat-walkthrough-notes","version":1,"notes":[{"id":"bad"}]}',
      pattern: /review\/notes\.json is not a notes file: fix it or move it away/,
    },
  ];
  for (const c of cases) {
    const d = mkdtempSync(join(tmpdir(), "notes-bad-"));
    try {
      const notesPath = join(d, "review", "notes.json");
      mkdirSync(join(d, "review"), { recursive: true });
      writeFileSync(notesPath, c.text, "utf8");
      assert.throws(() => addNote(d, n), c.pattern);
      assert.equal(readFileSync(notesPath, "utf8"), c.text);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }
});

test("review.mts notes CLI: done, reopen, json", TEST_TIMEOUT, () => {
  const d = mkdtempSync(join(tmpdir(), "notes-cli-"));
  try {
    mkdirSync(join(d, "src"), { recursive: true });
    writeFileSync(join(d, "src", "motion.ts"), "", "utf8");
    addNote(d, n);
    addNote(d, { ...n, text: "second note" });

    const doneRes = spawnSync(
      process.execPath,
      [REVIEW_CLI, "notes", d, "--done", "1", "gaze key moved 0.3 s"],
      { encoding: "utf8", timeout: WAIT_MS },
    );
    assert.equal(doneRes.status, 0, doneRes.stderr);

    const openJson = spawnSync(process.execPath, [REVIEW_CLI, "notes", d, "--json"], {
      encoding: "utf8",
      timeout: WAIT_MS,
    });
    assert.equal(openJson.status, 0, openJson.stderr);
    const openList = JSON.parse(openJson.stdout) as Note[];
    assert.deepEqual(
      openList.map((x) => x.id),
      [2],
    );

    const allJson = spawnSync(process.execPath, [REVIEW_CLI, "notes", d, "--all", "--json"], {
      encoding: "utf8",
      timeout: WAIT_MS,
    });
    assert.equal(allJson.status, 0, allJson.stderr);
    const allList = JSON.parse(allJson.stdout) as Note[];
    assert.equal(allList.length, 2);
    assert.equal(allList[0].status, "done");
    assert.equal(allList[0].reply, "gaze key moved 0.3 s");

    const reopenRes = spawnSync(process.execPath, [REVIEW_CLI, "notes", d, "--reopen", "1"], {
      encoding: "utf8",
      timeout: WAIT_MS,
    });
    assert.equal(reopenRes.status, 0, reopenRes.stderr);
    assert.equal(loadNotes(d)[0].status, "open");

    const badIdRes = spawnSync(process.execPath, [REVIEW_CLI, "notes", d, "--done", "99"], {
      encoding: "utf8",
      timeout: WAIT_MS,
    });
    assert.equal(badIdRes.status, 1);
    assert.equal(badIdRes.stderr.trim(), "notes: no note 99");
    assert.equal(
      badIdRes.stderr.split(/\r?\n/).some((line) => line.startsWith("    at ")),
      false,
    );
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("review.mts notes --reopen starts a new round for a note an agent took, as the page's Reopen does: takenAt moves to the history's newest step id and earlier takers are dropped", TEST_TIMEOUT, () => {
  const d = mkdtempSync(join(tmpdir(), "notes-cli-round-"));
  try {
    mkdirSync(join(d, "src"), { recursive: true });
    writeFileSync(join(d, "src", "motion.ts"), "", "utf8");
    addNote(d, n);
    addNote(d, { ...n, text: "never taken" });
    updateNote(d, 1, { status: "done", reply: "did it", stage: "taken", takenBy: "agent-b", takenAt: 3 });
    mutateNotes(d, (notes) => {
      notes[0].takenFrom = [{ caller: "agent-a", until: 4 }];
      return { save: true, value: undefined };
    });
    updateNote(d, 2, { status: "done" });
    mkdirSync(join(d, "review", "out", "history"), { recursive: true });
    writeFileSync(join(d, "review", "out", "history", "last-id"), "12", "utf8");
    for (const id of ["1", "2"]) {
      const res = spawnSync(process.execPath, [REVIEW_CLI, "notes", d, "--reopen", id], { encoding: "utf8", timeout: WAIT_MS });
      assert.equal(res.status, 0, res.stderr);
    }
    const [taken, never] = loadNotes(d);
    assert.deepEqual([taken.status, taken.stage, taken.takenBy, taken.takenAt, taken.reply], ["open", "taken", "agent-b", 12, "did it"]);
    assert.equal("takenFrom" in taken, false);
    assert.deepEqual([never.status, never.takenAt ?? null], ["open", null], "a note no agent took has no round to start");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("review.mts notes CLI: rejects missing folder or non-project folder without creating anything", TEST_TIMEOUT, () => {
  const parent = mkdtempSync(join(tmpdir(), "notes-notproj-"));
  const missing = join(parent, "does-not-exist");
  try {
    const missingRes = spawnSync(
      process.execPath,
      [REVIEW_CLI, "notes", missing, "--done", "1", "x"],
      { encoding: "utf8", timeout: WAIT_MS },
    );
    assert.equal(missingRes.status, 1);
    assert.equal(missingRes.stderr.trim(), `notes: ${resolve(missing)} is not a film project`);
    assert.equal(existsSync(missing), false);

    const noMotionRes = spawnSync(process.execPath, [REVIEW_CLI, "notes", parent], {
      encoding: "utf8",
      timeout: WAIT_MS,
    });
    assert.equal(noMotionRes.status, 1);
    assert.equal(noMotionRes.stderr.trim(), `notes: ${resolve(parent)} is not a film project`);
    assert.equal(existsSync(join(parent, "review")), false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("review.mts notes CLI: lists notes when the film does not build", TEST_TIMEOUT, () => {
  const d = mkdtempSync(join(tmpdir(), "notes-broken-"));
  try {
    mkdirSync(join(d, "src"), { recursive: true });
    writeFileSync(join(d, "src", "motion.ts"), "export const X = ;\n", "utf8");
    addNote(d, n);
    const res = spawnSync(process.execPath, [REVIEW_CLI, "notes", d], { encoding: "utf8", timeout: WAIT_MS });
    assert.equal(res.status, 0, `${res.stderr}\n${res.stdout}`);
    const errLines = res.stderr.trim().split(/\r?\n/);
    assert.equal(errLines.length, 1);
    assert.match(errLines[0], /^the film does not build, so its length is not known: .+/);
    assert.match(res.stdout, /^1 open note · review\/notes\.json\n#1 {2}0:13\.40/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("checkNewNote, checkNoteThumb and checkNotePatch validate inputs", () => {
  const ok = checkNewNote(n);
  assert.equal(ok.frame, n.frame);
  assert.equal("dist" in (ok.point as object), false);
  const okWithDist = checkNewNote({
    ...n,
    point: { ...n.point!, dist: 2.0 },
  });
  assert.equal(okWithDist.point?.dist, 2.0);
  assert.throws(() => checkNewNote({ ...n, point: { ...n.point!, dist: Number.NaN } }), /dist|point/i);
  assert.throws(() => checkNewNote({ ...n, point: { ...n.point!, dist: Infinity } }), /dist|point/i);
  assert.throws(() => checkNewNote({ ...n, point: { ...n.point!, dist: "2.0" } }), /dist|point/i);
  assert.throws(() => checkNewNote({ ...n, point: { ...n.point!, dist: null } }), /dist|point/i);
  assert.throws(() => checkNewNote({ ...n, text: "a".repeat(4001) }), /4000/);
  assert.throws(() => checkNewNote({ ...n, t: Number.NaN }), /finite/);
  const missingActive = { ...n } as Record<string, unknown>;
  delete missingActive.active;
  assert.throws(() => checkNewNote(missingActive), /active/);
  assert.throws(() => checkNewNote({ ...n, background: { color: [1, 2] } }), /background/);

  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  assert.deepEqual(checkNoteThumb(jpeg.toString("base64")), new Uint8Array(jpeg));
  assert.equal(checkNoteThumb(undefined), undefined);
  assert.throws(() => checkNoteThumb(Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64")), /JPEG/i);
  assert.throws(() => checkNoteThumb(""), /JPEG/i);

  assert.deepEqual(checkNotePatch({ status: "done", reply: null }), { status: "done", reply: null });
  assert.throws(() => checkNotePatch({ status: "x" }), /status/);
  assert.throws(() => checkNotePatch({ made: "2026-01-01" }), /unknown patch field/);
});

test("review.mts notes CLI: prints formatted notes with film length", TEST_TIMEOUT, () => {
  const p = tempProject(TEST_PROJECT, { drop: ["review"] });
  try {
    addNote(p, n);
    const res = spawnSync(process.execPath, [REVIEW_CLI, "notes", p], { encoding: "utf8", timeout: WAIT_MS });
    assert.equal(res.status, 0, `${res.stderr}\n${res.stdout}`);
    assert.match(res.stdout, /^1 open note · film \d+\.\d{2} s, \d+ frames · review\/notes\.json\n#1 {2}0:13\.40/);
  } finally {
    removeTempProject(p);
  }
});

test("provisional notes keep their frame and text without reporting measured coordinates or speed", TEST_TIMEOUT, t=>{
  const dir=mkdtempSync(join(tmpdir(),"notes-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const note=addNote(dir,checkNewNote({...n,provisional:true}));
  assert.equal(note.point,null);
  const text=formatNotes(loadNotes(dir),null);
  assert.match(text,/frame 402/);
  assert.match(text,/look left sooner/);
  assert.match(text,/Provisional view/);
  assert.doesNotMatch(text,/m\/s|lens u|point:/);
});
