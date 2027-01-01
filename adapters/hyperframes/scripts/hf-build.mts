// Run with: node scripts/hf-build.mts   (tools/hf_render.py runs it before every render)
// Builds the HyperFrames composition in hyperframes/: index.html (size, length and frame rate from the track),
// assets/app.js (src/hf/app.ts + the shared phone camera + the track, bundled) and assets/scene.ply (a hard link to
// public/scene.ply, re-made if that link has been pointed at another file: [ply-copy]). A film of several places
// (the track's `film`) gets a link for every place's file, under the names the track gives them. A screen's frames
// (public/screens/<name>/, tools/screenframes.py) are linked into assets/screens/ the same way. The licenses of the
// fonts inside app.js are copied to assets/fonts/, so they go where the folder goes.
//
//   --track <file>       the camera track to render; default tools/out/track.json (node scripts/export-track.mts)
//   --res <tier>         meter | preview | 1080p | 4K | 6K | 8K for the track's shape (default 1080p)
//   --width <px>         output width; height follows the track's shape (default 16:9) unless --height is given
//   --height <px>        output height; width follows the track's shape unless --width is given
//   --mode final|meter   final = the delivered look (default); meter = no exposure, sharpening or grain (previews)
//   --debug <k=v,...>    diagnostics (src/phone.ts EngineDebug), e.g. maxSh=0,clear=16711935,noDof=true; a JSON
//                        value passes as JSON, e.g. whitePlate={"at":{"u":1,"v":2,"y":0.1}} (scripts/debugOptions.ts)
//   --allow-software-gpu let the page draw on a software renderer instead of stopping ([hf-gpu])
//   --scan-workers <1..8>  decode PLY ranges in a shared worker pool. Omit for the regular stream.
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";
import { heightForWidth, parseShape, parseSizeTier, shapeSize, widthForHeight } from "../src/shape.ts";
import { parseDebugOptions } from "./debugOptions.ts";

const args = process.argv.slice(2);
const opt = (name: string, def?: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const root = resolve(import.meta.dirname, "..");
const trackPath = resolve(opt("--track", resolve(root, "tools/out/track.json"))!);
if (!existsSync(trackPath)) throw new Error(`${trackPath} not found: run node scripts/export-track.mts`);
const track = JSON.parse(readFileSync(trackPath, "utf8")) as {
  format: string;
  fps: number;
  frameCount: number;
  shape?: unknown;
  fx?: { items: { kind: string; shelter?: number }[] };
  film?: { places: { files: string[] }[] };
};
if (track.format !== "splat-walkthrough-track") throw new Error(`${trackPath} is not a camera track`);
const shape = parseShape(track.shape);
const resArg = opt("--res");
const wArg = opt("--width");
const hArg = opt("--height");
let width: number;
let height: number;
if (resArg) {
  if (wArg !== undefined || hArg !== undefined) throw new Error("pass either --res or --width/--height, not both");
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
  throw new Error(`invalid output size ${width}x${height}`);
}
const mode = opt("--mode", "final");
if (mode !== "final" && mode !== "meter") throw new Error("--mode is final or meter");
const debug = opt("--debug");
const debugOptions = parseDebugOptions(debug ?? "");
const workerCount = opt("--scan-workers");
if (args.some(arg => arg.startsWith("--scan-workers="))) {
  throw new Error("Use a space before the count, for example --scan-workers 4.");
}
if (args.includes("--scan-workers") &&
    (args.indexOf("--scan-workers") !== args.lastIndexOf("--scan-workers") || !/^[1-8]$/.test(workerCount ?? ""))) {
  throw new Error("Pass --scan-workers once with an integer from 1 to 8.");
}
const config = {
  width,
  height,
  mode,
  ply: "assets/scene.ply",
  ...(workerCount && { scanWorkers: Number(workerCount) }),
  ...(debug ? { debug: debugOptions } : {}),
  ...(args.includes("--allow-software-gpu") ? { allowSoftwareGpu: true } : {}),
};

const comp = resolve(root, "hyperframes");
// An output junction can redirect cleanup and bundle replacement into a source directory.
for (const sub of [".", "assets", "assets/screens", "assets/fonts"]) {
  const folder = resolve(comp, sub);
  const current = lstatSync(folder, { throwIfNoEntry: false });
  if (current && !current.isDirectory()) throw new Error(`Expected a plain output directory at ${folder}`);
}
mkdirSync(resolve(comp, "assets"), { recursive: true });

// the scan: one more hard link, so the composition folder is all HyperFrames has to serve
const same = (a: string, b: string) => {
  const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];
  return x.ino === y.ino && x.dev === y.dev;
};
const files = new Set(["scene.ply", ...(track.film?.places.flatMap((p) => p.files) ?? [])]);
for (const file of files) {
  if (/^(scan-worker|app)\.js$/i.test(file)) throw new Error(`"${file}" is reserved for the HyperFrames renderer`);
}
for (const file of files) {
  if (!/^[\w.-]+$/.test(file)) throw new Error(`"${file}": a place's file is a plain name in public/`);
  const ply = resolve(root, "public", file);
  const link = resolve(comp, "assets", file);
  if (!existsSync(ply) && file === "snow.ply") throw new Error("public/snow.ply is missing. Run tools/snowbuild.py --install.");
  if (!existsSync(ply)) throw new Error(`public/${file} is missing (new_scan.py and tools/addplace.py hard-link the captures)`);
  if (existsSync(link) && !same(ply, link)) unlinkSync(link);
  if (!existsSync(link)) linkSync(ply, link);
}

const air = resolve(root, "public/air.json");
const airLink = resolve(comp, "assets/air.json");
if (existsSync(airLink)) unlinkSync(airLink);
if (track.fx?.items.some(item => item.kind === "fog" || (item.kind === "snow" && item.shelter)) && existsSync(air)) linkSync(air, airLink);

// the screens' frames: assets/screens/ mirrors public/screens/, file by file (a frame extracted again is a new file)
const screens = resolve(root, "public/screens");
rmSync(resolve(comp, "assets/screens"), { recursive: true, force: true });
if (existsSync(screens)) {
  for (const name of readdirSync(screens, { withFileTypes: true })) {
    if (!name.isDirectory() || name.name.startsWith(".")) continue;
    mkdirSync(resolve(comp, "assets/screens", name.name), { recursive: true });
    for (const file of readdirSync(resolve(screens, name.name))) {
      linkSync(resolve(screens, name.name, file), resolve(comp, "assets/screens", name.name, file));
    }
  }
}

// Never write through an asset link, including on a rebuild from an older composition.
function replaceOutput(file: string, bytes: Uint8Array | string) {
  if (existsSync(file)) unlinkSync(file);
  writeFileSync(file, bytes, { flag: "wx" });
}
const workerFile = resolve(comp, "assets/scan-worker.js");
const worker = workerCount ? await build({
    entryPoints: [resolve(root, "src/plyWorker.ts")],
    bundle: true, format: "esm", target: "es2022", write: false, logLevel: "warning",
  }) : undefined;
const app = await build({
  entryPoints: [resolve(root, "src/hf/app.ts")],
  bundle: true,
  format: "iife",
  target: "es2022",
  alias: { "splat-track": trackPath },
  loader: { ".woff2": "dataurl" }, // src/fonts/: inside the page, so a render needs no network
  outfile: resolve(comp, "assets/app.js"),
  write: false,
  logLevel: "warning",
});
if (worker) replaceOutput(workerFile, worker.outputFiles[0].contents);
else if (existsSync(workerFile)) unlinkSync(workerFile);
replaceOutput(resolve(comp, "assets/app.js"), app.outputFiles[0].contents);

// the fonts inside app.js may only be passed on with their copyright notices and license texts
const licenses = resolve(root, "src/fonts");
mkdirSync(resolve(comp, "assets/fonts"), { recursive: true });
for (const file of readdirSync(licenses)) {
  if (file === "NOTICE.md" || /^OFL-.+\.txt$/.test(file)) replaceOutput(resolve(comp, "assets/fonts", file), readFileSync(resolve(licenses, file)));
}

// Film time is frame / fps; the composition is exactly as long as the track.
const duration = track.frameCount / track.fps;
replaceOutput(
  resolve(comp, "index.html"),
  `<!doctype html>
<!-- generated by scripts/hf-build.mts: do not edit -->
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Splat walkthrough</title>
    <style>
      html, body { margin: 0; padding: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: #000; }
      #root { position: relative; width: ${width}px; height: ${height}px; background: #000; overflow: hidden; }
      #stage { position: absolute; inset: 0; }
      #stage canvas { display: block; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="root" data-width="${width}" data-height="${height}" data-start="0" data-duration="${duration}" data-fps="${track.fps}">
      <div id="stage"></div>
    </div>
    <script>
      // no GSAP timeline: the canvas is drawn from hf-seek events (src/hf/app.ts)
      window.__timelines = window.__timelines || {};
      window.__SPLAT__ = ${JSON.stringify(config)};
    </script>
    <script src="assets/app.js"></script>
  </body>
</html>
`,
);
console.log(`hyperframes/: ${track.frameCount} frames (${duration.toFixed(3)} s at ${track.fps} fps), ${width}x${height}, ${mode}`);
