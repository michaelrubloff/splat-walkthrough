import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Background } from "./film-types.ts";
import { formatNotes, type NewNote, type Note, type NotePatch, type Stage } from "./notesFormat.ts";
import {
  checkActive,
  checkPoint,
  checkWhere,
  createReviewStore,
  isFiniteNum,
  isRecord,
  isVec3,
} from "./reviewStore.mts";

export { formatNotes, type NewNote, type Note, type NotePatch, type Stage };

const MAX_NOTE_TEXT_LEN = 4000;
const MAX_THUMB_BYTES = 2 * 1024 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const checkBackground = (v: unknown): Background | null => {
  if (v === null) return null;
  if (!isRecord(v)) {
    throw new Error("note.background must be null, { color: [r, g, b] }, or { sky: { top, low } }");
  }
  const keys = Object.keys(v);
  if (keys.length === 1 && keys[0] === "color") {
    if (!isVec3(v.color)) {
      throw new Error("note.background.color must be three finite numbers");
    }
    return { color: [v.color[0], v.color[1], v.color[2]] };
  }
  if (keys.length === 1 && keys[0] === "sky" && isRecord(v.sky)) {
    const skyKeys = Object.keys(v.sky);
    if (skyKeys.length === 2 && isVec3(v.sky.top) && isVec3(v.sky.low)) {
      return {
        sky: {
          top: [v.sky.top[0], v.sky.top[1], v.sky.top[2]],
          low: [v.sky.low[0], v.sky.low[1], v.sky.low[2]],
        },
      };
    }
  }
  throw new Error("note.background must be null, { color: [r, g, b] }, or { sky: { top, low } }");
};

export const checkNewNote = (raw: unknown): NewNote => {
  if (!isRecord(raw)) {
    throw new Error("note must be an object");
  }
  if (!isFiniteNum(raw.t)) {
    throw new Error("note.t must be a finite number");
  }
  if (!isFiniteNum(raw.frame)) {
    throw new Error("note.frame must be a finite number");
  }
  if (typeof raw.text !== "string" || raw.text.length > MAX_NOTE_TEXT_LEN) {
    throw new Error(`note.text must be a string of at most ${MAX_NOTE_TEXT_LEN} characters`);
  }
  const where = checkWhere(raw.where, "note");
  if (
    !isRecord(raw.looking) ||
    !isFiniteNum(raw.looking.yawDeg) ||
    !isFiniteNum(raw.looking.pitchDeg) ||
    !(raw.looking.target === null || typeof raw.looking.target === "string")
  ) {
    throw new Error("note.looking must have finite yawDeg, pitchDeg and target (string or null)");
  }
  const active = checkActive(raw.active, "note");
  const point = checkPoint(raw.point, "note");
  const background = checkBackground(raw.background);
  return {
    ...(raw.provisional === true && { provisional: true }),
    t: raw.t,
    frame: raw.frame,
    text: raw.text,
    where,
    looking: {
      yawDeg: raw.looking.yawDeg,
      pitchDeg: raw.looking.pitchDeg,
      target: raw.looking.target,
    },
    active,
    point: raw.provisional === true ? null : point,
    background,
  };
};

export const checkNoteThumb = (raw: unknown): Uint8Array | undefined => {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new Error("thumb must be a base64 JPEG string");
  }
  const stripped = raw.replace(/^data:image\/jpeg;base64,/i, "").replace(/\s+/g, "");
  if (stripped.length === 0 || stripped.length % 4 === 1 || !BASE64_RE.test(stripped)) {
    throw new Error("thumb must be a valid base64 JPEG string");
  }
  const estimatedBytes = Math.floor((stripped.length * 3) / 4);
  if (estimatedBytes > MAX_THUMB_BYTES + 3) {
    throw new Error("thumb must be at most 2 MB");
  }
  const buf = Buffer.from(stripped, "base64");
  if (buf.byteLength > MAX_THUMB_BYTES) {
    throw new Error("thumb must be at most 2 MB");
  }
  if (buf.byteLength < 2 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error("thumb must be a JPEG image");
  }
  return new Uint8Array(buf);
};

export const checkNotePatch = (raw: unknown): NotePatch => {
  if (!isRecord(raw)) {
    throw new Error("patch must be an object");
  }
  const patch: NotePatch = {};
  for (const key of Object.keys(raw)) {
    if (key === "text") {
      const val = raw.text;
      if (typeof val !== "string" || val.length > MAX_NOTE_TEXT_LEN) {
        throw new Error(`patch.text must be a string of at most ${MAX_NOTE_TEXT_LEN} characters`);
      }
      patch.text = val;
    } else if (key === "status") {
      const val = raw.status;
      if (val !== "open" && val !== "done") {
        throw new Error('patch.status must be "open" or "done"');
      }
      patch.status = val;
    } else if (key === "reply") {
      const val = raw.reply;
      if (val !== null && typeof val !== "string") {
        throw new Error("patch.reply must be a string or null");
      }
      patch.reply = val;
    } else {
      throw new Error(`unknown patch field: ${key}`);
    }
  }
  return patch;
};

const notesStore = createReviewStore<Note>({
  fileName: "notes.json",
  lockName: "notes.lock",
  format: "splat-walkthrough-notes",
  listKey: "notes",
  noun: "notes",
});

export const withNotesLock = <T,>(projectDir: string, fn: () => T): T =>
  notesStore.withLock(projectDir, fn);

export const loadNotes = (projectDir: string): Note[] => notesStore.load(projectDir);

export const addNote = (projectDir: string, n: NewNote, thumbJpeg?: Uint8Array): Note =>
  notesStore.mutate(projectDir, (doc) => {
    const id = doc.nextId;
    let thumb: string | null = null;
    if (thumbJpeg && thumbJpeg.byteLength > 0) {
      const thumbsDir = join(doc.reviewDir, "thumbs");
      mkdirSync(thumbsDir, { recursive: true });
      writeFileSync(join(thumbsDir, `${id}.jpg`), thumbJpeg);
      thumb = `review/thumbs/${id}.jpg`;
    }
    const copy = structuredClone(n);
    const note: Note = {
      ...copy,
      id,
      status: "open",
      stage: "draft",
      thumb,
      made: new Date().toISOString(),
      reply: null,
    };
    doc.items.push(note);
    doc.nextId = id + 1;
    return { save: true, value: note };
  });

/**
 * Changes note `id`. A done note turned open again (the page's Reopen, `notes --reopen`) keeps its stage, taker and
 * reply. Given `lastStepId` (the history's newest step id now), a note an agent took also starts a new round there:
 * its `takenAt` moves to it and its earlier takers are dropped, so the taker's next close makes the new round's own
 * undo step, of what is written from now on (left at the old `takenAt`, the close would find the first round's step
 * and make none).
 */
export const updateNote = (
  projectDir: string,
  id: number,
  patch: Partial<Pick<Note, "text" | "status" | "reply" | "stage" | "takenBy" | "takenAt">>,
  lastStepId?: () => number,
): Note =>
  notesStore.mutate(projectDir, (doc) => {
    const idx = doc.items.findIndex((x) => x.id === id);
    if (idx < 0) {
      throw new Error(`no note ${id}`);
    }
    const cur = doc.items[idx];
    const newRound = lastStepId !== undefined && cur.status === "done" && patch.status === "open" && typeof cur.takenAt === "number";
    const updated: Note = {
      ...cur,
      ...(patch.text !== undefined ? { text: patch.text } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.reply !== undefined ? { reply: patch.reply } : {}),
      ...(patch.stage !== undefined ? { stage: patch.stage } : {}),
      ...(patch.takenBy !== undefined ? { takenBy: patch.takenBy } : {}),
      ...(patch.takenAt !== undefined ? { takenAt: patch.takenAt } : {}),
      ...(newRound ? { takenAt: lastStepId() } : {}),
    };
    if (newRound) delete updated.takenFrom;
    doc.items[idx] = updated;
    return { save: true, value: updated };
  });

export const deleteNote = (projectDir: string, id: number): void => {
  const removed = notesStore.mutate(projectDir, (doc) => {
    const idx = doc.items.findIndex((x) => x.id === id);
    if (idx < 0) {
      throw new Error(`no note ${id}`);
    }
    const [note] = doc.items.splice(idx, 1);
    return { save: true, value: { root: doc.root, thumb: note.thumb } };
  });
  if (removed.thumb) {
    rmSync(resolve(removed.root, removed.thumb), { force: true });
  }
};

export const mutateNotes = <T,>(
  projectDir: string,
  fn: (notes: Note[]) => { save: boolean; value: T },
): T => notesStore.mutate(projectDir, (doc) => fn(doc.items));
