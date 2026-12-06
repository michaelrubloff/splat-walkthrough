import { spawn } from "node:child_process";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { parseShape, shapeSize } from "../../core/src/shape.ts";
import { createPageBuild, type PageBuild } from "./build.mts";
import type { FilmDoc } from "./film-types.ts";
import { addNote, deleteNote, loadNotes, updateNote, type NewNote, type Note } from "./notes.mts";

export type ServerOptions = {
  projectDir: string;
  port?: number;
  res: "preview" | "1080p";
  open: boolean;
};

const reviewDir = resolve(import.meta.dirname, "..");
const reviewCli = resolve(reviewDir, "review.mts");
const pageDir = resolve(import.meta.dirname, "page");
const SAFE_PUBLIC_NAME = /^[\w .-]+$/;
const MAX_BODY_BYTES = 20 * 1024 * 1024;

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

const runExportChild = (projectDir: string): Promise<{ film: FilmDoc; json: Buffer }> =>
  new Promise((res, rej) => {
    const child = spawn(process.execPath, [reviewCli, "export", projectDir], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", rej);
    child.on("close", (code) => {
      if (code !== 0) {
        const msg = stderr.trim() || `review.mts export exited with code ${code}`;
        rej(new Error(msg));
        return;
      }
      try {
        const outPath = resolve(projectDir, "review", "out", "film.json");
        const json = readFileSync(outPath);
        const film = JSON.parse(json.toString("utf8")) as FilmDoc;
        res({ film, json });
      } catch (err) {
        rej(err);
      }
    });
  });

const openBrowser = (url: string): void => {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // ignore browser launch failures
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

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        rej(new Error("request body is too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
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
  if (!SAFE_PUBLIC_NAME.test(decoded) || decoded === "." || decoded === "..") {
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
  const contentType = opts.contentType ?? contentTypeFor(filePath);
  const headOnly = req.method === "HEAD";
  const rangeHeader = opts.allowRange ? req.headers.range : undefined;

  if (typeof rangeHeader === "string" && rangeHeader.length > 0) {
    const parsed = parseRange(rangeHeader, size);
    if (parsed === "invalid" || size === 0) {
      res.writeHead(416, {
        "content-range": `bytes */${size}`,
        "accept-ranges": "bytes",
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
    });
    if (headOnly) {
      res.end();
      return;
    }
    const stream = createReadStream(filePath, { start, end });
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
  });
  if (headOnly) {
    res.end();
    return;
  }
  const stream = createReadStream(filePath);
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

export const startServer = async (
  o: ServerOptions,
): Promise<{ url: string; close: () => Promise<void> }> => {
  const root = resolve(o.projectDir);
  if (!existsSync(root) || !existsSync(resolve(root, "src", "motion.ts"))) {
    throw new Error(`${root} is not a film project`);
  }
  const publicDir = resolve(root, "public");
  const thumbsDir = resolve(root, "review", "thumbs");

  let film: FilmDoc | null = null;
  let filmJson: Buffer | null = null;
  let bundle: { hash: string; js: Uint8Array } | null = null;
  let error: string | null = null;
  let pageBuild: PageBuild | null = null;

  try {
    const exported = await runExportChild(root);
    film = exported.film;
    filmJson = exported.json;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  try {
    pageBuild = await createPageBuild(root);
    bundle = await pageBuild.rebuild();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    error = error ? `${error}\n${msg}` : msg;
  }

  const indexTemplate = readFileSync(resolve(pageDir, "index.html"), "utf8");
  const styleCss = readFileSync(resolve(pageDir, "style.css"));

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? "GET";
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      sendNotFound(res);
      return;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/") {
      const shape = parseShape(film?.track.shape);
      const size = shapeSize(shape, o.res);
      const configScript = `window.__REVIEW__ = ${JSON.stringify({ res: o.res, size })};`;
      const html = Buffer.from(indexTemplate.replace("/*__REVIEW_CONFIG__*/", configScript), "utf8");
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-length": String(html.byteLength),
        "cache-control": "no-store",
      });
      res.end(method === "HEAD" ? undefined : html);
      return;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/page.js") {
      if (!bundle) {
        sendJson(res, 500, { error: error ?? "page bundle is not available" });
        return;
      }
      res.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "content-length": String(bundle.js.byteLength),
        "cache-control": "no-store",
      });
      res.end(method === "HEAD" ? undefined : Buffer.from(bundle.js));
      return;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/page.css") {
      res.writeHead(200, {
        "content-type": "text/css; charset=utf-8",
        "content-length": String(styleCss.byteLength),
        "cache-control": "no-store",
      });
      res.end(method === "HEAD" ? undefined : styleCss);
      return;
    }

    if (method === "GET" && pathname === "/api/film") {
      if (!filmJson) {
        sendJson(res, 500, { error: error ?? "film is not available" });
        return;
      }
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": String(filmJson.byteLength),
        "cache-control": "no-store",
      });
      res.end(filmJson);
      return;
    }

    if (method === "GET" && pathname === "/api/state") {
      sendJson(res, 200, {
        engineKey: film ? film.engineKey : "",
        bundleHash: bundle ? bundle.hash : "",
        error,
      });
      return;
    }

    if ((method === "GET" || method === "HEAD") && pathname.startsWith("/scan/")) {
      const filePath = resolveSafePublicFile(publicDir, pathname.slice("/scan/".length));
      if (!filePath) {
        sendNotFound(res);
        return;
      }
      await streamFile(req, res, filePath, { allowRange: false });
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

    if (method === "GET" && pathname === "/api/notes") {
      try {
        sendJson(res, 200, { notes: loadNotes(root) });
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (method === "POST" && pathname === "/api/notes") {
      let body: { note?: NewNote; thumb?: unknown };
      try {
        body = JSON.parse(await readBody(req)) as { note?: NewNote; thumb?: unknown };
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "invalid JSON body" });
        return;
      }
      if (!body || typeof body.note !== "object" || body.note === null) {
        sendJson(res, 400, { error: "request body must include note" });
        return;
      }
      let thumbBytes: Uint8Array | undefined;
      if (typeof body.thumb === "string" && body.thumb.length > 0) {
        const raw = body.thumb.replace(/^data:[^;]+;base64,/, "");
        thumbBytes = new Uint8Array(Buffer.from(raw, "base64"));
      }
      try {
        const created = addNote(root, body.note, thumbBytes);
        sendJson(res, 201, created);
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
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
        let patch: Partial<Pick<Note, "text" | "status" | "reply">>;
        try {
          patch = JSON.parse(await readBody(req)) as Partial<Pick<Note, "text" | "status" | "reply">>;
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "invalid JSON body" });
          return;
        }
        try {
          sendJson(res, 200, updateNote(root, id, patch));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          sendJson(res, msg === `no note ${id}` ? 404 : 500, { error: msg });
        }
        return;
      }
      try {
        deleteNote(root, id);
        res.writeHead(204);
        res.end();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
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

    sendNotFound(res);
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((res, rej) => {
    server.once("error", rej);
    server.listen(o.port ?? 0, "127.0.0.1", () => {
      server.removeListener("error", rej);
      res();
    });
  });

  const addr = server.address() as AddressInfo | null;
  if (!addr || typeof addr === "string") {
    await pageBuild?.dispose();
    server.close();
    throw new Error("could not determine listening port");
  }
  const url = `http://127.0.0.1:${addr.port}`;

  if (o.open) {
    openBrowser(url);
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    server.closeAllConnections();
    await new Promise<void>((res) => server.close(() => res()));
    if (pageBuild) {
      await pageBuild.dispose();
    }
  };

  return { url, close };
};
