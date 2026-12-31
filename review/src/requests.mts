import { resolve } from "node:path";
import { loadDrafts, mutateDrafts, type Draft } from "./drafts.mts";
import type { FoldCaller } from "./history.mts";
import { loadNotes, mutateNotes, type Note, type Stage } from "./notes.mts";

export type { Stage };

export type RequestHistory = {
  lastStepId(): number;
  /**
   * Makes the request's one agent step, folding in the own edits of `caller` (one, or several: the closing caller and
   * the earlier takers it adopted the request from, each up to its handover); `separate` names the agent's writes left
   * as their own steps (see history.mts).
   */
  groupAsAgent(sinceStepId: number, requestId: string, label: string, caller?: FoldCaller | readonly FoldCaller[], directedStep?: number): { separate?: { rel: string; steps: number[] }[] } | void;
  list?(limit?: number): { id: number; who: string; requestId: string | null }[];
};

/** A close whose history step could not be saved: the request is still taken, and the message says what to do. */
export class CloseConflictError extends Error {
  override name = "CloseConflictError";
  readonly status = 409;
}

const groupedClosures = new WeakMap<RequestHistory, Set<string>>();

const closureKey = (projectDir: string, id: string, takenAt: number): string =>
  `${resolve(projectDir)}\0${id}\0${takenAt}`;

const isAlreadyGrouped = (
  history: RequestHistory,
  projectDir: string,
  id: string,
  takenAt: number,
): boolean => {
  if (groupedClosures.get(history)?.has(closureKey(projectDir, id, takenAt))) {
    return true;
  }
  if (typeof history.list === "function") {
    return history.list().some((s) => s.who === "agent" && s.requestId === id && s.id > takenAt);
  }
  return false;
};

const markGrouped = (history: RequestHistory, projectDir: string, id: string, takenAt: number): void => {
  let set = groupedClosures.get(history);
  if (!set) {
    set = new Set();
    groupedClosures.set(history, set);
  }
  set.add(closureKey(projectDir, id, takenAt));
};

export type Request = {
  id: string; /* "d12" | "n7" */
  kind: "draft" | "note";
  stage: Stage;
  status: "open" | "done";
  t: number;
  frame: number;
  text: string;
  item: Draft["item"];
  cue: Draft["cue"];
  anchor: Draft["anchor"];
  where: Note["where"];
  point: Note["point"];
  active: Note["active"];
  reply: string | null;
  direction?: Draft["direction"];
  change?: Draft["change"];
};

export type RequestFilter = {
  status?: "open" | "done" | "all";
  stage?: Stage | Stage[];
  kind?: "draft" | "note";
};

export type TakeNextResult = Request | { none: true; unsent: number };

/** An open request another caller holds (its session has not ended): named when take has nothing to hand out. */
export type HeldRequest = { id: string; takenBy: string };

/**
 * take's full answer: the request handed out (`adopted` when it was taken by a caller whose session has ended), or
 * nothing, with `held` naming the requests other callers hold (empty when there are none).
 */
export type TakeResult = { request: Request; adopted?: true } | { none: true; unsent: number; held: HeldRequest[] };

const REQUEST_ID_RE = /^([dn])([1-9]\d*)$/;

const parseRequestId = (id: string): { kind: "draft" | "note"; num: number } => {
  const m = REQUEST_ID_RE.exec(id);
  if (!m) {
    throw new Error(`invalid request id: ${id}`);
  }
  const num = Number(m[2]);
  if (!Number.isSafeInteger(num)) {
    throw new Error(`invalid request id: ${id}`);
  }
  return { kind: m[1] === "d" ? "draft" : "note", num };
};

const noteStage = (n: Note): Stage => n.stage ?? "submitted";

/** Clears who holds a request, and the earlier takers it was adopted from. */
const untake = (x: Draft | Note): void => {
  x.takenBy = null;
  x.takenAt = null;
  delete x.takenFrom;
};

/**
 * Whether a taker's session has ended. The window's agent link answers it (agentLink.mts `isGone`: 45 s without a
 * check-in); this module keeps no clock. Left out, no taker is ever gone and a request stays its taker's.
 */
export type IsGone = (caller: string) => boolean;
const neverGone: IsGone = () => false;

/** Whether the journal holds an agent step for request `id` after step `since`. */
const filedSince = (history: RequestHistory, id: string, since: number): boolean =>
  typeof history.list === "function" && history.list().some((s) => s.who === "agent" && s.requestId === id && s.id > since);

/** The earlier takers a request was adopted from, as stored (entries of another shape are left out). */
const earlierTakers = (x: Draft | Note): { caller: string; until: number }[] =>
  (Array.isArray(x.takenFrom) ? x.takenFrom : []).filter((e) => e !== null && typeof e === "object" && typeof e.caller === "string" && typeof e.until === "number");

/**
 * Hands a request whose taker's session has ended to `caller`. `takenAt` is kept, so the close still folds every
 * write since the original take, and still finds the step an earlier close filed when that close could not save the
 * request (no second step). The earlier taker goes in `takenFrom` with the history's last step now: its own edits up
 * to the handover fold in too, and any it makes later (it was only quiet, and works another request) stay out. (A note
 * the user reopens from the page gets its new round's takenAt from the reopen itself: see notes.mts updateNote.)
 */
const adopt = (x: Draft | Note, caller: string, history: RequestHistory): void => {
  const from = earlierTakers(x).filter((e) => e.caller !== caller && e.caller !== x.takenBy);
  if (typeof x.takenBy === "string" && x.takenBy !== caller) from.push({ caller: x.takenBy, until: history.lastStepId() });
  x.takenFrom = from;
  x.takenBy = caller;
};

/** Whose own edits a close folds in: the closing caller's, and those of the earlier takers it adopted the request from. */
const callersOf = (x: Draft | Note, caller: string): FoldCaller[] => [caller, ...earlierTakers(x).filter((e) => e.caller !== caller)];

/** The open requests `caller` holds other than `id`. */
const heldBy = (caller: string, drafts: Draft[], notes: Note[], id: string): string[] => [
  ...drafts.filter((d) => d.status === "open" && d.stage === "taken" && d.takenBy === caller).map((d) => `d${d.id}`),
  ...notes.filter((n) => n.status === "open" && noteStage(n) === "taken" && n.takenBy === caller).map((n) => `n${n.id}`),
].filter((x) => x !== id);

export const draftToRequest = (d: Draft): Request => ({
  id: `d${d.id}`,
  kind: "draft",
  stage: d.stage,
  status: d.status,
  t: d.t,
  frame: d.frame,
  text: d.text,
  item: d.item,
  cue: d.cue,
  anchor: d.anchor,
  where: d.where,
  point: d.point,
  active: d.active,
  reply: d.reply,
  ...(d.direction && { direction: d.direction }),
  ...(d.change && { change: d.change }),
});

const noteToRequest = (n: Note): Request => ({
  id: `n${n.id}`,
  kind: "note",
  stage: noteStage(n),
  status: n.status,
  t: n.t,
  frame: n.frame,
  text: n.text,
  item: null,
  cue: null,
  anchor: null,
  where: n.where,
  point: n.point,
  active: n.active,
  reply: n.reply,
});

type SortEntry = { made: string; kind: "draft" | "note"; num: number; request: Request };
type SortKey = Pick<SortEntry, "made" | "kind" | "num">;

const compareEntries = (a: SortKey, b: SortKey): number => {
  if (a.made !== b.made) return a.made < b.made ? -1 : 1;
  if (a.kind !== b.kind) return a.kind === "draft" ? -1 : 1;
  return a.num - b.num;
};

export const listRequests = (projectDir: string, filter?: RequestFilter): Request[] => {
  const drafts = loadDrafts(projectDir);
  const notes = loadNotes(projectDir);
  const entries: SortEntry[] = [
    ...drafts.map((d) => ({ made: d.made, kind: "draft" as const, num: d.id, request: draftToRequest(d) })),
    ...notes.map((n) => ({ made: n.made, kind: "note" as const, num: n.id, request: noteToRequest(n) })),
  ];
  entries.sort(compareEntries);

  const stageFilter =
    filter?.stage === undefined ? null : new Set(Array.isArray(filter.stage) ? filter.stage : [filter.stage]);
  // Stage applies to open requests; if stage is filtered without an explicit status, restrict to open.
  const statusFilter = filter?.status ?? (stageFilter !== null ? "open" : "all");

  return entries
    .map((e) => e.request)
    .filter((r) => {
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (filter?.kind !== undefined && r.kind !== filter.kind) return false;
      if (stageFilter !== null && !stageFilter.has(r.stage)) return false;
      return true;
    });
};

export const submit = (projectDir: string, ids?: string[]): Request[] => {
  if (ids !== undefined) {
    const parsed = ids.map((id) => ({ id, ...parseRequestId(id) }));
    if (parsed.length === 0) return [];
    const unique: { id: string; kind: "draft" | "note"; num: number }[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        unique.push(item);
      }
    }
    return mutateDrafts(projectDir, (drafts) => {
      let saveDrafts = false;
      const result = mutateNotes(projectDir, (notes) => {
        let saveNotes = false;
        // Validate every requested id before mutating either store.
        const targets: Array<
          { kind: "draft"; draft: Draft; id: string } | { kind: "note"; note: Note; id: string }
        > = [];
        for (const item of unique) {
          if (item.kind === "draft") {
            const d = drafts.find((x) => x.id === item.num);
            if (!d) throw new Error(`no request ${item.id}; read GET /api/v1/requests for the ids`);
            if (d.status !== "open") {
              throw new Error(`request ${item.id} is done; undo the agent's step in the window to reopen it`);
            }
            if (d.stage === "taken") {
              throw new Error(`request ${item.id} is already taken by the agent; wait for its reply or give it back first`);
            }
            targets.push({ kind: "draft", draft: d, id: item.id });
          } else {
            const n = notes.find((x) => x.id === item.num);
            if (!n) throw new Error(`no request ${item.id}; read GET /api/v1/requests for the ids`);
            if (n.status !== "open") {
              throw new Error(`request ${item.id} is done; undo the agent's step in the window to reopen it`);
            }
            if (noteStage(n) === "taken") {
              throw new Error(`request ${item.id} is already taken by the agent; wait for its reply or give it back first`);
            }
            targets.push({ kind: "note", note: n, id: item.id });
          }
        }
        const out: Request[] = [];
        for (const target of targets) {
          if (target.kind === "draft") {
            if (target.draft.stage === "draft") {
              target.draft.stage = "submitted";
              untake(target.draft);
              saveDrafts = true;
            }
            out.push(draftToRequest(target.draft));
          } else {
            if (target.note.stage === "draft") {
              target.note.stage = "submitted";
              untake(target.note);
              saveNotes = true;
            }
            out.push(noteToRequest(target.note));
          }
        }
        return { save: saveNotes, value: out };
      });
      return { save: saveDrafts, value: result };
    });
  }

  return mutateDrafts(projectDir, (drafts) => {
    let saveDrafts = false;
    const entries: SortEntry[] = [];
    const result = mutateNotes(projectDir, (notes) => {
      let saveNotes = false;
      for (const d of drafts) {
        if (d.status === "open" && d.stage === "draft") {
          d.stage = "submitted";
          untake(d);
          saveDrafts = true;
          entries.push({ made: d.made, kind: "draft", num: d.id, request: draftToRequest(d) });
        }
      }
      for (const n of notes) {
        if (n.status === "open" && n.stage === "draft") {
          n.stage = "submitted";
          untake(n);
          saveNotes = true;
          entries.push({ made: n.made, kind: "note", num: n.id, request: noteToRequest(n) });
        }
      }
      entries.sort(compareEntries);
      return { save: saveNotes, value: entries.map((e) => e.request) };
    });
    return { save: saveDrafts, value: result };
  });
};

export const withdraw = (projectDir: string, id: string): Request => {
  const { kind, num } = parseRequestId(id);
  if (kind === "draft") {
    return mutateDrafts(projectDir, (drafts) => {
      const d = drafts.find((x) => x.id === num);
      if (!d) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
      if (d.status !== "open") {
        throw new Error(`request ${id} is already done; undo the agent's step in the window to reopen it`);
      }
      if (d.stage === "taken") {
        throw new Error(`request ${id} is already taken by the agent; give it back first`);
      }
      if (d.stage === "draft") {
        return { save: false, value: draftToRequest(d) };
      }
      d.stage = "draft";
      untake(d);
      return { save: true, value: draftToRequest(d) };
    });
  }
  return mutateNotes(projectDir, (notes) => {
    const n = notes.find((x) => x.id === num);
    if (!n) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
    if (n.status !== "open") {
      throw new Error(`request ${id} is already done; undo the agent's step in the window to reopen it`);
    }
    const st = noteStage(n);
    if (st === "taken") {
      throw new Error(`request ${id} is already taken by the agent; give it back first`);
    }
    if (st === "draft") {
      return { save: false, value: noteToRequest(n) };
    }
    n.stage = "draft";
    untake(n);
    return { save: true, value: noteToRequest(n) };
  });
};

/**
 * Hands `caller` a request: its own taken one first (the same take again), then one taken by a caller whose session
 * has ended (adopted, oldest first, its takenAt kept), then the oldest submitted one. With none of these it answers
 * how many drafts are unsent and which requests other callers hold.
 */
export const takeRequest = (
  projectDir: string,
  history: RequestHistory,
  caller: string,
  isGone: IsGone = neverGone,
): TakeResult => {
  if (typeof caller !== "string" || caller.trim().length === 0) {
    throw new Error("caller must be a non-empty string");
  }
  return mutateDrafts(projectDir, (drafts) => {
    let saveDrafts = false;
    const result = mutateNotes(projectDir, (notes) => {
      let saveNotes = false;
      type Open = SortKey & { stage: Stage; entry: Draft | Note; request: () => Request };
      const open: Open[] = [
        ...drafts.filter((d) => d.status === "open")
          .map((d) => ({ made: d.made, kind: "draft" as const, num: d.id, stage: d.stage, entry: d, request: () => draftToRequest(d) })),
        ...notes.filter((n) => n.status === "open")
          .map((n) => ({ made: n.made, kind: "note" as const, num: n.id, stage: noteStage(n), entry: n, request: () => noteToRequest(n) })),
      ].sort(compareEntries);
      const changed = (o: Open): void => {
        if (o.kind === "draft") saveDrafts = true;
        else saveNotes = true;
      };
      const holder = (o: Open): string | null =>
        o.stage === "taken" && typeof o.entry.takenBy === "string" && o.entry.takenBy !== caller ? o.entry.takenBy : null;

      // The caller's own taken request first (an idempotent repeat).
      const own = open.find((o) => o.stage === "taken" && o.entry.takenBy === caller);
      if (own) return { save: false, value: { request: own.request() } as TakeResult };

      // Then a request whose taker's session has ended: adopted, with its takenAt. (A caller only ever holds one: its
      // own comes first above, and a close never adopts for a caller that holds another.)
      const orphan = open.find((o) => {
        const by = holder(o);
        return by !== null && isGone(by);
      });
      if (orphan) {
        adopt(orphan.entry, caller, history);
        changed(orphan);
        return { save: saveNotes, value: { request: orphan.request(), adopted: true } as TakeResult };
      }

      // Otherwise the earliest open submitted request.
      const next = open.find((o) => o.stage === "submitted");
      if (next) {
        untake(next.entry);
        next.entry.stage = "taken";
        next.entry.takenBy = caller;
        next.entry.takenAt = history.lastStepId();
        changed(next);
        return { save: saveNotes, value: { request: next.request() } as TakeResult };
      }

      const unsent = open.filter((o) => o.stage === "draft").length;
      const held = open.flatMap((o) => {
        const by = holder(o);
        return by === null ? [] : [{ id: o.request().id, takenBy: by }];
      });
      return { save: false, value: { none: true as const, unsent, held } as TakeResult };
    });
    return { save: saveDrafts, value: result };
  });
};

/** `takeRequest`'s request alone, or `{ none, unsent }`. */
export const takeNext = (
  projectDir: string,
  history: RequestHistory,
  caller: string,
  isGone: IsGone = neverGone,
): TakeNextResult => {
  const got = takeRequest(projectDir, history, caller, isGone);
  return "none" in got ? { none: true, unsent: got.unsent } : got.request;
};

export const giveBack = (projectDir: string, id: string): Request => {
  const { kind, num } = parseRequestId(id);
  if (kind === "draft") {
    return mutateDrafts(projectDir, (drafts) => {
      const d = drafts.find((x) => x.id === num);
      if (!d) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
      if (d.status !== "open") {
        throw new Error(`request ${id} is already done; undo the agent's step in the window to reopen it`);
      }
      if (d.stage === "draft") {
        throw new Error(`request ${id} is a draft, not taken; there is nothing to give back`);
      }
      if (d.stage === "submitted") {
        return { save: false, value: draftToRequest(d) };
      }
      d.stage = "submitted";
      untake(d);
      delete d.change;
      return { save: true, value: draftToRequest(d) };
    });
  }
  return mutateNotes(projectDir, (notes) => {
    const n = notes.find((x) => x.id === num);
    if (!n) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
    if (n.status !== "open") {
      throw new Error(`request ${id} is already done; undo the agent's step in the window to reopen it`);
    }
    const st = noteStage(n);
    if (st === "draft") {
      throw new Error(`request ${id} is a draft, not taken; there is nothing to give back`);
    }
    if (st === "submitted") {
      return { save: false, value: noteToRequest(n) };
    }
    n.stage = "submitted";
    untake(n);
    return { save: true, value: noteToRequest(n) };
  });
};

/**
 * The close answer: the request, a one-line `note` when some of the agent's writes stay their own undo steps, and
 * `adopted` when the request was taken by a caller whose session has ended and is the closing caller's now.
 */
export type CloseResult = { request: Request; note?: string; adopted?: true };

const separateNote = (separate: { rel: string; steps: number[] }[]): string | undefined =>
  separate.length === 0
    ? undefined
    : `Kept as separate undo steps, because the same file was edited after them (by the user or another agent): ${separate
        .map((s) => `${s.rel} (step${s.steps.length === 1 ? "" : "s"} ${s.steps.join(", ")})`)
        .join("; ")}. Undoing this request leaves them.`;

/**
 * Closes a taken request with the agent's reply. A close always makes the request's one agent step (see
 * history.mts groupAsAgent), filed before the request is saved as done: if the step cannot be saved, the request stays
 * taken and the error says what to do. A repeated close with the same reply is answered and makes no second step.
 * A request taken by another caller is refused, unless that caller's session has ended (`isGone`): then this caller
 * adopts it, and the step still starts at the original take.
 */
export const closeRequest = (
  projectDir: string,
  history: RequestHistory,
  id: string,
  caller: string,
  reply: string,
  isGone: IsGone = neverGone,
): CloseResult => {
  const { kind, num } = parseRequestId(id);
  if (typeof caller !== "string" || caller.trim().length === 0) {
    throw new Error("caller must be a non-empty string");
  }
  if (typeof reply !== "string") {
    throw new Error("reply must be a string");
  }
  const firstLine = reply.split(/\r?\n/, 1)[0].trim();
  const label = firstLine.length > 0 ? `agent: request ${id}, ${firstLine}` : `agent: request ${id}`;
  let note: string | undefined;
  let adopted = false;
  /** Files the step unless it exists; false when it could not be saved (`failure` holds why). */
  let failure = "";
  const group = (takenAt: number, open: boolean, callers: FoldCaller[], directedStep?: number): boolean => {
    // An open request has its step only when the journal holds it (a save of the request that failed after the step;
    // this close may be its retry, or an adopter's): the in-memory mark is not asked, as a request reopened by an undo
    // and taken again can repeat an old takenAt.
    const filed = open
      ? filedSince(history, id, takenAt)
      : isAlreadyGrouped(history, projectDir, id, takenAt);
    if (filed) return true;
    try {
      const got = history.groupAsAgent(takenAt, id, label, callers, directedStep);
      note = separateNote((got && got.separate) || []);
    } catch (err) {
      // its first sentence only: the next step is this error's own
      failure = (err instanceof Error ? err.message : String(err)).split(/\r?\n/, 1)[0].split(". ", 1)[0].replace(/[.\s]+$/, "");
      return false;
    }
    markGrouped(history, projectDir, id, takenAt);
    // The step of an adopted request (also when an earlier close that adopted it could not save its step) says so.
    if (callers.length > 1) adopted = true;
    return true;
  };
  const refused = (): CloseConflictError =>
    new CloseConflictError(
      `request ${id} is still taken: its undo step could not be saved (${failure}). Wait a moment and close it again, or give it back.`,
    );

  type Outcome = { request: Request; refused: boolean };
  // Called with both stores' locks held. A request someone else took, or one done with another reply, throws as before.
  const settle = <T extends Draft | Note>(
    entry: T,
    stage: Stage,
    toRequest: (x: T) => Request,
    holds: () => string[],
  ): { save: boolean; value: Outcome } => {
    const takenBy = entry.takenBy ?? null;
    /**
     * Another caller's request is refused, unless its session has ended: then it is adopted (true when it was). A
     * caller that holds another request does not adopt one whose step this close `folds`: its own edits for the one
     * it holds would go into this step.
     */
    const takeOver = (folds: boolean): boolean => {
      if (takenBy === null || takenBy === caller) return false;
      if (!isGone(takenBy)) {
        throw new Error(`request ${id} is taken by another caller; close it with the caller id that took it`);
      }
      const mine = folds ? holds() : [];
      if (mine.length) {
        const one = mine.length === 1;
        throw new Error(`request ${id} is taken by a session that has ended, but you hold ${mine.join(", ")}: close ${one ? mine[0] : "them"} or give ${one ? "it" : "them"} back before closing ${id}`);
      }
      adopt(entry, caller, history);
      adopted = true;
      return true;
    };
    if (entry.status === "done") {
      if (entry.reply !== reply) {
        throw new Error(`request ${id} is already done with a different reply; send the same reply, or read it from GET /api/v1/requests/${id}`);
      }
      // A request left done without its step (an older window, or a save that failed): file it now, or take it back to taken.
      const missing = typeof entry.takenAt === "number" && !isAlreadyGrouped(history, projectDir, id, entry.takenAt);
      const changed = takeOver(missing);
      if (!missing || group(entry.takenAt!, false, callersOf(entry, caller))) {
        return { save: changed, value: { request: toRequest(entry), refused: false } };
      }
      entry.status = "open";
      entry.reply = null;
      return { save: true, value: { request: toRequest(entry), refused: true } };
    }
    if (stage !== "taken") {
      throw new Error(`request ${id} is not taken; take it before closing`);
    }
    const directedStep = "direction" in entry && entry.direction ? entry.change?.step : undefined;
    if ("direction" in entry && entry.direction && !directedStep) {
      throw new CloseConflictError("No directed change to review. Use direct_walk or give the request back.");
    }
    const changed = takeOver(true);
    const takenAt = entry.takenAt ?? history.lastStepId();
    // The step first: if it cannot be saved, nothing else is saved and the request stays taken (by this caller, if adopted).
    if (!group(takenAt, true, callersOf(entry, caller), directedStep)) return { save: changed, value: { request: toRequest(entry), refused: true } };
    entry.takenAt = takenAt;
    entry.status = "done";
    entry.reply = reply;
    return { save: true, value: { request: toRequest(entry), refused: false } };
  };

  // Both stores, in take's lock order (drafts, then notes): an adoption asks what else the caller holds.
  const outcome = mutateDrafts(projectDir, (drafts) => {
    const settled = mutateNotes(projectDir, (notes) => {
      const holds = () => heldBy(caller, drafts, notes, id);
      if (kind === "draft") {
        const d = drafts.find((x) => x.id === num);
        if (!d) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
        return { save: false, value: settle(d, d.stage, draftToRequest, holds) };
      }
      const n = notes.find((x) => x.id === num);
      if (!n) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
      const got = settle(n, noteStage(n), noteToRequest, holds);
      return { save: got.save, value: got };
    });
    return { save: kind === "draft" && settled.save, value: settled.value };
  });
  if (outcome.refused) throw refused();
  return { request: outcome.request, ...(note ? { note } : {}), ...(adopted ? { adopted: true as const } : {}) };
};

/** `closeRequest`'s request alone. */
export const close = (
  projectDir: string,
  history: RequestHistory,
  id: string,
  caller: string,
  reply: string,
  isGone: IsGone = neverGone,
): Request => closeRequest(projectDir, history, id, caller, reply, isGone).request;

export const reopen = (projectDir: string, id: string): Request => {
  const { kind, num } = parseRequestId(id);
  if (kind === "draft") {
    return mutateDrafts(projectDir, (drafts) => {
      const d = drafts.find((x) => x.id === num);
      if (!d) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
      d.status = "open";
      d.stage = "draft";
      untake(d);
      d.reply = null;
      delete d.change;
      return { save: true, value: draftToRequest(d) };
    });
  }
  return mutateNotes(projectDir, (notes) => {
    const n = notes.find((x) => x.id === num);
    if (!n) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
    n.status = "open";
    n.stage = "draft";
    untake(n);
    n.reply = null;
    return { save: true, value: noteToRequest(n) };
  });
};
