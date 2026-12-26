/**
 * Show this folder in a browser on this computer:   node serve.mjs [--port <n>]
 * It needs Node and nothing else, and it gives only the files that pack.json names.
 */
import { createReadStream, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, sep } from "node:path";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".mjs": "text/plain; charset=utf-8" };
const root = realpathSync(import.meta.dirname);
const files = new Set([...Object.keys(JSON.parse(readFileSync(join(root, "pack.json"), "utf8")).files), "pack.json"]);

/** The file behind an address as it was sent, or undefined. Nothing is decoded, so there is one spelling of each. */
function find(url = "") {
  const path = url.split("?")[0];
  const name = path === "/" ? "index.html" : path.slice(1);
  if (path[0] !== "/" || !files.has(name)) return;
  try {
    const file = realpathSync(join(root, name)), stat = statSync(file);
    if (file.startsWith(root + sep) && stat.isFile()) return { file, size: stat.size, type: TYPES[extname(name)] ?? "application/octet-stream" };
  } catch { /* Named in pack.json but gone. */ }
}
function range(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
  if (start <= end && start < size) return { start, end };
}

const server = createServer((req, res) => {
  const { port } = server.address();
  const answer = (status, headers = {}) => { res.writeHead(status, { "content-type": "text/plain", ...headers }); res.end(); };
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return answer(403);
  if (req.method !== "GET" && req.method !== "HEAD") return answer(405, { allow: "GET, HEAD" });
  const hit = find(req.url);
  if (!hit) return answer(404);
  const { file, size, type } = hit;
  const headers = { "content-type": type, "accept-ranges": "bytes", "x-content-type-options": "nosniff", "cache-control": "no-cache" };
  let part = { start: 0, end: size - 1 }, status = 200;
  if (req.headers.range !== undefined) {
    const asked = range(req.headers.range, size);
    if (!asked) return answer(416, { "content-range": `bytes */${size}` });
    part = asked;
    status = 206;
    headers["content-range"] = `bytes ${part.start}-${part.end}/${size}`;
  }
  res.writeHead(status, { ...headers, "content-length": part.end - part.start + 1 });
  if (req.method === "HEAD" || size === 0) return res.end();
  const stream = createReadStream(file, { ...part, highWaterMark: 1024 * 1024 });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
});

const at = process.argv.indexOf("--port"), port = at < 0 ? 0 : Number(process.argv[at + 1]);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error("--port needs a number from 0 to 65535");
  process.exit(1);
}
server.on("error", error => {
  console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use. Choose another with --port.` : error.message);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => console.log(`Open http://127.0.0.1:${server.address().port}/ in your browser. Press Ctrl+C here to stop.`));
