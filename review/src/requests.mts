import { resolve } from "node:path";
import { loadDrafts, mutateDrafts, type Draft } from "./drafts.mts";
import { loadNotes, mutateNotes, type Note, type Stage } from "./notes.mts";

export type { Stage };

export type RequestHistory = {
  lastStepId(): number;
  /** Makes the request's one agent step; `separate` names the agent's writes left as their own steps (see history.mts). */
  groupAsAgent(sinceStepId: number, requestId: string, label: string, caller?: string): { separate?: { rel: string; steps: number[] }[] } | void;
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
};

export type RequestFilter = {
  status?: "open" | "done" | "all";
  stage?: Stage | Stage[];
  kind?: "draft" | "note";
};

export type TakeNextResult = Request | { none: true; unsent: number };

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

const compareEntries = (a: SortEntry, b: SortEntry): number => {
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
              target.draft.takenBy = null;
              target.draft.takenAt = null;
              saveDrafts = true;
            }
            out.push(draftToRequest(target.draft));
          } else {
            if (target.note.stage === "draft") {
              target.note.stage = "submitted";
              target.note.takenBy = null;
              target.note.takenAt = null;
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
          d.takenBy = null;
          d.takenAt = null;
          saveDrafts = true;
          entries.push({ made: d.made, kind: "draft", num: d.id, request: draftToRequest(d) });
        }
      }
      for (const n of notes) {
        if (n.status === "open" && n.stage === "draft") {
          n.stage = "submitted";
          n.takenBy = null;
          n.takenAt = null;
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
      d.takenBy = null;
      d.takenAt = null;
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
    n.takenBy = null;
    n.takenAt = null;
    return { save: true, value: noteToRequest(n) };
  });
};

export const takeNext = (
  projectDir: string,
  history: RequestHistory,
  caller: string,
): TakeNextResult => {
  if (typeof caller !== "string" || caller.trim().length === 0) {
    throw new Error("caller must be a non-empty string");
  }
  return mutateDrafts(projectDir, (drafts) => {
    let saveDrafts = false;
    const result = mutateNotes(projectDir, (notes) => {
      let saveNotes = false;

      // Return the caller's already-taken open request first (idempotent repeat).
      const alreadyTaken: SortEntry[] = [];
      for (const d of drafts) {
        if (d.status === "open" && d.stage === "taken" && d.takenBy === caller) {
          alreadyTaken.push({ made: d.made, kind: "draft", num: d.id, request: draftToRequest(d) });
        }
      }
      for (const n of notes) {
        if (n.status === "open" && noteStage(n) === "taken" && n.takenBy === caller) {
          alreadyTaken.push({ made: n.made, kind: "note", num: n.id, request: noteToRequest(n) });
        }
      }
      if (alreadyTaken.length > 0) {
        alreadyTaken.sort(compareEntries);
        return { save: false, value: alreadyTaken[0].request as TakeNextResult };
      }

      // Otherwise find the earliest open submitted request.
      type Candidate =
        | { made: string; kind: "draft"; num: number; draft: Draft }
        | { made: string; kind: "note"; num: number; note: Note };
      const candidates: Candidate[] = [];
      for (const d of drafts) {
        if (d.status === "open" && d.stage === "submitted") {
          candidates.push({ made: d.made, kind: "draft", num: d.id, draft: d });
        }
      }
      for (const n of notes) {
        if (n.status === "open" && noteStage(n) === "submitted") {
          candidates.push({ made: n.made, kind: "note", num: n.id, note: n });
        }
      }

      if (candidates.length === 0) {
        let unsent = 0;
        for (const d of drafts) {
          if (d.status === "open" && d.stage === "draft") unsent += 1;
        }
        for (const n of notes) {
          if (n.status === "open" && n.stage === "draft") unsent += 1;
        }
        return { save: false, value: { none: true as const, unsent } as TakeNextResult };
      }

      candidates.sort((a, b) => {
        if (a.made !== b.made) return a.made < b.made ? -1 : 1;
        if (a.kind !== b.kind) return a.kind === "draft" ? -1 : 1;
        return a.num - b.num;
      });

      const chosen = candidates[0];
      const takenAt = history.lastStepId();
      if (chosen.kind === "draft") {
        chosen.draft.stage = "taken";
        chosen.draft.takenBy = caller;
        chosen.draft.takenAt = takenAt;
        saveDrafts = true;
        return { save: saveNotes, value: draftToRequest(chosen.draft) as TakeNextResult };
      }
      chosen.note.stage = "taken";
      chosen.note.takenBy = caller;
      chosen.note.takenAt = takenAt;
      saveNotes = true;
      return { save: saveNotes, value: noteToRequest(chosen.note) as TakeNextResult };
    });
    return { save: saveDrafts, value: result };
  });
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
      d.takenBy = null;
      d.takenAt = null;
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
    n.takenBy = null;
    n.takenAt = null;
    return { save: true, value: noteToRequest(n) };
  });
};

/** The close answer: the request, and a one-line `note` when some of the agent's writes stay their own undo steps. */
export type CloseResult = { request: Request; note?: string };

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
 */
export const closeRequest = (
  projectDir: string,
  history: RequestHistory,
  id: string,
  caller: string,
  reply: string,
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
  /** Files the step unless it exists; false when it could not be saved (`failure` holds why). */
  let failure = "";
  const group = (takenAt: number, open: boolean): boolean => {
    // An open request has its step only when the journal holds it (a save of the request that failed after the step):
    // the in-memory mark is not asked, as a reopened request taken again can repeat an old takenAt.
    const filed = open
      ? typeof history.list === "function" && history.list().some((s) => s.who === "agent" && s.requestId === id && s.id > takenAt)
      : isAlreadyGrouped(history, projectDir, id, takenAt);
    if (filed) return true;
    try {
      const got = history.groupAsAgent(takenAt, id, label, caller);
      note = separateNote((got && got.separate) || []);
    } catch (err) {
      // its first sentence only: the next step is this error's own
      failure = (err instanceof Error ? err.message : String(err)).split(/\r?\n/, 1)[0].split(". ", 1)[0].replace(/[.\s]+$/, "");
      return false;
    }
    markGrouped(history, projectDir, id, takenAt);
    return true;
  };
  const refused = (): CloseConflictError =>
    new CloseConflictError(
      `request ${id} is still taken: its undo step could not be saved (${failure}). Wait a moment and close it again, or give it back.`,
    );

  type Outcome = { request: Request; refused: boolean };
  // Called with the store's lock held. A request someone else took, or one done with another reply, throws as before.
  const settle = <T extends Draft | Note>(entry: T, stage: Stage, toRequest: (x: T) => Request): { save: boolean; value: Outcome } => {
    const takenBy = entry.takenBy ?? null;
    if (entry.status === "done") {
      if (entry.reply !== reply) {
        throw new Error(`request ${id} is already done with a different reply; send the same reply, or read it from GET /api/v1/requests/${id}`);
      }
      if (takenBy !== null && takenBy !== caller) {
        throw new Error(`request ${id} is taken by another caller; close it with the caller id that took it`);
      }
      // A request left done without its step (an older window, or a save that failed): file it now, or take it back to taken.
      if (entry.takenAt === null || entry.takenAt === undefined || group(entry.takenAt, false)) {
        return { save: false, value: { request: toRequest(entry), refused: false } };
      }
      entry.status = "open";
      entry.reply = null;
      return { save: true, value: { request: toRequest(entry), refused: true } };
    }
    if (stage !== "taken") {
      throw new Error(`request ${id} is not taken; take it before closing`);
    }
    if (takenBy !== null && takenBy !== caller) {
      throw new Error(`request ${id} is taken by another caller; close it with the caller id that took it`);
    }
    const takenAt = entry.takenAt ?? history.lastStepId();
    // The step first: if it cannot be saved, nothing is saved and the request stays taken.
    if (!group(takenAt, true)) return { save: false, value: { request: toRequest(entry), refused: true } };
    entry.takenAt = takenAt;
    entry.status = "done";
    entry.reply = reply;
    return { save: true, value: { request: toRequest(entry), refused: false } };
  };

  const outcome =
    kind === "draft"
      ? mutateDrafts(projectDir, (drafts) => {
          const d = drafts.find((x) => x.id === num);
          if (!d) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
          return settle(d, d.stage, draftToRequest);
        })
      : mutateNotes(projectDir, (notes) => {
          const n = notes.find((x) => x.id === num);
          if (!n) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
          return settle(n, noteStage(n), noteToRequest);
        });
  if (outcome.refused) throw refused();
  return { request: outcome.request, ...(note ? { note } : {}) };
};

/** `closeRequest`'s request alone. */
export const close = (
  projectDir: string,
  history: RequestHistory,
  id: string,
  caller: string,
  reply: string,
): Request => closeRequest(projectDir, history, id, caller, reply).request;

export const reopen = (projectDir: string, id: string): Request => {
  const { kind, num } = parseRequestId(id);
  if (kind === "draft") {
    return mutateDrafts(projectDir, (drafts) => {
      const d = drafts.find((x) => x.id === num);
      if (!d) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
      d.status = "open";
      d.stage = "draft";
      d.takenBy = null;
      d.takenAt = null;
      d.reply = null;
      return { save: true, value: draftToRequest(d) };
    });
  }
  return mutateNotes(projectDir, (notes) => {
    const n = notes.find((x) => x.id === num);
    if (!n) throw new Error(`no request ${id}; read GET /api/v1/requests for the ids`);
    n.status = "open";
    n.stage = "draft";
    n.takenBy = null;
    n.takenAt = null;
    n.reply = null;
    return { save: true, value: noteToRequest(n) };
  });
};
