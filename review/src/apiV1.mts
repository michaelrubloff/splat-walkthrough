import type { IncomingMessage, ServerResponse } from "node:http";
import { applyEdit, EditConflictError, EditRefusedError, fileVersion } from "./filmEdit.mts";
import type { EditOp, FilmFile } from "./filmEdit-types.ts";
import { HistoryConflictError, outsideLabel, type History } from "./history.mts";
import type { WindowState } from "./stateFile.mts";

const filmFiles: FilmFile[] = ["src/blocking.ts", "src/gfxItems.ts", "src/scene.json"];
const MAX_V1_BYTES = 64 * 1024;

export type ApiV1Deps = {
  root: string;
  state: () => WindowState;
  history: () => History;
  sendJson: (res: ServerResponse, status: number, value: unknown) => void;
  readBody: (req: IncomingMessage, maxBytes: number) => Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }>;
  oneLineError: (err: unknown) => string;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The one-line reason a request body is not an edit, or null when it can be tried. */
function badEdit(body: unknown): string | null {
  const how = 'Send {"op": {...}, "base": {"src/blocking.ts": "<version>", ...}} with versions from GET /api/v1/versions.';
  if (!isObject(body) || !isObject(body.op) || !isObject(body.base)) return how;
  const op = body.op;
  if (op.op !== "set" && op.op !== "unset" && op.op !== "delete") return 'op.op must be "set", "unset" or "delete".';
  if (!isObject(op.ref) || typeof op.ref.list !== "string") return "op.ref must name an entry, such as {list, index}.";
  if (op.op !== "delete" && (!Array.isArray(op.path) || !op.path.every((p) => typeof p === "string" || Number.isInteger(p)))) {
    return "op.path must be a list of keys and indexes.";
  }
  if (op.op === "set" && !("value" in op)) return 'op needs a "value" to set.';
  if (!Object.values(body.base).every((v) => typeof v === "string")) return how;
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
    const { op, base } = body as { op: EditOp; base: Partial<Record<FilmFile, string>> };
    try {
      // No await between the write and the record: the history's race scheme depends on it.
      // First file any change made outside the window (an agent's write the watcher has not reported yet) as its own
      // step, so this edit's step never carries it and undoing the edit leaves it alone.
      d.history().record(filmFiles, "outside", outsideLabel);
      const done = applyEdit(d.root, op, base);
      let step = null;
      let note: string | undefined;
      try {
        step = d.history().record(done.files, "window", done.label);
      } catch (err) {
        // The edit has landed; only its history step is in doubt, so this is not a failed edit.
        note = `Saved, but the history step was merged with an outside change (${d.oneLineError(err)})`;
      }
      d.sendJson(res, 200, note ? { versions: done.versions, step, note } : { versions: done.versions, step });
    } catch (err) {
      if (err instanceof EditConflictError || err instanceof EditRefusedError || err instanceof HistoryConflictError) {
        d.sendJson(res, err.status, { error: d.oneLineError(err) });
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
        d.sendJson(res, 200, { step: history.undo() });
      }
    } catch (err) {
      if (err instanceof HistoryConflictError) d.sendJson(res, err.status, { error: d.oneLineError(err) });
      else d.sendJson(res, 500, { error: d.oneLineError(err) });
    }
  } else if (route === "/history") {
    if (!only("GET")) return true;
    const raw = url.searchParams.get("limit");
    if (raw !== null && !/^[1-9]\d{0,5}$/.test(raw)) {
      return d.sendJson(res, 400, { error: "limit must be a whole number of 1 or more." }), true;
    }
    d.sendJson(res, 200, { steps: d.history().list(raw === null ? undefined : Number(raw)) });
  } else {
    d.sendJson(res, 404, { error: `No route ${path}. See review/README.md for /api/v1.` });
  }
  return true;
}
