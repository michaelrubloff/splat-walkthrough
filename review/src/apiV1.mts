import type { IncomingMessage, ServerResponse } from "node:http";
import { applyEdit, EditConflictError, EditRefusedError, fileVersion } from "./filmEdit.mts";
import type { EditOp, EntryRef, FilmFile } from "./filmEdit-types.ts";
import type { FilmDoc } from "./film-types.ts";
import { NO_PAGE, type AgentLink, type Still, type StillResult } from "./agentLink.mts";
import type { ChangeEvent, watchProject } from "./watch.mts";
import { addDraft, checkDraftPatch, checkNewDraft, loadDrafts, mutateDrafts, updateDraft } from "./drafts.mts";
import { HistoryConflictError, outsideLabel, type History } from "./history.mts";
import { isLookId } from "./lookId.ts";
import { directionEdit, undoWithDirection, verifyDirection, writeDirection } from "./direction.mts";
import { directionContext, guardCameraLock } from "./studioAssistant.mts";
import { readProgress } from "./progress.mts";
import { verifyLock } from "./studioLock.mts";
import { couldNotRun, runPortalCheck, touchesPortals, type PortalCheckStore } from "./portalCheck.mts";
import {
  CloseConflictError,
  closeRequest,
  draftToRequest,
  giveBack,
  listRequests,
  submit,
  takeRequest,
  withdraw,
  type Request,
  type Stage,
} from "./requests.mts";
import type { WindowState } from "./stateFile.mts";

const filmFiles: FilmFile[] = ["src/blocking.ts", "src/gfxItems.ts", "src/scene.json"];
const MAX_V1_BYTES = 64 * 1024;
const MAX_STILL_BYTES = 4 * 1024 * 1024;

export type ApiV1Deps = {
  root: string;
  buildNow: () => void;
  refreshFilm: ReturnType<typeof watchProject>["refresh"];
  checkDraft: ReturnType<typeof watchProject>["checkDraft"];
  state: () => WindowState;
  /** The film as last built (null before the first build): the source of a request's `activeNow`. */
  film: () => FilmDoc | null;
  history: () => History;
  sendJson: (res: ServerResponse, status: number, value: unknown) => void;
  readBody: (req: IncomingMessage, maxBytes: number) => Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }>;
  oneLineError: (err: unknown) => string;
  /** The agent link: check-ins and the stills the page owes. */
  link: AgentLink;
  /** Sends an event to every page listening on /api/events. */
  emit: (event: ChangeEvent) => void;
  /** How many pages (event streams) are listening now. */
  pages: () => number;
  /** The portal check's failing line, when the window holds one (set after a portal edit). */
  portalCheck?: PortalCheckStore;
};

/**
 * Runs the project's portal check and files its first failing line (or none) in the store, as the answer's fields:
 * `check` is that line, or null for a check that found nothing; none when the project has no check to run. A check
 * that could not run (the script crashed, say) gives a `note` instead and leaves the store as it was: it says
 * nothing about the portals, so it never marks their blocks.
 */
async function recheckPortals(d: ApiV1Deps): Promise<{ check?: string | null; note?: string }> {
  const store = d.portalCheck;
  if (!store) return {};
  const run = store.begin();
  const got = await runPortalCheck(d.root);
  if (got === null) return {};
  if ("ran" in got) return { note: couldNotRun(got.reason) };
  const line = got.ok ? null : got.line;
  // a slower, older run never overwrites a newer answer; it answers with its own result
  return { check: store.finish(run, line) ? store.held() : line };
}

/** The answer's `note`: the notes that apply, as one line (a single note is sent as it is). */
const notes = (...lines: (string | undefined | false)[]): { note?: string } => {
  const kept = lines.filter((l): l is string => typeof l === "string" && l.length > 0);
  if (kept.length <= 1) return kept.length ? { note: kept[0] } : {};
  return { note: kept.map((l) => (/[.!?]$/.test(l) ? l : l + ".")).join(" ") };
};

// The next tool reads /api/film for both its positions and its base. Wait for a build started after
// the write, even if an older build is in flight. A failed export cannot undo an already saved step.
async function refreshAfterWrite(d: ApiV1Deps): Promise<string | undefined> {
  // Stay within the route's answer budget even if the exporter or page build stalls.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 15_000); });
    if (!await Promise.race([d.refreshFilm(true), timeout])) return "Saved, but the film is still rebuilding.";
  } catch (err) {
    return `Saved, but the film could not be rebuilt (${d.oneLineError(err)})`;
  } finally {
    clearTimeout(timer);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The JSON body of a small POST (an empty body is {}); sends the 400 itself and returns undefined when it is not an object. */
async function readObject(
  d: ApiV1Deps,
  req: IncomingMessage,
  res: ServerResponse,
  maxBytes = MAX_V1_BYTES,
): Promise<Record<string, unknown> | undefined> {
  const raw = await d.readBody(req, maxBytes);
  if (!raw.ok) return d.sendJson(res, raw.status, { error: raw.error }), undefined;
  let parsed: unknown;
  try {
    parsed = raw.text.trim() ? JSON.parse(raw.text) : {};
  } catch {
    return d.sendJson(res, 400, { error: NOT_JSON }), undefined;
  }
  if (!isObject(parsed)) return d.sendJson(res, 400, { error: "Send a JSON object as the request body." }), undefined;
  return parsed;
}

const LISTS = ["EFFECTS", "LOOKS", "LEANS", "PORTAL_KEYS"];
const isIndex = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const HIGHLIGHT_HELP = 'highlight must be an entry such as {"list": "EFFECTS", "index": 0}, a graphic {"list": "GFX", "index": 0, "name": "<name>"} or {"draftId": 1}.';

/** The block a seek highlights, or null when the value is not one. */
function checkHighlight(v: unknown): EntryRef | { draftId: number } | null {
  if (!isObject(v)) return null;
  if ("draftId" in v) return Number.isInteger(v.draftId) && (v.draftId as number) > 0 ? { draftId: v.draftId as number } : null;
  if (typeof v.list === "string" && LISTS.includes(v.list) && isIndex(v.index)) {
    return { list: v.list as "EFFECTS", index: v.index };
  }
  if (v.list === "GFX" && isIndex(v.index) && typeof v.name === "string" && v.name) {
    return { list: "GFX", index: v.index, name: v.name };
  }
  return null;
}

const STILL_ID = /^s[1-9]\d{0,8}$/;

/** A still of the live preview at `t` (the playhead when null), asked of the page; a 503 line at once when none is open. */
export async function grabStill(d: ApiV1Deps, t: number | null): Promise<StillResult> {
  if (d.pages() === 0) return { ok: false, status: 503, error: NO_PAGE };
  // The preview may include private Library experiments. A direction, note or
  // marker by itself never hides a still. Recheck after the browser responds.
  const privatePreview = (time: number | null) => {
    const film = d.film();
    if (!film?.drafts?.some(draft => draft.preview === "playing")) return false;
    const privateIds = new Set(loadDrafts(d.root).filter(draft => draft.stage === "draft").map(draft => draft.id));
    return film.drafts.some(draft => draft.preview === "playing" && privateIds.has(draft.id) &&
      (time === null || film.timeline.rows.some(row => row.kind === "segments" &&
        row.segments.some(s => s.draftId === draft.id && s.t0 <= time && time <= s.t1))));
  };
  const hidden = { ok: false, status: 409, error: "An unsent effect is visible in this preview. Use a frame outside its range." } as const;
  if (privatePreview(t)) return hidden;
  const answer = await d.link.askStill((id) => d.emit({ type: "still", id, t }));
  return answer.ok && privatePreview(answer.t) ? hidden : answer;
}

/** The one-line reason a request body is not an edit, or null when it can be tried. */
function badEdit(body: unknown): string | null {
  const how = 'Send {"op": {...}, "base": {"src/blocking.ts": "<version>", ...}} with versions from GET /api/v1/versions.';
  if (!isObject(body) || !isObject(body.base)) return how;
  if (!Object.values(body.base).every((v) => typeof v === "string")) return how;
  if (body.caller !== undefined && (typeof body.caller !== "string" || body.caller === "")) return how;
  // exactly one of op (one change) and ops (several changes, applied together as one step)
  if ((body.op === undefined) === (body.ops === undefined)) return how;
  if (body.ops !== undefined) {
    if (!Array.isArray(body.ops) || body.ops.length === 0 || body.ops.length > MAX_OPS) return `ops must be a list of 1 to ${MAX_OPS} edits.`;
    for (const op of body.ops) {
      const bad = badOp(op);
      if (bad) return bad;
    }
    return null;
  }
  return badOp(body.op);
}

const MAX_OPS = 20;
const EDIT_LISTS: string[] = ["EFFECTS", "LOOKS", "LEANS", "PORTAL_KEYS", "GFX", "SCENE"] satisfies EntryRef["list"][];

function badOp(op: unknown): string | null {
  if (!isObject(op)) return 'op must be {"op": "set" | "unset" | "delete", "ref": {...}, ...}.';
  if (op.op !== "set" && op.op !== "unset" && op.op !== "delete") return 'op.op must be "set", "unset" or "delete".';
  if (!isObject(op.ref) || typeof op.ref.list !== "string") return "op.ref must name an entry, such as {list, index}.";
  // Any other name would reach any exported array of src/blocking.ts: only the lists an EntryRef names are editable.
  if (!EDIT_LISTS.includes(op.ref.list)) return `op.ref.list must be one of ${EDIT_LISTS.join(", ")}.`;
  if (op.op !== "delete" && (!Array.isArray(op.path) || !op.path.every((p) => typeof p === "string" || Number.isInteger(p)))) {
    return "op.path must be a list of keys and indexes.";
  }
  if (op.op === "set" && !("value" in op)) return 'op needs a "value" to set.';
  return null;
}

const ID_HELP = "Request ids look like d12 (draft) or n7 (note).";
const REQUEST_ID = /^[dn][1-9]\d{0,8}$/;
const DRAFT_ID = /^d[1-9]\d{0,8}$/;
const STAGES: Stage[] = ["draft", "submitted", "taken"];
const NOT_JSON = "The request body is not valid JSON.";

type Active = { walk: string | null; effects: string[]; graphics: string[]; speed: number };
export type RequestContext = {
  activeNow: Active;
  studio?: ReturnType<typeof directionContext>;
  library: { example: string; settings: { name: string; type: string; default: string; description: string }[] } | null;
};

/** What was active at the request's time in the film as built now, and the Library entry its item names. */
async function contextFor(root: string, film: FilmDoc | null, request: Request): Promise<RequestContext> {
  let activeNow: Active = structuredClone(request.active);
  if (film) {
    try {
      const { noteAt } = await import("./page/noteData.ts");
      activeNow = noteAt(film, request.frame).active;
    } catch {
      // A film with no frames yet: the values recorded with the request stand in.
    }
  }
  let library: RequestContext["library"] = null;
  if (request.item) {
    const { libraryEntry } = await import("./library.mts");
    const entry = libraryEntry(request.item.group, request.item.id);
    if (entry) {
      library = {
        example: entry.example,
        settings: entry.settings.map(({ name, type, default: dflt, description }) => ({ name, type, default: dflt, description })),
      };
    }
  }
  return { activeNow, library, ...(film && request.direction && request.stage !== "draft"
    ? { studio: directionContext(root, film, request.frame, request.direction.range, request.point?.world) } : {}) };
}

const BUSY = "Busy: another change is being saved. Try again in a moment.";
const isBusy = (err: unknown): boolean => err instanceof Error && /^another process is writing /.test(err.message);

/** The status a store error maps to. The stores throw plain Errors with a next step in the message. */
function storeStatus(err: unknown): number {
  if (err instanceof Error && "status" in err && err.status === 409) return 409;
  if (err instanceof HistoryConflictError || err instanceof CloseConflictError ||
      err instanceof EditConflictError || err instanceof EditRefusedError) return err.status;
  const msg = err instanceof Error ? err.message : "";
  if (/^no (request|draft) /.test(msg)) return 404;
  if (/^invalid request id|must be a (non-empty )?string/.test(msg)) return 400;
  if (/already|is taken|not taken|is a draft|is done|cannot be edited|cannot be changed|^Request /.test(msg)) return 409;
  return 500;
}

/** Why a request cannot be changed from the window, as one line with the next step; null at stage draft. */
function lockedLine(r: Pick<Request, "id" | "stage" | "status">): string | null {
  if (r.status === "done") return `Request ${r.id} is done. Undo the agent's step in the window to reopen it.`;
  if (r.stage === "taken") return `Request ${r.id} is taken by the agent. Wait for its reply, or give it back first.`;
  if (r.stage === "submitted") return `Request ${r.id} is submitted. Withdraw it first.`;
  return null;
}

/** Answers `/api/v1/*`. Returns false when the path is not under /api/v1 (the caller carries on). Host, Origin and content-type checks have already run. */
export async function handleApiV1(
  d: ApiV1Deps,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: URL,
): Promise<boolean> {
  const path = url.pathname;
  if (path !== "/api/v1" && !path.startsWith("/api/v1/")) return false;
  const route = path.slice("/api/v1".length);
  const only = (allowed: string): boolean => {
    if (method === allowed) return true;
    res.setHeader("allow", allowed);
    d.sendJson(res, 405, { error: `${route} takes ${allowed}.` });
    return false;
  };

  if (route === "/hello") {
    if (only("GET")) d.sendJson(res, 200, d.state());
  } else if (route === "/versions") {
    if (!only("GET")) return true;
    try {
      d.sendJson(res, 200, Object.fromEntries(filmFiles.map((f) => [f, fileVersion(d.root, f)])));
    } catch (err) {
      d.sendJson(res, 500, { error: d.oneLineError(err) });
    }
  } else if (route === "/edit") {
    if (!only("POST")) return true;
    const raw = await d.readBody(req, MAX_V1_BYTES);
    if (!raw.ok) return d.sendJson(res, raw.status, { error: raw.error }), true;
    let body: unknown;
    try {
      body = JSON.parse(raw.text);
    } catch {
      return d.sendJson(res, 400, { error: "The request body is not valid JSON." }), true;
    }
    const bad = badEdit(body);
    if (bad) return d.sendJson(res, 400, { error: bad }), true;
    const { op, ops, base, caller } = body as { op?: EditOp; ops?: EditOp[]; base: Partial<Record<FilmFile, string>>; caller?: string };
    // An agent's own edit is a sign of life: a request it holds is not handed on while it keeps working.
    if (caller) d.link.touch(caller);
    try {
      // No await between the write and the record: the history's race scheme depends on it.
      // First file any change made outside the window (an agent's write the watcher has not reported yet) as its own
      // step, so this edit's step never carries it and undoing the edit leaves it alone.
      d.history().record(filmFiles, "outside", outsideLabel);
      const list = ops ?? [op!];
      if (list.some(op => ["LOOKS", "LEANS", "PORTAL_KEYS"].includes(op.ref.list))) guardCameraLock(d.root, "edit");
      const done = applyEdit(d.root, ops ?? op!, base);
      let step = null;
      let note: string | undefined;
      try {
        step = caller
          ? d.history().record(done.files, "agent", `agent: ${done.label}`, null, caller)
          : d.history().record(done.files, "window", done.label);
      } catch (err) {
        // The edit has landed; only its history step is in doubt, so this is not a failed edit.
        note = `Saved, but the history step was merged with an outside change (${d.oneLineError(err)})`;
      }
      // A positional delete shifts the next entry into the same ref. Keep refusing a retry against
      // the stale film until the watcher publishes the new list.
      const shiftsRefs = list.some(o => o.op === "delete" && o.ref.list !== "SCENE");
      const refresh = caller && done.files.length && !shiftsRefs
        ? refreshAfterWrite(d) : undefined;
      // A portal edit runs the project's portal check; the edit stays whatever it says. While a failure is held, any edit re-runs it.
      const portals = d.portalCheck && (touchesPortals(list) || d.portalCheck.held() !== null) ? await recheckPortals(d) : {};
      d.sendJson(res, 200, {
        versions: done.versions,
        step,
        ...notes(note, portals.note, await refresh),
        ...(portals.check !== undefined ? { check: portals.check } : {}),
      });
    } catch (err) {
      if (err instanceof EditConflictError || err instanceof EditRefusedError || err instanceof HistoryConflictError ||
          (err instanceof Error && "status" in err && err.status === 409)) {
        d.sendJson(res, storeStatus(err), { error: d.oneLineError(err) });
      } else {
        d.sendJson(res, 500, { error: d.oneLineError(err) });
      }
    }
  } else if (route === "/undo") {
    if (!only("POST")) return true;
    const raw = await d.readBody(req, MAX_V1_BYTES);
    if (!raw.ok) return d.sendJson(res, raw.status, { error: raw.error }), true;
    let body: unknown;
    try {
      body = raw.text.trim() ? JSON.parse(raw.text) : {};
    } catch {
      return d.sendJson(res, 400, { error: "The request body is not valid JSON." }), true;
    }
    const id = isObject(body) ? body.step : undefined;
    if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
      const how = 'Send the step id you are undoing as {"step": <id>}; read it from GET /api/v1/history.';
      return d.sendJson(res, 400, { error: how }), true;
    }
    try {
      const history = d.history();
      const newest = history.lastStepId();
      if (id > newest) {
        // Already undone (a retry): never fall through to the step below it.
        d.sendJson(res, 200, { step: null, note: `Step ${id} is already undone.` });
      } else if (id < newest) {
        d.sendJson(res, 409, { error: `Step ${id} is not the newest step. Read GET /api/v1/history and send the newest id.` });
      } else {
        // Ask before undoing: the undo itself reopens the step's request when it still exists.
        const top = history.list(1)[0];
        if (top?.files.some(file => file.rel === "src/blocking.ts")) guardCameraLock(d.root, "undo");
        const gone = top?.who === "agent" && top.requestId !== null &&
          !listRequests(d.root, { status: "all" }).some((r) => r.id === top.requestId);
        const step = undoWithDirection(d.root, history);
        // Only a caller that asks waits for the rebuilt film (an agent's next tool reads it). The page's Undo button answers at once.
        const refresh = (body as { wait?: unknown }).wait === true && step.files.some(f => !f.binary && filmFiles.includes(f.rel as FilmFile))
          ? refreshAfterWrite(d) : undefined;
        // Undo may fix or break the portals (undoing a fix brings the failure back): look again after any undo of a source file.
        const portals = d.portalCheck && (d.portalCheck.held() !== null || step?.files.some((f) => f.rel.startsWith("src/")))
          ? await recheckPortals(d)
          : {};
        d.sendJson(res, 200, {
          step,
          ...notes(gone && `Request ${top.requestId} was deleted, so there was nothing to reopen; its film changes were undone.`, portals.note, await refresh),
          ...(portals.check !== undefined ? { check: portals.check } : {}),
        });
      }
    } catch (err) {
      if (err instanceof HistoryConflictError || (err instanceof Error && "status" in err && err.status === 409))
        d.sendJson(res, storeStatus(err), { error: d.oneLineError(err) });
      else if (isBusy(err)) d.sendJson(res, 503, { error: BUSY });
      else d.sendJson(res, 500, { error: d.oneLineError(err) });
    }
  } else if (route === "/history") {
    if (!only("GET")) return true;
    const raw = url.searchParams.get("limit");
    if (raw !== null && !/^[1-9]\d{0,5}$/.test(raw)) {
      return d.sendJson(res, 400, { error: "limit must be a whole number of 1 or more." }), true;
    }
    d.sendJson(res, 200, { steps: d.history().list(raw === null ? undefined : Number(raw)) });
  } else if (route === "/agent" || route === "/agent/checkin" || route === "/agent/checkout") {
    if (route === "/agent") {
      if (only("GET")) d.sendJson(res, 200, d.link.status());
      return true;
    }
    if (!only("POST")) return true;
    const b = await readObject(d, req, res);
    if (!b) return true;
    const caller = b.caller;
    if (route === "/agent/checkout") {
      // The agent's session is ending (its MCP server's input closed): its requests go to the next caller at once.
      if (typeof caller !== "string" || caller.trim() === "") {
        return d.sendJson(res, 400, { error: 'Send {"caller": "<your caller id>"}.' }), true;
      }
      if (d.link.checkout(caller).changed) d.emit({ type: "agent" });
      return d.sendJson(res, 200, { ok: true }), true;
    }
    if (typeof b.push !== "boolean" || (caller !== undefined && (typeof caller !== "string" || caller.trim() === ""))) {
      return d.sendJson(res, 400, { error: 'Send {"push": true or false, "caller": "<your caller id>"}; leave caller out on the first check-in.' }), true;
    }
    const got = d.link.checkin(caller as string | undefined, b.push);
    if (got.changed) d.emit({ type: "agent" });
    d.sendJson(res, 200, { caller: got.caller });
  } else if (route === "/seek") {
    if (!only("POST")) return true;
    const b = await readObject(d, req, res);
    if (!b) return true;
    if (typeof b.t !== "number" || !Number.isFinite(b.t) || b.t < 0) {
      return d.sendJson(res, 400, { error: 't must be a time in seconds, 0 or more: {"t": 12.5}.' }), true;
    }
    let highlight: EntryRef | { draftId: number } | undefined;
    if (b.highlight !== undefined) {
      highlight = checkHighlight(b.highlight) ?? undefined;
      if (!highlight) return d.sendJson(res, 400, { error: HIGHLIGHT_HELP }), true;
    }
    d.emit({ type: "seek", t: b.t, ...(highlight ? { highlight } : {}) });
    d.sendJson(res, 200, { ok: true });
  } else if (route === "/still") {
    if (!only("POST")) return true;
    const b = await readObject(d, req, res);
    if (!b) return true;
    if (b.t !== undefined && (typeof b.t !== "number" || !Number.isFinite(b.t) || b.t < 0)) {
      return d.sendJson(res, 400, { error: 't must be a time in seconds, 0 or more, or left out for the playhead.' }), true;
    }
    const got = await grabStill(d, (b.t as number | undefined) ?? null);
    if (got.ok) d.sendJson(res, 200, { jpeg: got.jpeg, t: got.t, look: got.look, provisional: got.provisional });
    else d.sendJson(res, got.status, { error: got.error });
  } else if (route.startsWith("/still/")) {
    // The page's answer to a still the server asked for.
    const id = route.slice("/still/".length);
    if (!only("POST")) return true;
    if (!STILL_ID.test(id)) return d.sendJson(res, 400, { error: "Still ids look like s3; the page gets one in the still event." }), true;
    const b = await readObject(d, req, res, MAX_STILL_BYTES);
    if (!b) return true;
    let answer: Still | { error: string };
    if (typeof b.error === "string" && b.error.trim() !== "") answer = { error: b.error };
    else if (
      typeof b.jpeg === "string" && b.jpeg.startsWith("/9j/") && /^[A-Za-z0-9+/]+={0,2}$/.test(b.jpeg) &&
      typeof b.t === "number" && Number.isFinite(b.t) && (b.look === undefined || isLookId(b.look)) &&
      (b.provisional === undefined || typeof b.provisional === "boolean")
    ) answer = { jpeg: b.jpeg, t: b.t, look: b.look, provisional: b.provisional };
    else return d.sendJson(res, 400, { error: 'Send {"jpeg": "<base64 JPEG>", "t": <seconds>} or {"error": "<why not>"}.' }), true;
    const got = d.link.answerStill(id, answer);
    if (got === "unknown") {
      d.sendJson(res, 404, { error: `no still ${id} is waiting; it may have timed out. Ask for a new still.` });
    } else d.sendJson(res, 200, { ok: true });
  } else if (/^\/(requests|drafts)(\/|$)/.test(route)) {
    await handleRequests(d, req, res, method, route, url);
  } else {
    d.sendJson(res, 404, { error: `No route ${path}. See review/README.md for /api/v1.` });
  }
  return true;
}

/** `/requests…` and `/drafts…`: the request stores behind the window's routes. */
async function handleRequests(
  d: ApiV1Deps,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  route: string,
  url: URL,
): Promise<void> {
  const send = (status: number, value: unknown): void => d.sendJson(res, status, value);
  const fail = (err: unknown): void => {
    if (isBusy(err)) return send(503, { error: BUSY });
    const status = storeStatus(err);
    send(status, { error: d.oneLineError(err) });
  };
  const allow = (allowed: string): boolean => {
    if (allowed.split(", ").includes(method)) return true;
    res.setHeader("allow", allowed);
    send(405, { error: `${route} takes ${allowed}.` });
    return false;
  };
  /** The JSON body (an empty body is {}), or undefined after the 400 has been sent. */
  const body = async (): Promise<Record<string, unknown> | undefined> => {
    const raw = await d.readBody(req, MAX_V1_BYTES);
    if (!raw.ok) return send(raw.status, { error: raw.error }), undefined;
    let parsed: unknown;
    try {
      parsed = raw.text.trim() ? JSON.parse(raw.text) : {};
    } catch {
      return send(400, { error: NOT_JSON }), undefined;
    }
    if (!isObject(parsed)) return send(400, { error: "Send a JSON object as the request body." }), undefined;
    return parsed;
  };
  const withContext = async (request: Request): Promise<{ request: Request; context: RequestContext }> => ({
    request,
    context: await contextFor(d.root, d.film(), request),
  });
  const find = (id: string): Request | undefined => listRequests(d.root, { status: "all" }).find((r) => r.id === id);
  const isGone = (caller: string): boolean => d.link.isGone(caller);
  const missing = (id: string): string => `no request ${id}; read GET /api/v1/requests for the ids`;

  try {
    const parts = route.split("/").slice(1); // ["requests", ...] or ["drafts", ...]
    if (parts[0] === "requests") {
      const [, first, action] = parts;
      if (parts.length === 1) {
        if (!allow("GET")) return;
        const stage = url.searchParams.get("stage");
        if (stage !== null && !STAGES.includes(stage as Stage)) {
          return send(400, { error: "stage must be draft, submitted or taken." });
        }
        const status = url.searchParams.get("status") === "done" ? "done" : "open";
        return send(200, { requests: listRequests(d.root, { status, ...(stage ? { stage: stage as Stage } : {}) }) });
      }
      if (parts.length === 2 && first === "submit") {
        if (!allow("POST")) return;
        const b = await body();
        if (!b) return;
        const ids = b.ids;
        if (ids !== undefined && !(Array.isArray(ids) && ids.every((x) => typeof x === "string" && REQUEST_ID.test(x)))) {
          return send(400, { error: 'ids must be a list of request ids such as ["d1", "n2"], or left out to submit every draft.' });
        }
        return send(200, { requests: submit(d.root, ids as string[] | undefined) });
      }
      if (parts.length === 2 && first === "take") {
        if (!allow("POST")) return;
        const b = await body();
        if (!b) return;
        if (typeof b.caller !== "string" || b.caller.trim() === "") {
          return send(400, { error: 'Send {"caller": "<your caller id>"}.' });
        }
        d.link.touch(b.caller); // a sign of life, as a check-in is, without showing the caller as connected
        // File film-file changes the watcher has not reported yet, so the take marks a clean point in the history
        // and the user's own film edit is not swept into the agent's step.
        d.history().record(["src"], "outside", outsideLabel);
        // A request whose taker's session has ended (no check-in for 45 s) is handed over, adopted, with its takenAt.
        const taken = takeRequest(d.root, d.history(), b.caller, isGone);
        if ("none" in taken) {
          // `held` (always sent, possibly empty): the requests other callers hold; `connected` false while the window has
          // not heard from one since it started.
          const held = taken.held.map((h) => ({ id: h.id, connected: d.link.isConnected(h.takenBy) }));
          return send(200, { none: true, unsent: taken.unsent, held });
        }
        // The still shows the film at the request's time; a missing page or a slow one is the still's error, never the take's.
        const [full, shot] = await Promise.all([withContext(taken.request), grabStill(d, taken.request.t)]);
        return send(200, {
          ...full,
          still: shot.ok ? { jpeg: shot.jpeg, t: shot.t, look: shot.look, provisional: shot.provisional } : { error: shot.error },
          ...(taken.adopted ? { adopted: true } : {}),
        });
      }
      if (!first || !REQUEST_ID.test(first)) return send(400, { error: ID_HELP });
      if (parts.length === 2) {
        if (!allow("GET")) return;
        const found = find(first);
        return found ? send(200, await withContext(found)) : send(404, { error: missing(first) });
      }
      if (parts.length === 3 && action === "direct") {
        if (!allow("POST")) return;
        const b = await body();
        if (!b) return;
        const parsed = directionEdit.safeParse(b.edit);
        if (!parsed.success || typeof b.caller !== "string" || !b.caller.trim()) {
          return send(400, { error: "Supply a caller and a valid pace, gaze or warmth edit." });
        }
        d.link.touch(b.caller);
        const survey = fileVersion(d.root, "walk-brief.json") ? await readProgress(d.root) : undefined;
        if (survey && !survey.canPlan) throw new CloseConflictError(survey.issue ?? "Check the survey and confirm the landmarks first.");
        const before = d.film();
        if (before) verifyLock(d.root, before);
        const change = writeDirection(d.root, before, d.history(), first, b.caller, parsed.data);
        const note = await refreshAfterWrite(d);
        const current = find(first);
        if (current?.change?.step !== change.step) return send(409, { error: "The request changed. Check the film again." });
        try {
          if (note) throw new CloseConflictError(note);
          if (survey && survey.version !== (await readProgress(d.root)).version) {
            throw new CloseConflictError("The survey changed. Recheck the anchors.");
          }
          const built = d.film();
          if (built) verifyLock(d.root, built);
          return send(200, { step: change.step, version: change.version, ...verifyDirection(d.root, d.film(), current) });
        } catch (err) {
          // Never roll back over a user's more recent change. An unverified
          // direction remains taken and the agent can explain a partial result.
          if (d.history().lastStepId() !== change.step || fileVersion(d.root, "src/blocking.ts") !== change.version) throw err;
          undoWithDirection(d.root, d.history());
          d.buildNow();
          return send(409, { error: "The directed edit was reverted. " + d.oneLineError(err) });
        }
      }
      if (parts.length === 3 && (action === "withdraw" || action === "give-back" || action === "close")) {
        if (!allow("POST")) return;
        const b = await body();
        if (!b) return;
        if (!find(first)) return send(404, { error: missing(first) });
        if (action === "withdraw") return send(200, { request: withdraw(d.root, first) });
        if (action === "give-back") {
          const pending = find(first)?.change;
          if (pending && pending.version === fileVersion(d.root, "src/blocking.ts")) {
            return send(409, { error: "Review the saved edit. Close this request or undo the edit before giving it back." });
          }
          return send(200, { request: giveBack(d.root, first) });
        }
        if (typeof b.caller !== "string" || b.caller.trim() === "" || typeof b.reply !== "string" || b.reply.trim() === "") {
          return send(400, { error: 'Send {"caller": "<your caller id>", "reply": "<what you did>"}.' });
        }
        d.link.touch(b.caller);
        // `note` names the agent's writes that stay their own undo steps (a later edit touched the same file); `adopted`
        // says the request was taken by a caller whose session has ended and is this caller's now.
        const current = find(first);
        if (current?.direction && current.status === "open") {
          const film = d.film();
          if (film) verifyLock(d.root, film);
          verifyDirection(d.root, film, current);
        }
        return send(200, closeRequest(d.root, d.history(), first, b.caller, b.reply, isGone));
      }
      return send(404, { error: `No route /api/v1${route}. See review/README.md for /api/v1.` });
    }

    // /drafts and /drafts/:id: the page's own routes.
    if (parts.length === 1) {
      if (!allow("POST")) return;
      const b = await body();
      if (!b) return;
      let draft;
      try {
        draft = checkNewDraft(b);
      } catch (err) {
        return send(400, { error: d.oneLineError(err) });
      }
      // an effect the project's engine would refuse is refused now, so it can never break the film's build; a morph
      // is checked too (it still previews as a marker), and a drop that was already saved (same key) was checked when it was made
      if (
        draft.item?.group === "Effects" &&
        draft.cue !== null &&
        !(draft.key !== undefined && loadDrafts(d.root).some((x) => x.key === draft.key))
      ) {
        const checked = await d.checkDraft(draft.cue);
        if (!checked.ok) {
          return send(422, { error: `The effect was not added: ${checked.reason}. Change the cue and drop it again.` });
        }
      }
      const request = draftToRequest(addDraft(d.root, draft));
      if (!request.direction || request.item) d.buildNow();
      return send(200, { request });
    }
    if (parts.length === 2) {
      if (!allow("PATCH, DELETE")) return;
      const id = parts[1];
      if (!DRAFT_ID.test(id)) return send(400, { error: ID_HELP });
      const num = Number(id.slice(1));
      if (method === "PATCH") {
        const b = await body();
        if (!b) return;
        let patch;
        try {
          patch = checkDraftPatch(b);
        } catch (err) {
          return send(400, { error: d.oneLineError(err) });
        }
        const current = loadDrafts(d.root).find((x) => x.id === num);
        if (!current) return send(404, { error: `no draft ${id}; read GET /api/v1/requests for the ids` });
        const locked = lockedLine({ id, stage: current.stage, status: current.status });
        if (locked) return send(409, { error: locked });
        const request = draftToRequest(updateDraft(d.root, num, patch));
        if (!request.direction || request.item || current.item) d.buildNow();
        return send(200, { request });
      }
      const outcome = mutateDrafts<{ deleted: boolean; locked?: string }>(d.root, (drafts) => {
        const idx = drafts.findIndex((x) => x.id === num);
        if (idx < 0) return { save: false, value: { deleted: false } };
        const locked = lockedLine({ id, stage: drafts[idx].stage, status: drafts[idx].status });
        if (locked) return { save: false, value: { deleted: false, locked } };
        drafts.splice(idx, 1);
        return { save: true, value: { deleted: true } };
      });
      if (outcome.deleted) d.buildNow();
      return outcome.locked ? send(409, { error: outcome.locked }) : send(200, outcome);
    }
    send(404, { error: `No route /api/v1${route}. See review/README.md for /api/v1.` });
  } catch (err) {
    fail(err);
  }
}
