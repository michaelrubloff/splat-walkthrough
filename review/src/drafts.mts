import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Vec3 } from "./film-types.ts";
import type { JsonValue } from "./filmEdit-types.ts";
import type { Note, Stage } from "./notesFormat.ts";

export type { Stage };

export type Draft = {
  id: number;
  made: string;
  status: "open" | "done";
  stage: Stage;
  takenBy: string | null;
  takenAt: number | null; // history step id when taken
  reply: string | null;
  item: { group: "Effects" | "Graphics"; id: string; name: string } | null; // null: "@" line naming nothing
  cue: Record<string, JsonValue> | null; // effects: literal values incl. kind, at, from
  text: string; // the user's words, may be ""
  t: number;
  frame: number;
  anchor: { a: ["arr" | "dep", number]; o: number } | null;
  where: Note["where"]; // lens at the drop
  point: Note["point"]; // clicked point; null until picked
  active: Note["active"]; // what was active at the drop
};

export type NewDraft = Omit<Draft, "id" | "made" | "status" | "stage" | "takenBy" | "takenAt" | "reply">;

export type DraftPatch = Partial<
  Pick<Draft, "item" | "cue" | "text" | "t" | "frame" | "anchor" | "where" | "point" | "active">
>;

const MAX_DRAFT_TEXT_LEN = 4000;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const isVec3 = (v: unknown): v is Vec3 =>
  Array.isArray(v) && v.length === 3 && v.every((x) => isFiniteNum(x));

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

const checkJsonValue = (v: unknown, label: string): JsonValue => {
  if (v === null || typeof v === "boolean" || typeof v === "string") return v;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`${label} must contain only finite numbers`);
    return v;
  }
  if (Array.isArray(v)) {
    return v.map((x) => checkJsonValue(x, label));
  }
  if (isRecord(v)) {
    const out: { [k: string]: JsonValue } = {};
    for (const key of Object.keys(v)) {
      Object.defineProperty(out, key, {
        value: checkJsonValue(v[key], label),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  throw new Error(`${label} must contain only JSON values`);
};

const checkItem = (v: unknown): Draft["item"] => {
  if (v === null) return null;
  if (
    !isRecord(v) ||
    (v.group !== "Effects" && v.group !== "Graphics") ||
    typeof v.id !== "string" ||
    v.id.length === 0 ||
    typeof v.name !== "string"
  ) {
    throw new Error('draft.item must be null or { group: "Effects" | "Graphics", id, name }');
  }
  return { group: v.group, id: v.id, name: v.name };
};

const checkCue = (v: unknown): Draft["cue"] => {
  if (v === null) return null;
  if (!isRecord(v)) {
    throw new Error("draft.cue must be null or a plain object of JSON values");
  }
  return checkJsonValue(v, "draft.cue") as Record<string, JsonValue>;
};

const checkAnchor = (v: unknown): Draft["anchor"] => {
  if (v === null) return null;
  if (
    !isRecord(v) ||
    !Array.isArray(v.a) ||
    v.a.length !== 2 ||
    (v.a[0] !== "arr" && v.a[0] !== "dep") ||
    typeof v.a[1] !== "number" ||
    !Number.isInteger(v.a[1]) ||
    v.a[1] < 0 ||
    !isFiniteNum(v.o)
  ) {
    throw new Error('draft.anchor must be null or { a: ["arr" | "dep", stopIndex], o }');
  }
  return { a: [v.a[0], v.a[1]], o: v.o };
};

const checkWhere = (v: unknown): Note["where"] => {
  if (
    !isRecord(v) ||
    !isFiniteNum(v.u) ||
    !isFiniteNum(v.v) ||
    !isFiniteNum(v.y) ||
    !isFiniteNum(v.place) ||
    !isVec3(v.world)
  ) {
    throw new Error("draft.where must have finite u, v, y, place and world [x, y, z]");
  }
  return {
    u: v.u,
    v: v.v,
    y: v.y,
    place: v.place,
    world: [v.world[0], v.world[1], v.world[2]],
  };
};

const checkPoint = (v: unknown): Note["point"] => {
  if (v === null) return null;
  if (
    !isRecord(v) ||
    !isFiniteNum(v.u) ||
    !isFiniteNum(v.v) ||
    !isFiniteNum(v.y) ||
    !isVec3(v.world) ||
    (v.dist !== undefined && !isFiniteNum(v.dist))
  ) {
    throw new Error("draft.point must be null or have finite u, v, y, world [x, y, z] and optional finite dist");
  }
  return {
    u: v.u,
    v: v.v,
    y: v.y,
    world: [v.world[0], v.world[1], v.world[2]],
    ...(v.dist !== undefined ? { dist: v.dist } : {}),
  };
};

const checkActive = (v: unknown): Note["active"] => {
  if (
    !isRecord(v) ||
    !(v.walk === null || typeof v.walk === "string") ||
    !isStringArray(v.effects) ||
    !isStringArray(v.graphics) ||
    !isFiniteNum(v.speed)
  ) {
    throw new Error("draft.active must have walk, effects, graphics and finite speed");
  }
  return {
    walk: v.walk,
    effects: [...v.effects],
    graphics: [...v.graphics],
    speed: v.speed,
  };
};

export const checkNewDraft = (raw: unknown): NewDraft => {
  if (!isRecord(raw)) {
    throw new Error("draft must be an object");
  }
  if (!isFiniteNum(raw.t)) {
    throw new Error("draft.t must be a finite number");
  }
  if (!isFiniteNum(raw.frame)) {
    throw new Error("draft.frame must be a finite number");
  }
  if (typeof raw.text !== "string" || raw.text.length > MAX_DRAFT_TEXT_LEN) {
    throw new Error(`draft.text must be a string of at most ${MAX_DRAFT_TEXT_LEN} characters`);
  }
  return {
    item: checkItem(raw.item),
    cue: checkCue(raw.cue),
    text: raw.text,
    t: raw.t,
    frame: raw.frame,
    anchor: checkAnchor(raw.anchor),
    where: checkWhere(raw.where),
    point: checkPoint(raw.point),
    active: checkActive(raw.active),
  };
};

export const checkDraftPatch = (raw: unknown): DraftPatch => {
  if (!isRecord(raw)) {
    throw new Error("patch must be an object");
  }
  const patch: DraftPatch = {};
  for (const key of Object.keys(raw)) {
    if (key === "item") {
      patch.item = checkItem(raw.item);
    } else if (key === "cue") {
      patch.cue = checkCue(raw.cue);
    } else if (key === "text") {
      if (typeof raw.text !== "string" || raw.text.length > MAX_DRAFT_TEXT_LEN) {
        throw new Error(`patch.text must be a string of at most ${MAX_DRAFT_TEXT_LEN} characters`);
      }
      patch.text = raw.text;
    } else if (key === "t") {
      if (!isFiniteNum(raw.t)) throw new Error("patch.t must be a finite number");
      patch.t = raw.t;
    } else if (key === "frame") {
      if (!isFiniteNum(raw.frame)) throw new Error("patch.frame must be a finite number");
      patch.frame = raw.frame;
    } else if (key === "anchor") {
      patch.anchor = checkAnchor(raw.anchor);
    } else if (key === "where") {
      patch.where = checkWhere(raw.where);
    } else if (key === "point") {
      patch.point = checkPoint(raw.point);
    } else if (key === "active") {
      patch.active = checkActive(raw.active);
    } else {
      throw new Error(`unknown patch field: ${key}`);
    }
  }
  return patch;
};

type DraftsFile = {
  format: "splat-walkthrough-drafts";
  version: 1;
  nextId: number;
  drafts: Draft[];
};

const LOCK_TIMEOUT_MS = 2000;
const STALE_LOCK_MS = 10_000;
const LOCK_BUSY_MSG =
  "another process is writing review/drafts.json; if none is, delete review/drafts.lock";
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));

const sleepSync = (ms: number): void => {
  Atomics.wait(sleepBuf, 0, 0, ms);
};

const isRetryableFsError = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === "EEXIST" || code === "EPERM" || code === "EACCES" || code === "EBUSY";
};

const draftsPaths = (projectDir: string) => {
  const root = resolve(projectDir);
  const reviewDir = join(root, "review");
  return {
    root,
    reviewDir,
    draftsPath: join(reviewDir, "drafts.json"),
    lockPath: join(reviewDir, "drafts.lock"),
  };
};

const readDoc = (draftsPath: string): DraftsFile => {
  const deadline = Date.now() + 500;
  let text: string;
  while (true) {
    try {
      text = readFileSync(draftsPath, "utf8");
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT") {
        return { format: "splat-walkthrough-drafts", version: 1, nextId: 1, drafts: [] };
      }
      if ((code === "EPERM" || code === "EACCES" || code === "EBUSY") && Date.now() < deadline) {
        sleepSync(10);
        continue;
      }
      throw err;
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("review/drafts.json is damaged: fix it or move it away");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("review/drafts.json is not a drafts file: fix it or move it away");
  }
  const raw = parsed as Record<string, unknown>;
  if (raw.format !== "splat-walkthrough-drafts" || raw.version !== 1 || !Array.isArray(raw.drafts)) {
    throw new Error("review/drafts.json is not a drafts file: fix it or move it away");
  }
  for (const item of raw.drafts) {
    if (
      typeof item !== "object" ||
      item === null ||
      Array.isArray(item) ||
      typeof (item as Record<string, unknown>).id !== "number" ||
      !Number.isFinite((item as Record<string, unknown>).id as number)
    ) {
      throw new Error("review/drafts.json is not a drafts file: fix it or move it away");
    }
  }
  const drafts = raw.drafts as Draft[];
  const maxId = drafts.reduce((m, x) => Math.max(m, x.id), 0);
  const nextId =
    typeof raw.nextId === "number" && Number.isInteger(raw.nextId) && raw.nextId > maxId
      ? raw.nextId
      : maxId + 1;
  return { format: "splat-walkthrough-drafts", version: 1, nextId, drafts };
};

const writeDoc = (draftsPath: string, doc: DraftsFile): void => {
  mkdirSync(dirname(draftsPath), { recursive: true });
  const tmp = `${draftsPath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
    const deadline = Date.now() + 500;
    while (true) {
      try {
        renameSync(tmp, draftsPath);
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if ((code === "EPERM" || code === "EACCES" || code === "EBUSY") && Date.now() < deadline) {
          sleepSync(10);
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
};

const tryAcquireLock = (lockPath: string): boolean => {
  try {
    const fd = openSync(lockPath, "wx");
    try {
      writeSync(fd, `${process.pid}\n`);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (err) {
    if (isRetryableFsError(err)) {
      return false;
    }
    throw err;
  }
};

const isStaleLock = (lockPath: string): boolean => {
  let mtimeMs: number;
  let content: string;
  try {
    mtimeMs = statSync(lockPath).mtimeMs;
    content = readFileSync(lockPath, "utf8").trim();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return true;
    return false;
  }
  if (Date.now() - mtimeMs > STALE_LOCK_MS) {
    return true;
  }
  if (/^\d+$/.test(content)) {
    const pid = Number(content);
    if (pid > 0) {
      try {
        process.kill(pid, 0);
        return false;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        return code === "ESRCH";
      }
    }
  }
  return false;
};

const withLock = <T,>(reviewDir: string, lockPath: string, fn: () => T): T => {
  mkdirSync(reviewDir, { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let acquired = false;
  while (true) {
    if (tryAcquireLock(lockPath)) {
      acquired = true;
      break;
    }
    if (Date.now() >= deadline) {
      break;
    }
    sleepSync(5 + Math.floor(Math.random() * 10));
  }
  if (!acquired) {
    if (isStaleLock(lockPath)) {
      rmSync(lockPath, { force: true });
      acquired = tryAcquireLock(lockPath);
    }
    if (!acquired) {
      throw new Error(LOCK_BUSY_MSG);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lockPath, { force: true });
  }
};

export const withDraftsLock = <T,>(projectDir: string, fn: () => T): T => {
  const { reviewDir, lockPath } = draftsPaths(projectDir);
  return withLock(reviewDir, lockPath, fn);
};

export const loadDrafts = (projectDir: string): Draft[] => {
  const { draftsPath } = draftsPaths(projectDir);
  return readDoc(draftsPath).drafts;
};

export const addDraft = (projectDir: string, d: NewDraft): Draft => {
  const { reviewDir, draftsPath, lockPath } = draftsPaths(projectDir);
  return withLock(reviewDir, lockPath, () => {
    const doc = readDoc(draftsPath);
    const id = doc.nextId;
    const copy = structuredClone(d);
    const draft: Draft = {
      ...copy,
      id,
      made: new Date().toISOString(),
      status: "open",
      stage: "draft",
      takenBy: null,
      takenAt: null,
      reply: null,
    };
    doc.drafts.push(draft);
    doc.nextId = id + 1;
    writeDoc(draftsPath, doc);
    return draft;
  });
};

export const updateDraft = (projectDir: string, id: number, patch: DraftPatch): Draft => {
  const { reviewDir, draftsPath, lockPath } = draftsPaths(projectDir);
  return withLock(reviewDir, lockPath, () => {
    const doc = readDoc(draftsPath);
    const idx = doc.drafts.findIndex((x) => x.id === id);
    if (idx < 0) {
      throw new Error(`no draft ${id}`);
    }
    const cur = doc.drafts[idx];
    if (cur.status !== "open") {
      throw new Error(`draft ${id} is done and cannot be edited; reopen it first`);
    }
    if (cur.stage === "taken") {
      throw new Error(`draft ${id} is taken by the agent and cannot be edited`);
    }
    if (cur.stage !== "draft") {
      throw new Error(`draft ${id} is submitted and cannot be edited; withdraw it first`);
    }
    const copy = structuredClone(patch);
    const updated: Draft = {
      ...cur,
      ...(copy.item !== undefined ? { item: copy.item } : {}),
      ...(copy.cue !== undefined ? { cue: copy.cue } : {}),
      ...(copy.text !== undefined ? { text: copy.text } : {}),
      ...(copy.t !== undefined ? { t: copy.t } : {}),
      ...(copy.frame !== undefined ? { frame: copy.frame } : {}),
      ...(copy.anchor !== undefined ? { anchor: copy.anchor } : {}),
      ...(copy.where !== undefined ? { where: copy.where } : {}),
      ...(copy.point !== undefined ? { point: copy.point } : {}),
      ...(copy.active !== undefined ? { active: copy.active } : {}),
    };
    doc.drafts[idx] = updated;
    writeDoc(draftsPath, doc);
    return updated;
  });
};

export const deleteDraft = (projectDir: string, id: number): void => {
  const { reviewDir, draftsPath, lockPath } = draftsPaths(projectDir);
  withLock(reviewDir, lockPath, () => {
    const doc = readDoc(draftsPath);
    const idx = doc.drafts.findIndex((x) => x.id === id);
    if (idx < 0) {
      throw new Error(`no draft ${id}`);
    }
    doc.drafts.splice(idx, 1);
    writeDoc(draftsPath, doc);
  });
};

export const mutateDrafts = <T,>(
  projectDir: string,
  fn: (drafts: Draft[]) => { save: boolean; value: T },
): T => {
  const { reviewDir, draftsPath, lockPath } = draftsPaths(projectDir);
  return withLock(reviewDir, lockPath, () => {
    const doc = readDoc(draftsPath);
    const res = fn(doc.drafts);
    if (res.save) {
      writeDoc(draftsPath, doc);
    }
    return res.value;
  });
};
