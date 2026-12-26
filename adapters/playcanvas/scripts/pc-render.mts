// Run with: node scripts/pc-render.mts --out <file>   (tools/pc_render.py runs it after exporting the track)
// Renders a camera track with PlayCanvas: builds the page (src/pc/app.ts + the shared phone shaders), serves it with
// the scan and the track, drives it frame by frame in a headless Chrome on the hardware GPU, and encodes the frames
// it sends back (H.264, BT.709 written into the stream) or writes them as PNG.
// The file is kept only if every frame waited for its splat sort ([pc-sort]), the browser drew on the hardware GPU
// ([pc-gpu]) and the video has exactly the track's frames.
//
//   --out <file|folder>   the video (.mp4), or with --png a folder of PNG frames (f<walk frame>.png)
//   --track <file>        the camera track; default tools/out/track.json (node scripts/export-track.mts)
//   --res <tier>          meter | preview | 1080p | 4K | 6K | 8K for the track's shape (default 1080p)
//   --width <px>          output width; height follows the track's shape (default 16:9) unless --height is given
//   --height <px>         output height; width follows the track's shape unless --width is given
//   --mode final|meter    final = the delivered look (default); meter = no exposure, sharpening or grain (previews)
//   --dof splat|post|off  splat = depth of field per splat, the shared camera's (default); post = PlayCanvas's own
//                         post-process depth of field (CameraFrame); off = everything sharp
//   --cap scaled|stock|<px>  the splat radius cap: scaled = 512 px at 1080 short side, growing with min(w,h) (default);
//                         stock = PlayCanvas's fixed 1024 px ([pc-radius])
//   --over-white clamp|keep  colors above white in the scan: clamp = the reference render stops at white (default);
//                         keep = they stay, and the phone's passes render them brighter than white ([pc-white])
//   --crf <n>             x264 quality; default 12 (10 for high-res)
//   --png                 lossless PNG frames instead of a video (stills, exact comparisons)
//   --debug <k=v,...>     diagnostics: clear=16711935 (magenta behind the splats), minAlpha=<n>, noGfx=true (without the graphics inside the scan), noFx=true (without effects), noGlow=true (without bloom)
//   --post <k=v,...>      post-process depth of field: blurRadius=<n>, rangeFactor=<n>, rings=<n>, ringPoints=<n>
//   --browser <file>      a Chrome or chrome-headless-shell to use instead of the one puppeteer installed
//   --allow-software-gpu  let the page draw on a software renderer instead of stopping ([pc-gpu])
//   --recheck             draw the same frames again in a shuffled order, encode nothing, and compare every frame's
//                         SHA-256 with the last render's (tools/out/pc_frames.sha256): a frame must not depend on the
//                         frame drawn before it ([pc-sort]). Give the same options as that render; --out is not needed
//   --settle-ticks <n>    draw each frame n more times before keeping it (it must change nothing: [pc-sort])
//   --chrome-args "<..>"  extra Chrome flags, for testing the checks (e.g. --use-angle=swiftshader)
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join, resolve } from "node:path";
import { build } from "esbuild";
import puppeteer from "puppeteer";
import { WebSocketServer, type WebSocket } from "ws";
import { heightForWidth, parseShape, parseSizeTier, shapeSize, widthForHeight } from "../src/shape.ts";

const args = process.argv.slice(2);
const opt = (name: string, def?: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name: string) => args.includes(name);
const kv = (s?: string) =>
  s ? Object.fromEntries(s.split(",").map((p) => p.split("=")).map(([k, v]) => [k, v === "true" ? true : v === "false" ? false : Number(v)])) : undefined;
const die = (msg: string): never => {
  console.error(`pc-render: ${msg}`);
  process.exit(1);
};

const root = resolve(import.meta.dirname, "..");
const recheck = flag("--recheck");
const outArg = opt("--out") ?? (recheck ? "(recheck)" : die("--out <file> is required"));
const out = resolve(root, outArg);
const png = flag("--png");
const trackPath = resolve(root, opt("--track", "tools/out/track.json")!);
if (!existsSync(trackPath)) die(`${trackPath} not found: run node scripts/export-track.mts`);
const track = JSON.parse(readFileSync(trackPath, "utf8")) as {
  format: string;
  fps: number;
  frameCount: number;
  shape?: unknown;
  frames: { frame: number }[];
  film?: { places: { files: string[]; added?: string[] }[] };
};
if (track.format !== "splat-walkthrough-track") die(`${trackPath} is not a camera track`);
if (track.frames.length !== track.frameCount) die(`${trackPath}: frameCount ${track.frameCount} but ${track.frames.length} frames`);
const shape = parseShape(track.shape);
const resArg = opt("--res");
const wArg = opt("--width");
const hArg = opt("--height");
let width: number;
let height: number;
if (resArg) {
  if (wArg !== undefined || hArg !== undefined) die("pass either --res or --width/--height, not both");
  [width, height] = shapeSize(shape, parseSizeTier(resArg));
} else if (wArg !== undefined && hArg !== undefined) {
  width = Number(wArg);
  height = Number(hArg);
} else if (wArg !== undefined) {
  width = Number(wArg);
  height = heightForWidth(shape, width);
} else if (hArg !== undefined) {
  height = Number(hArg);
  width = widthForHeight(shape, height);
} else {
  [width, height] = shapeSize(shape, "1080p");
}
if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) {
  die(`invalid output size ${width}x${height}`);
}
const mode = opt("--mode", "final")!;
if (mode !== "final" && mode !== "meter") die("--mode is final or meter");
const dof = opt("--dof", "splat")!;
if (!["splat", "post", "off"].includes(dof)) die("--dof is splat, post or off");
const capArg = opt("--cap", "scaled")!;
const cap = capArg === "scaled" || capArg === "stock" ? capArg : Number(capArg);
if (typeof cap === "number" && !(cap > 0)) die("--cap is scaled, stock or a number of pixels");
const overWhite = opt("--over-white", "clamp")!;
if (overWhite !== "clamp" && overWhite !== "keep") die("--over-white is clamp or keep");
const crf = Number(opt("--crf", "12"));
for (const place of track.film?.places ?? []) {
  if (place.added?.length) die("added files (" + place.added.join(", ") + ") and builtSnow need Remotion or HyperFrames");
}
// [pc-sky] Serve only the capture and sky basenames declared by this track.
const assets: Record<string, [string, string]> = {};
for (const name of new Set(track.film?.places.flatMap(place => place.files) ?? ["scene.ply"])) {
  if (!/^[\w.-]+\.ply$/i.test(name)) die("invalid capture or sky filename: " + name);
  const file = resolve(root, "public", name);
  if (!existsSync(file) || !statSync(file).isFile()) die("missing capture or sky file: public/" + name);
  assets["/" + name] = [file, "application/octet-stream"];
}
const config = {
  width,
  height,
  mode,
  dof,
  cap,
  overWhite,
  ...(opt("--debug") ? { debug: kv(opt("--debug")) } : {}),
  ...(opt("--post") ? { post: kv(opt("--post")) } : {}),
  ...(opt("--settle-ticks") ? { settleTicks: Number(opt("--settle-ticks")) } : {}),
  ...(flag("--allow-software-gpu") ? { allowSoftwareGpu: true } : {}),
};

// ---- 1. the page: src/pc/app.ts bundled with PlayCanvas and the shared shaders (generated; never edit it)
const pageDir = resolve(root, "tools/out/playcanvas");
const buildStart = performance.now();
mkdirSync(pageDir, { recursive: true });
await build({
  entryPoints: [resolve(root, "src/pc/app.ts")],
  bundle: true,
  format: "iife",
  target: "es2022",
  loader: { ".woff2": "dataurl" }, // src/fonts/: inside the page, so a render needs no network
  outfile: join(pageDir, "app.js"),
  logLevel: "warning",
});
writeFileSync(
  join(pageDir, "index.html"),
  `<!doctype html>
<!-- generated by scripts/pc-render.mts: do not edit -->
<html lang="en">
  <head><meta charset="utf-8" /><title>Splat walkthrough (PlayCanvas)</title>
    <style>html, body { margin: 0; background: #000; overflow: hidden; }</style></head>
  <body>
    <script>window.__SPLAT__ = ${JSON.stringify(config)};</script>
    <script src="app.js"></script>
  </body>
</html>
`,
);

// ---- 2. a local server for the page, the track and the scan; frames come back to it over a WebSocket
const buildMs = performance.now() - buildStart;
const logPath = resolve(root, "tools/out/pc_render.log");
const logLines: string[] = [];
const log = (s: string) => {
  logLines.push(s);
};
const flushLog = () => writeFileSync(logPath, logLines.join("\n") + "\n");
const files: Record<string, [string, string]> = {
  "/": [join(pageDir, "index.html"), "text/html"],
  "/index.html": [join(pageDir, "index.html"), "text/html"],
  "/app.js": [join(pageDir, "app.js"), "text/javascript"],
  "/track.json": [trackPath, "application/json"],
  ...assets,
};
const server = createServer((req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  const f = files[u.pathname];
  if (!f) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "Content-Type": f[1], "Content-Length": statSync(f[0]).size, "Cache-Control": "no-store" });
  createReadStream(f[0]).pipe(res);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as AddressInfo).port;
const sockets = new WebSocketServer({ server, path: "/frames", perMessageDeflate: false, maxPayload: width * height * 4 + 4096 });

// ---- 3. the browser: a headless Chrome that must be given the hardware GPU ([pc-gpu])
const t0 = Date.now();
const browser = await puppeteer.launch({
  headless: "shell",
  ...(opt("--browser") ? { executablePath: resolve(opt("--browser")!) } : {}),
  protocolTimeout: 0,
  args: [
    "--enable-gpu",
    "--ignore-gpu-blocklist",
    "--use-gl=angle",
    ...(process.platform === "win32" ? ["--use-angle=d3d11"] : []),
    "--disable-gpu-watchdog",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--force-device-scale-factor=1",
    ...(opt("--chrome-args")?.split(" ").filter(Boolean) ?? []),
  ],
});
let exitCode = 1;
class Finished extends Error {} // thrown to leave the steps below once --recheck has its answer
const cleanup = async () => {
  flushLog();
  await browser.close().catch(() => {});
  sockets.close();
  server.close();
};
try {
  log(`browser: ${await browser.version()}`);
  const page = await browser.newPage();
  page.on("console", (m) => log(m.text()));
  page.on("pageerror", (e) => log(`[splat] FATAL page error: ${(e as Error).message}`));
  await page.goto(`http://127.0.0.1:${port}/`);
  type State = { ready: boolean; error: string; info: Record<string, unknown> };
  await page.waitForFunction("window.__splat && (window.__splat.ready || window.__splat.error)", { timeout: 0, polling: 100 });
  let st = (await page.evaluate("window.__splat")) as State;
  if (st.error) throw new Error(`the page stopped: ${st.error}`);
  const info = st.info;
  if (track.film?.places.length === 2 && !(Number(info.splats) > 0 && Number(info.secondSplats) > 0 && Number(info.ringSplats) > 0))
    throw new Error("[pc-places] both captures and the ring must contain splats");
  const loadS = (Date.now() - t0) / 1000;
  if (info.software && !config.allowSoftwareGpu) throw new Error(`[pc-gpu] the page drew on a software renderer: ${info.gl}`);

  // ---- 4. the encoder: frames arrive bottom row first (WebGL), so they are flipped here
  if (!recheck) mkdirSync(png ? out : dirname(out), { recursive: true });
  const raw = png ? out : out.replace(/\.mp4$/i, "") + ".raw.mp4";
  if (png && !recheck) for (const f of readdirSync(out)) if (extname(f).toLowerCase() === ".png") unlinkSync(join(out, f));
  const input = ["-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-r", String(track.fps), "-i", "-"];
  const ffArgs = png
    ? [...input, "-vf", "vflip,format=rgb24", "-start_number", String(track.frames[0].frame), join(out, "f%05d.png")]
    : [
        ...input,
        // full-range RGB to BT.709 limited-range 4:2:0, the same for every run
        "-vf", "vflip,scale=out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int+bitexact,format=yuv420p",
        "-c:v", "libx264", "-preset", "medium", "-crf", String(crf), "-pix_fmt", "yuv420p",
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
        // [tags] ffmpeg ignores those flags for libx264 here: write BT.709 into the stream itself
        "-bsf:v", "h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0",
        "-movflags", "+faststart", raw,
      ];
  // --recheck encodes nothing: ffmpeg only swallows the frames
  const ff = spawn("ffmpeg", recheck ? [...input, "-f", "null", "-"] : ffArgs, { stdio: ["pipe", "inherit", "inherit"] });
  const ffDone = new Promise<number>((r) => ff.on("close", (c) => r(c ?? 1)));
  let ffError: Error | null = null;
  ff.stdin.on("error", (e) => (ffError = e));

  // ---- 5. the frames: the page draws them in order and sends each one; it waits for "ok" before the next
  type Meta = { i: number; frame: number; ticks: number; settled: boolean; drawMs: number; readMs: number; done?: boolean; sortGaveUp?: number };
  const hashes: string[] = [];
  const drawMs: number[] = [];
  let readMs = 0;
  let ticks = 0;
  const unsettled: number[] = [];
  const tR = Date.now();
  const n = track.frames.length;
  let pageGaveUp = 0;
  let encodeBackpressureMs = 0;
  // the order the page draws in: first to last, or for --recheck a fixed shuffle
  const order = track.frames.map((_, i) => i);
  if (recheck) {
    let seed = 12345;
    for (let k = n - 1; k > 0; k--) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      const j = seed % (k + 1);
      [order[k], order[j]] = [order[j], order[k]];
    }
  }
  const frames = new Promise<void>((res, rej) => {
    sockets.on("connection", (ws: WebSocket) => {
      let meta: Meta | null = null;
      let busy = Promise.resolve();
      ws.on("error", rej);
      ws.on("close", () => rej(new Error(`the page closed the connection after ${hashes.length} of ${n} frames`)));
      ws.on("message", (data: Buffer, isBinary: boolean) => {
        busy = busy
          .then(async () => {
            if (!isBinary) {
              meta = JSON.parse(data.toString()) as Meta;
              if (meta.done) {
                pageGaveUp = meta.sortGaveUp ?? 0;
                res();
              }
              return;
            }
            const m = meta ?? die("a frame arrived without its header");
            if (m.i !== order[hashes.length]) throw new Error(`frame ${m.i} arrived, expected ${order[hashes.length]}`);
            if (data.length !== width * height * 4) throw new Error(`frame ${m.frame}: ${data.length} bytes, expected ${width * height * 4}`);
            if (!m.settled) unsettled.push(m.frame);
            hashes.push(createHash("sha256").update(data).digest("hex"));
            drawMs.push(m.drawMs);
            readMs += m.readMs;
            ticks += m.ticks;
            if (ffError) throw new Error(`ffmpeg stopped: ${(ffError as Error).message}`);
            const writeStart = performance.now();
            if (!ff.stdin.write(data)) await new Promise((r) => ff.stdin.once("drain", r));
            encodeBackpressureMs += performance.now() - writeStart;
            const done = hashes.length;
            if (done % 300 === 0 || done === n) console.log(`  ${done} of ${n} frames, ${((Date.now() - tR) / 1000 / done).toFixed(3)} s per frame`);
            ws.send("ok");
          })
          .catch(rej);
      });
    });
  });
  const pageRun = page.evaluate(`window.__splat.run(${JSON.stringify(order)})`).catch((e) => {
    throw new Error(`the page stopped: ${(e as Error).message}`);
  });
  const pageError = new Promise<void>((_, rej) => page.on("pageerror", (e) => rej(new Error(`the page stopped: ${(e as Error).message}`))));
  try {
    await Promise.race([Promise.all([frames, pageRun]), pageError]);
  } finally {
    ff.stdin.end();
  }
  const flushStart = performance.now();
  const ffCode = await ffDone;
  const encoderFlushMs = performance.now() - flushStart;
  const secs = (Date.now() - tR) / 1000;
  st = (await page.evaluate("window.__splat")) as State;
  if (st.error) throw new Error(`the page stopped: ${st.error}`);
  if (ffCode !== 0) throw new Error(`ffmpeg failed (exit ${ffCode})`);
  if (hashes.length !== n) throw new Error(`the page sent ${hashes.length} frames, the track has ${n}`);

  // ---- 6. checks: a file that fails one is not kept
  const label = (i: number) => `f${String(track.frames[i].frame).padStart(5, "0")}`;
  const hashFile = resolve(root, "tools/out/pc_frames.sha256");
  if (recheck) {
    if (unsettled.length || pageGaveUp) throw new Error(`[pc-sort] ${unsettled.length || pageGaveUp} frame(s) were drawn before their splat sort settled`);
    if (!existsSync(hashFile)) throw new Error("no tools/out/pc_frames.sha256 to compare with: render first");
    const before = readFileSync(hashFile, "utf8").trim().split("\n").map((l) => l.split(/\s+/));
    if (before.length !== n) throw new Error(`the last render had ${before.length} frames, this track has ${n}: recheck with the same track and options`);
    const differ: string[] = [];
    order.forEach((i, k) => {
      if (before[i][0] !== hashes[k] || before[i][1] !== label(i)) differ.push(label(i));
    });
    log(`[pc-render] recheck: ${n - differ.length} of ${n} frames identical in a shuffled order`);
    if (differ.length) throw new Error(`[pc-sort] ${differ.length} of ${n} frames differ when drawn in another order (first: ${differ.slice(0, 8).join(", ")})`);
    console.log(`recheck: ${n} of ${n} frames identical to the last render when drawn in a shuffled order (${secs.toFixed(0)} s)`);
    exitCode = 0;
    throw new Finished();
  }
  const drop = () => (png ? rmSync(out, { recursive: true, force: true }) : rmSync(raw, { force: true }));
  if (unsettled.length || pageGaveUp) {
    drop();
    throw new Error(`[pc-sort] ${unsettled.length || pageGaveUp} frame(s) were drawn before their splat sort settled (first: ${unsettled.slice(0, 8).join(", ")})`);
  }
  const count = png
    ? readdirSync(out).filter((f) => extname(f).toLowerCase() === ".png").length
    : Number(await run("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "default=nw=1:nk=1", raw]));
  if (count !== n) {
    drop();
    throw new Error(`the render has ${count} frames, the track ${n}`);
  }
  if (!png) {
    rmSync(out, { force: true });
    // already tagged by the bitstream filter; the rename only marks the file as checked
    renameSync(raw, out);
  }
  const digest = createHash("sha256").update(hashes.join("\n")).digest("hex");
  writeFileSync(hashFile, hashes.map((h, i) => `${h}  ${label(i)}`).join("\n") + "\n");
  const sorted = [...drawMs].sort((a, b) => a - b);
  const summary = {
    out: outArg,
    frames: n,
    width,
    height,
    mode,
    dof,
    cap: info.capPx,
    seconds: +secs.toFixed(1),
    secondsPerFrame: +(secs / n).toFixed(4),
    drawMsMedian: +sorted[sorted.length >> 1].toFixed(1), // in the page: the sort for this pose, then the frame
    drawMsMax: +sorted[sorted.length - 1].toFixed(1),
    readBackMs: +(readMs / n).toFixed(1),
    ticksPerFrame: +(ticks / n).toFixed(2),
    loadSeconds: +loadS.toFixed(1),
    buildMs,
    encodeBackpressureMs,
    encoderFlushMs,
    sortsNotSettled: 0,
    framesSha256: digest,
    info,
  };
  log(`[pc-render] ${JSON.stringify(summary)}`);
  console.log(
    `${outArg}: ${n} frames, ${width}x${height}, ${mode}, depth of field ${dof}, ${secs.toFixed(0)} s (${(secs / n).toFixed(3)} s per frame; ` +
      `sort and draw ${summary.drawMsMedian} ms median), hardware GPU, every sort settled`,
  );
  console.log(`frames sha256 ${digest}  (per frame: tools/out/pc_frames.sha256)`);
  exitCode = 0;
} catch (e) {
  if (!(e instanceof Finished)) {
    const msg = (e as Error).message;
    log(`[pc-render] FAILED ${msg}`);
    console.error(`pc-render: ${msg}`);
    console.error(`the log is ${logPath}`);
  }
} finally {
  await cleanup();
}
process.exit(exitCode);

function run(cmd: string, a: string[]) {
  return new Promise<string>((res, rej) => {
    const p = spawn(cmd, a, { stdio: ["ignore", "pipe", "inherit"] });
    let s = "";
    p.stdout.on("data", (d) => (s += d));
    p.on("close", (c) => (c === 0 ? res(s.trim()) : rej(new Error(`${cmd} failed (exit ${c})`))));
  });
}
