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
import type { Background, Vec3 } from "./film-types.ts";

export type Note = {
  id: number;
  t: number;
  frame: number;
  text: string;
  status: "open" | "done";
  where: { u: number; v: number; y: number; place: number; world: Vec3 };
  looking: { yawDeg: number; pitchDeg: number; target: string | null };
  active: { walk: string | null; effects: string[]; graphics: string[]; speed: number };
  point: { u: number; v: number; y: number; world: Vec3 } | null;
  background: Background | null; // set only by "Note it" on a background
  thumb: string | null;
  made: string;
  reply: string | null;
};

export type NewNote = Omit<Note, "id" | "made" | "status" | "reply" | "thumb">;

type NotesFile = {
  format: "splat-walkthrough-notes";
  version: 1;
  nextId: number;
  notes: Note[];
};

const LOCK_TIMEOUT_MS = 2000;
const STALE_LOCK_MS = 10_000;
const LOCK_BUSY_MSG =
  "another process is writing review/notes.json; if none is, delete review/notes.lock";
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));

const sleepSync = (ms: number): void => {
  Atomics.wait(sleepBuf, 0, 0, ms);
};

const isRetryableFsError = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === "EEXIST" || code === "EPERM" || code === "EACCES" || code === "EBUSY";
};

const notesPaths = (projectDir: string) => {
  const root = resolve(projectDir);
  const reviewDir = join(root, "review");
  return {
    root,
    reviewDir,
    notesPath: join(reviewDir, "notes.json"),
    thumbsDir: join(reviewDir, "thumbs"),
    lockPath: join(reviewDir, "notes.lock"),
  };
};

const readDoc = (notesPath: string): NotesFile => {
  const deadline = Date.now() + 500;
  let text: string;
  while (true) {
    try {
      text = readFileSync(notesPath, "utf8");
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT") {
        return { format: "splat-walkthrough-notes", version: 1, nextId: 1, notes: [] };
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
    throw new Error("review/notes.json is damaged: fix it or move it away");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("review/notes.json is not a notes file: fix it or move it away");
  }
  const raw = parsed as Record<string, unknown>;
  if (raw.format !== "splat-walkthrough-notes" || raw.version !== 1 || !Array.isArray(raw.notes)) {
    throw new Error("review/notes.json is not a notes file: fix it or move it away");
  }
  for (const item of raw.notes) {
    if (
      typeof item !== "object" ||
      item === null ||
      Array.isArray(item) ||
      typeof (item as Record<string, unknown>).id !== "number" ||
      !Number.isFinite((item as Record<string, unknown>).id as number)
    ) {
      throw new Error("review/notes.json is not a notes file: fix it or move it away");
    }
  }
  const notes = raw.notes as Note[];
  const maxId = notes.reduce((m, x) => Math.max(m, x.id), 0);
  const nextId =
    typeof raw.nextId === "number" && Number.isInteger(raw.nextId) && raw.nextId > maxId
      ? raw.nextId
      : maxId + 1;
  return { format: "splat-walkthrough-notes", version: 1, nextId, notes };
};

const writeDoc = (notesPath: string, doc: NotesFile): void => {
  mkdirSync(dirname(notesPath), { recursive: true });
  const tmp = `${notesPath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
    const deadline = Date.now() + 500;
    while (true) {
      try {
        renameSync(tmp, notesPath);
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

export const loadNotes = (projectDir: string): Note[] => {
  const { notesPath } = notesPaths(projectDir);
  return readDoc(notesPath).notes;
};

export const addNote = (projectDir: string, n: NewNote, thumbJpeg?: Uint8Array): Note => {
  const { reviewDir, notesPath, thumbsDir, lockPath } = notesPaths(projectDir);
  return withLock(reviewDir, lockPath, () => {
    const doc = readDoc(notesPath);
    const id = doc.nextId;
    let thumb: string | null = null;
    if (thumbJpeg && thumbJpeg.byteLength > 0) {
      mkdirSync(thumbsDir, { recursive: true });
      writeFileSync(join(thumbsDir, `${id}.jpg`), thumbJpeg);
      thumb = `review/thumbs/${id}.jpg`;
    }
    const copy = structuredClone(n);
    const note: Note = {
      ...copy,
      id,
      status: "open",
      thumb,
      made: new Date().toISOString(),
      reply: null,
    };
    doc.notes.push(note);
    doc.nextId = id + 1;
    writeDoc(notesPath, doc);
    return note;
  });
};

export const updateNote = (
  projectDir: string,
  id: number,
  patch: Partial<Pick<Note, "text" | "status" | "reply">>,
): Note => {
  const { reviewDir, notesPath, lockPath } = notesPaths(projectDir);
  return withLock(reviewDir, lockPath, () => {
    const doc = readDoc(notesPath);
    const idx = doc.notes.findIndex((x) => x.id === id);
    if (idx < 0) {
      throw new Error(`no note ${id}`);
    }
    const cur = doc.notes[idx];
    const updated: Note = {
      ...cur,
      ...(patch.text !== undefined ? { text: patch.text } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.reply !== undefined ? { reply: patch.reply } : {}),
    };
    doc.notes[idx] = updated;
    writeDoc(notesPath, doc);
    return updated;
  });
};

export const deleteNote = (projectDir: string, id: number): void => {
  const { root, reviewDir, notesPath, lockPath } = notesPaths(projectDir);
  withLock(reviewDir, lockPath, () => {
    const doc = readDoc(notesPath);
    const idx = doc.notes.findIndex((x) => x.id === id);
    if (idx < 0) {
      throw new Error(`no note ${id}`);
    }
    const [removed] = doc.notes.splice(idx, 1);
    writeDoc(notesPath, doc);
    if (removed.thumb) {
      rmSync(resolve(root, removed.thumb), { force: true });
    }
  });
};

const formatTime = (t: number): string => {
  const cs = Math.round(Math.max(0, t) * 100);
  const mins = Math.floor(cs / 6000);
  const rem = (cs % 6000) / 100;
  return `${mins}:${rem.toFixed(2).padStart(5, "0")}`;
};

const fmtNum = (n: number): string => String(Number(n.toFixed(4)) + 0);
const fmtVec3 = (v: Vec3): string => `[${v.map(fmtNum).join(", ")}]`;

const formatBackground = (bg: Background): string =>
  "color" in bg
    ? `{ color: ${fmtVec3(bg.color)} }`
    : `{ sky: { top: ${fmtVec3(bg.sky.top)}, low: ${fmtVec3(bg.sky.low)} } }`;

export const formatNotes = (
  notes: Note[],
  film: { durationS: number; frames: number } | null,
  opts?: { all?: boolean },
): string => {
  const showAll = Boolean(opts?.all);
  const openCount = notes.filter((x) => x.status === "open").length;
  const shown = showAll ? notes : notes.filter((x) => x.status === "open");
  const openLabel = `${openCount} open ${openCount === 1 ? "note" : "notes"}`;
  const header =
    film !== null
      ? `${openLabel} · film ${film.durationS.toFixed(2)} s, ${film.frames} frames · review/notes.json`
      : `${openLabel} · review/notes.json`;

  const lines: string[] = [header];
  for (const note of shown) {
    const pastEnd = film !== null && (note.t > film.durationS || note.frame >= film.frames);
    lines.push(
      `#${note.id}  ${formatTime(note.t)}  frame ${note.frame}  ${note.status}${
        pastEnd ? "  (past the end of the film)" : ""
      }`,
    );
    for (const line of note.text.split(/\r?\n/)) {
      lines.push(`    ${line}`);
    }
    if (note.reply !== null && note.reply !== "") {
      lines.push(`    reply: ${note.reply}`);
    }
    const yaw = Math.round(note.looking.yawDeg) || 0;
    const pitch = Math.round(note.looking.pitchDeg) || 0;
    const lookTarget = note.looking.target ? ` at ${note.looking.target}` : "";
    lines.push(
      `    lens u ${note.where.u.toFixed(2)} v ${note.where.v.toFixed(2)} y ${note.where.y.toFixed(2)} · ` +
        `looking yaw ${yaw} pitch ${pitch}${lookTarget} · ${note.active.speed.toFixed(2)} m/s`,
    );
    const activeParts: string[] = [];
    if (note.active.walk) activeParts.push(`walk: ${note.active.walk}`);
    if (note.active.effects.length > 0) activeParts.push(`effects: ${note.active.effects.join(", ")}`);
    if (note.active.graphics.length > 0) activeParts.push(`graphics: ${note.active.graphics.join(", ")}`);
    if (activeParts.length > 0) {
      lines.push(`    ${activeParts.join(" · ")}`);
    }
    if (note.point !== null) {
      lines.push(
        `    point: u ${note.point.u.toFixed(2)} v ${note.point.v.toFixed(2)} y ${note.point.y.toFixed(2)}`,
      );
    }
    if (note.background !== null) {
      lines.push(`    background: ${formatBackground(note.background)}`);
    }
  }
  return lines.join("\n");
};
