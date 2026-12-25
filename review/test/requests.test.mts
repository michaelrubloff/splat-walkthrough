import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  addDraft,
  deleteDraft,
  loadDrafts,
  mutateDrafts,
  updateDraft,
  withDraftsLock,
  type NewDraft,
} from "../src/drafts.mts";
import { openHistory, outsideLabel } from "../src/history.mts";
import { addNote, formatNotes, loadNotes, updateNote, type Note } from "../src/notes.mts";
import {
  close,
  closeRequest,
  giveBack,
  listRequests,
  reopen,
  submit,
  takeNext,
  takeRequest,
  withdraw,
  type Request,
  type RequestHistory,
} from "../src/requests.mts";
import { DEAD_PID, SAMPLE_NOTE, SLOW, WAIT_MS } from "./helpers.mts";

const TEST_TIMEOUT = SLOW;
const DRAFTS_MOD_URL = pathToFileURL(resolve(import.meta.dirname, "..", "src", "drafts.mts")).href;

const SAMPLE_DRAFT: NewDraft = {
  item: { group: "Effects", id: "dissolve", name: "Dissolve" },
  cue: { kind: "dissolve", at: 2, from: [2, 0, 3], speed: 4, reach: 12, back: 7 },
  text: "dissolve from the doorway",
  t: 2,
  frame: 60,
  anchor: { a: ["arr", 1], o: 0.5 },
  where: SAMPLE_NOTE.where,
  point: SAMPLE_NOTE.point,
  active: SAMPLE_NOTE.active,
};

type GroupCall = { sinceStepId: number; requestId: string; label: string };

const makeFakeHistory = (initialStepId = 10) => {
  let stepId = initialStepId;
  const calls: GroupCall[] = [];
  const history: RequestHistory = {
    lastStepId: () => stepId,
    groupAsAgent: (sinceStepId: number, requestId: string, label: string) => {
      calls.push({ sinceStepId, requestId, label });
    },
  };
  return {
    history,
    calls,
    setStepId: (n: number) => {
      stepId = n;
    },
  };
};

test("draft lifecycle: draft -> submitted -> taken -> done -> reopen", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-lifecycle-"));
  try {
    const fake = makeFakeHistory(7);
    const created = addDraft(dir, SAMPLE_DRAFT);
    assert.equal(created.id, 1);
    assert.equal(created.status, "open");
    assert.equal(created.stage, "draft");
    assert.equal(created.takenBy, null);
    assert.equal(created.takenAt, null);
    assert.equal(created.reply, null);

    // Editable while in draft stage
    const edited = updateDraft(dir, created.id, { text: "slower dissolve", t: 3.5 });
    assert.equal(edited.text, "slower dissolve");
    assert.equal(edited.t, 3.5);

    // Submit transitions draft -> submitted
    const submitted = submit(dir);
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].id, "d1");
    assert.equal(submitted[0].kind, "draft");
    assert.equal(submitted[0].stage, "submitted");
    assert.equal(submitted[0].status, "open");

    // Cannot edit once submitted
    assert.throws(() => updateDraft(dir, created.id, { text: "nope" }), /submitted/i);

    // Withdraw brings it back to draft and makes it editable again
    const withdrawn = withdraw(dir, "d1");
    assert.equal(withdrawn.stage, "draft");
    assert.equal(updateDraft(dir, created.id, { text: "adjusted after withdraw" }).text, "adjusted after withdraw");

    // Re-submit specific id, then takeNext
    submit(dir, ["d1"]);
    fake.setStepId(12);
    const taken = takeNext(dir, fake.history, "caller-a");
    assert.ok(!("none" in taken));
    assert.equal(taken.id, "d1");
    assert.equal(taken.stage, "taken");
    assert.equal(taken.status, "open");
    assert.equal(loadDrafts(dir)[0].takenBy, "caller-a");
    assert.equal(loadDrafts(dir)[0].takenAt, 12);

    // updateDraft on a taken draft throws
    assert.throws(() => updateDraft(dir, created.id, { text: "cant edit" }), /taken/i);
    // withdraw on a taken draft throws
    assert.throws(() => withdraw(dir, "d1"), /taken/i);

    // Close transitions to done and groups agent history
    fake.setStepId(15);
    const closed = close(dir, fake.history, "d1", "caller-a", "dissolve added\nsecond line detail");
    assert.equal(closed.status, "done");
    assert.equal(closed.reply, "dissolve added\nsecond line detail");
    assert.deepEqual(fake.calls, [
      { sinceStepId: 12, requestId: "d1", label: "agent: request d1, dissolve added" },
    ]);

    // Close twice with the same reply is fine and does not re-group history
    const closedAgain = close(dir, fake.history, "d1", "caller-a", "dissolve added\nsecond line detail");
    assert.equal(closedAgain.status, "done");
    assert.equal(fake.calls.length, 1);

    // Close with a different reply throws
    assert.throws(() => close(dir, fake.history, "d1", "caller-a", "different reply"), /done|reply/i);

    // Reopen brings it back to draft & open, editable again
    const reopened = reopen(dir, "d1");
    assert.equal(reopened.status, "open");
    assert.equal(reopened.stage, "draft");
    assert.equal(updateDraft(dir, created.id, { text: "edited after reopen" }).text, "edited after reopen");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("takeNext: same caller gets same request; another caller gets next; giveBack returns to submitted", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-takenext-"));
  try {
    const fake = makeFakeHistory(1);
    addDraft(dir, { ...SAMPLE_DRAFT, text: "first" });
    addDraft(dir, { ...SAMPLE_DRAFT, text: "second" });
    submit(dir);

    fake.setStepId(5);
    const r1 = takeNext(dir, fake.history, "agent-1");
    assert.ok(!("none" in r1));
    assert.equal(r1.id, "d1");

    // Calling takeNext twice by same caller returns the same request and preserves takenAt
    fake.setStepId(99);
    const r1Again = takeNext(dir, fake.history, "agent-1");
    assert.ok(!("none" in r1Again));
    assert.equal(r1Again.id, "d1");
    assert.equal(loadDrafts(dir).find((d) => d.id === 1)?.takenAt, 5);

    // Calling takeNext by another caller returns the next request
    fake.setStepId(10);
    const r2 = takeNext(dir, fake.history, "agent-2");
    assert.ok(!("none" in r2));
    assert.equal(r2.id, "d2");
    assert.equal(loadDrafts(dir).find((d) => d.id === 2)?.takenAt, 10);

    // Another caller trying to close agent-1's request fails
    assert.throws(() => close(dir, fake.history, "d1", "agent-2", "hijack"), /caller|taken/i);

    // Third caller sees nothing submitted and 0 unsent
    const r3 = takeNext(dir, fake.history, "agent-3");
    assert.deepEqual(r3, { none: true, unsent: 0 });

    // giveBack returns d1 to submitted so agent-3 can take it
    const returned = giveBack(dir, "d1");
    assert.equal(returned.stage, "submitted");
    fake.setStepId(20);
    const r3After = takeNext(dir, fake.history, "agent-3");
    assert.ok(!("none" in r3After));
    assert.equal(r3After.id, "d1");
    assert.equal(loadDrafts(dir).find((d) => d.id === 1)?.takenBy, "agent-3");
    assert.equal(loadDrafts(dir).find((d) => d.id === 1)?.takenAt, 20);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("takeNext with only unsent drafts returns { none: true, unsent: 2 }", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-unsent-"));
  try {
    const fake = makeFakeHistory(1);
    addDraft(dir, { ...SAMPLE_DRAFT, text: "draft one" });
    addDraft(dir, { ...SAMPLE_DRAFT, item: null, cue: null, text: "@make it brighter" });
    const res = takeNext(dir, fake.history, "agent-1");
    assert.deepEqual(res, { none: true, unsent: 2 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("notes without stage list as submitted and work through takeNext and close", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-legacy-notes-"));
  try {
    const reviewDir = join(dir, "review");
    mkdirSync(reviewDir, { recursive: true });
    // Pre-version notes.json without stage/takenBy/takenAt fields
    const legacyDoc = {
      format: "splat-walkthrough-notes",
      version: 1,
      nextId: 2,
      notes: [
        {
          ...SAMPLE_NOTE,
          id: 1,
          status: "open",
          thumb: null,
          made: "2026-12-01T10:00:00.000Z",
          reply: null,
        },
      ],
    };
    writeFileSync(join(reviewDir, "notes.json"), `${JSON.stringify(legacyDoc, null, 2)}\n`, "utf8");

    const list = listRequests(dir);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "n1");
    assert.equal(list[0].kind, "note");
    assert.equal(list[0].stage, "submitted");
    assert.equal(list[0].status, "open");
    assert.equal(list[0].item, null);
    assert.equal(list[0].cue, null);
    assert.equal(list[0].anchor, null);

    // Can be taken directly without calling submit
    const fake = makeFakeHistory(3);
    const taken = takeNext(dir, fake.history, "agent-1");
    assert.ok(!("none" in taken));
    assert.equal(taken.id, "n1");
    assert.equal(taken.stage, "taken");
    assert.equal(loadNotes(dir)[0].takenBy, "agent-1");
    assert.equal(loadNotes(dir)[0].takenAt, 3);

    // Close updates note and groups history
    const closed = close(dir, fake.history, "n1", "agent-1", "adjusted look timing");
    assert.equal(closed.status, "done");
    assert.equal(closed.reply, "adjusted look timing");
    assert.deepEqual(fake.calls, [
      { sinceStepId: 3, requestId: "n1", label: "agent: request n1, adjusted look timing" },
    ]);
    assert.equal(loadNotes(dir)[0].status, "done");
    assert.equal(loadNotes(dir)[0].reply, "adjusted look timing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("new notes start as draft and submit moves both drafts and notes", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-new-note-"));
  try {
    const fake = makeFakeHistory(4);
    const note = addNote(dir, SAMPLE_NOTE);
    const draft = addDraft(dir, SAMPLE_DRAFT);
    assert.equal(note.stage, "draft");
    assert.equal(draft.stage, "draft");

    // Both count as unsent before submit
    assert.deepEqual(takeNext(dir, fake.history, "agent-1"), { none: true, unsent: 2 });

    const submitted = submit(dir);
    assert.equal(submitted.length, 2);
    assert.deepEqual(
      submitted.map((r) => r.id).sort(),
      ["d1", "n1"],
    );
    assert.equal(listRequests(dir, { stage: "submitted" }).length, 2);
    assert.equal(listRequests(dir, { kind: "draft" }).length, 1);
    assert.equal(listRequests(dir, { kind: "note" }).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("formatNotes output for notes with stages is byte-identical to notes without them", TEST_TIMEOUT, () => {
  const plain: Note[] = [
    { ...SAMPLE_NOTE, id: 1, status: "open", made: "2026-12-09T10:00:00.000Z", reply: null, thumb: null },
    { ...SAMPLE_NOTE, id: 2, status: "done", made: "2026-12-09T10:01:00.000Z", reply: "fixed", thumb: null },
  ];
  const staged: Note[] = [
    { ...plain[0], stage: "taken", takenBy: "agent-1", takenAt: 4 },
    { ...plain[1], stage: "taken", takenBy: "agent-1", takenAt: 2 },
  ];
  const film = { durationS: 20, frames: 600 };
  assert.equal(formatNotes(staged, film), formatNotes(plain, film));
  assert.equal(formatNotes(staged, film, { all: true }), formatNotes(plain, film, { all: true }));
  assert.equal(formatNotes(staged, null), formatNotes(plain, null));
});

test("draft ids rise and are never reused after deleting the highest id", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "drafts-ids-"));
  try {
    const a = addDraft(dir, SAMPLE_DRAFT);
    const b = addDraft(dir, SAMPLE_DRAFT);
    deleteDraft(dir, b.id);
    const c = addDraft(dir, SAMPLE_DRAFT);
    assert.deepEqual([a.id, b.id, c.id], [1, 2, 3]);
    assert.deepEqual(
      loadDrafts(dir).map((x) => x.id),
      [1, 3],
    );
    assert.throws(() => deleteDraft(dir, 99), /no draft 99/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("withDraftsLock serializes access and cleans up lock on error", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "drafts-lock-"));
  const lockPath = join(dir, "review", "drafts.lock");
  try {
    const val = withDraftsLock(dir, () => {
      assert.equal(existsSync(lockPath), true);
      return 42;
    });
    assert.equal(val, 42);
    assert.equal(existsSync(lockPath), false);

    assert.throws(
      () =>
        withDraftsLock(dir, () => {
          assert.equal(existsSync(lockPath), true);
          throw new Error("boom");
        }),
      /boom/,
    );
    assert.equal(existsSync(lockPath), false);

    // Stale lock (dead PID) is cleared; live PID throws
    mkdirSync(join(dir, "review"), { recursive: true });
    assert.throws(() => process.kill(DEAD_PID, 0), { code: "ESRCH" });
    writeFileSync(lockPath, `${DEAD_PID}\n`, "utf8");
    assert.equal(addDraft(dir, SAMPLE_DRAFT).id, 1);
    assert.equal(existsSync(lockPath), false);

    writeFileSync(lockPath, `${process.pid}\n`, "utf8");
    assert.throws(
      () => addDraft(dir, SAMPLE_DRAFT),
      /another process is writing review\/drafts\.json; if none is, delete review\/drafts\.lock/,
    );
  } finally {
    rmSync(lockPath, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("two concurrent draft writers lose neither draft", TEST_TIMEOUT, async () => {
  const dir = mkdtempSync(join(tmpdir(), "drafts-race-"));
  const children: ReturnType<typeof spawn>[] = [];
  try {
    const sampleJson = JSON.stringify(SAMPLE_DRAFT);
    const script = [
      `import { addDraft } from ${JSON.stringify(DRAFTS_MOD_URL)};`,
      // A writer that waited its 2 s for the others is told so, and has written nothing: it asks again, as its user would.
      `const end = performance.now() + ${WAIT_MS};`,
      `for (;;) try { addDraft(process.argv[1], ${sampleJson}); break; } catch (err) {`,
      `  if (!/another process is writing/.test(err.message) || performance.now() > end) throw err;`,
      `}`,
    ].join("\n");

    const runOne = () =>
      new Promise<void>((res, rej) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script, dir], {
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

    await Promise.all(Array.from({ length: 6 }, () => runOne()));
    const drafts = loadDrafts(dir);
    assert.equal(drafts.length, 6);
    assert.deepEqual(
      drafts.map((x) => x.id).sort((a, b) => a - b),
      [1, 2, 3, 4, 5, 6],
    );
    assert.equal(existsSync(join(dir, "review", "drafts.lock")), false);
  } finally {
    for (const c of children) {
      if (c.exitCode === null && c.signalCode === null) {
        try {
          c.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("damaged drafts.json throws and leaves the file unchanged", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "drafts-bad-"));
  try {
    const draftsPath = join(dir, "review", "drafts.json");
    mkdirSync(join(dir, "review"), { recursive: true });
    writeFileSync(draftsPath, "not json", "utf8");
    assert.throws(() => addDraft(dir, SAMPLE_DRAFT), /review\/drafts\.json is damaged/);
    assert.equal(readFileSync(draftsPath, "utf8"), "not json");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("request filters, idempotent transitions, atomic submit, and note reopen/giveBack", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-edges-"));
  try {
    const fake = makeFakeHistory(10);
    // Missing drafts.json loads empty without creating files
    assert.deepEqual(loadDrafts(dir), []);
    assert.equal(existsSync(join(dir, "review", "drafts.json")), false);

    // "@" line with null item/cue/anchor/point and empty text
    const atDraft = addDraft(dir, {
      ...SAMPLE_DRAFT,
      item: null,
      cue: null,
      anchor: null,
      point: null,
      text: "",
    });
    const note = addNote(dir, SAMPLE_NOTE);

    // Atomic submit: invalid second id throws and leaves d1 in draft stage
    assert.throws(() => submit(dir, ["d1", "d99"]), /no request d99/);
    assert.equal(loadDrafts(dir)[0].stage, "draft");

    // Empty ids list submits nothing
    assert.deepEqual(submit(dir, []), []);
    assert.equal(loadDrafts(dir)[0].stage, "draft");

    // Idempotent submit on specific id
    assert.equal(submit(dir, [`d${atDraft.id}`])[0].stage, "submitted");
    assert.equal(submit(dir, [`d${atDraft.id}`])[0].stage, "submitted");

    // Idempotent withdraw
    assert.equal(withdraw(dir, `n${note.id}`).stage, "draft");

    // Submit note, take it, giveBack, re-take, close, reopen
    submit(dir, [`n${note.id}`]);
    takeNext(dir, fake.history, "agent-a"); // takes d1
    const takenNote = takeNext(dir, fake.history, "agent-b"); // takes n1
    assert.ok(!("none" in takenNote));
    assert.equal(takenNote.id, `n${note.id}`);

    // giveBack on note (and idempotent repeat)
    assert.equal(giveBack(dir, `n${note.id}`).stage, "submitted");
    assert.equal(giveBack(dir, `n${note.id}`).stage, "submitted");

    // Close d1 -> should not appear in stage: "taken" filter once done
    close(dir, fake.history, `d${atDraft.id}`, "agent-a", "handled");
    assert.equal(listRequests(dir, { stage: "taken" }).length, 0);
    assert.equal(listRequests(dir, { status: "done" }).length, 1);
    assert.equal(listRequests(dir, { status: "open" }).length, 1);
    assert.equal(listRequests(dir, { stage: ["draft", "submitted"] }).length, 1);

    // Take and close note, then reopen it
    const takenNote2 = takeNext(dir, fake.history, "agent-b");
    assert.ok(!("none" in takenNote2));
    assert.equal(takenNote2.id, `n${note.id}`);
    close(dir, fake.history, `n${note.id}`, "agent-b", "fixed note");
    const reopenedNote = reopen(dir, `n${note.id}`);
    assert.equal(reopenedNote.status, "open");
    assert.equal(reopenedNote.stage, "draft");
    assert.equal(reopenedNote.reply, null);

    // Invalid ids throw clearly
    assert.throws(() => withdraw(dir, "x1"), /invalid request id/);
    assert.throws(() => giveBack(dir, "d0"), /invalid request id/);
    assert.throws(() => close(dir, fake.history, `n${note.id}`, "agent-b", "too early"), /not taken/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a close whose step cannot be saved leaves the request taken; the retry makes the step, then stays idempotent", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-retry-group-"));
  try {
    for (const kind of ["draft", "note"] as const) {
      let failuresLeft = 1;
      const calls: GroupCall[] = [];
      const flakyHistory: RequestHistory = {
        lastStepId: () => (kind === "draft" ? 21 : 31),
        groupAsAgent: (sinceStepId, requestId, label) => {
          calls.push({ sinceStepId, requestId, label });
          if (failuresLeft > 0) {
            failuresLeft -= 1;
            throw new Error("grouping conflict");
          }
        },
      };

      const id = kind === "draft" ? `d${addDraft(dir, SAMPLE_DRAFT).id}` : `n${addNote(dir, SAMPLE_NOTE).id}`;
      submit(dir, [id]);
      const taken = takeNext(dir, flakyHistory, `agent-${kind}`);
      assert.ok(!("none" in taken));
      assert.equal(taken.id, id);

      // The first close cannot save its step: nothing is saved, the request stays taken, and the error says what to do
      assert.throws(
        () => close(dir, flakyHistory, id, `agent-${kind}`, "fitted piece"),
        (err: Error & { status?: number }) =>
          err.name === "CloseConflictError" && err.status === 409 && /still taken.*grouping conflict.*close it again/.test(err.message),
      );
      assert.equal(calls.length, 1);
      const still = listRequests(dir, { status: "all" }).find((r) => r.id === id)!;
      assert.deepEqual([still.status, still.stage, still.reply], ["open", "taken", null], "not left done");

      // Retry with the same reply retries groupAsAgent with the kept takenAt and succeeds
      const retried = close(dir, flakyHistory, id, `agent-${kind}`, "fitted piece");
      assert.equal(retried.status, "done");
      assert.equal(retried.reply, "fitted piece");
      assert.deepEqual(calls, [
        { sinceStepId: kind === "draft" ? 21 : 31, requestId: id, label: `agent: request ${id}, fitted piece` },
        { sinceStepId: kind === "draft" ? 21 : 31, requestId: id, label: `agent: request ${id}, fitted piece` },
      ]);

      // A third idempotent call after grouping succeeded does NOT re-call groupAsAgent
      const third = close(dir, flakyHistory, id, `agent-${kind}`, "fitted piece");
      assert.equal(third.status, "done");
      assert.equal(calls.length, 2);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a user edit after the agent's write: close still makes the agent step and names the write it leaves; restart adds none; each step undoes alone", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-real-history-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    const blockingPath = join(dir, "src", "blocking.ts");
    const otherPath = join(dir, "src", "other.ts");
    writeFileSync(blockingPath, "// original\n", "utf8");

    let history = openHistory(dir);
    addDraft(dir, SAMPLE_DRAFT);
    submit(dir);
    const taken = takeNext(dir, history, "agent-1");
    assert.ok(!("none" in taken));
    assert.equal(taken.id, "d1");

    // The agent edits blocking.ts and adds a file; then the user's window edit touches blocking.ts
    writeFileSync(blockingPath, "// agent edit\n", "utf8");
    writeFileSync(otherPath, "// agent's own file\n", "utf8");
    const agentWrite = history.record(["src/blocking.ts", "src/other.ts"], "outside", outsideLabel)!;
    writeFileSync(blockingPath, "// window edit\n", "utf8");
    const windowStep = history.record(["src/blocking.ts"], "window", "you: later edit")!;

    const closed = closeRequest(dir, history, "d1", "agent-1", "dissolve added");
    assert.equal(closed.request.status, "done");
    assert.equal(closed.note, `Kept as separate undo steps, because the same file was edited after them (by the user or another agent): src/blocking.ts (step ${agentWrite.id}). Undoing this request leaves them.`);
    const steps = history.list();
    assert.deepEqual(steps.map((s) => [s.id, s.who]), [[steps[0].id, "agent"], [windowStep.id, "window"], [agentWrite.id, "outside"]]);
    assert.equal(steps[0].requestId, "d1");
    assert.equal(steps[0].label, "agent: request d1, dissolve added");
    assert.deepEqual(steps[0].files.map((f) => f.rel), ["src/other.ts"], "the part no later step touched is folded");
    assert.deepEqual(steps[2].files.map((f) => f.rel), ["src/blocking.ts"], "the agent's write keeps its id with only the file left out");

    // Restarting history and repeating close with the same reply is a no-op (no duplicate step, no note)
    history = openHistory(dir);
    const again = closeRequest(dir, history, "d1", "agent-1", "dissolve added");
    assert.equal(again.note, undefined);
    assert.equal(history.list().length, 3);

    // Undo the agent step: it reopens d1 and removes its file; the user's edit and the earlier write stay
    history.onUndoAgent((requestId) => reopen(dir, requestId));
    history.undo();
    assert.equal(existsSync(otherPath), false);
    assert.equal(readFileSync(blockingPath, "utf8"), "// window edit\n");
    const draft = loadDrafts(dir).find((d) => d.id === 1)!;
    assert.deepEqual([draft.status, draft.stage, draft.reply], ["open", "draft", null]);
    history.undo();
    assert.equal(readFileSync(blockingPath, "utf8"), "// agent edit\n", "the user's step undoes on its own");
    history.undo();
    assert.equal(readFileSync(blockingPath, "utf8"), "// original\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a request left done without its step gets the step on a repeated close, or goes back to taken when it cannot", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-done-no-step-"));
  try {
    addDraft(dir, SAMPLE_DRAFT);
    submit(dir);
    const ok = makeFakeHistory(4);
    takeNext(dir, ok.history, "agent-1");
    // as an older window left it: done, with no agent step
    mutateDrafts(dir, (drafts) => {
      drafts[0].status = "done";
      drafts[0].reply = "fitted";
      return { save: true, value: null };
    });
    const failing: RequestHistory = { lastStepId: () => 4, groupAsAgent: () => { throw new Error("disk full"); } };
    assert.throws(() => close(dir, failing, "d1", "agent-1", "fitted"), /d1 is still taken.*disk full/);
    assert.deepEqual([loadDrafts(dir)[0].status, loadDrafts(dir)[0].stage, loadDrafts(dir)[0].reply], ["open", "taken", null]);
    const closed = close(dir, ok.history, "d1", "agent-1", "fitted");
    assert.equal(closed.status, "done");
    assert.deepEqual(ok.calls, [{ sinceStepId: 4, requestId: "d1", label: "agent: request d1, fitted" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a close with no film change makes one agent step; after a restart a repeated close adds none and sweeps no later edit", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-real-empty-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    const blockingPath = join(dir, "src", "blocking.ts");
    writeFileSync(blockingPath, "// original\n", "utf8");
    let history = openHistory(dir);
    addDraft(dir, SAMPLE_DRAFT);
    submit(dir);
    takeNext(dir, history, "agent-1");
    close(dir, history, "d1", "agent-1", "looked, nothing to change");
    const steps = history.list();
    assert.equal(steps.length, 1);
    assert.equal(steps[0].who, "agent");
    assert.equal(steps[0].requestId, "d1");
    assert.deepEqual(steps[0].files, []);

    // The user edits the film in an editor, the window restarts, the agent repeats its close.
    writeFileSync(blockingPath, "// the user's own edit\n", "utf8");
    history = openHistory(dir);
    const again = close(dir, history, "d1", "agent-1", "looked, nothing to change");
    assert.equal(again.status, "done");
    assert.deepEqual(history.list().map((s) => s.who), ["agent"], "no second agent step");
    assert.deepEqual(history.list()[0].files, [], "the user's edit was not swept into the agent step");

    history.onUndoAgent((requestId) => reopen(dir, requestId));
    history.undo();
    assert.equal(readFileSync(blockingPath, "utf8").trim(), "// the user's own edit", "undo leaves the user's edit");
    assert.equal(loadDrafts(dir)[0].status, "open");
    assert.equal(loadDrafts(dir)[0].stage, "draft");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new caller closing a request whose taker has gone adopts it: the one agent step holds every write since the original take", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-adopt-close-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    const gfxPath = join(dir, "src", "gfxItems.ts");
    writeFileSync(gfxPath, "// original\n", "utf8");
    const history = openHistory(dir);
    addDraft(dir, SAMPLE_DRAFT);
    submit(dir);
    const taken = takeNext(dir, history, "agent-eb6d0a");
    assert.ok(!("none" in taken));
    const takenAt = loadDrafts(dir)[0].takenAt;

    // The first session asks the user a question and ends. The resumed one (a new MCP server, a new caller id) edits
    // the film from its transcript: Edit (a temp file renamed over the file), then sed -i (its own temp file).
    const editTemp = join(dir, "src", "gfxItems.ts.tmp.13168.b1cf449f6eb9");
    writeFileSync(editTemp, "// sign\n", "utf8");
    history.record(["src"], "outside", outsideLabel);
    renameSync(editTemp, gfxPath);
    history.record(["src"], "outside", outsideLabel);
    const sedTemp = join(dir, "src", "sedyiCAAT");
    writeFileSync(sedTemp, "// sign, 1.8 m\n", "utf8");
    history.record(["src"], "outside", outsideLabel);
    renameSync(sedTemp, gfxPath);
    history.record(["src"], "outside", outsideLabel);
    assert.deepEqual(history.list().map(s => [s.who, ...s.files.map(f => f.rel)]),
      [["outside", "src/gfxItems.ts"], ["outside", "src/gfxItems.ts"]]);

    const gone = (caller: string) => caller === "agent-eb6d0a";
    const closed = closeRequest(dir, history, "d1", "agent-d1ce1b", "Hung the sign at 7.5 s, 1.8 m", gone);
    assert.equal(closed.request.status, "done");
    assert.equal(closed.adopted, true, "the answer says the request was adopted");
    const draft = loadDrafts(dir)[0];
    assert.equal(draft.takenBy, "agent-d1ce1b", "the new caller holds it now");
    assert.equal(draft.takenAt, takenAt, "the original take's step is kept");
    const steps = history.list();
    assert.deepEqual(steps.map((s) => [s.who, s.requestId]), [["agent", "d1"]], "every write since the original take is in the one agent step");
    assert.deepEqual(steps[0].files.map((f) => f.rel), ["src/gfxItems.ts"], "files created and deleted inside the request are not in it");

    // Undo of that one step removes the sign and reopens the request
    history.onUndoAgent((requestId) => reopen(dir, requestId));
    history.undo();
    assert.equal(readFileSync(gfxPath, "utf8"), "// original\n");
    const back = loadDrafts(dir)[0];
    assert.deepEqual([back.status, back.stage, back.takenBy, back.takenAt], ["open", "draft", null, null]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new caller closing a request whose taker is still connected is refused as before, and nothing changes; a done request answers its repeat once its taker has gone", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-adopt-live-"));
  try {
    for (const kind of ["draft", "note"] as const) {
      const fake = makeFakeHistory(5);
      const id = kind === "draft" ? `d${addDraft(dir, SAMPLE_DRAFT).id}` : `n${addNote(dir, SAMPLE_NOTE).id}`;
      submit(dir, [id]);
      const taken = takeNext(dir, fake.history, `agent-a-${kind}`);
      assert.ok(!("none" in taken));
      assert.equal(taken.id, id);
      fake.setStepId(9);
      const store = join(dir, "review", kind === "draft" ? "drafts.json" : "notes.json");
      const before = readFileSync(store, "utf8");
      const live = () => false;
      assert.throws(
        () => closeRequest(dir, fake.history, id, `agent-b-${kind}`, "hijack", live),
        (err: Error) => err.message === `request ${id} is taken by another caller; close it with the caller id that took it`,
      );
      assert.equal(readFileSync(store, "utf8"), before, "nothing changed");
      assert.deepEqual(fake.calls, [], "no step");

      // The taker closes it, then ends. A repeated close with the same reply by the resumed session is answered.
      closeRequest(dir, fake.history, id, `agent-a-${kind}`, "fitted", live);
      assert.throws(() => closeRequest(dir, fake.history, id, `agent-b-${kind}`, "fitted", live), /taken by another caller/);
      const again = closeRequest(dir, fake.history, id, `agent-b-${kind}`, "fitted", (c) => c === `agent-a-${kind}`);
      assert.equal(again.request.status, "done");
      assert.equal(again.adopted, true);
      assert.equal(fake.calls.length, 1, "no second step");
      assert.deepEqual(fake.calls[0], { sinceStepId: 5, requestId: id, label: `agent: request ${id}, fitted` });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("take hands a new caller a gone taker's request before the oldest submitted one, keeping its takenAt; its own comes first; a taker that comes back is another caller", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-adopt-take-"));
  try {
    const fake = makeFakeHistory(1);
    for (const text of ["first", "second", "third", "fourth"]) addDraft(dir, { ...SAMPLE_DRAFT, text });
    submit(dir);
    const gone = new Set<string>();
    const isGone = (caller: string) => gone.has(caller);
    const draft = (num: number) => loadDrafts(dir).find((d) => d.id === num)!;

    fake.setStepId(5);
    assert.equal((takeNext(dir, fake.history, "agent-a", isGone) as { id: string }).id, "d1");
    fake.setStepId(6);
    assert.equal((takeNext(dir, fake.history, "agent-c", isGone) as { id: string }).id, "d2");

    // agent-a's session ends: the next caller to take gets d1, adopted, not the oldest submitted (d3)
    gone.add("agent-a");
    fake.setStepId(9);
    const adopted = takeRequest(dir, fake.history, "agent-b", isGone);
    assert.ok(!("none" in adopted));
    assert.equal(adopted.request.id, "d1");
    assert.equal(adopted.request.stage, "taken");
    assert.equal(adopted.adopted, true);
    assert.deepEqual([draft(1).takenBy, draft(1).takenAt], ["agent-b", 5], "adopted with its original takenAt");
    const repeat = takeRequest(dir, fake.history, "agent-b", isGone);
    assert.ok(!("none" in repeat));
    assert.equal(repeat.request.id, "d1", "the same caller gets the same request");
    assert.equal(repeat.adopted, undefined, "it is its own now");
    assert.deepEqual([draft(2).takenBy, draft(2).takenAt], ["agent-c", 6], "a live caller's request is not handed out");

    // agent-a comes back: it is another caller now, and gets the normal 409 and the next submitted request
    gone.delete("agent-a");
    assert.throws(() => closeRequest(dir, fake.history, "d1", "agent-a", "mine", isGone), /d1 is taken by another caller/);
    const a = takeNext(dir, fake.history, "agent-a", isGone);
    assert.ok(!("none" in a));
    assert.equal(a.id, "d3");
    assert.equal(draft(3).takenAt, 9);

    // Two takers end: the older request is adopted first; a caller's own request comes before any adoption
    gone.add("agent-b");
    gone.add("agent-c");
    fake.setStepId(12);
    const d = takeRequest(dir, fake.history, "agent-d", isGone);
    assert.ok(!("none" in d));
    assert.equal(d.request.id, "d1");
    assert.deepEqual([draft(1).takenBy, draft(1).takenAt], ["agent-d", 5]);
    const own = takeRequest(dir, fake.history, "agent-d", isGone);
    assert.ok(!("none" in own));
    assert.equal(own.request.id, "d1", "its own request first, though d2 is free to adopt");
    closeRequest(dir, fake.history, "d1", "agent-d", "done", isGone);
    assert.deepEqual(fake.calls.at(-1), { sinceStepId: 5, requestId: "d1", label: "agent: request d1, done" }, "the step starts at the original take");
    const next = takeRequest(dir, fake.history, "agent-d", isGone);
    assert.ok(!("none" in next));
    assert.deepEqual([next.request.id, next.adopted], ["d2", true]);
    assert.deepEqual([draft(2).takenBy, draft(2).takenAt], ["agent-d", 6]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("with nothing to hand out, take names the requests that live callers hold; takeNext keeps its old answer", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-held-"));
  try {
    const fake = makeFakeHistory(3);
    addDraft(dir, SAMPLE_DRAFT);
    addNote(dir, SAMPLE_NOTE);
    submit(dir);
    takeNext(dir, fake.history, "agent-a");
    takeNext(dir, fake.history, "agent-c");
    addDraft(dir, { ...SAMPLE_DRAFT, text: "not sent" });
    const live = () => false;
    assert.deepEqual(takeRequest(dir, fake.history, "agent-b", live), {
      none: true,
      unsent: 1,
      held: [{ id: "d1", takenBy: "agent-a" }, { id: "n1", takenBy: "agent-c" }],
    });
    assert.deepEqual(takeNext(dir, fake.history, "agent-b", live), { none: true, unsent: 1 });
    assert.equal((takeRequest(dir, fake.history, "agent-a", live) as { request: { id: string } }).request.id, "d1", "a holder taking again gets its own");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an adopted request's step also folds the edits the gone taker made through the window, and leaves an unrelated caller's", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-adopt-own-edits-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    const blockingPath = join(dir, "src", "blocking.ts");
    const otherPath = join(dir, "src", "other.ts");
    const thirdPath = join(dir, "src", "third.ts");
    writeFileSync(blockingPath, "// original\n", "utf8");
    const history = openHistory(dir);
    addDraft(dir, SAMPLE_DRAFT);
    submit(dir);
    takeNext(dir, history, "agent-a");
    // agent-a's set_value: an agent step with its caller and no request yet (as POST /api/v1/edit records it)
    writeFileSync(blockingPath, "// agent-a's edit\n", "utf8");
    history.record(["src/blocking.ts"], "agent", "agent: dissolve speed 4 → 6", null, "agent-a");

    const isGone = (caller: string) => caller === "agent-a";
    const got = takeRequest(dir, history, "agent-b", isGone);
    assert.ok(!("none" in got));
    assert.equal(got.adopted, true);
    writeFileSync(otherPath, "// agent-b's file\n", "utf8");
    history.record(["src/other.ts"], "agent", "agent: other", null, "agent-b");
    writeFileSync(thirdPath, "// someone else's\n", "utf8");
    const unrelated = history.record(["src/third.ts"], "agent", "agent: third", null, "agent-x")!;

    const closed = closeRequest(dir, history, "d1", "agent-b", "Slowed the dissolve", isGone);
    assert.equal(closed.note, undefined);
    const steps = history.list();
    assert.deepEqual(steps.map((s) => [s.id === unrelated.id ? "unrelated" : s.who, s.requestId]), [["agent", "d1"], ["unrelated", null]]);
    assert.deepEqual(steps[0].files.map((f) => f.rel).sort(), ["src/blocking.ts", "src/other.ts"], "both sessions' edits are in the one step");

    history.onUndoAgent((requestId) => reopen(dir, requestId));
    history.undo();
    assert.equal(readFileSync(blockingPath, "utf8"), "// original\n");
    assert.equal(existsSync(otherPath), false);
    assert.equal(readFileSync(thirdPath, "utf8"), "// someone else's\n", "the unrelated caller's edit stays");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A bare project with src/a.ts and src/b.ts and its history, removed afterwards. */
const withHistory = (name: string, fn: (dir: string, history: ReturnType<typeof openHistory>) => void) => {
  const dir = mkdtempSync(join(tmpdir(), `req-${name}-`));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "a.ts"), "// a\n", "utf8");
    writeFileSync(join(dir, "src", "b.ts"), "// b\n", "utf8");
    const history = openHistory(dir);
    history.onUndoAgent((id) => reopen(dir, id));
    fn(dir, history);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
/** An agent's own edit through the window (as POST /api/v1/edit records it): an agent step with its caller. */
const agentEdit = (dir: string, history: ReturnType<typeof openHistory>, file: string, text: string, caller: string) => {
  writeFileSync(join(dir, "src", file), text, "utf8");
  return history.record([`src/${file}`], "agent", `agent: ${file}`, null, caller)!;
};
const gonePeople = () => {
  const gone = new Set<string>();
  return { gone, isGone: (caller: string) => gone.has(caller) };
};

test("a caller that holds another request cannot adopt one at close: the 409 names the one it holds and nothing changes; after closing its own, the adoption folds only the earlier taker's work", TEST_TIMEOUT, () =>
  withHistory("hold-two", (dir, history) => {
    addDraft(dir, SAMPLE_DRAFT);
    addNote(dir, SAMPLE_NOTE);
    submit(dir);
    const { gone, isGone } = gonePeople();
    assert.equal((takeRequest(dir, history, "agent-a", isGone) as { request: Request }).request.id, "d1");
    agentEdit(dir, history, "a.ts", "// a: d1 work\n", "agent-a");
    // a resumed session took before agent-a counted as gone: it holds n1, and works it
    assert.equal((takeRequest(dir, history, "agent-b", isGone) as { request: Request }).request.id, "n1");
    agentEdit(dir, history, "b.ts", "// b: n1 work\n", "agent-b");
    gone.add("agent-a");
    const stores = () => [readFileSync(join(dir, "review", "drafts.json"), "utf8"), readFileSync(join(dir, "review", "notes.json"), "utf8")];
    const before = stores();
    const steps = history.list().length;
    assert.throws(
      () => closeRequest(dir, history, "d1", "agent-b", "closed d1", isGone),
      (err: Error) => err.message === "request d1 is taken by a session that has ended, but you hold n1: close n1 or give it back before closing d1",
    );
    assert.deepEqual(stores(), before, "nothing changed");
    assert.equal(history.list().length, steps, "no step");
    // a take never adopts for a caller that holds its own: it gets its own again
    assert.equal((takeRequest(dir, history, "agent-b", isGone) as { request: Request }).request.id, "n1");

    closeRequest(dir, history, "n1", "agent-b", "did n1", isGone);
    assert.deepEqual(history.list()[0].files.map((f) => f.rel), ["src/b.ts"], "n1's step holds n1's work");
    const closed = closeRequest(dir, history, "d1", "agent-b", "closed d1", isGone);
    assert.equal(closed.adopted, true);
    assert.deepEqual(history.list()[0].files.map((f) => f.rel), ["src/a.ts"], "d1's step holds d1's work only");
  }));

test("an earlier taker that comes back and works a new request keeps that work out of the adopted request's step: its edits fold only up to the handover", TEST_TIMEOUT, () =>
  withHistory("comeback", (dir, history) => {
    addDraft(dir, { ...SAMPLE_DRAFT, text: "one" });
    addDraft(dir, { ...SAMPLE_DRAFT, text: "two" });
    submit(dir);
    const { gone, isGone } = gonePeople();
    takeRequest(dir, history, "agent-a", isGone);
    agentEdit(dir, history, "a.ts", "// a: d1 work before it went quiet\n", "agent-a");
    gone.add("agent-a");
    const handover = history.lastStepId();
    const adopted = takeRequest(dir, history, "agent-b", isGone);
    assert.ok(!("none" in adopted) && adopted.adopted === true && adopted.request.id === "d1");
    assert.deepEqual(loadDrafts(dir)[0].takenFrom, [{ caller: "agent-a", until: handover }], "the earlier taker, and the last step its work counts to");
    // agent-a was only quiet (a stalled process): it checks in again and works d2
    gone.delete("agent-a");
    const a2 = takeRequest(dir, history, "agent-a", isGone);
    assert.ok(!("none" in a2));
    assert.equal(a2.request.id, "d2");
    agentEdit(dir, history, "b.ts", "// b: agent-a's d2 work\n", "agent-a");
    closeRequest(dir, history, "d1", "agent-b", "d1 done", isGone);
    assert.deepEqual(history.list()[0].files.map((f) => f.rel), ["src/a.ts"], "agent-a's d2 edit is not swept into d1");
    closeRequest(dir, history, "d2", "agent-a", "d2 done", isGone);
    assert.deepEqual(history.list()[0].files.map((f) => f.rel), ["src/b.ts"], "d2's own step holds d2's edit");
    assert.equal("takenFrom" in loadDrafts(dir)[1], false);
    history.undo();
    assert.equal(readFileSync(join(dir, "src", "b.ts"), "utf8"), "// b\n");
    history.undo();
    assert.equal(readFileSync(join(dir, "src", "a.ts"), "utf8"), "// a\n");
    assert.equal("takenFrom" in loadDrafts(dir)[0], false, "undo clears the earlier takers");
  }));

test("a request reopened from the page and adopted by a new session gets its own agent step for the new round, by take or by close", TEST_TIMEOUT, () => {
  for (const by of ["take", "close"] as const) {
    withHistory(`reopen-${by}`, (dir, history) => {
      addNote(dir, SAMPLE_NOTE);
      submit(dir);
      const { gone, isGone } = gonePeople();
      takeRequest(dir, history, "agent-a", isGone);
      writeFileSync(join(dir, "src", "a.ts"), "// first try\n", "utf8");
      history.record(["src"], "outside", outsideLabel);
      closeRequest(dir, history, "n1", "agent-a", "First try", isGone);
      const first = history.list()[0];
      assert.deepEqual([first.who, first.requestId], ["agent", "n1"]);
      // the user clicks Reopen on the note (PATCH /api/notes/1 {status: "open"}: stage and takenBy kept, the round starts now); agent-a has ended
      updateNote(dir, 1, { status: "open" }, () => history.lastStepId());
      gone.add("agent-a");
      if (by === "take") {
        const again = takeRequest(dir, history, "agent-c", isGone);
        assert.ok(!("none" in again) && again.request.id === "n1" && again.adopted === true);
      }
      writeFileSync(join(dir, "src", "a.ts"), "// second try\n", "utf8");
      history.record(["src"], "outside", outsideLabel);
      const closed = closeRequest(dir, history, "n1", "agent-c", "Second try", isGone);
      assert.equal(closed.request.status, "done");
      const newest = history.list()[0];
      assert.deepEqual([newest.who, newest.requestId, newest.label], ["agent", "n1", "agent: request n1, Second try"], `${by}: the second round makes its own step`);
      assert.deepEqual(newest.files.map((f) => f.rel), ["src/a.ts"]);
      assert.equal(loadNotes(dir)[0].takenAt, first.id, "the new round starts at the reopen");
      history.undo();
      assert.equal(readFileSync(join(dir, "src", "a.ts"), "utf8"), "// first try\n", "undo of the second round leaves the first round's work");
    });
  }
});

test("an adopted close whose step could not be saved: the request stays taken by the new caller, and the retry that files the step says adopted", TEST_TIMEOUT, () => {
  const dir = mkdtempSync(join(tmpdir(), "req-adopt-retry-"));
  try {
    let failing = true;
    const calls: { since: number; callers: unknown }[] = [];
    const filed: { id: number; who: string; requestId: string | null }[] = [];
    let stepId = 5;
    const history: RequestHistory = {
      lastStepId: () => stepId,
      groupAsAgent: (since, requestId, _label, callers) => {
        calls.push({ since, callers });
        if (failing) throw new Error("src/a.ts changed on disk since the history last saw it. Read again.");
        filed.push({ id: ++stepId, who: "agent", requestId });
      },
      list: () => filed.slice().reverse(),
    };
    addDraft(dir, SAMPLE_DRAFT);
    submit(dir);
    takeRequest(dir, history, "agent-a");
    stepId = 9;
    const isGone = (caller: string) => caller === "agent-a";
    assert.throws(() => closeRequest(dir, history, "d1", "agent-b", "done", isGone), /still taken: its undo step could not be saved/);
    const held = loadDrafts(dir)[0];
    assert.deepEqual([held.stage, held.takenBy, held.takenAt, held.takenFrom], ["taken", "agent-b", 5, [{ caller: "agent-a", until: 9 }]]);
    failing = false;
    const retried = closeRequest(dir, history, "d1", "agent-b", "done", isGone);
    assert.equal(retried.request.status, "done");
    assert.equal(retried.adopted, true, "the close that files the step of an adopted request says so");
    assert.equal(calls.at(-1)!.since, 5, "the step starts at the original take");
    const again = closeRequest(dir, history, "d1", "agent-b", "done", isGone);
    assert.equal(again.adopted, undefined, "a repeat answers without it");
    assert.equal(filed.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The window's history, except that the request's own save fails once, right after its step is filed (a folder stands
 * where the store goes, as when a rename stays refused for longer than the store waits). `mend` puts the store back.
 */
const failingSaveAfterStep = (dir: string, real: ReturnType<typeof openHistory>, file: "drafts.json" | "notes.json") => {
  const path = join(dir, "review", file);
  let armed = false;
  let saved = "";
  const history: RequestHistory = {
    lastStepId: () => real.lastStepId(),
    list: (n) => real.list(n),
    groupAsAgent: (since, id, label, callers) => {
      const got = real.groupAsAgent(since, id, label, callers);
      if (armed) {
        armed = false;
        saved = readFileSync(path, "utf8");
        rmSync(path);
        mkdirSync(path);
      }
      return got;
    },
  };
  return {
    history,
    arm: () => { armed = true; },
    mend: () => {
      rmSync(path, { recursive: true, force: true });
      writeFileSync(path, saved, "utf8");
    },
  };
};

for (const kind of ["draft", "note"] as const) {
  const id = kind === "draft" ? "d1" : "n1";
  const add = (dir: string) => (kind === "draft" ? addDraft(dir, SAMPLE_DRAFT) : addNote(dir, SAMPLE_NOTE));
  const stored = (dir: string) => (kind === "draft" ? loadDrafts(dir)[0] : loadNotes(dir)[0]);
  const stepsOf = (history: ReturnType<typeof openHistory>) => history.list().filter((s) => s.who === "agent" && s.requestId === id);

  test(`an adopting close whose step was filed but whose ${kind} could not be saved makes no second step when it is retried: one undo takes the request's work back`, TEST_TIMEOUT, () =>
    withHistory(`save-after-step-${kind}`, (dir, real) => {
      const { history, arm, mend } = failingSaveAfterStep(dir, real, kind === "draft" ? "drafts.json" : "notes.json");
      add(dir);
      submit(dir);
      const { gone, isGone } = gonePeople();
      takeRequest(dir, history, "agent-a", isGone);
      agentEdit(dir, real, "a.ts", "// a: agent-a's work\n", "agent-a");
      gone.add("agent-a");
      arm();
      assert.throws(() => closeRequest(dir, history, id, "agent-b", "done", isGone));
      mend();
      assert.equal(stepsOf(real).length, 1, "the first try filed the step");
      assert.deepEqual([stored(dir).takenBy, stored(dir).status], ["agent-a", "open"], "and saved nothing else");
      const retried = closeRequest(dir, history, id, "agent-b", "done", isGone);
      assert.equal(retried.request.status, "done");
      assert.equal(retried.adopted, true);
      assert.deepEqual(stepsOf(real).map((s) => s.files.map((f) => f.rel)), [["src/a.ts"]], "the retry finds the step its first try filed: no second step");
      real.undo();
      assert.equal(readFileSync(join(dir, "src", "a.ts"), "utf8"), "// a\n", "one undo takes the request's work back");
      assert.deepEqual([stored(dir).status, stored(dir).stage], ["open", "draft"]);
    }));

  test(`a taker whose own close filed the step but could not save the ${kind}, and whose session then ended: the next take adopts it and its close makes no second step`, TEST_TIMEOUT, () =>
    withHistory(`save-after-step-take-${kind}`, (dir, real) => {
      const { history, arm, mend } = failingSaveAfterStep(dir, real, kind === "draft" ? "drafts.json" : "notes.json");
      add(dir);
      submit(dir);
      const { gone, isGone } = gonePeople();
      takeRequest(dir, history, "agent-a", isGone);
      agentEdit(dir, real, "a.ts", "// a: agent-a's work\n", "agent-a");
      arm();
      assert.throws(() => closeRequest(dir, history, id, "agent-a", "done", isGone));
      mend();
      gone.add("agent-a");
      const taken = takeRequest(dir, history, "agent-b", isGone);
      assert.ok(!("none" in taken) && taken.request.id === id && taken.adopted === true);
      const closed = closeRequest(dir, history, id, "agent-b", "done", isGone);
      assert.equal(closed.request.status, "done");
      assert.equal(stepsOf(real).length, 1, "one agent step for the request");
      real.undo();
      assert.equal(readFileSync(join(dir, "src", "a.ts"), "utf8"), "// a\n", "one undo takes the request's work back");
    }));
}

test("a note the user reopens from the page starts a new round for its own taker: taken again by the same caller, its close makes the new round's step, and undoing it leaves the first round's work", TEST_TIMEOUT, () =>
  withHistory("reopen-same", (dir, history) => {
    addNote(dir, SAMPLE_NOTE);
    submit(dir);
    takeRequest(dir, history, "agent-a");
    agentEdit(dir, history, "a.ts", "// first try\n", "agent-a");
    closeRequest(dir, history, "n1", "agent-a", "First try");
    const first = history.list()[0];
    assert.deepEqual([first.who, first.requestId], ["agent", "n1"]);
    agentEdit(dir, history, "b.ts", "// b: agent-a's edit after the close\n", "agent-a");
    const reopenedAt = history.lastStepId();
    const reopened = updateNote(dir, 1, { status: "open" }, () => history.lastStepId());
    assert.deepEqual(
      [reopened.status, reopened.stage, reopened.takenBy, reopened.takenAt, reopened.reply],
      ["open", "taken", "agent-a", reopenedAt, "First try"],
      "its taker and reply are kept; the round starts at the history's last step",
    );
    const again = takeRequest(dir, history, "agent-a");
    assert.ok(!("none" in again) && again.request.id === "n1" && again.adopted === undefined, "its own request again");
    agentEdit(dir, history, "a.ts", "// second try\n", "agent-a");
    const closed = closeRequest(dir, history, "n1", "agent-a", "Second try");
    assert.equal(closed.request.status, "done");
    const newest = history.list()[0];
    assert.deepEqual([newest.who, newest.requestId, newest.label], ["agent", "n1", "agent: request n1, Second try"], "the second round makes its own step");
    assert.deepEqual(newest.files.map((f) => f.rel), ["src/a.ts"], "of what was written since the reopen only");
    history.undo();
    assert.equal(readFileSync(join(dir, "src", "a.ts"), "utf8"), "// first try\n", "undo of the second round leaves the first round's work");
    assert.equal(readFileSync(join(dir, "src", "b.ts"), "utf8"), "// b: agent-a's edit after the close\n");
  }));

test("a note reopened after an adopted round drops its earlier takers: the new round's close by its taker does not say adopted", TEST_TIMEOUT, () =>
  withHistory("reopen-adopted", (dir, history) => {
    addNote(dir, SAMPLE_NOTE);
    submit(dir);
    const { gone, isGone } = gonePeople();
    takeRequest(dir, history, "agent-a", isGone);
    agentEdit(dir, history, "a.ts", "// a: agent-a\n", "agent-a");
    gone.add("agent-a");
    assert.equal(closeRequest(dir, history, "n1", "agent-b", "First", isGone).adopted, true);
    assert.deepEqual(loadNotes(dir)[0].takenFrom?.map((e) => e.caller), ["agent-a"]);
    updateNote(dir, 1, { status: "open" }, () => history.lastStepId());
    assert.equal("takenFrom" in loadNotes(dir)[0], false, "the new round has no earlier takers");
    agentEdit(dir, history, "a.ts", "// a: agent-b's second round\n", "agent-b");
    const closed = closeRequest(dir, history, "n1", "agent-b", "Second", isGone);
    assert.equal(closed.adopted, undefined);
    assert.deepEqual([history.list()[0].who, history.list()[0].label], ["agent", "agent: request n1, Second"]);
  }));
