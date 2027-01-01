import { createAgentLink, type AgentLinkOptions } from "./agentLink.mts";
import { handleApiV1 } from "./apiV1.mts";
import { firstWalk } from "./firstWalk.mts";
import { timelineStudio } from "./studio.mts";
import * as finishing from "./studioFinish.mts";
import { confirmAnchor, previewFloor, readProgress } from "./progress.mts";
import { loadDrafts } from "./drafts.mts";
import { outsideLabel } from "./history.mts";
import { createPortalCheckStore } from "./portalCheck.mts";
import { listRequests, reopen } from "./requests.mts";
import { readLiveState, removeState, writeState, type WindowState } from "./stateFile.mts";
import { spawn } from "node:child_process";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { transformSync } from "esbuild";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { parseShape, SHAPE_LIST, shapeSize, type Shape } from "../../core/src/shape.ts";
import {
  BackgroundConflictError,
  checkBackgroundBody,
  hasNightSkyInBlocking,
  writeBlockingBackground,
  writeBlockingShape,
} from "./blockingEdit.mts";
import { createPageBuild, reviewEngineKind, type PageBuild, type PageBundle } from "./build.mts";
import type { WindowSize } from "./page/previewShape.ts";
import type { FilmDoc } from "./film-types.ts";
import { createScanStore } from "./scanCache.mts";
import {
  addNote,
  checkNewNote,
  checkNotePatch,
  checkNoteThumb,
  deleteNote,
  loadNotes,
  updateNote,
} from "./notes.mts";
import {
  createRenderRunner,
  type RenderRunnerDeps,
} from "./renderRunner.mts";
import { renderLook } from "./renderPlan.mts";
import type { RenderChoiceId } from "./render-types.ts";
import {
  oneLineError,
  runExportChild,
  watchProject,
  type ChangeEvent,
  type ExportCommandSpec,
} from "./watch.mts";

export type ServerOptions = {
  projectDir: string;
  port?: number;
  res?: "preview" | "720p" | "1080p" | "4k";
  open: boolean;
  /** A detached timeline has no terminal to close it. Only keep it alive while in use. */
  background?: { onIdle: () => void; idleMs?: number };
  exportTimeoutMs?: number;
  libraryPicturesDir?: string;
  exportCommand?: (projectDir: string) => ExportCommandSpec;
  renderDeps?: RenderRunnerDeps;
  pageBuild?: PageBuild;
  compareBuild?: PageBuild;
  scanCache?: boolean;
  scanCacheFree?: (dir: string) => Promise<number>;
  /** Clock and timeouts of the agent link (tests make them fast). */
  agentLink?: AgentLinkOptions;
};

const pageDir = resolve(import.meta.dirname, "page");
const SAFE_PUBLIC_NAME = /^[\w .-]+$/;
// A screen's frames and manifest (core/tools/screenframes.py), one folder down: the page asks for them as one segment.
const SCREEN_FILE = /^screens\/[\w-]+\/(?:manifest\.json|\d{5}\.jpg)$/;
const MAX_POST_BYTES = 4 * 1024 * 1024;
const MAX_PATCH_BYTES = 64 * 1024;
const SSE_KEEPALIVE_MS = 20_000;

const MIME_BY_EXT: Record<string, string> = {
  ".ply": "application/octet-stream",
  ".spz": "application/octet-stream",
  ".splat": "application/octet-stream",
  ".ksplat": "application/octet-stream",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".srt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const contentTypeFor = (filePath: string): string =>
  MIME_BY_EXT[extname(filePath).toLowerCase()] ?? "application/octet-stream";

const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const escapeScriptJson = (value: unknown): string =>
  JSON.stringify(value).replaceAll("<", "\\u003c");

export const openBrowser = (url: string): void => {
  const fallback = () => console.warn(`Open Review in your browser at ${url}`);
  try {
    const [app, ...args] = process.platform === "win32" ? ["cmd", "/d", "/c", "start", "", url] :
      [process.platform === "darwin" ? "open" : "xdg-open", url];
    const child = spawn(app, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", fallback);
    child.once("exit", code => { if (code) fallback(); });
    child.unref();
  } catch {
    fallback();
  }
};

const sendJson = (res: ServerResponse, status: number, value: unknown): void => {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.byteLength),
    "cache-control": "no-store",
  });
  res.end(body);
};

const sendNotFound = (res: ServerResponse): void => {
  const body = Buffer.from("not found", "utf8");
  res.writeHead(404, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": String(body.byteLength),
  });
  res.end(body);
};

type BodyReadResult = { ok: true; text: string } | { ok: false; status: 413; error: string };

const readBody = (req: IncomingMessage, maxBytes: number): Promise<BodyReadResult> =>
  new Promise((res, rej) => {
    const contentLengthHeader = req.headers["content-length"];
    if (typeof contentLengthHeader === "string") {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > maxBytes) {
        req.resume();
        res({ ok: false, status: 413, error: "request body is too large" });
        return;
      }
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      total += chunk.byteLength;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        res({ ok: false, status: 413, error: "request body is too large" });
        return;
      }
      res({ ok: true, text: Buffer.concat(chunks).toString("utf8") });
    });
    req.on("error", rej);
  });

const resolveSafePublicFile = (publicDir: string, rawSegment: string): string | null => {
  if (!rawSegment || rawSegment.includes("/") || rawSegment.includes("\\")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    return null;
  }
  if (!(SAFE_PUBLIC_NAME.test(decoded) || SCREEN_FILE.test(decoded)) || decoded === "." || decoded === "..") {
    return null;
  }
  const full = resolve(publicDir, decoded);
  const rel = relative(publicDir, full);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return null;
  }
  return full;
};

const parseRange = (header: string, size: number): { start: number; end: number } | "invalid" => {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return "invalid";
  const [, startStr, endStr] = m;
  if (!startStr && !endStr) return "invalid";
  let start: number;
  let end: number;
  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startStr);
    end = endStr ? Math.min(size - 1, Number(endStr)) : size - 1;
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= size) {
    return "invalid";
  }
  return { start, end };
};

const streamFile = async (
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  opts: { allowRange: boolean; contentType?: string },
): Promise<void> => {
  let st;
  try {
    st = await stat(filePath);
  } catch {
    sendNotFound(res);
    return;
  }
  if (!st.isFile()) {
    sendNotFound(res);
    return;
  }

  const size = st.size;
  const highWaterMark = opts.allowRange ? 1024 * 1024 : undefined;
  const contentType = opts.contentType ?? contentTypeFor(filePath);
  const headOnly = req.method === "HEAD";
  const rangeHeader = opts.allowRange ? req.headers.range : undefined;

  if (typeof rangeHeader === "string" && rangeHeader.length > 0) {
    const parsed = parseRange(rangeHeader, size);
    if (parsed === "invalid" || size === 0) {
      res.writeHead(416, {
        "content-range": `bytes */${size}`,
        "accept-ranges": "bytes",
        "x-content-type-options": "nosniff",
      });
      res.end();
      return;
    }
    const { start, end } = parsed;
    const len = end - start + 1;
    res.writeHead(206, {
      "content-type": contentType,
      "content-length": String(len),
      "content-range": `bytes ${start}-${end}/${size}`,
      "accept-ranges": "bytes",
      "x-content-type-options": "nosniff",
    });
    if (headOnly) {
      res.end();
      return;
    }
    const stream = createReadStream(filePath, { start, end, highWaterMark });
    res.on("close", () => stream.destroy());
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, {
    "content-type": contentType,
    "content-length": String(size),
    "accept-ranges": "bytes",
    "x-content-type-options": "nosniff",
  });
  if (headOnly) {
    res.end();
    return;
  }
  const stream = createReadStream(filePath, { highWaterMark });
  res.on("close", () => stream.destroy());
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
};

const parseNoteIdSegment = (raw: string): number | null => {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id >= 1 ? id : null;
};

const isJsonContentType = (header: string | undefined): boolean => {
  if (!header) return false;
  return header.split(";")[0].trim().toLowerCase() === "application/json";
};

const renderIndexHtml = (
  template: string,
  opts: {
    res: "preview" | WindowSize;
    startSize: WindowSize;
    engineKind: "radix" | "spark";
    size: [number, number];
    shape: string;
    master: [number, number];
    engineKey: string;
    bundleError: string | null;
  },
): string => {
  const { res, size, shape, master, startSize, engineKind } = opts;
  const configScript = `window.__REVIEW__ = ${escapeScriptJson({
    res, size, shape, master, projectShape: shape, startSize, engineKind,
  })};`;
  let html = template
    .replace("/*__REVIEW_CONFIG__*/", configScript)
    .replace(/<template id="window-switch-template">([\s\S]*?)<\/template>/,
      (_, controls: string) => opts.engineKind === "radix" ? controls : "");
  if (opts.bundleError !== null) {
    const escaped = escapeHtml(opts.bundleError);
    html = html
      .replace(
        '<span id="exact-badge" class="badge" data-status="loading">loading</span>',
        '<span id="exact-badge" class="badge" data-status="error">error</span>',
      )
      .replace(
        '<pre id="error-banner" class="error-banner" hidden></pre>',
        `<pre id="error-banner" class="error-banner">${escaped}</pre>`,
      )
      .replace(
        '<script src="page.js"></script>',
        `<script>
      (function () {
        if (window.parent !== window) window.parent.postMessage({ type: "scan-drop" }, location.origin);
        var reloads = 1;
        try {
          var key = "splat-review-reloads";
          var prev = Number(window.sessionStorage.getItem(key) || "0");
          reloads = Number.isFinite(prev) && prev >= 0 ? prev + 1 : 1;
          window.sessionStorage.setItem(key, String(reloads));
        } catch (e) {}
        var err = ${escapeScriptJson(opts.bundleError)};
        var st = {
          ready: false,
          frame: 0,
          exact: "live",
          playing: false,
          fpsLive: 0,
          loop: null,
          engineKey: ${escapeScriptJson(opts.engineKey)},
          bundleHash: "",
          error: err,
          reloads: reloads,
          gl: "",
          updates: 0,
          stale: { focus: null, exposure: null, sound: null }
        };
        window.__review = {
          state: function () { return Object.assign({}, st, { stale: Object.assign({}, st.stale) }); },
          seek: function () { return Promise.reject(new Error(err)); },
          canvasPng: function () { return Promise.reject(new Error(err)); },
          events: function () { return []; }
        };
        try {
          var es = new EventSource("api/events");
          es.onmessage = function (ev) {
            try {
              var msg = JSON.parse(ev.data);
              if (msg && msg.type === "film") window.location.reload();
            } catch (e) {}
          };
        } catch (e) {}
      })();
    </script>`,
      );
  }
  return html;
};

const BLOCKING_FILE = "src/blocking.ts";
const hexColor = (v: readonly number[]): string =>
  "#" + v.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0")).join("");
/** The history label of a saved background (the page shows a window step as "Undo you: <label>"). */
const backgroundLabel = (bg: ReturnType<typeof checkBackgroundBody>): string =>
  bg === null
    ? "background → none"
    : "color" in bg
      ? `background → color ${hexColor(bg.color)}`
      : `background → sky ${hexColor(bg.sky.top)} over ${hexColor(bg.sky.low)}`;

export const startServer = async (
  o: ServerOptions,
): Promise<{ url: string; close: () => Promise<void> }> => {
  const root = resolve(o.projectDir);
  if (!existsSync(root) || !existsSync(resolve(root, "src", "motion.ts"))) {
    throw new Error(`${root} is not a film project`);
  }
  if ((o.res === "720p" || o.res === "4k") && reviewEngineKind(root) === "spark") {
    throw new Error("Spark projects support preview or 1080p for --res.");
  }
  const live = await readLiveState(root);
  if (live) {
    const wrapped = new Error(`already open at http://127.0.0.1:${live.port}`);
    (wrapped as NodeJS.ErrnoException).code = "WINDOW_OPEN";
    throw wrapped;
  }
  const startSize: WindowSize = o.res === "4k" ? "4K" :
    o.res === "preview" || o.res === "720p" ? "720p" : "1080p";
  let savingShape = false;
  let pendingShape: Shape | null = null;
  let startingRenders = 0;
  /** Files the page's own write of blocking.ts (shape, background) as the user's step; call it right after the write. */
  const recordWindowStep = (label: string): void => {
    try {
      watcher.history.record([BLOCKING_FILE], "window", label);
    } catch {
      // The write has landed; only its step is in doubt (it was merged with an outside change), as with /api/v1/edit.
    }
  };
  const publicDir = resolve(root, "public");
  const thumbsDir = resolve(root, "review", "thumbs");
  const libraryPicturesDir = o.libraryPicturesDir ?? resolve(pageDir, "../../library/thumbs");

  let film: FilmDoc | null = null;
  let filmJson: Buffer | null = null;
  const scanStore = o.scanCache === false || reviewEngineKind(root) !== "radix" ? undefined
    : await createScanStore(root, () => film, o.scanCacheFree);
  const portalCheck = createPortalCheckStore();
  let bundle: PageBundle | null = null;
  let error: string | null = null;
  let pageBuild = o.pageBuild;
  function extraPage(entry: "compare" | "doorway" | "repaint", build?: PageBuild) {
    let cached: PageBundle | undefined;
    let pending: Promise<PageBundle> | undefined;
    return {
      bundle() {
        if (pending) return pending;
        if (cached && !build?.changed?.()) return Promise.resolve(cached);
        cached = undefined;
        pending = (async () => {
          build ??= await createPageBuild(root, entry);
          return cached = await build.rebuild();
        })().finally(() => { pending = undefined; });
        return pending;
      },
      async close() { await pending?.catch(() => {}); await build?.dispose(); },
    };
  }
  const extra = { compare: extraPage("compare", o.compareBuild), doorway: extraPage("doorway"), repaint: extraPage("repaint") };
  let lastReport = "";
  const rebuildPage = async () => {
    pageBuild ??= await createPageBuild(root);
    const built = await pageBuild.rebuild();
    const { arrow, holds } = built.report;
    const report = JSON.stringify(built.report);
    if (holds.length && report !== lastReport) {
      const reason = arrow ? "an arrow graphic needs the walk" : `imported by ${built.importer}`;
      console.warn(`[review] the page bundle holds ${holds[0]} (${reason}): camera, shape, portal and walk edits reload the page`);
    }
    lastReport = report;
    return built;
  };

  try {
    const exported = await runExportChild(root, {
      timeoutMs: o.exportTimeoutMs,
      exportCommand: o.exportCommand,
    });
    film = exported.film;
    filmJson = exported.json;
  } catch (err) {
    error = oneLineError(err);
  }

  try {
    bundle = await rebuildPage();
  } catch (err) {
    const msg = oneLineError(err);
    error = error ?? msg;
  }

  if (o.background && error) {
    await pageBuild?.dispose();
    await scanStore?.close();
    throw new Error(error);
  }

  const keeperScript = transformSync(readFileSync(resolve(pageDir, "keeper.ts"), "utf8"), {
    loader: "ts", format: "iife", target: "es2022",
  }).code;
  const keeperHtml = Buffer.from(readFileSync(resolve(pageDir, "keeper.html"), "utf8")
    .replace("/*__KEEPER__*/", () => keeperScript));
  const indexTemplate = readFileSync(resolve(pageDir, "index.html"), "utf8");
  const styleCss = readFileSync(resolve(pageDir, "style.css"));

  let boundPort = 0;
  let closed = false;
  // These editors replace the timeline tab and may spend a long time working locally.
  // Keep their server alive without advertising an editable timeline to the agent.
  const editorPage = (file: string): Buffer => {
    const html = readFileSync(file);
    if (!o.background) return html;
    const session = `<script id="review-session">
      (() => {
        if (!["http://127.0.0.1:${boundPort}", "http://localhost:${boundPort}"].includes(location.origin)) return;
        let stream;
        addEventListener("pageshow", () => { stream ??= new EventSource("/api/events"); });
        addEventListener("pagehide", () => { stream?.close(); stream = undefined; });
      })();
    </script>`;
    return Buffer.from(html.toString("utf8").replace("</body>", session + "</body>"));
  };
  const sseClients = new Set<ServerResponse>();
  /** The event streams opened by a page (`/api/events?page=1`); other listeners, such as the MCP server, are not a page. */
  const pageClients = new Set<ServerResponse>();
  const agentLink = createAgentLink(o.agentLink);

  const broadcastEvent = (event: ChangeEvent): void => {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of Array.from(sseClients)) {
      if (client.destroyed || client.writableEnded) {
        sseClients.delete(client);
        continue;
      }
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const floorWorker = new AbortController();
  const estimateFloor = previewFloor(root, floorWorker.signal);
  const renderRunner = createRenderRunner(
    root,
    (renderState) => {
      broadcastEvent({ type: "render", state: renderState });
    },
    o.renderDeps,
  );

  const isAllowedHost = (hostHeader: string | undefined): boolean => {
    if (!hostHeader) return false;
    const host = hostHeader.trim().toLowerCase();
    return host === `127.0.0.1:${boundPort}` || host === `localhost:${boundPort}`;
  };

  const isAllowedOrigin = (originHeader: string | undefined): boolean => {
    if (originHeader === undefined) return true;
    const origin = originHeader.trim().toLowerCase();
    return origin === `http://127.0.0.1:${boundPort}` || origin === `http://localhost:${boundPort}`;
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? "GET";

    // No other site may show the window inside a frame (it could draw over it and steer clicks).
    // The window's own pages may still frame each other.
    res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");

    if (!isAllowedHost(req.headers.host)) {
      sendJson(res, 403, { error: "forbidden host" });
      return;
    }

    // A browser marks every request with where it came from. Another site's no-cors GET (an <img> of /api/events, say)
    // carries no Origin, so it would pass the check below; it does carry Sec-Fetch-Site. The window's own page is
    // same-origin, a typed address is "none", and Node clients (the MCP server) send no such header.
    const fetchSite = req.headers["sec-fetch-site"];
    if (typeof fetchSite === "string" && fetchSite !== "same-origin" && fetchSite !== "none" && (req.url ?? "").startsWith("/api/")) {
      sendJson(res, 403, { error: "forbidden origin" });
      return;
    }

    // Every method a page can send with a body or an effect: only GET and HEAD are left to the routes.
    if (method !== "GET" && method !== "HEAD" && !isAllowedOrigin(req.headers.origin)) {
      sendJson(res, 403, { error: "forbidden origin" });
      return;
    }

    if ((method === "POST" || method === "PATCH") && !isJsonContentType(req.headers["content-type"])) {
      sendJson(res, 415, { error: "content type must be application/json" });
      return;
    }

    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      sendNotFound(res);
      return;
    }

    const movie = /^\/studio\/movie\/([a-zA-Z0-9_-]+)$/.exec(pathname);
    if (movie && (method === "GET" || method === "HEAD")) {
      const path = finishing.movie(root,movie[1]);
      if (!path) return sendNotFound(res);
      return streamFile(req,res,path,{allowRange:true,contentType:"video/mp4"});
    }
    if (method === "POST" && pathname.startsWith("/api/studio/")) {
      const action = pathname.slice("/api/studio/".length);
      const input = await readBody(req, action === "finish" ? 6*1024*1024 : MAX_PATCH_BYTES);
      if (!input.ok) return sendJson(res,input.status,{error:input.error});
      let body;
      try { body = JSON.parse(input.text); }
      catch { return sendJson(res,400,{error:"Expected JSON."}); }
      if (!body || typeof body!=="object" || Array.isArray(body)) return sendJson(res,400,{error:"Expected an object."});
      try {
        const data = await studio.run(action,body);
        return sendJson(res,200,{data});
      } catch (err) {
        const {status,issue} = err as {status?:number;issue?:unknown};
        return sendJson(res,status===409?409:422,{error:oneLineError(err),issue});
      }
    }
    if (method === "GET" && pathname === "/api/preview-floor") {
      return sendJson(res, 200, await estimateFloor(film));
    }
    if (method === "GET" && pathname === "/api/progress") {
      const progress = await readProgress(root);
      return sendJson(res, 200, { ...progress, route: walk.status(progress) });
    }
    if (method === "POST" && (pathname === "/api/anchor" || pathname === "/api/walk")) {
      const input = await readBody(req, MAX_PATCH_BYTES);
      if (!input.ok) return sendJson(res, input.status, { error: input.error });
      let body: unknown;
      try { body = JSON.parse(input.text); }
      catch { return sendJson(res, 400, { error: "Expected a JSON object." }); }
      try {
        if (pathname === "/api/anchor") {
          const progress = await confirmAnchor(root, body);
          return sendJson(res, 200, { ...progress, route: walk.status(progress) });
        }
        await walk.start(body);
        return sendJson(res, 202, { ok: true });
      } catch (error) {
        const code = (error as {status?: number}).status;
        return sendJson(res, code && [400, 409, 422].includes(code) ? code : 500, { error: oneLineError(error) });
      }
    }

    if (pathname === "/api/v1" || pathname.startsWith("/api/v1/")) {
      await handleApiV1(
        {
          root,
          state: () => windowState,
          film: () => film,
          history: () => watcher.history,
          buildNow: watcher.buildNow,
          refreshFilm: watcher.refresh,
          checkDraft: watcher.checkDraft,
          sendJson,
          readBody,
          oneLineError,
          link: agentLink,
          emit: broadcastEvent,
          pages: () => pageClients.size,
          portalCheck,
        },
        req,
        res,
        method,
        new URL(req.url ?? "/", "http://127.0.0.1"),
      );
      return;
    }

    if ((method === "GET" || method === "HEAD") && /^\/(compare|doorway|repaint)(?:\.js|\.css)?$/.test(pathname)) {
      const section = pathname.startsWith("/doorway") ? "doorway" : pathname.startsWith("/repaint") ? "repaint" : "compare";
      const html = pathname === "/" + section, css = pathname.endsWith(".css");
      let body: Uint8Array;
      try {
        if (css) body = readFileSync(resolve(pageDir, section, section + ".css"));
        else if (section === "compare" && !o.compareBuild && html && (!existsSync(resolve(root, "src/compareDraw.ts")) ||
          !existsSync(resolve(root, "src/compare.ts")))) {
          body = Buffer.from("<!doctype html><title>Compare</title><p>This project uses an older engine. Run python tools/engine_sync.py and reopen this page.</p>");
        } else {
          const built = await extra[section].bundle();
          body = !html ? built.js : section === "compare" ? readFileSync(resolve(pageDir, section, "index.html")) :
            editorPage(resolve(pageDir, section, "index.html"));
        }
      } catch (cause) {
        const message = "Fix the build error and reload the page. " + oneLineError(cause);
        body = Buffer.from(html ? "<!doctype html><title>Compare</title><p>" + escapeHtml(message) + "</p>" :
          css ? "" : "document.body.textContent = " + escapeScriptJson(message) + ";");
      }
      res.writeHead(200, {
        "content-type": (html ? "text/html" : css ? "text/css" : "text/javascript") + "; charset=utf-8",
        "content-length": String(body.byteLength),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(method === "HEAD" ? undefined : body);
      return;
    }

    if ((method === "GET" || method === "HEAD") && (pathname === "/" || pathname === "/app")) {
      const shape = parseShape(film?.track.shape);
      const engineKind = reviewEngineKind(root);
      const resolution = engineKind === "spark" ? (o.res === "preview" ? "preview" : "1080p") : startSize;
      const size = shapeSize(shape, resolution);
      const html = pathname === "/" ? keeperHtml : Buffer.from(
        renderIndexHtml(indexTemplate, {
          res: resolution,
          engineKind,
          startSize,
          size,
          shape,
          master: shapeSize(shape, "1080p"),
          engineKey: film ? film.engineKey : "",
          bundleError: bundle ? null : (error ?? "page bundle is not available"),
        }),
        "utf8",
      );
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-length": String(html.byteLength),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(method === "HEAD" ? undefined : html);
      // Start alongside the page bundle. The page fetches the shared result
      // independently, so even a stalled Python startup cannot hold up HTML.
      if (method === "GET" && new URL(req.url!, "http://localhost").searchParams.get("timeline") === "1")
        void estimateFloor(film);
      return;
    }

    if ((method === "GET" || method === "HEAD") && (pathname === "/page.js" || pathname === "/scan-worker.js")) {
      const script = pathname === "/page.js" ? bundle : bundle?.worker;
      if (!script && pathname === "/scan-worker.js") return sendNotFound(res);
      if (!script) {
        sendJson(res, 500, { error: error ?? "page bundle is not available" });
        return;
      }
      res.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "content-length": String(script.js.byteLength),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(method === "HEAD" ? undefined : Buffer.from(script.js));
      return;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/page.css") {
      res.writeHead(200, {
        "content-type": "text/css; charset=utf-8",
        "content-length": String(styleCss.byteLength),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(method === "HEAD" ? undefined : styleCss);
      return;
    }

    if (method === "GET" && pathname === "/api/library") {
      if (!film) return sendJson(res, 500, { error: error ?? "film is not available" });
      const { libraryForFilm } = await import("./library.mts");
      return sendJson(res, 200, libraryForFilm(film, libraryPicturesDir));
    }
    const modeImage = /^\/library\/thumbs\/modes\/([a-zA-Z0-9-]+\.jpg)$/.exec(pathname);
    if ((method === "GET" || method === "HEAD") && modeImage) {
      const { modeThumbnails } = await import("./libraryModes.ts");
      if (modeThumbnails.has(modeImage[1])) return streamFile(req, res, resolve(libraryPicturesDir, "modes", modeImage[1]),
        { allowRange: false, contentType: "image/jpeg" });
    }
    const libraryImage = /^\/library\/thumbs\/([a-z0-9-]+\.jpg)$/.exec(pathname);
    if ((method === "GET" || method === "HEAD") && libraryImage) {
      return streamFile(req, res, resolve(libraryPicturesDir, libraryImage[1]), { allowRange: false, contentType: "image/jpeg" });
    }

    if (method === "GET" && pathname === "/api/film") {
      if (!filmJson) {
        sendJson(res, 500, { error: error ?? "film is not available" });
        return;
      }
      // The PLY can change without a film export. Label a new decode with the same stamp the store checks.
      const scanStamps = { ...film?.scanStamps };
      const cache = await scanStore?.state(scanStamps);
      const json = cache?.scanCache ? Buffer.from(JSON.stringify({ ...film, scanStamps, scanCache: cache.scanCache })) : filmJson;
      const body = portalCheck.overlay(json); // a failed portal check rides on the portal's blocks
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": String(body.byteLength),
        "cache-control": "no-store",
      });
      res.end(body);
      return;
    }

    if (method === "GET" && pathname === "/api/scan-stamps") {
      const stamps: Record<string, string> = {};
      for (const name of Object.keys(film?.scanStamps ?? {})) {
        const file = resolveSafePublicFile(publicDir, encodeURIComponent(name));
        if (!file) continue;
        const info = await stat(file).catch(() => undefined);
        if (info?.isFile()) stamps[name] = `${info.size}-${info.mtimeMs}`;
      }
      sendJson(res, 200, stamps);
      return;
    }

    if (method === "GET" && pathname === "/api/state") {
      sendJson(res, 200, {
        pages: pageClients.size,
        engineKey: film ? film.engineKey : "",
        compileKey: film ? (film.compileKey ?? film.engineKey) : "",
        viewKey: film?.viewKey,
        sceneKey: film?.sceneKey,
        fxKey: film?.fxKey,
        walkKey: film?.walkKey,
        bundleHash: bundle ? bundle.hash : "",
        scanWorkerHash: bundle?.worker?.hash,
        ...await scanStore?.state(),
        error,
      });
      return;
    }

    if (method === "GET" && pathname === "/api/events") {
      if (!isAllowedOrigin(req.headers.origin)) {
        sendJson(res, 403, { error: "forbidden origin" });
        return;
      }
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
        "x-content-type-options": "nosniff",
      });
      res.write(": ok\n\n");
      sseClients.add(res);
      if (new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("page") === "1") pageClients.add(res);
      const cleanup = (): void => {
        sseClients.delete(res);
        pageClients.delete(res);
      };
      req.on("close", cleanup);
      res.on("close", cleanup);
      res.on("error", cleanup);
      return;
    }

    const cachePath = /^\/(api\/)?scan-cache\/([^/]+)(?:\/([\w-]+)(\/commit)?)?$/.exec(pathname);
    if (scanStore && cachePath) {
      const [, api, segment, action, commit] = cachePath;
      let name: string;
      try { name = decodeURIComponent(segment); } catch { return sendNotFound(res); }
      if (!api && !action && (method === "GET" || method === "HEAD")) {
        const hit = await scanStore.lookup(name);
        if (!hit) return sendNotFound(res);
        res.setHeader("cache-control", "no-store");
        return streamFile(req, res, hit.path, { allowRange: true });
      }
      if (!api || !action) return sendNotFound(res);
      if (method === "POST" && action === "begin" && !commit) {
        const body = await readBody(req, MAX_PATCH_BYTES);
        if (!body.ok) return sendJson(res, body.status, { error: body.error });
        let input;
        try { input = JSON.parse(body.text); } catch { return sendJson(res, 400, {}); }
        const result = await scanStore.begin(name, input);
        return sendJson(res, result.status, { id: result.id });
      }
      if (method === "PUT" && !commit) {
        const raw = new URL(req.url!, "http://127.0.0.1").searchParams.get("offset");
        const offset = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
        const status = await scanStore.put(name, action, offset, req);
        req.resume();
        return sendJson(res, status, {});
      }
      if (method === "POST" && commit) {
        req.resume();
        return sendJson(res, await scanStore.commit(name, action), {});
      }
      return sendNotFound(res);
    }

    if ((method === "GET" || method === "HEAD") && pathname.startsWith("/scan/")) {
      const filePath = resolveSafePublicFile(publicDir, pathname.slice("/scan/".length));
      if (!filePath) {
        sendNotFound(res);
        return;
      }
      await streamFile(req, res, filePath, { allowRange: true });
      return;
    }

    if ((method === "GET" || method === "HEAD") && pathname.startsWith("/media/")) {
      const filePath = resolveSafePublicFile(publicDir, pathname.slice("/media/".length));
      if (!filePath) {
        sendNotFound(res);
        return;
      }
      await streamFile(req, res, filePath, { allowRange: true });
      return;
    }

    if (method === "POST" && pathname === "/api/shape") {
      const body = await readBody(req, MAX_PATCH_BYTES);
      if (!body.ok) {
        sendJson(res, body.status, { error: body.error });
        return;
      }
      let shape: Shape;
      try {
        const value = JSON.parse(body.text)?.shape;
        if (!SHAPE_LIST.includes(value)) throw new Error("Choose 16:9, 9:16, 1:1, or 4:5.");
        shape = value;
      } catch (err) {
        sendJson(res, 400, { error: oneLineError(err) });
        return;
      }
      if (startingRenders || renderRunner.state().status === "running" || savingShape) {
        sendJson(res, 409, { error: "Wait for the current operation to finish before saving the shape." });
        return;
      }
      if (reviewEngineKind(root) !== "radix") {
        sendJson(res, 409, { error: "Shape switching requires a Radix project." });
        return;
      }
      savingShape = true;
      try {
        if (shape !== (film?.track.shape ?? "16:9") && studio.locked()) {
          return sendJson(res, 409, { error: "Release the camera lock under Cuts before changing the frame shape." });
        }
        // The user's own step, recorded as /api/v1/edit does: no await from the first record to the last.
        watcher.history.record([BLOCKING_FILE], "outside", outsideLabel);
        writeBlockingShape(root, shape);
        recordWindowStep(`frame shape ${film?.track.shape ?? "16:9"} → ${shape}`);
        pendingShape = shape;
        const { film: saved, json } = await watcher.refresh();
        if (saved.track.shape !== shape) throw new Error("The exported film did not use the saved shape.");
        film = saved;
        filmJson = json;
        pendingShape = null;
        sendJson(res, 200, saved);
      } catch (err) {
        sendJson(res, err instanceof BackgroundConflictError ? 409 : 500, { error: oneLineError(err) });
      } finally {
        savingShape = false;
      }
      return;
    }

    if (method === "POST" && pathname === "/api/background") {
      const rawBody = await readBody(req, MAX_PATCH_BYTES);
      if (!rawBody.ok) {
        sendJson(res, rawBody.status, { error: rawBody.error });
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody.text);
      } catch (err) {
        sendJson(res, 400, { error: oneLineError(err) });
        return;
      }
      let bg;
      try {
        bg = checkBackgroundBody(parsed);
      } catch (err) {
        sendJson(res, 400, { error: oneLineError(err) });
        return;
      }
      try {
        // The user's own step, recorded as /api/v1/edit does: no await from the first record to the last.
        watcher.history.record([BLOCKING_FILE], "outside", outsideLabel);
        writeBlockingBackground(root, bg, {
          checkNightSky:
            bg === null
              ? undefined
              : (source) => {
                  const fileNightSky = hasNightSkyInBlocking(source);
                  const hasNightSky =
                    fileNightSky !== null
                      ? fileNightSky
                      : Boolean(
                          film?.track.fx?.items.some(
                            (it) => it.kind === "night" && Boolean(it.sky) && !(it as { draft?: boolean }).draft,
                          ),
                        );
                  if (hasNightSky) {
                    throw new BackgroundConflictError("this film's night effect has a sky of its own");
                  }
                },
        });
        recordWindowStep(backgroundLabel(bg));
        sendJson(res, 200, { ok: true });
      } catch (err) {
        if (err instanceof BackgroundConflictError) {
          sendJson(res, 409, { error: oneLineError(err) });
        } else {
          sendJson(res, 500, { error: oneLineError(err) });
        }
      }
      return;
    }

    if (method === "GET" && pathname === "/api/notes") {
      try {
        sendJson(res, 200, { notes: loadNotes(root) });
      } catch (err) {
        sendJson(res, 500, { error: oneLineError(err) });
      }
      return;
    }

    if (method === "POST" && pathname === "/api/notes") {
      const rawBody = await readBody(req, MAX_POST_BYTES);
      if (!rawBody.ok) {
        sendJson(res, rawBody.status, { error: rawBody.error });
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody.text);
      } catch (err) {
        sendJson(res, 400, { error: oneLineError(err) });
        return;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        sendJson(res, 400, { error: "request body must be an object" });
        return;
      }
      const record = parsed as Record<string, unknown>;
      let note;
      let thumbBytes: Uint8Array | undefined;
      try {
        note = checkNewNote(record.note);
        thumbBytes = checkNoteThumb(record.thumb);
      } catch (err) {
        sendJson(res, 400, { error: oneLineError(err) });
        return;
      }
      try {
        const created = addNote(root, note, thumbBytes);
        sendJson(res, 201, created);
      } catch (err) {
        sendJson(res, 500, { error: oneLineError(err) });
      }
      return;
    }

    if (pathname.startsWith("/api/notes/") && (method === "PATCH" || method === "DELETE")) {
      const id = parseNoteIdSegment(pathname.slice("/api/notes/".length));
      if (id === null) {
        sendNotFound(res);
        return;
      }
      if (method === "PATCH") {
        const rawBody = await readBody(req, MAX_PATCH_BYTES);
        if (!rawBody.ok) {
          sendJson(res, rawBody.status, { error: rawBody.error });
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody.text);
        } catch (err) {
          sendJson(res, 400, { error: oneLineError(err) });
          return;
        }
        let patch;
        try {
          patch = checkNotePatch(parsed);
        } catch (err) {
          sendJson(res, 400, { error: oneLineError(err) });
          return;
        }
        try {
          // A done note the user reopens starts a new round for its taker at the history's last step (notes.mts).
          sendJson(res, 200, updateNote(root, id, patch, () => watcher.history.lastStepId()));
        } catch (err) {
          const msg = oneLineError(err);
          sendJson(res, msg === `no note ${id}` ? 404 : 500, { error: msg });
        }
        return;
      }
      try {
        deleteNote(root, id);
        res.writeHead(204);
        res.end();
      } catch (err) {
        const msg = oneLineError(err);
        sendJson(res, msg === `no note ${id}` ? 404 : 500, { error: msg });
      }
      return;
    }

    if ((method === "GET" || method === "HEAD") && pathname.startsWith("/thumbs/") && pathname.endsWith(".jpg")) {
      const idStr = pathname.slice("/thumbs/".length, -".jpg".length);
      const id = parseNoteIdSegment(idStr);
      if (id === null) {
        sendNotFound(res);
        return;
      }
      const thumbPath = resolve(thumbsDir, `${id}.jpg`);
      await streamFile(req, res, thumbPath, { allowRange: false, contentType: "image/jpeg" });
      return;
    }

    if (method === "GET" && pathname === "/api/render/plan") {
      if (!film) {
        sendJson(res, 500, { error: error ?? "film is not available" });
        return;
      }
      const look = new URL(req.url!, "http://127.0.0.1").searchParams.get("look") ?? undefined;
      if (look !== undefined) {
        try { renderLook(film, look); } catch (err) {
          sendJson(res, 400, { error: oneLineError(err) });
          return;
        }
      }
      try {
        const renderPlan = await renderRunner.plan(film, look);
        sendJson(res, 200, renderPlan);
      } catch (err) {
        sendJson(res, 500, { error: oneLineError(err) });
      }
      return;
    }

    if (method === "GET" && pathname === "/api/render") {
      sendJson(res, 200, renderRunner.state());
      return;
    }

    if (method === "POST" && pathname === "/api/render") {
      const rawBody = await readBody(req, MAX_PATCH_BYTES);
      if (!rawBody.ok) {
        sendJson(res, rawBody.status, { error: rawBody.error });
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody.text);
      } catch (err) {
        sendJson(res, 400, { error: oneLineError(err) });
        return;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        sendJson(res, 400, { error: "request body must be an object" });
        return;
      }
      const record = parsed as Record<string, unknown>;
      const choice = record.choice;
      if (choice !== "preview" && choice !== "final" && choice !== "4k") {
        sendJson(res, 400, { error: "choice must be preview, final, or 4k" });
        return;
      }
      if (record.force !== undefined && typeof record.force !== "boolean") {
        sendJson(res, 400, { error: "force must be a boolean" });
        return;
      }
      if (record.confirmDrafts !== undefined && typeof record.confirmDrafts !== "boolean") {
        sendJson(res, 400, { error: "confirmDrafts must be a boolean" });
        return;
      }
      if (!film) {
        sendJson(res, 500, { error: error ?? "film is not available" });
        return;
      }
      let look: string | undefined;
      if (record.look !== undefined) {
        try { look = renderLook(film, record.look).id; } catch (err) {
          sendJson(res, 400, { error: oneLineError(err) });
          return;
        }
      }
      // a render runs the project's own engine, which never sees drafts: ask once before leaving them out
      let openDrafts = 0;
      try {
        openDrafts = loadDrafts(root).filter((d) => d.status === "open").length;
      } catch {
        // an unreadable drafts file is not a reason to refuse a render
      }
      if (openDrafts > 0 && record.confirmDrafts !== true) {
        sendJson(res, 409, {
          drafts: openDrafts,
          error: `${openDrafts} draft${openDrafts === 1 ? " is" : "s are"} not in the film yet: send confirmDrafts: true to render without ${openDrafts === 1 ? "it" : "them"}.`,
        });
        return;
      }
      if (pendingShape !== null && !savingShape) {
        sendJson(res, 409, { error: "Fix the film export before rendering the saved shape." });
        return;
      }
      if (savingShape) {
        sendJson(res, 409, { error: "Wait for the shape to finish saving before rendering." });
        return;
      }
      const activity = walk.active() ? "measured walk" : studio.active() ? "Studio edit" : finishing.activity(root);
      if (activity) {
        return sendJson(res, 409, { error: `Wait for the ${activity} to finish before rendering.` });
      }
      startingRenders++;
      let result;
      try {
        result = await renderRunner.start(film, choice as RenderChoiceId, record.force === true, look);
      } finally {
        startingRenders--;
      }
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error });
        return;
      }
      sendJson(res, 202, result.state);
      return;
    }

    if (method === "DELETE" && pathname === "/api/render") {
      const nextState = await renderRunner.cancel();
      sendJson(res, 200, nextState);
      return;
    }

    if (method === "POST" && pathname === "/api/render/dismiss") {
      const rawBody = await readBody(req, MAX_PATCH_BYTES);
      if (!rawBody.ok) {
        sendJson(res, rawBody.status, { error: rawBody.error });
        return;
      }
      const result = renderRunner.dismiss();
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error });
        return;
      }
      sendJson(res, 200, result.state);
      return;
    }

    if (method === "POST" && pathname === "/api/render/reveal") {
      const rawBody = await readBody(req, MAX_PATCH_BYTES);
      if (!rawBody.ok) {
        sendJson(res, rawBody.status, { error: rawBody.error });
        return;
      }
      const result = await renderRunner.reveal();
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error });
        return;
      }
      sendJson(res, 200, { ok: true, path: result.path });
      return;
    }

    sendNotFound(res);
  };

  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    if (!o.background || closed) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (sseClients.size || savingShape || activeRebuild || walk.active() || studio.active() || finishing.busy(root) || startingRenders || renderRunner.state().status === "running") {
        touch();
      } else {
        o.background?.onIdle();
      }
    }, o.background.idleMs ?? 10 * 60_000).unref();
  };
  const server = createServer((req, res) => {
    touch();
    res.once("close", touch);
    void handleRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: oneLineError(err) });
      } else {
        res.end();
      }
    });
  });

  try {
    await new Promise<void>((res, rej) => {
      server.once("error", rej);
      server.listen(o.port ?? 0, "127.0.0.1", () => {
        server.removeListener("error", rej);
        res();
      });
    });
  } catch (err) {
    await pageBuild?.dispose();
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "EADDRINUSE" && o.port !== undefined) {
      const wrapped = new Error(`port ${o.port} is in use: pass --port with another number`);
      (wrapped as NodeJS.ErrnoException).code = "EADDRINUSE";
      throw wrapped;
    }
    throw err;
  }

  const addr = server.address() as AddressInfo | null;
  if (!addr || typeof addr === "string") {
    await pageBuild?.dispose();
    server.close();
    throw new Error("could not determine listening port");
  }
  boundPort = addr.port;
  const url = `http://127.0.0.1:${addr.port}`;
  const windowState: WindowState = {
    port: addr.port,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    projectDir: root,
    api: 1,
  };

  let stagedBundle: PageBundle | null = null;
  let activeRebuild: Promise<PageBundle> | null = null;
  const watchedBuild: PageBuild = {
    rebuild: async () => {
      if (closed) {
        throw new Error("server is closing");
      }
      touch();
      const task = (async () => {
        const built = await rebuildPage();
        stagedBundle = built;
        // A worker-only edit emits no film event. A changed page still waits for its matching film.
        if (bundle?.hash === built.hash) bundle = built;
        return built;
      })();
      activeRebuild = task;
      try {
        return await task;
      } finally {
        if (activeRebuild === task) {
          activeRebuild = null;
          touch();
        }
      }
    },
    dispose: async () => {
      await pageBuild?.dispose();
    },
  };

  const watcher = watchProject(
    root,
    watchedBuild,
    (event) => {
      if (closed) return;
      if (event.type === "film") {
        try {
          const outPath = resolve(root, "review", "out", "film.json");
          const nextJson = readFileSync(outPath);
          const nextFilm = JSON.parse(nextJson.toString("utf8")) as FilmDoc;
          if (nextFilm.track.shape === pendingShape) pendingShape = null;
          film = nextFilm;
          filmJson = nextJson;
          if (stagedBundle && stagedBundle.hash === event.bundleHash) {
            bundle = stagedBundle;
          }
          error = null;
          broadcastEvent(event);
        } catch (err) {
          const msg = oneLineError(err);
          error = msg;
          broadcastEvent({ type: "error", message: msg });
        }
        return;
      }
      if (event.type === "versions") {
        // Only the film files' versions moved: keep film and its JSON current for /api/film without telling the page.
        try {
          const nextJson = readFileSync(resolve(root, "review", "out", "film.json"));
          film = JSON.parse(nextJson.toString("utf8")) as FilmDoc;
          filmJson = nextJson;
          broadcastEvent(event); // the page refreshes its film's sourceVersions quietly
        } catch {
          // the next film event will bring it
        }
        return;
      }
      if (event.type === "error") {
        error = event.message;
        broadcastEvent(event);
        return;
      }
      broadcastEvent(event);
    },
    {
      exportTimeoutMs: o.exportTimeoutMs,
      exportCommand: o.exportCommand,
      initialFilmJson: filmJson,
      initialBundleHash: bundle ? bundle.hash : null,
    },
  );
  const walk = firstWalk(root, {
    film: () => film,
    history: watcher.history,
    refresh: () => watcher.refresh(true),
    busy: () => Boolean(closed || studio.active() || savingShape || pendingShape !== null || startingRenders || renderRunner.state().status === "running"),
  });
  const studio = timelineStudio(root, {
    film: () => film, history: watcher.history, refresh: () => watcher.refresh(true),
    busy: () => Boolean(closed || walk.active() || savingShape || pendingShape !== null || startingRenders || renderRunner.state().status === "running"),
  });
  // Undoing an agent's step puts its request back to draft (spec 6.5). This is the watcher's history: the only one.
  watcher.history.onUndoAgent((requestId) => {
    // A request the user has since deleted has nothing to reopen; the undo still restores the film files.
    if (listRequests(root, { status: "all" }).some((r) => r.id === requestId)) reopen(root, requestId);
  });

  const keepaliveTimer = setInterval(() => {
    for (const client of Array.from(sseClients)) {
      if (client.destroyed || client.writableEnded) {
        sseClients.delete(client);
        continue;
      }
      try {
        client.write(": keepalive\n\n");
      } catch {
        sseClients.delete(client);
      }
    }
  }, SSE_KEEPALIVE_MS);
  keepaliveTimer.unref();

  writeState(root, windowState);
  touch();

  if (o.open) {
    openBrowser(url);
  }

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    clearTimeout(idleTimer);
    clearInterval(keepaliveTimer);
    try {
      removeState(root, { pid: windowState.pid, port: windowState.port });
    } catch {
      // A state file that cannot be removed reads as stale to clients (its pid is gone); close still finishes.
    }
    floorWorker.abort();
    walk.close();
    await finishing.close(root).catch(err => console.warn("Could not close Finish.", err));
    watcher.close();
    agentLink.close();
    await renderRunner.close();
    for (const client of Array.from(sseClients)) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    pageClients.clear();
    server.closeAllConnections();
    await new Promise<void>((res) => server.close(() => res()));
    await scanStore?.close();
    if (activeRebuild) {
      await activeRebuild.catch(() => {});
    }
    await extra.compare.close();
    await extra.doorway.close();
    await extra.repaint.close();
    if (pageBuild) {
      await pageBuild.dispose();
    }
  };

  return { url, close };
};
