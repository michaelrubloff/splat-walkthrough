import type { JsonValue } from "./filmEdit-types.ts";
import type { Note, Stage } from "./notesFormat.ts";
import {
  checkActive,
  checkPoint,
  checkWhere,
  createReviewStore,
  isFiniteNum,
  isRecord,
} from "./reviewStore.mts";

export type { Stage };

export type Draft = {
  id: number;
  made: string;
  status: "open" | "done";
  stage: Stage;
  takenBy: string | null;
  takenAt: number | null; // history step id when taken
  // earlier takers whose sessions ended (the request was adopted from them): their own edits fold in too, up to step
  // `until` (the history's last step at the handover), so work one of them does later for another request stays out
  takenFrom?: { caller: string; until: number }[];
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
  key?: string; // the client's own key for this drop: the same key again is the same draft
};

export type NewDraft = Omit<Draft, "id" | "made" | "status" | "stage" | "takenBy" | "takenAt" | "takenFrom" | "reply">;
const MAX_DRAFT_KEY_LEN = 100;

export type DraftPatch = Partial<
  Pick<Draft, "item" | "cue" | "text" | "t" | "frame" | "anchor" | "where" | "point" | "active">
>;

const MAX_DRAFT_TEXT_LEN = 4000;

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
  if (raw.key !== undefined && (typeof raw.key !== "string" || raw.key.length === 0 || raw.key.length > MAX_DRAFT_KEY_LEN)) {
    throw new Error(`draft.key must be a string of 1 to ${MAX_DRAFT_KEY_LEN} characters`);
  }
  return {
    ...(raw.key !== undefined ? { key: raw.key } : {}),
    item: checkItem(raw.item),
    cue: checkCue(raw.cue),
    text: raw.text,
    t: raw.t,
    frame: raw.frame,
    anchor: checkAnchor(raw.anchor),
    where: checkWhere(raw.where, "draft"),
    point: checkPoint(raw.point, "draft"),
    active: checkActive(raw.active, "draft"),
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
      patch.where = checkWhere(raw.where, "draft");
    } else if (key === "point") {
      patch.point = checkPoint(raw.point, "draft");
    } else if (key === "active") {
      patch.active = checkActive(raw.active, "draft");
    } else {
      throw new Error(`unknown patch field: ${key}`);
    }
  }
  return patch;
};

const draftsStore = createReviewStore<Draft>({
  fileName: "drafts.json",
  lockName: "drafts.lock",
  format: "splat-walkthrough-drafts",
  listKey: "drafts",
  noun: "drafts",
});

export const withDraftsLock = <T,>(projectDir: string, fn: () => T): T =>
  draftsStore.withLock(projectDir, fn);

export const loadDrafts = (projectDir: string): Draft[] => draftsStore.load(projectDir);

export const addDraft = (projectDir: string, d: NewDraft): Draft =>
  draftsStore.mutate(projectDir, (doc) => {
    if (d.key !== undefined) {
      const same = doc.items.find((x) => x.key === d.key);
      if (same) return { save: false, value: same };
    }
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
    doc.items.push(draft);
    doc.nextId = id + 1;
    return { save: true, value: draft };
  });

export const updateDraft = (projectDir: string, id: number, patch: DraftPatch): Draft =>
  draftsStore.mutate(projectDir, (doc) => {
    const idx = doc.items.findIndex((x) => x.id === id);
    if (idx < 0) {
      throw new Error(`no draft ${id}`);
    }
    const cur = doc.items[idx];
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
    doc.items[idx] = updated;
    return { save: true, value: updated };
  });

export const deleteDraft = (projectDir: string, id: number): void => {
  draftsStore.mutate(projectDir, (doc) => {
    const idx = doc.items.findIndex((x) => x.id === id);
    if (idx < 0) {
      throw new Error(`no draft ${id}`);
    }
    doc.items.splice(idx, 1);
    return { save: true, value: undefined };
  });
};

export const mutateDrafts = <T,>(
  projectDir: string,
  fn: (drafts: Draft[]) => { save: boolean; value: T },
): T => draftsStore.mutate(projectDir, (doc) => fn(doc.items));
