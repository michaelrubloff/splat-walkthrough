import type { Draft } from "../drafts.mts";
import type { HistoryStep } from "../history.mts";
import type { Request } from "../requests.mts";

export type AtLineEntry = {
  group: string;
  id: string;
  name: string;
};

export type ParsedAtLine = {
  item: Draft["item"];
  text: string;
};

export type SubmitButtonState = {
  count: number;
  label: string;
  disabled: boolean;
};

export type UndoButtonState = {
  stepId: number | null;
  label: string;
  disabled: boolean;
};

export type UndoOutcome = {
  ok: boolean;
  note?: string;
  message?: string;
};

export type AgentBarOptions = {
  onAtLine: (raw: string) => Promise<void | "picking">;
  onSubmit: () => Promise<void>;
  onUndo: (stepId: number) => Promise<UndoOutcome>;
};

export type AgentBar = {
  connectionSlot: HTMLElement;
  setReady: (ready: boolean) => void;
  setRequests: (requests: Request[]) => void;
  setNewestStep: (step: HistoryStep | null) => void;
  setStatus: (msg: string | null, kind?: "ok" | "note" | "error") => void;
};

const isDroppableGroup = (group: string): group is "Effects" | "Graphics" =>
  group === "Effects" || group === "Graphics";

/**
 * Parse an "@" line. Names a Library item (Effects or Graphics) when the first word
 * after "@" matches an entry's id or name (case-insensitive), or matches a multi-word
 * entry name right after "@". Returns null for empty / bare "@" input.
 */
export const parseAtLine = (
  raw: string,
  entries: readonly AtLineEntry[],
): ParsedAtLine | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith("@")) {
    return { item: null, text: trimmed };
  }
  const afterAt = trimmed.slice(1);
  if (!afterAt.trim()) return null;

  // A space right after "@" (e.g. "@ make it glow") explicitly names no Library item.
  if (/^\s/.test(afterAt)) {
    return { item: null, text: afterAt.trim() };
  }

  const droppable = entries.filter((e): e is { group: "Effects" | "Graphics"; id: string; name: string } =>
    isDroppableGroup(e.group),
  );

  const wordMatch = /^([^\s,.:;!?]+)(?:[\s,.:;!?]+(.*))?$/s.exec(afterAt);
  if (wordMatch) {
    const firstWord = wordMatch[1].toLowerCase();
    const hit = droppable.find(
      (e) => e.id.toLowerCase() === firstWord || e.name.toLowerCase() === firstWord,
    );
    if (hit) {
      return {
        item: { group: hit.group, id: hit.id, name: hit.name },
        text: (wordMatch[2] ?? "").trim(),
      };
    }
  }

  // Also allow multi-word Library names (e.g. "@Hanging sign near exit"), longest first.
  const lowerAfter = afterAt.toLowerCase();
  const multiWord = droppable
    .filter((e) => e.name.includes(" "))
    .sort((a, b) => b.name.length - a.name.length);
  for (const entry of multiWord) {
    const nameLower = entry.name.toLowerCase();
    if (!lowerAfter.startsWith(nameLower)) continue;
    const nextCh = afterAt[entry.name.length];
    if (nextCh === undefined || /[\s,.:;!?]/.test(nextCh)) {
      const rest = afterAt.slice(entry.name.length).replace(/^[\s,.:;!?]+/, "").trim();
      return {
        item: { group: entry.group, id: entry.id, name: entry.name },
        text: rest,
      };
    }
  }

  return { item: null, text: afterAt.trim() };
};

/** Label and enabled state for the Submit button: "Submit 2" with two drafts, disabled with none. */
export const submitButtonState = (
  requests: readonly Pick<Request, "status" | "stage">[],
): SubmitButtonState => {
  let count = 0;
  for (const r of requests) {
    if (r.status === "open" && r.stage === "draft") count += 1;
  }
  return {
    count,
    label: count > 0 ? `Submit ${count}` : "Submit",
    disabled: count === 0,
  };
};

/** Label and enabled state for the Undo button from the newest history step. */
export const undoButtonState = (
  step: Pick<HistoryStep, "id" | "who" | "label"> | null,
  busy = false,
): UndoButtonState => {
  if (!step) {
    return { stepId: null, label: "Undo", disabled: true };
  }
  return {
    stepId: step.id,
    label: `Undo: ${step.label}`,
    disabled: busy,
  };
};

const oneLine = (err: unknown): string => {
  const raw = err instanceof Error ? err.message : String(err);
  const line = raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s.length > 0 && !/^at\s/.test(s));
  return line ?? "unknown error";
};

export const createAgentBar = (host: HTMLElement, o: AgentBarOptions): AgentBar => {
  host.textContent = "";

  const root = document.createElement("div");
  root.className = "agent-bar-inner";

  // Placeholder slot filled by Task 11 (connection status line)
  const connectionSlot = document.createElement("div");
  connectionSlot.className = "agent-bar-connection";
  connectionSlot.dataset.slot = "connection";

  const atForm = document.createElement("div");
  atForm.className = "agent-bar-at-wrap";

  const atInput = document.createElement("input");
  atInput.type = "text";
  atInput.className = "agent-bar-at";
  atInput.placeholder = "@dissolve from here, slow (Enter)";
  atInput.setAttribute("aria-label", "Direct the agent with an @ line");
  atInput.maxLength = 4000;
  atInput.disabled = true;
  atForm.appendChild(atInput);

  const controls = document.createElement("div");
  controls.className = "agent-bar-controls";

  const btnSubmit = document.createElement("button");
  btnSubmit.type = "button";
  btnSubmit.className = "btn btn-primary agent-bar-submit";
  btnSubmit.textContent = "Submit";
  btnSubmit.disabled = true;

  const btnUndo = document.createElement("button");
  btnUndo.type = "button";
  btnUndo.className = "btn agent-bar-undo";
  btnUndo.textContent = "Undo";
  btnUndo.disabled = true;

  const statusEl = document.createElement("span");
  statusEl.className = "agent-bar-status";
  statusEl.setAttribute("role", "status");
  statusEl.hidden = true;

  controls.append(btnSubmit, btnUndo);
  root.append(connectionSlot, atForm, controls, statusEl);
  host.appendChild(root);

  let ready = false;
  let requests: Request[] = [];
  let newestStep: HistoryStep | null = null;
  let atBusy = false;
  let submitBusy = false;
  let undoBusy = false;
  let statusTimer: number | null = null;

  const setStatus = (msg: string | null, kind: "ok" | "note" | "error" = "note"): void => {
    if (statusTimer !== null) {
      window.clearTimeout(statusTimer);
      statusTimer = null;
    }
    if (!msg) {
      statusEl.textContent = "";
      statusEl.hidden = true;
      delete statusEl.dataset.kind;
      return;
    }
    statusEl.textContent = msg;
    statusEl.dataset.kind = kind;
    statusEl.hidden = false;
    if (kind === "ok") {
      statusTimer = window.setTimeout(() => {
        statusTimer = null;
        statusEl.hidden = true;
      }, 4000);
    }
  };

  const syncUi = (): void => {
    atInput.disabled = !ready || atBusy;
    const sub = submitButtonState(requests);
    btnSubmit.textContent = sub.label;
    btnSubmit.disabled = !ready || submitBusy || sub.disabled;

    const und = undoButtonState(newestStep, undoBusy);
    btnUndo.textContent = und.label;
    btnUndo.title = und.label;
    btnUndo.disabled = !ready || und.disabled;
  };

  atInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      atInput.blur();
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (!ready || atBusy) return;
    const value = atInput.value;
    if (!value.trim() || value.trim() === "@") return;
    atBusy = true;
    setStatus(null);
    syncUi();
    void o
      .onAtLine(value)
      .then((mode) => {
        atBusy = false;
        atInput.value = "";
        if (mode !== "picking") {
          setStatus("Draft added", "ok");
        }
        syncUi();
      })
      .catch((err) => {
        atBusy = false;
        setStatus(oneLine(err), "error");
        syncUi();
      });
  });

  btnSubmit.addEventListener("click", () => {
    const sub = submitButtonState(requests);
    if (!ready || submitBusy || sub.disabled) return;
    submitBusy = true;
    setStatus(null);
    syncUi();
    void o
      .onSubmit()
      .then(() => {
        submitBusy = false;
        setStatus("Submitted", "ok");
        syncUi();
      })
      .catch((err) => {
        submitBusy = false;
        setStatus(oneLine(err), "error");
        syncUi();
      });
  });

  btnUndo.addEventListener("click", () => {
    if (!ready || undoBusy || !newestStep) return;
    const stepId = newestStep.id;
    undoBusy = true;
    setStatus(null);
    syncUi();
    void o
      .onUndo(stepId)
      .then((res) => {
        undoBusy = false;
        if (!res.ok) {
          setStatus(res.message ?? "Could not undo; try again.", "error");
        } else if (res.note) {
          setStatus(res.note, "note");
        } else {
          setStatus("Undone", "ok");
        }
        syncUi();
      })
      .catch((err) => {
        undoBusy = false;
        setStatus(oneLine(err), "error");
        syncUi();
      });
  });

  syncUi();

  return {
    connectionSlot,
    setReady: (isReady: boolean): void => {
      ready = isReady;
      syncUi();
    },
    setRequests: (nextRequests: Request[]): void => {
      requests = nextRequests.slice();
      syncUi();
    },
    setNewestStep: (step: HistoryStep | null): void => {
      newestStep = step;
      syncUi();
    },
    setStatus,
  };
};
