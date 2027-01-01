import { cueFromExample } from "../cueFromExample.ts";
import type { NewDraft } from "../drafts.mts";
import type { FilmDoc, StopTie, Vec3 } from "../film-types.ts";
import type { JsonValue } from "../filmEdit-types.ts";
import type { Note } from "../notesFormat.ts";
import type { Request, Stage } from "../requests.mts";
import { parseAtLine } from "./agentBar.ts";
import { projectPoint, spotFeedback } from "./noteData.ts";
import type { NotePoint } from "./notesView.ts";
import type { PickResult } from "./view.ts";

export type StopSpan = { arr: number; dep: number };

export type DropLibraryEntry = {
  group: "Effects" | "Graphics";
  id: string;
  name: string;
  example: string;
  settings?: { name: string }[];
};

export type AtLineCatalogEntry = {
  group: string;
  id: string;
  name: string;
  example: string;
  settings?: { name: string }[];
};

export type AtLineDraftResult = {
  draft: NewDraft;
  entry: DropLibraryEntry | null;
  needsPoint: boolean;
};

export type PointPickOptions = {
  /** When true (an "@" line), cancelling/skipping commits the draft with point: null and no cue.from. */
  commitOnCancel?: boolean;
};

export type DraftPreview = {
  id: number;
  preview: "playing" | "marker";
  why: string | null;
};

export type DraftMarker = {
  id: string;
  draftId: number;
  name: string;
  tag: string;
  t: number;
  frame: number;
  world: Vec3;
  stage: Stage;
};

export type PendingDraft = {
  group: "Effects" | "Graphics";
  label: string;
  t: number;
};

export type DraftMenuAction = {
  action: "delete" | "withdraw" | "give-back";
  label: string;
};

export type DropViewHosts = {
  stage: HTMLElement;
  promptHost: HTMLElement;
  menuHost: HTMLElement;
};

export type DropViewOptions = {
  onPick: (frame: number, px: number, py: number) => Promise<PickResult | null>;
  onCommitDraft: (draft: NewDraft) => Promise<Request>;
  onDeleteDraft: (id: string) => Promise<void>;
  onWithdrawRequest: (id: string) => Promise<void>;
  onGiveBackRequest: (id: string) => Promise<void>;
  onPickArmedChange: (armed: boolean) => void;
  onPendingChange: (pending: PendingDraft | null) => void;
  onCloseSelection: () => void;
};

export type DropView = {
  startPointPick: (draft: NewDraft, entry: DropLibraryEntry, opts?: PointPickOptions) => void;
  cancelPick: () => boolean;
  isPickArmed: () => boolean;
  handleCanvasClick: (px: number, py: number) => void;
  setRequests: (requests: Request[], film: FilmDoc | null) => void;
  selectDraft: (draftId: number | null) => void;
  hasSelectedDraft: () => boolean;
  updateMarkers: (film: FilmDoc | null, frame: number, size: [number, number]) => void;
};

const STOP_TIE_WINDOW_S = 0.5;
const WAITING_TAG = "waiting for the agent";

/** User text for a draft's machine-code `why` (`film.drafts[].why`); no reason means it waits for the agent. */
export const draftTagText = (why: string | null | undefined): string => {
  if (!why || why === "graphic") return WAITING_TAG;
  if (why === "morph") return "morph: plays once the agent writes it";
  return why;
};

const cleanZero = (n: number): number => (n === 0 ? 0 : n);
const round3 = (n: number): number => cleanZero(Math.round(n * 1000) / 1000);

let keyCounter = 0;

/** Unique per-drop client key (1..100 chars) so POST /api/v1/drafts is repeat-safe. */
export const makeDraftKey = (): string => {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `drop-${globalThis.crypto.randomUUID()}`;
  }
  keyCounter += 1;
  return `drop-${Date.now().toString(36)}-${keyCounter}-${Math.random().toString(36).slice(2, 10)}`;
};

/** Extract stop arrival/departure spans from the film's Walk timeline row. */
export const stopsFromFilm = (film: FilmDoc | null): StopSpan[] => {
  if (!film) return [];
  const walkRow = film.timeline.rows.find((r) => r.id === "walk" && r.kind === "segments");
  if (!walkRow || walkRow.kind !== "segments") return [];
  const out: StopSpan[] = [];
  for (const seg of walkRow.segments) {
    const m = /^stop\s+(\d+)$/i.exec(seg.label.trim());
    if (!m) continue;
    const idx = Number(m[1]);
    if (Number.isInteger(idx) && idx >= 0) {
      out[idx] = { arr: seg.t0, dep: seg.t1 };
    }
  }
  return out;
};

/** Tie a drop time to the nearest stop arrival or departure within 0.5 s (inclusive), else null. */
export const tieToStop = (t: number, stops: readonly StopSpan[]): StopTie | null => {
  if (!Number.isFinite(t)) return null;
  let best: StopTie | null = null;
  let bestDist = STOP_TIE_WINDOW_S + 1e-9;
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i];
    if (!stop) continue;
    for (const kind of ["arr", "dep"] as const) {
      const refT = stop[kind];
      if (!Number.isFinite(refT)) continue;
      const offset = round3(t - refT);
      const dist = Math.abs(offset);
      if (dist <= bestDist) {
        bestDist = dist;
        best = { a: [kind, i], o: offset };
      }
    }
  }
  return best;
};

/** Build a NewDraft from a Library drop. Effects tie to stops within 0.5 s; graphics stay on clock time. */
export const draftFromDrop = (
  entry: DropLibraryEntry,
  t: number,
  frame: number,
  stops: readonly StopSpan[],
  lens: Note["where"],
  active: Note["active"],
): NewDraft => {
  const dropT = round3(Math.max(0, Number.isFinite(t) ? t : 0));
  const dropFrame = Math.max(0, Math.round(Number.isFinite(frame) ? frame : 0));

  if (entry.group === "Graphics") {
    return {
      key: makeDraftKey(),
      item: { group: "Graphics", id: entry.id, name: entry.name },
      cue: null,
      text: "",
      t: dropT,
      frame: dropFrame,
      anchor: null,
      where: lens,
      point: null,
      active,
    };
  }

  const anchor = tieToStop(dropT, stops);
  const cue: Record<string, JsonValue> = { ...cueFromExample(entry.example) };
  const origAt = typeof cue.at === "number" ? cue.at : null;
  cue.at = anchor ? { a: [anchor.a[0], anchor.a[1]], o: anchor.o } : dropT;
  if (origAt !== null && typeof cue.back === "number") {
    cue.back = round3(dropT + (cue.back - origAt));
  }

  return {
    key: makeDraftKey(),
    item: { group: "Effects", id: entry.id, name: entry.name },
    cue,
    text: "",
    t: dropT,
    frame: dropFrame,
    anchor,
    where: lens,
    point: null,
    active,
  };
};

/** True when dropping this item asks the user to click a point on the picture ("click where it starts"). */
export const needsPoint = (
  entry: Pick<DropLibraryEntry, "group" | "settings">,
  cue: Record<string, JsonValue> | null,
): boolean => {
  if (entry.group === "Graphics") return true;
  if (cue && "from" in cue) return true;
  return Boolean(entry.settings?.some((s) => s.name === "from"));
};

/** Fill `cue.from` with the clicked point [u, v, y] for effects that take a `from` origin. */
export const applyPointToCue = (
  cue: Record<string, JsonValue> | null,
  point: NotePoint,
): Record<string, JsonValue> | null => {
  if (!cue || !("from" in cue)) return cue;
  return {
    ...cue,
    from: [round3(point.u), round3(point.v), round3(point.y)],
  };
};

/**
 * Finalize a draft after point picking: with a picked point, record `point` and fill `cue.from`;
 * when cancelled (`point === null`), clear `point` and strip `from` from `cue` so stock example
 * coordinates are never saved.
 */
export const finalizeDraftPoint = (draft: NewDraft, point: NotePoint | null): NewDraft => {
  if (point !== null) {
    return {
      ...draft,
      point,
      cue: applyPointToCue(draft.cue, point),
    };
  }
  if (!draft.cue || !("from" in draft.cue)) {
    return { ...draft, point: null };
  }
  const cue: Record<string, JsonValue> = {};
  for (const key of Object.keys(draft.cue)) {
    if (key === "from") continue;
    cue[key] = draft.cue[key];
  }
  return { ...draft, point: null, cue };
};

/**
 * Build a draft from an "@" line. If the line names a Library item that needs a point, returns
 * `needsPoint: true` and the matched `entry` so the caller runs the point picker (and uses
 * `finalizeDraftPoint` on pick or cancel so stock `cue.from` coordinates are never written).
 */
export const draftFromAtLine = (
  raw: string,
  entries: readonly AtLineCatalogEntry[],
  t: number,
  frame: number,
  stops: readonly StopSpan[],
  lens: Note["where"],
  active: Note["active"],
): AtLineDraftResult | null => {
  const parsed = parseAtLine(raw, entries);
  if (!parsed) return null;
  if (parsed.item) {
    const match = entries.find(
      (e) => e.group === parsed.item!.group && e.id === parsed.item!.id,
    );
    if (match && (match.group === "Effects" || match.group === "Graphics")) {
      const entry: DropLibraryEntry = {
        group: match.group,
        id: match.id,
        name: match.name,
        example: match.example,
        settings: match.settings,
      };
      const base = draftFromDrop(entry, t, frame, stops, lens, active);
      const draft: NewDraft = { ...base, text: parsed.text };
      return { draft, entry, needsPoint: needsPoint(entry, draft.cue) };
    }
  }
  const dropT = round3(Math.max(0, Number.isFinite(t) ? t : 0));
  const dropFrame = Math.max(0, Math.round(Number.isFinite(frame) ? frame : 0));
  return {
    draft: {
      key: makeDraftKey(),
      item: parsed.item,
      cue: null,
      text: parsed.text,
      t: dropT,
      frame: dropFrame,
      anchor: null,
      where: lens,
      point: null,
      active,
    },
    entry: null,
    needsPoint: false,
  };
};

/** Defensively read Task 9's optional `film.drafts` preview list, returning [] when absent. */
export const draftPreviews = (film: FilmDoc | null): DraftPreview[] => {
  if (!film) return [];
  const raw = (film as FilmDoc & { drafts?: unknown }).drafts;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (d): d is DraftPreview =>
      typeof d === "object" &&
      d !== null &&
      typeof (d as DraftPreview).id === "number" &&
      ((d as DraftPreview).preview === "playing" || (d as DraftPreview).preview === "marker"),
  );
};

/** Open drafts that should render a neutral marker at `point.world` (never a graphic's stock look). */
export const markerDraftsForDisplay = (
  requests: readonly Request[],
  film: FilmDoc | null,
): DraftMarker[] => {
  const previews = new Map<number, DraftPreview>();
  for (const p of draftPreviews(film)) previews.set(p.id, p);
  const out: DraftMarker[] = [];
  for (const r of requests) {
    if (r.kind !== "draft" || r.status !== "open" || !r.point) continue;
    const draftId = Number(r.id.slice(1));
    if (!Number.isInteger(draftId)) continue;
    const preview = previews.get(draftId);
    if (preview?.preview === "playing") continue;
    const isMarker =
      preview?.preview === "marker" ||
      r.item === null ||
      r.item.group === "Graphics" ||
      r.item.id === "morph";
    if (!isMarker) continue;
    const name = r.direction ? r.id : r.item ? r.item.name : r.text || r.id;
    const tag = r.direction
      ? r.stage === "taken" ? "Picked up" : r.stage === "submitted" ? "Queued" : "Draft"
      : draftTagText(preview?.why);
    out.push({
      id: r.id,
      draftId,
      name,
      tag,
      t: r.t,
      frame: r.frame,
      world: r.point.world,
      stage: r.stage,
    });
  }
  return out;
};

/** Action offered in a draft block's menu for its current stage. */
export const draftMenuAction = (stage: Stage): DraftMenuAction => {
  if (stage === "draft") return { action: "delete", label: "Delete" };
  if (stage === "submitted") return { action: "withdraw", label: "Withdraw" };
  return { action: "give-back", label: "Give back" };
};

const oneLine = (err: unknown): string => {
  const raw = err instanceof Error ? err.message : String(err);
  const line = raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s.length > 0 && !/^at\s/.test(s));
  return line ?? "unknown error";
};

const formatAnchor = (anchor: StopTie | null, t: number): string => {
  if (!anchor) return `${t.toFixed(2)} s`;
  const sign = anchor.o >= 0 ? "+" : "-";
  return `${t.toFixed(2)} s · tied to stop ${anchor.a[1]} ${anchor.a[0]} ${sign}${Math.abs(anchor.o).toFixed(2)} s`;
};

const stageLabel = (stage: Stage): string =>
  stage === "taken" ? "agent working" : stage;

export const createDropView = (hosts: DropViewHosts, o: DropViewOptions): DropView => {
  // 1. Point-picking banner ("click where it starts")
  const promptEl = document.createElement("div");
  promptEl.className = "drop-prompt";
  promptEl.setAttribute("role", "status");
  promptEl.hidden = true;

  const promptText = document.createElement("span");
  promptText.className = "drop-prompt-text";

  const promptStatus = document.createElement("span");
  promptStatus.className = "drop-prompt-status";

  const promptError = document.createElement("span");
  promptError.className = "drop-prompt-error";
  promptError.hidden = true;

  const btnCancelPick = document.createElement("button");
  btnCancelPick.type = "button";
  btnCancelPick.className = "btn btn-small";
  btnCancelPick.textContent = "Cancel";

  promptEl.append(promptText, promptStatus, promptError, btnCancelPick);
  hosts.promptHost.appendChild(promptEl);

  // 2. Neutral 3D markers overlay inside #stage
  const markersLayer = document.createElement("div");
  markersLayer.className = "draft-markers";
  markersLayer.setAttribute("aria-hidden", "true");
  hosts.stage.appendChild(markersLayer);

  // 3. Draft block menu bar (Delete / Withdraw / Give back)
  const menuEl = document.createElement("div");
  menuEl.className = "draft-menu";
  menuEl.hidden = true;

  const menuInfo = document.createElement("div");
  menuInfo.className = "draft-menu-info";

  const menuTitle = document.createElement("strong");
  menuTitle.className = "draft-menu-title";

  const menuStage = document.createElement("span");
  menuStage.className = "draft-stage-badge";

  const menuMeta = document.createElement("span");
  menuMeta.className = "meta";

  const menuDetail = document.createElement("span");
  menuDetail.className = "draft-menu-detail";
  menuDetail.hidden = true;

  menuInfo.append(menuTitle, menuStage, menuMeta, menuDetail);

  const menuActions = document.createElement("div");
  menuActions.className = "draft-menu-actions";

  const menuError = document.createElement("span");
  menuError.className = "draft-menu-error";
  menuError.hidden = true;

  const btnMenuAction = document.createElement("button");
  btnMenuAction.type = "button";
  btnMenuAction.className = "btn btn-small";

  const btnMenuClose = document.createElement("button");
  btnMenuClose.type = "button";
  btnMenuClose.className = "btn btn-small";
  btnMenuClose.textContent = "Close";

  menuActions.append(menuError, btnMenuAction, btnMenuClose);
  menuEl.append(menuInfo, menuActions);
  hosts.menuHost.appendChild(menuEl);

  let pending: { draft: NewDraft; entry: DropLibraryEntry; commitOnCancel: boolean } | null = null;
  let pickBusy = false;
  let pickSeq = 0;

  let requests: Request[] = [];
  let currentFilm: FilmDoc | null = null;
  let selectedDraftId: number | null = null;
  let menuBusy = false;

  const setPromptError = (msg: string | null): void => {
    if (msg) {
      promptError.textContent = msg;
      promptError.hidden = false;
    } else {
      promptError.textContent = "";
      promptError.hidden = true;
    }
  };

  const setMenuError = (msg: string | null): void => {
    if (msg) {
      menuError.textContent = msg;
      menuError.hidden = false;
    } else {
      menuError.textContent = "";
      menuError.hidden = true;
    }
  };

  const clearPick = (): void => {
    const wasArmed = pending !== null;
    pickSeq += 1;
    pending = null;
    pickBusy = false;
    promptEl.hidden = true;
    promptStatus.textContent = "";
    setPromptError(null);
    o.onPendingChange(null);
    if (wasArmed) {
      o.onPickArmedChange(false);
    }
  };

  const renderMenu = (): void => {
    if (selectedDraftId === null) {
      menuEl.hidden = true;
      setMenuError(null);
      return;
    }
    const req = requests.find(
      (r) => r.kind === "draft" && r.status === "open" && r.id === `d${selectedDraftId}`,
    );
    if (!req) {
      selectedDraftId = null;
      menuEl.hidden = true;
      setMenuError(null);
      return;
    }
    const preview = draftPreviews(currentFilm).find((d) => d.id === selectedDraftId);
    const label = req.item ? req.item.name : req.text || req.id;
    menuTitle.textContent = `${req.id} · ${label}`;
    menuStage.textContent = stageLabel(req.stage);
    menuStage.dataset.stage = req.stage;
    menuMeta.textContent = formatAnchor(req.anchor, req.t);

    const detailParts: string[] = [];
    if (preview?.why) detailParts.push(draftTagText(preview.why));
    else if (req.item?.group === "Graphics") detailParts.push(WAITING_TAG);
    if (req.item && req.text) detailParts.push(`"${req.text}"`);
    if (detailParts.length > 0) {
      menuDetail.textContent = detailParts.join(" · ");
      menuDetail.hidden = false;
    } else {
      menuDetail.textContent = "";
      menuDetail.hidden = true;
    }

    const act = draftMenuAction(req.stage);
    btnMenuAction.textContent = act.label;
    btnMenuAction.disabled = menuBusy;
    btnMenuAction.className = act.action === "delete" ? "btn btn-small btn-danger" : "btn btn-small";
    menuEl.hidden = false;
  };

  const cancelPick = (): boolean => {
    if (!pending) return false;
    const current = pending;
    if (!current.commitOnCancel) {
      clearPick();
      return true;
    }
    if (pickBusy) return true;
    const seq = ++pickSeq;
    pickBusy = true;
    setPromptError(null);
    promptStatus.textContent = "saving without a point...";
    const withoutPoint = finalizeDraftPoint(current.draft, null);
    void o
      .onCommitDraft(withoutPoint)
      .then(() => {
        if (seq !== pickSeq || pending !== current) return;
        clearPick();
      })
      .catch((err) => {
        if (seq !== pickSeq || pending !== current) return;
        pickBusy = false;
        promptStatus.textContent = "";
        setPromptError(oneLine(err));
      });
    return true;
  };

  btnCancelPick.addEventListener("click", () => {
    cancelPick();
  });

  btnMenuClose.addEventListener("click", () => {
    selectedDraftId = null;
    renderMenu();
    o.onCloseSelection();
  });

  btnMenuAction.addEventListener("click", () => {
    if (selectedDraftId === null || menuBusy) return;
    const req = requests.find(
      (r) => r.kind === "draft" && r.status === "open" && r.id === `d${selectedDraftId}`,
    );
    if (!req) {
      selectedDraftId = null;
      renderMenu();
      return;
    }
    const act = draftMenuAction(req.stage);
    menuBusy = true;
    setMenuError(null);
    renderMenu();
    const run =
      act.action === "delete"
        ? o.onDeleteDraft(req.id)
        : act.action === "withdraw"
          ? o.onWithdrawRequest(req.id)
          : o.onGiveBackRequest(req.id);
    void run
      .then(() => {
        menuBusy = false;
        if (act.action === "delete") {
          selectedDraftId = null;
          o.onCloseSelection();
        }
        renderMenu();
      })
      .catch((err) => {
        menuBusy = false;
        setMenuError(oneLine(err));
        renderMenu();
      });
  });

  const updateMarkers = (film: FilmDoc | null, frame: number, size: [number, number]): void => {
    markersLayer.textContent = "";
    if (!film || film.track.frames.length === 0) return;
    const fps = film.timeline.fps > 0 ? film.timeline.fps : 30;
    const nowT = frame / fps;
    const [w, h] = size;
    if (w <= 0 || h <= 0) return;
    const markers = markerDraftsForDisplay(requests, film);
    for (const m of markers) {
      const visibleAtFrame =
        nowT >= m.t - 1 / fps || frame === m.frame || selectedDraftId === m.draftId;
      if (!visibleAtFrame) continue;
      const px = projectPoint(film, frame, m.world, size);
      if (!px) continue;
      const pin = document.createElement("div");
      pin.className = "draft-marker";
      pin.dataset.draftId = m.id;
      pin.dataset.stage = m.stage;
      if (px[0] > w / 2) pin.classList.add("draft-marker-left");
      if (selectedDraftId === m.draftId) pin.classList.add("draft-marker-selected");
      pin.style.left = `${(100 * px[0]) / w}%`;
      pin.style.top = `${(100 * px[1]) / h}%`;

      const glyph = document.createElement("span");
      glyph.className = "draft-marker-dot";

      const tag = document.createElement("span");
      tag.className = "draft-marker-tag";
      tag.textContent = `${m.name} · ${m.tag}`;

      pin.append(glyph, tag);
      markersLayer.appendChild(pin);
    }
  };

  return {
    startPointPick: (draft: NewDraft, entry: DropLibraryEntry, opts?: PointPickOptions): void => {
      const commitOnCancel = opts?.commitOnCancel === true;
      pickSeq += 1;
      pending = { draft, entry, commitOnCancel };
      pickBusy = false;
      promptText.textContent = commitOnCancel
        ? `${entry.name} at ${draft.t.toFixed(2)} s — click where it starts (Escape to skip)`
        : `${entry.name} at ${draft.t.toFixed(2)} s — click where it starts`;
      btnCancelPick.textContent = commitOnCancel ? "Skip point" : "Cancel";
      promptStatus.textContent = "";
      setPromptError(null);
      promptEl.hidden = false;
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      o.onPendingChange({ group: entry.group, label: entry.name, t: draft.t });
      o.onPickArmedChange(true);
    },

    cancelPick,

    isPickArmed: (): boolean => pending !== null,

    handleCanvasClick: (px: number, py: number): void => {
      if (!pending || pickBusy) return;
      const current = pending;
      const seq = ++pickSeq;
      pickBusy = true;
      setPromptError(null);
      promptStatus.textContent = "finding the spot...";
      void o
        .onPick(current.draft.frame, px, py)
        .then(async (hit) => {
          if (seq !== pickSeq || pending !== current) return;
          if (!hit) {
            pickBusy = false;
            promptStatus.textContent = "no splat hit at that pixel — click again";
            return;
          }
          const point: NotePoint = {
            u: hit.u,
            v: hit.v,
            y: hit.y,
            world: hit.world,
            dist: hit.dist,
          };
          const fb = spotFeedback(currentFilm, current.draft.frame, hit);
          promptStatus.textContent = fb.summary;
          const readyDraft = finalizeDraftPoint(current.draft, point);
          await o.onCommitDraft(readyDraft);
          if (seq !== pickSeq || pending !== current) return;
          clearPick();
        })
        .catch((err) => {
          if (seq !== pickSeq || pending !== current) return;
          pickBusy = false;
          promptStatus.textContent = "";
          setPromptError(oneLine(err));
        });
    },

    setRequests: (nextRequests: Request[], film: FilmDoc | null): void => {
      requests = nextRequests.slice();
      currentFilm = film;
      renderMenu();
    },

    selectDraft: (draftId: number | null): void => {
      selectedDraftId = draftId;
      setMenuError(null);
      renderMenu();
    },

    hasSelectedDraft: (): boolean => selectedDraftId !== null,

    updateMarkers,
  };
};
