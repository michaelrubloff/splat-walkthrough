import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { EditConflictError, editProjectFile, fileVersion, retryWhileBusy } from "./filmEdit.mts";

export type HistoryStep = {
  id: number;
  at: string;
  who: "window" | "agent" | "outside";
  label: string;
  requestId: string | null;
  caller?: string; // an agent's own edit (not yet folded into a closed request): the caller that made it
  files: { rel: string; before: string | null; after: string | null; binary: boolean }[];
};

/**
 * A closed request's one agent step, and the writes left out of it: the agent's own writes to a file that a later step
 * (the user's window edit, or another agent's) also changed stay their own steps, per file with their step ids.
 */
export type GroupResult = { step: HistoryStep; separate: { rel: string; steps: number[] }[] };

/**
 * Whose own edits (agent steps with no request yet) a request's step folds in: a caller id (every edit since the
 * take), or an earlier taker of an adopted request, whose edits count only up to step `until` (the handover).
 */
export type FoldCaller = string | { caller: string; until: number };

export type History = {
  record(rels: string[], who: HistoryStep["who"], label: string, requestId?: string | null, caller?: string): HistoryStep | null;
  lastStepId(): number;
  /** `caller`: whose own edits fold in, one caller or several (an adopted request's earlier takers too, each up to its handover). */
  groupAsAgent(sinceStepId: number, requestId: string, label: string, caller?: FoldCaller | readonly FoldCaller[], directedStep?: number): GroupResult;
  undo(): HistoryStep;
  list(limit?: number): HistoryStep[];
  onUndoAgent(cb: (requestId: string) => void): void;
};

type WindowHistory = History & {
  expectWrite(rel: string, after: string | null): () => void;
  observe(rels: string[]): void;
  flushNewFiles(): void;
};

type Change = HistoryStep["files"][number];
type Snapshot = { hash: string; binary: boolean };
// The history covers the film's own files only. Requests (review/drafts.json, review/notes.json) are not snapshotted:
// their transitions and edits are never undo steps; undoing an agent step reopens its request instead.
const roots = ["src"];
const maxSteps = 500;
const stepsAfterPruning = 400;
const maxPendingMs = 1_000;
// Explicit outside scans can also catch an atomic save, a swap file, a backup or a lock.
const temporaryName = /\.tmp(?:\.|$)|\.sw[a-p]$|~$|\.lock$|^sed\w{6}$|^\.?#/i;
const hashPattern = /^[0-9a-f]{64}$/;
export const outsideLabel = "file changed outside the window";
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const posix = (rel: string) => rel.replaceAll("\\", "/");

/** Null when the path is gone: an edit's temp file is renamed away between the scan seeing it and reading it. */
function unlessGone<T>(read: () => T): T | null {
  try {
    return read();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

function replaceFile(path: string, contents: string | Buffer) {
  const temp = join(dirname(path), randomUUID() + ".tmp");
  try {
    writeFileSync(temp, contents, { flag: "wx" });
    // The same short retry as film writes: Windows can hold last-id or steps.jsonl for a moment (an indexer, a scanner).
    retryWhileBusy(() => renameSync(temp, path));
  } finally {
    rmSync(temp, { force: true });
  }
}

export function coveredPath(rel: string): boolean {
  const name = posix(rel);
  if (name.split("/").some(part => !part || part === "." || part === ".." || /[:\0]/.test(part))) return false;
  const key = process.platform === "win32" ? name.toLowerCase() : name;
  return key.startsWith("src/") && key !== "src/generated" && !key.startsWith("src/generated/");
}

function readJournal(path: string) {
  const steps: HistoryStep[] = [];
  const contents = existsSync(path) ? readFileSync(path, "utf8") : "";
  const validHash = (v: unknown) => v === null || (typeof v === "string" && hashPattern.test(v));
  let damaged = false;
  for (const line of contents.split("\n")) {
    if (!line.trim()) continue;
    try {
      const step: HistoryStep = JSON.parse(line);
      if (step && Number.isSafeInteger(step.id) && step.id > (steps.at(-1)?.id ?? 0) &&
          ["window", "agent", "outside"].includes(step.who) && typeof step.at === "string" &&
          typeof step.label === "string" && (step.requestId === null || typeof step.requestId === "string") &&
          Array.isArray(step.files) && step.files.every(f => f && typeof f.rel === "string" && coveredPath(f.rel) &&
            validHash(f.before) && validHash(f.after) && typeof f.binary === "boolean")) {
        steps.push(step);
        continue;
      }
    } catch { /* Keep complete steps on either side of a torn record. */ }
    damaged = true;
  }
  if (damaged) console.warn("Skipped damaged review history entries in steps.jsonl. Some undo steps may be missing.");
  return { steps, needsRewrite: damaged || (contents.length > 0 && !contents.endsWith("\n")) };
}

export class HistoryConflictError extends Error {
  override name = "HistoryConflictError";
  readonly status = 409;
  constructor(rel: string) {
    super(`${rel} changed on disk since the history last saw it. Read GET /api/v1/history again in a moment and use the newest step.`);
  }
}

/**
 * The newest step id a project's history has given out (0 when it has none), read from its files: for a process that
 * does not hold the window's history (`notes --reopen`). Any step made later gets a higher id.
 */
export function lastIssuedStepId(projectDir: string): number {
  const store = join(resolve(projectDir), "review/out/history");
  const lastIdPath = join(store, "last-id");
  const lastId = existsSync(lastIdPath) ? Number(readFileSync(lastIdPath, "utf8")) : 0;
  return Math.max(Number.isSafeInteger(lastId) ? lastId : 0, readJournal(join(store, "steps.jsonl")).steps.at(-1)?.id ?? 0);
}

export function openHistory(projectDir: string, onChange?: () => void): WindowHistory {
  const root = resolve(projectDir);
  const store = join(root, "review/out/history");
  const blobs = join(store, "blobs");
  const journal = join(store, "steps.jsonl");
  const lastIdPath = join(store, "last-id");
  for (const dir of [join(root, "review"), join(root, "review/out"), store, blobs]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("Choose a project-local directory for review history.");
  }
  mkdirSync(blobs, { recursive: true });
  const loaded = readJournal(journal);
  let steps = loaded.steps;
  const lastId = existsSync(lastIdPath) ? Number(readFileSync(lastIdPath, "utf8")) : 0;
  let serial = Math.max(steps.at(-1)?.id ?? 0, Number.isSafeInteger(lastId) ? lastId : 0);
  // Migrate an existing project before an undo or repair can remove its highest id.
  if (serial !== lastId) replaceFile(lastIdPath, String(serial));
  let reopen: ((requestId: string) => void) | undefined;
  const known = new Map<string, Snapshot>();
  const pending = new Map<string, number>();
  function defer(rel: string) {
    if (!pending.has(rel)) pending.set(rel, performance.now());
  }
  const expected = new Map<string, { after: string | null }>();

  function canonicalName(input: string) {
    const name = posix(input);
    if (process.platform !== "win32") return name;
    const key = name.toLowerCase();
    if (key === "src") return key;
    for (const rel of known.keys()) if (rel.toLowerCase() === key) return rel;
    for (const rel of pending.keys()) if (rel.toLowerCase() === key) return rel;
    for (const rel of expected.keys()) if (rel.toLowerCase() === key) return rel;
    return name;
  }

  // Directory rename notifications can name only the directory. Compare both
  // its current descendants and the remembered descendants that disappeared.
  function scan(rels: string[], watching = false) {
    const found = new Map<string, Snapshot | null>();
    function visit(rel: string) {
      if (rel !== "src" && !coveredPath(rel)) return;
      const path = join(root, rel);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      // A watcher can report create and write separately before a rename. Neither confirms a new file.
      if (watching && stat?.isFile() && !known.has(rel)) {
        defer(rel);
        found.delete(rel);
        return;
      }
      if (stat?.isDirectory()) {
        // By the name the history knows: on Windows a case-only rename (Foo.ts to foo.ts) is then no change, instead of
        // a delete and a create whose undo the case-insensitive file system refuses.
        for (const entry of unlessGone(() => readdirSync(path)) ?? []) visit(canonicalName(rel + "/" + entry));
      } else if (stat?.isFile()) {
        const bytes = unlessGone(() => readFileSync(path));
        if (!bytes) {
          found.set(rel, null);
          return;
        }
        const hash = digest(bytes);
        const binary = bytes.includes(0) || !isUtf8(bytes);
        if (!binary && !existsSync(join(blobs, hash))) replaceFile(join(blobs, hash), bytes);
        found.set(rel, { hash, binary });
      } else if (coveredPath(rel)) {
        found.set(rel, null);
      }
    }
    for (const input of new Set(rels.map(canonicalName))) {
      if (input !== "src" && !coveredPath(input)) continue;
      for (const paths of [known.keys(), pending.keys()]) {
        for (const rel of paths) {
          if (rel === input || rel.startsWith(input + "/")) found.set(rel, null);
        }
      }
      // A named event may arrive from a nested directory that has since
      // become a link. Apply the same no-follow policy as a full tree scan.
      const parts = input.split("/");
      let parent = root;
      const local = parts.slice(0, -1).every(part => {
        parent = join(parent, part);
        return lstatSync(parent, { throwIfNoEntry: false })?.isDirectory();
      });
      if (local) visit(input);
    }
    return found;
  }

  function remember(updates: Map<string, Snapshot | null>) {
    for (const [rel, snapshot] of updates) {
      if (snapshot) known.set(rel, snapshot);
      else known.delete(rel);
    }
  }
  function save(next: HistoryStep[]) {
    replaceFile(journal, next.map(s => JSON.stringify(s) + "\n").join(""));
    steps = next;
  }

  function collectBlobs() {
    const referenced = new Set<string | null>();
    for (const snapshot of known.values()) referenced.add(snapshot.hash);
    for (const step of steps) {
      for (const f of step.files) {
        referenced.add(f.before);
        referenced.add(f.after);
      }
    }
    for (const entry of readdirSync(blobs, { withFileTypes: true })) {
      if (entry.isFile() && hashPattern.test(entry.name) && !referenced.has(entry.name)) {
        rmSync(join(blobs, entry.name), { force: true });
      }
    }
  }

  function append(step: HistoryStep) {
    if (steps.length >= maxSteps) {
      save([...steps.slice(1 - stepsAfterPruning), step]);
      return true;
    }
    appendFileSync(journal, JSON.stringify(step) + "\n");
    steps.push(step);
    return false;
  }

  function makeStep(files: Change[], who: HistoryStep["who"], label: string, requestId: string | null, caller?: string): HistoryStep {
    if (files.some(f => f.binary)) label += " (binary file changed, binary contents are not restored)";
    replaceFile(lastIdPath, String(serial + 1));
    return { id: ++serial, at: new Date().toISOString(), who, label, requestId, ...(caller ? { caller } : {}), files };
  }

  function record(rels: string[], who: HistoryStep["who"], label: string, requestId: string | null = null, caller?: string) {
    return recordChanges(scan(rels), who, label, requestId, caller);
  }

  function recordChanges(updates: Map<string, Snapshot | null>, who: HistoryStep["who"], label: string, requestId: string | null, caller?: string) {
    const files: Change[] = [];
    for (const [rel, next] of updates) {
      const before = known.get(rel);
      const seen = pending.delete(rel);
      if (!seen && who === "outside" && !before && next && temporaryName.test(basename(rel))) {
        defer(rel);
        updates.delete(rel);
        continue;
      }
      const after = next?.hash ?? null;
      const intent = expected.get(rel);
      if (intent && who === "outside" && intent.after === after) {
        updates.delete(rel);
        continue;
      }
      if (intent && who === "window" && intent.after !== after) throw new HistoryConflictError(rel);
      if ((before?.hash ?? null) !== after) {
        files.push({ rel, before: before?.hash ?? null, after, binary: !!(before?.binary || next?.binary) });
      }
    }
    if (!files.length) return null;
    // An edit can import a file just created. Undo must remove the import first.
    if (pending.size && files.some(f => f.before !== null)) {
      const created = [...pending.keys()].filter(rel => !temporaryName.test(basename(rel)));
      if (created.length) record(created, "outside", outsideLabel);
    }
    const step = makeStep(files, who, label, requestId, caller);
    const pruned = append(step);
    remember(updates);
    if (pruned) collectBlobs();
    onChange?.();
    return structuredClone(step);
  }

  function flushNewFiles() {
    if (pending.size) record([...pending.keys()], "outside", outsideLabel);
  }

  function groupAsAgent(sinceStepId: number, requestId: string, label: string, caller?: FoldCaller | readonly FoldCaller[], directedStep?: number): GroupResult {
    // Closing a request and grouping its writes may run before fs.watch.
    record(roots, "outside", outsideLabel);
    flushNewFiles();
    // Per caller, the newest of its own steps that folds in (no limit for the closing caller).
    const upTo = new Map<string, number>();
    for (const c of (caller === undefined ? [] : typeof caller === "string" || !Array.isArray(caller) ? [caller] : caller) as FoldCaller[]) {
      const [id, until] = typeof c === "string" ? [c, Infinity] : [c.caller, c.until];
      upTo.set(id, Math.max(upTo.get(id) ?? -Infinity, until));
    }
    // Folded into the request's one step: outside writes since the take, and the callers' own edits (agent steps with no request yet).
    // A directed edit has an exact journal id. A concurrent save by hand belongs
    // to the user even if it happened between take and close.
    const foldable = (step: HistoryStep) => step.id > sinceStepId &&
      (directedStep === undefined || (step.id === directedStep && step.who === "agent")) &&
      (step.who === "outside" || (step.who === "agent" && step.requestId === null && step.caller !== undefined && step.id <= (upTo.get(step.caller) ?? -Infinity)));
    // Per file, the newest step that is not folded (the user's window edit, another agent's, another request's).
    // Moving a write to that file past it would break the file's undo chain, so earlier writes to it stay where they are.
    const lastKept = new Map<string, number>();
    for (const step of steps) if (!foldable(step)) for (const file of step.files) lastKept.set(file.rel, step.id);
    const grouped = new Map<string, Change>();
    const separate = new Map<string, number[]>();
    const keep: HistoryStep[] = [];
    for (const step of steps) {
      if (!foldable(step)) {
        keep.push(step);
        continue;
      }
      const stays: Change[] = [];
      for (const file of step.files) {
        if ((lastKept.get(file.rel) ?? 0) > step.id) {
          stays.push(file);
          separate.set(file.rel, [...(separate.get(file.rel) ?? []), step.id]);
          continue;
        }
        const first = grouped.get(file.rel);
        if (first) {
          // Binary contents are never restored (undo skips them), so their chain can have a gap after an undo: no check.
          if (first.after !== file.before && !first.binary && !file.binary) throw new HistoryConflictError(file.rel);
          first.after = file.after;
          first.binary ||= file.binary;
        } else grouped.set(file.rel, { ...file });
      }
      // A step whose files are all left out stays whole; one with some folded keeps the rest under its own id.
      if (stays.length) keep.push(stays.length === step.files.length ? step : { ...step, files: stays });
    }
    // A file created and deleted inside the request (an editor's or sed's temp file, a lock) is no change: it is left out.
    const files = [...grouped.values()].filter((f) => f.before !== null || f.after !== null);
    if (directedStep !== undefined && files.length === 0) {
      throw new Error("The directed edit is no longer the current change. Recheck the film before closing");
    }
    // Always one agent step per close, even when it folds no film file: undo reopens the request through it.
    const step = makeStep(files, "agent", label, requestId);
    save([...keep, step]);
    collectBlobs();
    onChange?.();
    return { step: structuredClone(step), separate: [...separate].map(([rel, ids]) => ({ rel, steps: ids })) };
  }

  function blob(hash: string | null) {
    if (hash === null) return null;
    if (!hashPattern.test(hash)) throw new Error("Invalid history blob hash.");
    const bytes = readFileSync(join(blobs, hash));
    if (digest(bytes) !== hash) throw new Error("History blob contents changed.");
    return bytes.toString("utf8");
  }

  function undo(): HistoryStep {
    const step = steps.at(-1);
    if (!step) throw new Error("nothing to undo");
    const written: Change[] = [];
    const restored = new Map<string, Snapshot | null>();
    try {
      {
        const edits = [];
        for (const file of step.files) {
          if (file.binary) continue;
          if (!coveredPath(file.rel) || fileVersion(root, file.rel) !== (file.after ?? "")) {
            throw new HistoryConflictError(file.rel);
          }
          edits.push({ ...file, previous: blob(file.before) });
        }
        for (const edit of edits) {
          try {
            editProjectFile(root, edit.rel, () => edit.previous, edit.after ?? "");
          } catch (err) {
            if (err instanceof EditConflictError) throw new HistoryConflictError(edit.rel);
            throw err;
          }
          written.push(edit);
          restored.set(edit.rel, edit.before === null ? null : { hash: edit.before, binary: false });
        }
      }
      // Reopen takes the store lock. A busy lock leaves the group retryable; its write is not a history step.
      if (step.who === "agent" && step.requestId !== null && reopen) reopen(step.requestId);
      save(steps.slice(0, -1));
    } catch (err) {
      for (const edit of written.reverse()) {
        try { editProjectFile(root, edit.rel, () => blob(edit.after), edit.before ?? ""); }
        catch { /* Preserve an intervening edit and surface the original failure. */ }
      }
      throw err;
    }
    remember(restored);
    collectBlobs();
    onChange?.();
    return structuredClone(step);
  }

  remember(scan(roots));
  const latestByFile = new Map<string, Change>();
  for (const step of steps) {
    for (const file of step.files) latestByFile.set(canonicalName(file.rel), file);
  }
  const offline: Change[] = [];
  for (const [rel, file] of latestByFile) {
    const current = known.get(rel);
    const after = current?.hash ?? null;
    if (file.after === after) continue;
    // An edge may be marked binary because of its before-side only. Its
    // after-side was text if we have its blob, including for older journals.
    const wasBinary = file.binary && file.after !== null && !existsSync(join(blobs, file.after));
    offline.push({ rel, before: file.after, after, binary: wasBinary || !!current?.binary });
  }
  if (loaded.needsRewrite || steps.length > maxSteps) save(steps.slice(-maxSteps));
  if (offline.length) {
    append(makeStep(offline, "outside", outsideLabel, null));
    onChange?.();
  }
  collectBlobs();

  return {
    record, groupAsAgent, undo, flushNewFiles,
    observe(rels) {
      recordChanges(scan(rels, true), "outside", outsideLabel, null);
      // Continuous events restart the watcher's quiet timer. Confirm only names old enough to be due.
      const due = performance.now() - maxPendingMs;
      const expired = [...pending.keys()].filter(rel => pending.get(rel)! <= due);
      if (expired.length) record(expired, "outside", outsideLabel);
    },
    list: (limit = steps.length) => structuredClone(steps.slice().reverse().slice(0, Math.max(0, limit))),
    lastStepId: () => steps.at(-1)?.id ?? 0,
    onUndoAgent(cb: (requestId: string) => void) { reopen = cb; },
    // Register before a window write if its caller can yield before record().
    // Release in finally, including when the writer's own CAS fails.
    expectWrite(rel: string, after: string | null) {
      const name = canonicalName(rel);
      if (expected.has(name)) throw new HistoryConflictError(name);
      record([name], "outside", outsideLabel);
      const intent = { after };
      expected.set(name, intent);
      return () => {
        if (expected.get(name) !== intent) return;
        expected.delete(name);
        record([name], "outside", outsideLabel);
      };
    },
  };
}
