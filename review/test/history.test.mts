import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mock, test } from "node:test";
import { coveredPath, HistoryConflictError, openHistory } from "../src/history.mts";

const timeout = { timeout: 20_000 };
const blocking = "src/blocking.ts";
const outside = "file changed outside the window";
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const original = "// original\r\n";

function project(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "review-history-"));
  try {
    mkdirSync(join(dir, "src/generated"), { recursive: true });
    mkdirSync(join(dir, "review"));
    writeFileSync(join(dir, blocking), original);
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const watcherFirst of [true, false]) {
  test(`window edit keeps its label and undo bytes (watcher first: ${watcherFirst})`, timeout, () => project(dir => {
    const history = openHistory(dir);
    const next = "// changed\n";
    const release = history.expectWrite(blocking, hash(next));
    try {
      writeFileSync(join(dir, blocking), next);
      if (watcherFirst) assert.equal(history.record([blocking], "outside", outside), null);
      const step = history.record([blocking], "window", "you: move cue");
      assert.equal(step?.label, "you: move cue");
      assert.deepEqual(step.files, [{ rel: blocking, before: hash(original), after: hash(next), binary: false }]);
      if (!watcherFirst) assert.equal(history.record([blocking], "outside", outside), null);
      assert.deepEqual(history.list(), [step]);
      assert.deepEqual(history.undo(), step);
      assert.equal(readFileSync(join(dir, blocking), "utf8"), original);
      assert.equal(history.record([blocking], "outside", outside), null);
      assert.throws(() => history.undo(), /nothing to undo/);
    } finally {
      release();
    }
  }));
}

test("coverage, POSIX paths, binary metadata and content-addressed storage", timeout, () => project(dir => {
  for (const rel of [blocking, "src\\nested\\item"]) assert.ok(coveredPath(rel));
  for (const rel of ["review/drafts.json", "review/notes.json", "src/generated/item","src\\generated\\item", "review/out/item", "src/../private", "/src/a"]) {
    assert.equal(coveredPath(rel), false);
  }
  const history = openHistory(dir);
  writeFileSync(join(dir, "src/generated/exposure.json"), "{}");
  assert.equal(history.record(["src/generated/exposure.json"], "outside", outside), null);
  const bytes = Buffer.from([0, 3, 255]);
  writeFileSync(join(dir, "src/image"), bytes);
  const step = history.record(["src\\image"], "outside", outside);
  assert.match(step!.label, /binary file/i);
  assert.deepEqual(step!.files, [{ rel: "src/image", before: null, after: hash(bytes), binary: true }]);
  const store = join(dir, "review/out/history");
  assert.equal(existsSync(join(store, "blobs", hash(bytes))), false);
  assert.equal(readFileSync(join(store, "blobs", hash(original)), "utf8"), original);
  assert.deepEqual(openHistory(dir).list(), [step]);
  assert.deepEqual(history.undo(), step);
  assert.deepEqual(readFileSync(join(dir, "src/image")), bytes);
}));

test("100 outside atomic saves give exactly 100 undo steps, even when a scan sees every temporary file", timeout, () => project(dir => {
  let history = openHistory(dir);
  const names = [() => `.blocking.ts.${randomUUID()}.tmp`, () => randomUUID() + ".tmp",
    () => "blocking.ts.tmp.13168.b1cf449f6eb9", () => "sedyiCAAT", () => ".blocking.ts.swp", () => "blocking.ts~"];
  for (let i = 0; i < 100; i++) {
    const temp = "src/" + names[i % names.length]();
    // Force the watcher to see the completed write before the rename, by name and by directory in turn.
    writeFileSync(join(dir, temp), String(i));
    history.record([i % 4 < 2 ? temp : "src"], "outside", outside);
    renameSync(join(dir, temp), join(dir, blocking));
    history.record(i % 4 < 2 ? [temp, blocking] : ["src"], "outside", outside);
  }
  assert.equal(history.list().length, 100);
  assert.equal(history.lastStepId(), 100);
  history = openHistory(dir);
  for (let i = 99; i >= 0; i--) {
    const step = history.undo();
    assert.deepEqual(step.files.map(f => f.rel), [blocking]);
    assert.equal(readFileSync(join(dir, blocking), "utf8"), i ? String(i - 1) : original);
  }
  assert.deepEqual(history.list(), []);
}));

test("a temporary file leaves no step, but a new .tmp file that stays can be edited and undone", timeout, () => project(dir => {
  const history = openHistory(dir);
  const rel = "src/notes.tmp";
  const path = join(dir, rel);
  writeFileSync(path, "scratch");
  assert.equal(history.record([rel], "outside", outside), null);
  unlinkSync(path);
  assert.equal(history.record(["src"], "outside", outside), null);
  assert.equal(history.lastStepId(), 0);
  writeFileSync(path, "keep");
  history.record(["src"], "outside", outside);
  history.record([rel], "outside", outside);
  assert.deepEqual(history.list().map(s => s.files.map(f => f.rel)), [[rel]]);
  writeFileSync(path, "changed");
  history.record([rel], "outside", outside);
  history.undo();
  assert.equal(readFileSync(path, "utf8"), "keep");
  history.undo();
  assert.equal(existsSync(path), false);
}));

test("undo restores the importer before deleting a new file it uses", timeout, () => project(dir => {
  const history = openHistory(dir);
  const part = "src/part.ts";
  const temp = "src/.blocking.ts.1.tmp";
  writeFileSync(join(dir, part), "export const part = 1;");
  history.observe([part]);
  writeFileSync(join(dir, temp), "scratch");
  history.observe([temp]);
  writeFileSync(join(dir, blocking), 'import "./part";');
  history.observe([blocking]);
  unlinkSync(join(dir, temp));
  history.flushNewFiles();
  assert.deepEqual(history.undo().files.map(f => f.rel), [blocking]);
  assert.equal(readFileSync(join(dir, blocking), "utf8"), original);
  assert.ok(existsSync(join(dir, part)));
  assert.deepEqual(history.undo().files.map(f => f.rel), [part]);
  assert.deepEqual(history.list(), []);
}));

test("closing a request includes persistent temporary names first seen at close", timeout, () => project(dir => {
  const history = openHistory(dir);
  const names = ["src/notes.tmp", "src/tool.lock"];
  for (const rel of names) writeFileSync(join(dir, rel), "keep");
  const { step } = history.groupAsAgent(0, "d1", "agent: done");
  history.flushNewFiles();
  assert.deepEqual(history.list(), [step]);
  assert.deepEqual(step.files.map(f => f.rel).sort(), names);
  history.undo();
  for (const rel of names) assert.equal(existsSync(join(dir, rel)), false);
}));

test("the most recent 200 steps remain individually undoable after reopening", timeout, () => project(dir => {
  let history = openHistory(dir);
  for (let n = 1; n <= 201; n++) {
    writeFileSync(join(dir, blocking), String(n));
    history.record([blocking], "outside", outside);
  }
  history = openHistory(dir);
  const last200 = history.list(200);
  assert.equal(last200.length, 200);
  for (const step of last200) assert.deepEqual(history.undo(), step);
  assert.equal(readFileSync(join(dir, blocking), "utf8"), "1");
}));

test("grouping catches a pending request close, survives restart and reopens once", timeout, () => project(dir => {
  let history = openHistory(dir);
  const request = "review/drafts.json";
  const marker = history.lastStepId();
  writeFileSync(join(dir, blocking), "first");
  history.record([blocking], "outside", outside);
  writeFileSync(join(dir, "src/other"), "keep");
  const keep = history.record(["src/other"], "window", "you: add");
  writeFileSync(join(dir, blocking), "second");
  history.record([blocking], "outside", outside);
  writeFileSync(join(dir, request), "closed");
  const { step: group, separate } = history.groupAsAgent(marker, "draft:1", "agent: request draft:1, done");
  assert.deepEqual(separate, []);
  assert.equal(group?.who, "agent");
  assert.equal(group.requestId, "draft:1");
  // The request file is not covered by the history: it is in no step.
  assert.deepEqual(group.files.map(f => f.rel), [blocking]);
  history = openHistory(dir);
  assert.deepEqual(history.list(), [group, keep]);
  const calls: string[] = [];
  history.onUndoAgent(id => {
    calls.push(id);
    writeFileSync(join(dir, request), "reopened");
  });
  assert.deepEqual(history.undo(), group);
  assert.deepEqual(calls, ["draft:1"]);
  assert.equal(history.record([request], "outside", outside), null, "the reopen is not a history step");
  assert.equal(readFileSync(join(dir, blocking), "utf8"), original);
  assert.deepEqual(history.list().at(-1), keep);
}));

test("grouping leaves the agent's writes to a file the user edited after them as their own step; the rest folds", timeout, () => project(dir => {
  let history = openHistory(dir);
  const other = "src/other.ts";
  const marker = history.lastStepId();
  writeFileSync(join(dir, blocking), "agent");
  writeFileSync(join(dir, other), "agent's own");
  const agentWrite = history.record([blocking, other], "outside", outside)!;
  writeFileSync(join(dir, blocking), "user");
  const user = history.record([blocking], "window", "you: edit")!;
  writeFileSync(join(dir, blocking), "agent again");
  history.record([blocking], "outside", outside);
  const { step, separate } = history.groupAsAgent(marker, "d1", "agent: request d1, done");
  assert.deepEqual(separate, [{ rel: blocking, steps: [agentWrite.id] }]);
  assert.deepEqual(step.files.map(f => [f.rel, f.before, f.after]), [
    [other, null, hash("agent's own")],
    [blocking, hash("user"), hash("agent again")],
  ], "a write after the user's edit still folds");
  history = openHistory(dir);
  const steps = history.list();
  assert.deepEqual(steps.map(s => [s.id, s.who]), [[step.id, "agent"], [user.id, "window"], [agentWrite.id, "outside"]]);
  assert.deepEqual(steps[2].files.map(f => f.rel), [blocking], "the split step keeps its id and only the file left out");
  history.onUndoAgent(() => {});
  history.undo();
  assert.equal(readFileSync(join(dir, blocking), "utf8"), "user");
  assert.equal(existsSync(join(dir, other)), false);
  history.undo();
  assert.equal(readFileSync(join(dir, blocking), "utf8"), "agent");
  history.undo();
  assert.equal(readFileSync(join(dir, blocking), "utf8"), original);
}));

test("multi-file undo refuses a later hand edit before restoring any file", timeout, () => project(dir => {
  const history = openHistory(dir);
  const notes = "src/second.ts";
  writeFileSync(join(dir, blocking), "saved");
  writeFileSync(join(dir, notes), "notes");
  const step = history.record([blocking, notes], "window", "you: edit");
  writeFileSync(join(dir, notes), "hand edit");
  assert.throws(() => history.undo(), HistoryConflictError);
  assert.equal(readFileSync(join(dir, blocking), "utf8"), "saved");
  assert.equal(readFileSync(join(dir, notes), "utf8"), "hand edit");
  assert.deepEqual(history.list(), [step]);
}));

test("undo recreates deleted text only while absent and deletes newly created text", timeout, () => project(dir => {
  const history = openHistory(dir);
  unlinkSync(join(dir, blocking));
  writeFileSync(join(dir, "src/second.ts"), "[]");
  history.record([blocking, "src/second.ts"], "outside", outside);
  writeFileSync(join(dir, blocking), "hand edit");
  assert.throws(() => history.undo(), HistoryConflictError);
  unlinkSync(join(dir, blocking));
  history.undo();
  assert.equal(readFileSync(join(dir, blocking), "utf8"), original);
  assert.equal(existsSync(join(dir, "src/second.ts")), false);
}));

test("a write intent preserves unseen hand edits and only suppresses the expected version", timeout, () => project(dir => {
  const history = openHistory(dir);
  writeFileSync(join(dir, blocking), "before intent");
  const release = history.expectWrite(blocking, hash("intended"));
  try {
    assert.equal(history.list(1)[0]?.files[0].after, hash("before intent"));
    writeFileSync(join(dir, blocking), "outside wins");
    assert.equal(history.record([blocking], "outside", outside)?.who, "outside");
    assert.throws(() => history.record([blocking], "window", "you: change"), HistoryConflictError);
    assert.equal(history.list().length, 2);
  } finally {
    release();
  }
}));

test("releasing an unclaimed matching write records it once", timeout, () => project(dir => {
  const history = openHistory(dir);
  const release = history.expectWrite(blocking, hash("saved"));
  try {
    writeFileSync(join(dir, blocking), "saved");
    assert.equal(history.record([blocking], "outside", outside), null);
  } finally {
    release();
  }
  assert.equal(history.list(1)[0]?.who, "outside");
  assert.equal(history.record([blocking], "outside", outside), null);
}));

test("a failed reopen leaves the agent step in place and can be retried", timeout, () => project(dir => {
  const history = openHistory(dir);
  writeFileSync(join(dir, blocking), "fitted");
  const { step } = history.groupAsAgent(0, "n7", "agent: request n7, done");
  assert.deepEqual(step?.files.map(f => f.rel), [blocking]);
  history.onUndoAgent(() => { throw new Error("reopen failed"); });
  assert.throws(() => history.undo(), /reopen failed/);
  assert.equal(readFileSync(join(dir, blocking), "utf8"), "fitted", "the film file is put back after the failed undo");
  assert.deepEqual(history.list()[0], step);
  const calls: string[] = [];
  history.onUndoAgent(id => { calls.push(id); });
  assert.deepEqual(history.undo(), step);
  assert.deepEqual(calls, ["n7"]);
  assert.equal(readFileSync(join(dir, blocking), "utf8"), original);
}));

test("a close with no film change still makes one agent step, with no files, and undo reopens through it", timeout, () => project(dir => {
  const history = openHistory(dir);
  const marker = history.lastStepId();
  const { step } = history.groupAsAgent(marker, "d1", "agent: request d1, looked");
  assert.deepEqual(step?.files, []);
  assert.equal(step?.requestId, "d1");
  assert.deepEqual(history.list(), [step]);
  const calls: string[] = [];
  history.onUndoAgent(id => { calls.push(id); });
  assert.deepEqual(history.undo(), step);
  assert.deepEqual(calls, ["d1"]);
  assert.deepEqual(history.list(), []);
  assert.throws(() => history.undo(), /nothing to undo/);
}));

test("undoing an agent step puts no step on top of the history", timeout, () => project(dir => {
  const history = openHistory(dir);
  writeFileSync(join(dir, blocking), "fitted");
  const { step } = history.groupAsAgent(0, "d1", "agent: request d1, fitted");
  history.onUndoAgent(() => { writeFileSync(join(dir, "review/drafts.json"), "reopened"); });
  const newest = history.lastStepId();
  history.undo();
  assert.equal(history.record(["src", "review/drafts.json"], "outside", outside), null);
  assert.ok(history.lastStepId() < newest, "no newer step: a retried undo of the old id is answered as already undone");
  assert.deepEqual(history.list(), []);
  void step;
}));


test("restart records offline changes together and keeps the older undo chain intact", timeout, () => project(dir => {
  const other = "src/other.ts";
  const deleted = "src/third.ts";
  writeFileSync(join(dir, deleted), "draft");
  let history = openHistory(dir);
  writeFileSync(join(dir, blocking), "B");
  writeFileSync(join(dir, other), "added");
  unlinkSync(join(dir, deleted));
  const first = history.record([blocking, other, deleted], "window", "you: edit");
  writeFileSync(join(dir, blocking), "C");
  unlinkSync(join(dir, other));
  writeFileSync(join(dir, deleted), "offline");
  history = openHistory(dir);
  const [drift, prior] = history.list();
  assert.deepEqual(prior, first);
  assert.equal(drift.who, "outside");
  assert.equal(drift.label, outside);
  assert.deepEqual(drift.files.map(f => [f.rel, f.before, f.after]), [
    [blocking, hash("B"), hash("C")], [other, hash("added"), null], [deleted, null, hash("offline")],
  ]);
  history = openHistory(dir);
  assert.deepEqual(history.list(), [drift, first]);
  writeFileSync(join(dir, blocking), "D");
  history.record([blocking], "outside", outside);
  history.undo();
  assert.equal(readFileSync(join(dir, blocking), "utf8"), "C");
  assert.deepEqual(history.undo(), drift);
  assert.equal(readFileSync(join(dir, blocking), "utf8"), "B");
  assert.equal(readFileSync(join(dir, other), "utf8"), "added");
  assert.equal(existsSync(join(dir, deleted)), false);
  assert.deepEqual(history.undo(), first);
  assert.equal(readFileSync(join(dir, blocking), "utf8"), original);
}));

test("successive mixed text and binary steps undo without checking or restoring the binary", timeout, () => project(dir => {
  const texture = "src/tex.bin";
  const history = openHistory(dir);
  for (const n of [1, 2]) {
    writeFileSync(join(dir, blocking), String(n));
    writeFileSync(join(dir, texture), Buffer.from([0, n]));
    history.record([blocking, texture], "window", "you: edit");
  }
  history.undo();
  assert.equal(readFileSync(join(dir, blocking), "utf8"), "1");
  history.undo();
  assert.equal(readFileSync(join(dir, blocking), "utf8"), original);
  assert.deepEqual(readFileSync(join(dir, texture)), Buffer.from([0, 2]));
}));

test("retention bounds the journal, appends ordinary records and collects only unreferenced blobs", timeout, () => project(dir => {
  const store = join(dir, "review/out/history");
  const journal = join(store, "steps.jsonl");
  const linked = join(dir, "journal-link");
  const stored = (value: string) => existsSync(join(store, "blobs", hash(value)));
  writeFileSync(join(dir, "src/still.ts"), original);
  const history = openHistory(dir);
  const record = (text: string) => {
    writeFileSync(join(dir, blocking), text);
    history.record([blocking], "outside", outside);
  };
  record("1");
  const prefix = readFileSync(journal);
  linkSync(journal, linked);
  record("2");
  const appended = readFileSync(journal);
  assert.ok(appended.length > prefix.length);
  assert.deepEqual(appended.subarray(0, prefix.length), prefix);
  assert.deepEqual(readFileSync(linked), appended, "append to the same journal file");
  unlinkSync(linked);
  for (let n = 3; n <= 505; n++) record(String(n));
  const retained = history.list();
  assert.ok(retained.length >= 200 && retained.length <= 500);
  assert.deepEqual(readFileSync(journal, "utf8").trimEnd().split("\n").map(line => JSON.parse(line)), retained.slice().reverse());
  assert.equal(stored("1"), false);
  assert.equal(stored(original), true, "another file still has this baseline");
  assert.ok(existsSync(join(store, "blobs", retained.at(-1)!.files[0].before!)));
  history.undo();
  assert.equal(stored("505"), false, "an undone version is unreferenced");
  assert.equal(stored("504"), true);
}));

test("step ids survive undo and restart so a saved agent boundary still selects new writes", timeout, () => project(dir => {
  let history = openHistory(dir);
  writeFileSync(join(dir, blocking), "mark");
  history.record([blocking], "window", "you: edit");
  const takenAt = history.lastStepId();
  history.undo();
  history = openHistory(dir);
  writeFileSync(join(dir, blocking), "agent");
  const step = history.record([blocking], "outside", outside);
  assert.ok(step && step.id > takenAt);
  assert.equal(history.groupAsAgent(takenAt, "n1", "agent: request n1").step.files[0].after, hash("agent"));
}));

test("a damaged journal warns once, preserves valid steps and accepts new records", timeout, t => project(dir => {
  const warnings = t.mock.method(console, "warn", () => {});
  const journal = join(dir, "review/out/history/steps.jsonl");
  let history = openHistory(dir);
  writeFileSync(join(dir, blocking), "one");
  const first = history.record([blocking], "outside", outside);
  appendFileSync(journal, "null\ninvalid\n");
  writeFileSync(join(dir, blocking), "two");
  const second = history.record([blocking], "outside", outside);
  appendFileSync(journal, '{"id":');
  history = openHistory(dir);
  assert.equal(warnings.mock.callCount(), 1);
  assert.deepEqual(history.list(), [second, first]);
  writeFileSync(join(dir, blocking), "three");
  const third = history.record([blocking], "outside", outside);
  history = openHistory(dir);
  assert.equal(warnings.mock.callCount(), 1);
  assert.deepEqual(history.list(), [third, second, first]);
  history.undo();
  assert.equal(readFileSync(join(dir, blocking), "utf8"), "two");
}));

test("grouping leaves out files created and deleted inside the request (null → null) and leaves no empty outside step; undo still works", timeout, () => project(dir => {
  const history = openHistory(dir);
  const marker = history.lastStepId();
  // Edit writes a temp file and renames it over the file; sed -i writes its own temp file (no extension) and renames it too
  const editTemp = "src/blocking.ts.tmp.13168.b1cf449f6eb9";
  writeFileSync(join(dir, editTemp), "edited");
  history.record(["src"], "outside", outside);
  renameSync(join(dir, editTemp), join(dir, blocking));
  history.record(["src"], "outside", outside);
  writeFileSync(join(dir, "src/sedyiCAAT"), "edited, sed");
  history.record(["src"], "outside", outside);
  renameSync(join(dir, "src/sedyiCAAT"), join(dir, blocking));
  history.record(["src"], "outside", outside);
  // gfx-add's lock file comes and goes
  writeFileSync(join(dir, "src/gfxItems.ts.gfx-add.lock"), "1234");
  history.record(["src"], "outside", outside);
  unlinkSync(join(dir, "src/gfxItems.ts.gfx-add.lock"));
  history.record(["src"], "outside", outside);
  assert.deepEqual(history.list().map(s => s.files.map(f => f.rel)), [[blocking], [blocking]]);
  // A real file added and later removed still needs folding when the request closes.
  writeFileSync(join(dir, "src/unused.ts"), "unused");
  history.record(["src"], "outside", outside);
  unlinkSync(join(dir, "src/unused.ts"));
  history.record(["src"], "outside", outside);
  assert.equal(history.list().length, 4);
  const { step, separate } = history.groupAsAgent(marker, "d1", "agent: request d1, done");
  assert.deepEqual(separate, []);
  assert.deepEqual(step.files.map(f => [f.rel, f.before, f.after]), [[blocking, hash(original), hash("edited, sed")]]);
  assert.deepEqual(history.list(), [step], "every outside step folded; none is left, empty or not");
  history.onUndoAgent(() => {});
  assert.deepEqual(history.undo(), step);
  assert.equal(readFileSync(join(dir, blocking), "utf8"), original);
}));

test("with a user edit in the request, the agent's earlier write stays separate and a temp file is still left out", timeout, () => project(dir => {
  let history = openHistory(dir);
  const marker = history.lastStepId();
  writeFileSync(join(dir, blocking), "agent");
  const agentWrite = history.record([blocking], "outside", outside)!;
  writeFileSync(join(dir, "src/sed7h6PRc"), "agent");
  history.record(["src"], "outside", outside);
  writeFileSync(join(dir, blocking), "user");
  const user = history.record([blocking], "window", "you: edit")!;
  unlinkSync(join(dir, "src/sed7h6PRc"));
  history.record(["src"], "outside", outside);
  const { step, separate } = history.groupAsAgent(marker, "d1", "agent: request d1, done");
  assert.deepEqual(separate, [{ rel: blocking, steps: [agentWrite.id] }]);
  assert.deepEqual(step.files, [], "the temp file is not in the agent step");
  history = openHistory(dir);
  const steps = history.list();
  assert.deepEqual(steps.map(s => [s.id, s.who]), [[step.id, "agent"], [user.id, "window"], [agentWrite.id, "outside"]]);
  assert.ok(steps.every(s => s.who !== "outside" || s.files.length > 0), "no empty outside step");
  history.onUndoAgent(() => {});
  history.undo();
  assert.equal(readFileSync(join(dir, blocking), "utf8"), "user");
  history.undo();
  assert.equal(readFileSync(join(dir, blocking), "utf8"), "agent");
  history.undo();
  assert.equal(readFileSync(join(dir, blocking), "utf8"), original);
  assert.equal(existsSync(join(dir, "src/sed7h6PRc")), false);
}));

test("grouping folds the own edits of every caller it is given (an adopted request's earlier taker) and no one else's", timeout, () => project(dir => {
  const history = openHistory(dir);
  const marker = history.lastStepId();
  writeFileSync(join(dir, blocking), "a");
  history.record([blocking], "agent", "agent: a", null, "agent-a");
  writeFileSync(join(dir, "src/other"), "x");
  const x = history.record(["src/other"], "agent", "agent: x", null, "agent-x")!;
  writeFileSync(join(dir, "src/third"), "b");
  history.record(["src/third"], "agent", "agent: b", null, "agent-b");
  const { step, separate } = history.groupAsAgent(marker, "d1", "agent: request d1, done", ["agent-b", "agent-a"]);
  assert.deepEqual(separate, []);
  assert.deepEqual(step.files.map(f => f.rel).sort(), [blocking, "src/third"]);
  assert.deepEqual(history.list().map(s => s.id), [step.id, x.id], "the unrelated caller's edit stays its own step");
}));

test("a close still folds a binary file whose step the user undid in between (binaries are never restored, so their chain has a gap)", timeout, () => project(dir => {
  const sign = "src/sign.png";
  const history = openHistory(dir);
  const marker = history.lastStepId();
  writeFileSync(join(dir, sign), Buffer.from([0, 1]));
  history.record([sign], "outside", outside);
  writeFileSync(join(dir, sign), Buffer.from([0, 2]));
  history.record([sign], "outside", outside);
  history.undo(); // skips the binary: the file stays [0, 2] while its step leaves the journal
  writeFileSync(join(dir, sign), Buffer.from([0, 3]));
  history.record([sign], "outside", outside);
  const { step } = history.groupAsAgent(marker, "d1", "agent: request d1, done");
  assert.deepEqual(step.files, [{ rel: sign, before: null, after: hash(Buffer.from([0, 3])), binary: true }]);
}));

test("on Windows a case-only rename under src/ is no change: no step, and the step below it still undoes", { ...timeout, skip: process.platform === "win32" ? false : "the history maps letter case on Windows only" }, () => project(dir => {
  const history = openHistory(dir);
  writeFileSync(join(dir, "src/Foo.ts"), "foo");
  const made = history.record(["src/Foo.ts"], "window", "you: add Foo");
  renameSync(join(dir, "src/Foo.ts"), join(dir, "src/foo.ts"));
  // a full scan, as at every take and close, lists the new name
  assert.equal(history.record(["src"], "outside", outside), null, "no delete-and-create step");
  assert.deepEqual(history.list().at(-1), made);
  assert.deepEqual(history.undo(), made, "the step below undoes (the file system finds the renamed file)");
  assert.equal(existsSync(join(dir, "src/foo.ts")), false);
}));

test("a journal write retries while Windows holds the file for a moment (EPERM), as film writes do", timeout, () => project(dir => {
  const history = openHistory(dir);
  const realRename = fs.renameSync;
  let refused = 0;
  const renames = mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to).endsWith("last-id") && refused < 2) {
      refused++;
      throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    }
    return realRename(from, to);
  });
  syncBuiltinESMExports();
  try {
    writeFileSync(join(dir, blocking), "next");
    const step = history.record([blocking], "window", "you: edit");
    assert.equal(step?.label, "you: edit");
    assert.equal(refused, 2, "refused twice, then saved");
    assert.deepEqual(history.list().at(-1), step);
  } finally {
    renames.mock.restore();
    syncBuiltinESMExports();
  }
}));

test("a file or folder that goes away while the history reads it counts as absent, and the other changes are kept", timeout, t => project(dir => {
  const history = openHistory(dir);
  // An edit's temp file is renamed over the film file between the scan's look at it and its read
  const temp = join(dir, "src/.blocking.ts.1.tmp");
  const gone = join(dir, "src/gone");
  writeFileSync(temp, "edited");
  mkdirSync(gone);
  const { readFileSync: read, readdirSync: list } = fs;
  t.mock.method(fs, "readFileSync", (...args: Parameters<typeof read>) => {
    if (args[0] === temp && existsSync(temp)) renameSync(temp, join(dir, blocking));
    return read(...args);
  });
  t.mock.method(fs, "readdirSync", ((...args: Parameters<typeof list>) => {
    if (args[0] === gone) rmSync(gone, { recursive: true, force: true });
    return list(...args);
  }) as typeof list);
  syncBuiltinESMExports();
  try {
    assert.equal(history.record(["src/.blocking.ts.1.tmp"], "outside", outside), null);
    const step = history.record(["src"], "outside", outside)!;
    assert.deepEqual(step.files.map(f => [f.rel, f.before, f.after]), [[blocking, hash(original), hash("edited")]]);
    assert.equal(existsSync(gone), false, "the folder went away during the scan");
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
}));
