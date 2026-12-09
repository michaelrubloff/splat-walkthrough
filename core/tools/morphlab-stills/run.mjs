import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { buildFilm, readProjectPhone } from "../../../review/src/film.mts";
import { headlessChrome, launchChrome } from "../morphlab-parity/chrome.mjs";
import { parseSettings, stillJobs, stillPlace } from "./session.ts";
import { parseClip } from "./clip.ts";
import { findFFmpeg, startEncoder } from "./encode.mjs";

const { values: args } = parseArgs({ options: {
  project: { type: "string" }, frame: { type: "string" }, kind: { type: "string" }, out: { type: "string" },
  via: { type: "string", default: "0" }, size: { type: "string", default: "640x360" }, modes: { type: "string" },
  set: { type: "string" },
  clip: { type: "string" }, fps: { type: "string" },
  backend: { type: "string", default: "webgpu" }, browser: { type: "string" }, check: { type: "boolean" },
} });
if (!args.project || !args.out || !["pattern", "morph"].includes(args.kind)) {
  throw Error("pass --project <dir> --frame <index> --kind pattern|morph --out <dir>");
}
function integer(value, option) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error(option + " needs a nonnegative integer");
  return Number(value);
}
const frameIndex = integer(args.frame, "--frame"), via = integer(args.via, "--via");
if (!/^\d+x\d+$/.test(args.size)) throw Error("--size expects WIDTHxHEIGHT");
const [width, height] = args.size.split("x").map(v => integer(v, "--size"));
if (!width || !height) throw Error("--size needs positive width and height");
const clip = parseClip(args.kind, args.clip, args.fps);
if (clip && (width % 2 || height % 2)) throw Error("H.264 yuv420p requires even width and height");
if (!["webgpu", "webgl2"].includes(args.backend)) throw Error("--backend expects webgpu or webgl2");
const jobs = stillJobs(args.kind, args.modes);
const overrides = parseSettings(args.kind, args.set);
const project = resolve(args.project);
if (!readProjectPhone(project).isRadix || existsSync(resolve(project, "scripts/pc-render.mts"))) {
  throw Error("pattern and morph effects need the Radix engine");
}
const { track, perFrame } = await buildFilm(project);
const frame = track.frames[frameIndex];
if (!frame) throw Error("--frame must be between 0 and " + (track.frames.length - 1));
const place = stillPlace(args.kind, perFrame[frameIndex]?.place, frame, track.film, via);
const endpoint = "/" + randomUUID();
const repo = resolve(import.meta.dirname, "../../..");
const ffmpeg = clip && findFFmpeg(repo, project);
const publicDir = resolve(project, "public");
const captures = {};
const files = new Map();
const names = new Set(["scene.ply", ...(track.film?.places.flatMap(p => p.files) ?? [])]);
for (const name of names) {
  const path = resolve(publicDir, name);
  const rel = relative(publicDir, path);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel) || !statSync(path).isFile()) {
    throw Error("Invalid project capture " + name);
  }
  const url = endpoint + "/scan/" + files.size + extname(path);
  files.set(url, path);
  captures[name] = url;
}
const inputs = { kind: args.kind, jobs, width, height, via, captures, place, overrides, clip, backend: args.backend,
  frame, film: track.film, scene: track.scene, camera: track.camera, fps: track.fps, background: track.background };
const modules = new Map();
const imports = { three: "/vendor/three.webgpu.js", "three/webgpu": "/vendor/three.webgpu.js",
  "three/tsl": "/vendor/three.tsl.js", "@sparkjsdev/radix": "/vendor/radix.module.js",
  "@sparkjsdev/radix/core": "/vendor/radix-core.module.js" };
const deps = resolve(repo, "review/node_modules");
for (const file of ["three.webgpu.js", "three.core.js", "three.tsl.js", "radix.module.js", "radix-core.module.js"]) {
  const dist = file.startsWith("three") ? "three/build" : "@sparkjsdev/radix/dist";
  modules.set("/vendor/" + file, readFileSync(resolve(deps, dist, file), "utf8"));
}
// Serve just the runtime import graph. Strip type-only imports before following relative modules.
const ts = createRequire(new URL("../../../review/package.json", import.meta.url))("typescript");
function moduleAt(url) {
  if (modules.has(url)) return;
  const code = stripTypeScriptTypes(readFileSync(resolve(repo, "." + url), "utf8"));
  modules.set(url, code);
  for (const { fileName } of ts.preProcessFile(code).importedFiles) {
    if (fileName.startsWith(".")) moduleAt(new URL(fileName, "http://localhost" + url).pathname);
    else if (!Object.hasOwn(imports, fileName)) throw Error("Missing browser import " + fileName + " in " + url);
  }
}
const entry = "/core/tools/morphlab-stills/render.ts";
moduleAt(entry);
console.log(args.kind, "frame", frameIndex, "place", place, "(" + (track.film?.places[place]?.name ?? "scene.ply") + ")",
  width + "x" + height, jobs.length, "JPEGs,", files.size, "capture file(s)");
if (clip) console.log(jobs.length, "clips of", clip.frames, "frames at", clip.fps, "fps,", ffmpeg);
if (args.check) process.exit(0);

const browser = headlessChrome(args.browser);
const out = resolve(args.out);
mkdirSync(out, { recursive: true });
const indexPath = resolve(out, "index.json");
const index = new Map((existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, "utf8")) : []).map(row => [row.file, row]));
const html = '<!doctype html><meta charset="utf-8"><body><script type="importmap">' + JSON.stringify({ imports }) +
  '</script><script type="module">const base = location.pathname; try { const {render} = await import("' + entry +
  '"); await render(await (await fetch(base+"/inputs")).json(), base); await fetch(base+"/done",{method:"POST"}); }' +
  ' catch(e) { await fetch(base+"/error",{method:"POST",body:String(e.stack || e)}); }</script>';
const { promise, resolve: done, reject: fail } = Promise.withResolvers();
let saved = 0;
let encoder;
let nextFrame = 0;
const server = createServer(async (req, res) => {
  try {
    if (req.method === "GET") {
      if (req.url === endpoint) return res.writeHead(200, { "Content-Type": "text/html" }).end(html);
      if (req.url === endpoint + "/inputs") return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(inputs));
      if (modules.has(req.url)) return res.writeHead(200, { "Content-Type": "text/javascript" }).end(modules.get(req.url));
      const path = files.get(req.url);
      if (path) {
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": statSync(path).size });
        await pipeline(createReadStream(path), res);
        return;
      }
    }
    if (req.method === "POST" && req.url === endpoint + "/error") {
      let error = "";
      for await (const chunk of req) error += chunk;
      throw Error(error);
    }
    if (req.method === "POST" && req.url === endpoint + "/done" && saved === jobs.length) {
      res.end("ok"); done(); return;
    }
    const job = jobs[saved];
    const video = job?.file.replace(/\.jpg$/, ".mp4");
    if (req.method === "POST" && clip && job && nextFrame < clip.frames &&
      req.url === endpoint + "/" + job.file + "/frames/" + nextFrame) {
      encoder ??= startEncoder(ffmpeg, resolve(out, video), width, height, clip);
      await encoder.frame(req);
      nextFrame++;
      timer.refresh();
      res.end("ok"); return;
    }
    if (req.method === "POST" && job && req.url === endpoint + "/" + job.file) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const jpeg = Buffer.concat(chunks);
      if (jpeg[0] !== 255 || jpeg[1] !== 216 || jpeg.at(-2) !== 255 || jpeg.at(-1) !== 217) throw Error("Invalid JPEG for " + job.file);
      if (clip) {
        if (!encoder || nextFrame !== clip.frames) throw Error("Missing clip frames for " + job.file);
        await encoder.finish();
        encoder = undefined;
        nextFrame = 0;
      }
      atomicWrite(job.file, jpeg);
      const { number, ...row } = job;
      index.set(row.file, clip ? { ...row, clip: video } : row);
      atomicWrite("index.json", JSON.stringify([...index.values()], null, 2) + "\n");
      saved++;
      timer.refresh();
      console.log(saved + "/" + jobs.length, job.file);
      res.end("ok"); return;
    }
    res.writeHead(404).end();
  } catch (error) { res.writeHead(500).end(String(error)); fail(error); }
});
function atomicWrite(file, data) {
  const temp = resolve(out, "." + file + "." + randomUUID());
  writeFileSync(temp, data);
  renameSync(temp, resolve(out, file));
}
await new Promise((ok, bad) => server.once("error", bad).listen(0, "127.0.0.1", ok));
const { child, close } = launchChrome(browser, "http://127.0.0.1:" + server.address().port + endpoint);
child.once("error", fail);
child.once("exit", code => fail(Error("Chrome exited before finishing: " + code)));
const timer = setTimeout(() => fail(Error("No frame returned for an hour")), 60 * 60_000);
const interrupt = () => fail(Error("Capture interrupted"));
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);
try {
  await promise;
} finally {
  clearTimeout(timer);
  server.closeAllConnections();
  server.close();
  try { await encoder?.abort(); } finally { await close(); }
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
