import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { withDraftsLock } from "./drafts.mts";
import { EditConflictError, editProjectFile, fileVersion } from "./filmEdit.mts";
import { withNotesLock } from "./notes.mts";

export type HistoryStep = {
  id: number;
  at: string;
  who: "window" | "agent" | "outside";
  label: string;
  requestId: string | null;
  files: { rel: string; before: string | null; after: string | null; binary: boolean }[];
};

export type History = {
  record(rels: string[], who: HistoryStep["who"], label: string, requestId?: string | null): HistoryStep | null;
  lastStepId(): number;
  groupAsAgent(sinceStepId: number, requestId: string, label: string): HistoryStep | null;
  undo(): HistoryStep;
  list(limit?: number): HistoryStep[];
  onUndoAgent(cb: (requestId: string) => void): void;
};

type WindowHistory = History & { expectWrite(rel: string, after: string | null): () => void };

type Change = HistoryStep["files"][number];
type Snapshot = { hash: string; binary: boolean };
const notes = "review/notes.json";
const drafts = "review/drafts.json";
const roots = ["src", notes, drafts];
const maxSteps = 500;
const stepsAfterPruning = 400;
const hashPattern = /^[0-9a-f]{64}$/;
export const outsideLabel = "file changed outside the window";
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const posix = (rel: string) => rel.replaceAll("\\", "/");

function replaceFile(path: string, contents: string | Buffer) {
  const temp = join(dirname(path), randomUUID() + ".tmp");
  try {
    writeFileSync(temp, contents, { flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function coveredPath(rel: string): boolean {
  const name = posix(rel);
  if (name.split("/").some(part => !part || part === "." || part === ".." || /[:\0]/.test(part))) return false;
  const key = process.platform === "win32" ? name.toLowerCase() : name;
  return key === notes || key === drafts ||
    (key.startsWith("src/") && key !== "src/generated" && !key.startsWith("src/generated/"));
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
    super(`${rel} changed on disk. Reload the history and try again.`);
  }
}

function withDraftsRestoreLock<T>(projectDir: string, restore: () => T): T {
  return withDraftsLock(projectDir, restore);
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
  const expected = new Map<string, { after: string | null }>();

  function canonicalName(input: string) {
    const name = posix(input);
    if (process.platform !== "win32") return name;
    const key = name.toLowerCase();
    if (key === notes || key === drafts || key === "src") return key;
    for (const rel of known.keys()) if (rel.toLowerCase() === key) return rel;
    for (const rel of expected.keys()) if (rel.toLowerCase() === key) return rel;
    return name;
  }

  // Directory rename notifications can name only the directory. Compare both
  // its current descendants and the remembered descendants that disappeared.
  function scan(rels: string[]) {
    const found = new Map<string, Snapshot | null>();
    function visit(rel: string) {
      if (rel !== "src" && !coveredPath(rel)) return;
      const path = join(root, rel);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat?.isDirectory()) {
        for (const entry of readdirSync(path)) visit(rel + "/" + entry);
      } else if (stat?.isFile()) {
        const bytes = readFileSync(path);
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
      for (const rel of known.keys()) {
        if (rel === input || rel.startsWith(input + "/")) found.set(rel, null);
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

  function makeStep(files: Change[], who: HistoryStep["who"], label: string, requestId: string | null): HistoryStep {
    if (files.some(f => f.binary)) label += " (binary file changed, binary contents are not restored)";
    replaceFile(lastIdPath, String(serial + 1));
    return { id: ++serial, at: new Date().toISOString(), who, label, requestId, files };
  }

  function record(rels: string[], who: HistoryStep["who"], label: string, requestId: string | null = null) {
    const updates = scan(rels);
    const files: Change[] = [];
    for (const [rel, next] of updates) {
      const before = known.get(rel);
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
    const step = makeStep(files, who, label, requestId);
    const pruned = append(step);
    remember(updates);
    if (pruned) collectBlobs();
    onChange?.();
    return structuredClone(step);
  }

  function groupAsAgent(sinceStepId: number, requestId: string, label: string) {
    // Closing a request and grouping its writes may run before fs.watch.
    record(roots, "outside", outsideLabel);
    const grouped = new Map<string, Change>();
    const keep: HistoryStep[] = [];
    // The user's drafts and notes are never part of an agent step: the page writes them while the agent works, and
    // undoing the agent must not delete them. The request's own close is reverted by reopen (onUndoAgent).
    const isStore = (f: Change) => f.rel === notes || f.rel === drafts;
    for (const original of steps) {
      let step = original;
      if (step.id > sinceStepId && step.who === "outside" && step.files.some(isStore)) {
        const own = step.files.filter(isStore);
        keep.push({ ...step, files: own });
        const rest = step.files.filter(f => !isStore(f));
        if (!rest.length) continue;
        step = { ...step, files: rest };
      }
      if (step.id <= sinceStepId || step.who !== "outside") {
        // Moving this file's earlier outside edits past a window edit would
        // break its undo chain. Leave both steps in their original order.
        for (const file of step.files) if (grouped.has(file.rel)) throw new HistoryConflictError(file.rel);
        keep.push(step);
        continue;
      }
      for (const file of step.files) {
        const first = grouped.get(file.rel);
        if (first) {
          if (first.after !== file.before) throw new HistoryConflictError(file.rel);
          first.after = file.after;
          first.binary ||= file.binary;
        } else grouped.set(file.rel, { ...file });
      }
    }
    if (!grouped.size) return null;
    const step = makeStep([...grouped.values()], "agent", label, requestId);
    save([...keep, step]);
    collectBlobs();
    onChange?.();
    return structuredClone(step);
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
    // Global lock order shared with requests.mts: drafts.lock before notes.lock.
    const withLocks = (work: () => void) => {
      const lockNotes = () => step.files.some(f => f.rel === notes) ? withNotesLock(root, work) : work();
      if (step.files.some(f => f.rel === drafts)) withDraftsRestoreLock(root, lockNotes);
      else lockNotes();
    };
    const written: Change[] = [];
    const restored = new Map<string, Snapshot | null>();
    try {
      withLocks(() => {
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
      });
      // Reopen takes its own store lock. A busy lock leaves the group retryable.
      if (step.who === "agent" && step.requestId !== null && reopen) {
        const requests = step.files.map(f => f.rel).filter(rel => rel === notes || rel === drafts);
        const before = scan(requests);
        reopen(step.requestId);
        for (const [rel, next] of scan(requests)) {
          const prior = before.get(rel)?.hash ?? null;
          if (prior === (next?.hash ?? null)) continue;
          restored.set(rel, next);
          written.push({ rel, before: next?.hash ?? null, after: prior, binary: false });
        }
      }
      save(steps.slice(0, -1));
    } catch (err) {
      if (written.length) withLocks(() => {
        for (const edit of written.reverse()) {
          try { editProjectFile(root, edit.rel, () => blob(edit.after), edit.before ?? ""); }
          catch { /* Preserve an intervening edit and surface the original failure. */ }
        }
      });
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
    record, groupAsAgent, undo,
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
