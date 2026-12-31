/**
 * review.mts pack: write a folder that shows one film in a browser, with a fixed set of looks and no editing.
 * It needs no server code of ours. This writes a folder and stops: nothing is uploaded.
 */
import { createHash } from "node:crypto";
import {
  closeSync, copyFileSync, createReadStream, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync,
  realpathSync, rmdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { constants, gunzipSync } from "node:zlib";
import { quoted } from "../../core/src/look.ts";
import type { FxItem } from "../../core/src/track.ts";
import { createPageBuild, pagePackage, reviewEngineKind } from "./build.mts";
import { buildFilm, readProjectPhone, renameWithRetry } from "./film.mts";
import type { FilmDoc, FilmLook } from "./film-types.ts";
import type { StandFilm } from "./page/stand/standState.ts";

/** A plain reason not to pack. */
export class PackError extends Error {}

export type PackOptions = {
  project: string; out: string; credit: string; license: string;
  scan?: string; looks?: string[]; title?: string; say?: (line: string) => void;
};

const REPO = resolve(import.meta.dirname, "../..");
const STAND = resolve(import.meta.dirname, "page/stand");
const SYNC = "This project has an older engine. Run tools/engine_sync.py on it, then pack again.";
// Everything these effects need is in film.json. Add a kind here once that is true of it.
const KINDS: FxItem["kind"][] = ["dissolve", "scan", "night", "snow", "unroll", "ripple", "pattern"];

function checkEffects(fx: FilmDoc["track"]["fx"], lookId?: string) {
  for (const { kind } of fx?.items ?? []) {
    if (KINDS.includes(kind)) continue;
    const where = lookId === undefined ? "This film" : `Look ${lookId}`;
    const hint = lookId === undefined ? "" : " Use --looks to list only the looks you want to keep and leave this look out.";
    throw new PackError(`${where} uses ${quoted(kind)}, which a pack cannot show yet.${hint}`);
  }
}

/**
 * The film as a pack ships it, named field by field: a new field of the film document stays at home until it is
 * added here. The project's name, subjects, labels, notes, drafts, paths and versions are left out.
 */
export function standFilm(film: FilmDoc, looks: FilmLook[], scanFile: string): StandFilm {
  const { track, move, background, supports, fxKey, fxWindows } = film, places = track.film?.places;
  if (film.project.engine === "playcanvas") throw new PackError("A PlayCanvas project draws its own picture, which a pack cannot show.");
  if (!film.values || !supports.sky) throw new PackError(SYNC);
  const added = places?.find(p => p.added?.length)?.added?.[0];
  if (added) throw new PackError(`This film has the added file ${quoted(added)}. The viewer pack cannot show built snow yet.`);
  if (film.values.graphics.length) throw new PackError("This film has graphics, which a pack cannot show yet.");
  if (track.film?.portals.length) throw new PackError("This film has a portal, which a pack cannot show yet.");
  if (places && places.length > 1) throw new PackError("This film has several places. A pack shows one place.");
  checkEffects(track.fx);
  for (const look of looks) {
    if (look.repaint) throw new PackError("A local repaint needs the original survey PLY. Omit that look from the pack.");
    checkEffects(look.fx, look.id);
  }
  const sky = places?.[0].files[1];
  if (sky !== undefined && extname(sky).toLowerCase() !== ".ply") throw new PackError(`The film's sky ${quoted(sky)} is not a PLY, which a pack cannot show yet.`);
  const { scale, flipX, rot, floor, position, quat, matrix } = track.scene;
  return {
    format: "splat-walkthrough-stand", version: 1, move, background, supports: { background: supports.background, sky: true },
    fxKey, ...(fxWindows && { fxWindows }), durationS: film.timeline.durationS,
    track: {
      format: track.format, version: track.version, source: "", conventions: "", fps: track.fps, frameCount: track.frameCount,
      ...(track.shape && { shape: track.shape }), ...(track.size && { size: track.size }),
      checksum: track.checksum, focusSource: "", camera: track.camera, qTab: track.qTab,
      scene: { scale, flipX, rot, floor, position, quat, matrix },
      ...(track.film && places && { film: {
        far: track.film.far, extSplats: track.film.extSplats, portals: [], look: null,
        places: places.map(p => ({ name: "place", files: p.files.map((_, i) => i ? "sky.ply" : scanFile), matrix: p.matrix })),
      } }),
      ...(track.fx && { fx: track.fx }), ...(track.background && { background: track.background }),
      frames: track.frames.map(f => ({
        frame: f.frame, pos: f.pos, quat: f.quat, focus: f.focus, pupilMm: f.pupilMm, qTab: f.qTab, ev: f.ev, wb: f.wb,
        ...(f.t !== undefined && { t: f.t }),
      })),
    },
    looks: looks.map(({ id, name, note, fx, fxWindows, background, fxKey }) => ({
      id, name, ...(note !== undefined && { note }), ...(fx && { fx }), ...(fxWindows && { fxWindows }), background, fxKey,
    })),
  };
}

/** The splat count in a scan's header: a PLY, or an SPZ (packed whole, or version 4 with a plain header). */
export async function scanSplats(file: string): Promise<number> {
  const buffer = Buffer.alloc(Math.min(64 * 1024, statSync(file).size));
  const fd = openSync(file, "r");
  try { readSync(fd, buffer, 0, buffer.length, 0); } finally { closeSync(fd); }
  if (extname(file).toLowerCase() === ".ply") {
    const text = buffer.toString("latin1"), end = text.search(/\r?\nend_header\r?\n/);
    const count = Number(/^element vertex (\d+)\s*$/m.exec(text.slice(0, Math.max(0, end)))?.[1]);
    if (text.startsWith("ply") && count > 0) return count;
  } else if (extname(file).toLowerCase() === ".spz") {
    let head = buffer;
    // The first bytes are enough, so let the unpacker stop early.
    try { if (buffer[0] === 0x1f) head = gunzipSync(buffer, { finishFlush: constants.Z_SYNC_FLUSH }); } catch { head = Buffer.alloc(0); }
    if (head.length >= 12 && head.readUInt32LE(0) === 0x5053474e && head.readUInt32LE(8) > 0) return head.readUInt32LE(8);
  }
  throw new PackError(`${quoted(basename(file))} is not a PLY or SPZ scan.`);
}

const oneLine = (value: string | undefined, name: string) => {
  if (!value?.trim()) throw new PackError(`${name} "<text>" is required. A scan's credit and license travel with it.`);
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(value) || value.length > 300) throw new PackError(`${name} needs one line of at most 300 characters.`);
  return value.trim();
};
const within = (root: string, file: string) => {
  const rel = relative(root, file);
  return !rel || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
};
const sha256 = async (file: string) => {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })) hash.update(part);
  return hash.digest("hex");
};
const text = (file: string) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const version = (root: string): string => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

function licenses(three: string, radix: string, credit: string, license: string) {
  const morphlab = text(join(REPO, "core/src/morphlab/modes.ts")).split("\n");
  const part = (title: string, body: string) => `${"=".repeat(78)}\n${title}\n${"=".repeat(78)}\n\n${body.trim()}\n`;
  return [
    part("The scan", `${credit}\nLicense: ${license}`),
    part("splat-walkthrough", text(join(REPO, "NOTICE")) + "\n" + text(join(REPO, "LICENSE"))),
    part("three.js", text(join(three, "LICENSE"))),
    part("Radix", text(join(radix, "LICENSE")) + "\n" + text(join(radix, "dist/THIRD_PARTY_NOTICES.txt"))),
    part("Morph Lab", morphlab.slice(0, morphlab.findIndex(l => !l.startsWith("//"))).map(l => l.replace(/^\/\/ ?/, "")).join("\n")),
  ].join("\n");
}

/** Share the disk space where the drive can, else copy. */
function put(from: string, to: string) {
  const source = realpathSync.native(from);
  try { linkSync(source, to); } catch { copyFileSync(source, to); }
}

export async function packProject(o: PackOptions): Promise<string> {
  const say = o.say ?? (line => console.log(line));
  const credit = oneLine(o.credit, "--credit"), license = oneLine(o.license, "--license"), title = oneLine(o.title ?? "Splat walkthrough", "--title");
  const out = resolve(o.out), parent = dirname(out);
  if (!existsSync(join(o.project, "src/motion.ts"))) throw new PackError(`${quoted(o.project)} is not a film project.`);
  // A link, or a short Windows name, is another path to the same folder. Work with the real one.
  const root = realpathSync.native(resolve(o.project));
  if (!existsSync(parent)) throw new PackError(`There is no folder at ${quoted(parent)}. Make it first.`);
  if (within(root, join(realpathSync.native(parent), basename(out)))) throw new PackError("--out is inside the project. Choose a folder outside it.");
  if (existsSync(out) && (!statSync(out).isDirectory() || readdirSync(out).length)) throw new PackError(`${quoted(o.out)} is not empty. Choose a new folder.`);
  if (reviewEngineKind(root) !== "radix" || !/export function replaceEffects\b/.test(readProjectPhone(root).source)) throw new PackError(SYNC);
  const own = join(root, "public/scene.ply"), scan = o.scan === undefined ? own : resolve(o.scan);
  if (!existsSync(scan)) throw new PackError(`There is no file at ${quoted(scan)}.`);
  const splats = await scanSplats(scan), scanFile = "scene" + extname(scan).toLowerCase();
  if (scan !== own && existsSync(own)) {
    const full = await scanSplats(own);
    if (full !== splats) say(`The file given holds ${splats} splats and the project's scan ${full}. That is right for a cut-down copy. The walk does not fit another scan.`);
  }

  const film = await buildFilm(root), all = film.looks ?? [];
  for (const id of o.looks ?? []) if (!all.some(l => l.id === id)) throw new PackError(`The film has no look ${quoted(id)}. It has: ${all.map(l => l.id).join(", ") || "none"}.`);
  const looks = all.filter(look => {
    if (o.looks && !o.looks.includes(look.id)) return false;
    if (look.problem) say(`Look ${look.id} is left out: ${look.problem.split(/\r?\n/)[0]}`);
    return !look.problem;
  });
  const stand = standFilm(film, looks, scanFile), sky = film.track.film?.places[0].files[1];

  const made = mkdtempSync(join(parent, basename(out) + ".making-"));
  try {
    const page = await createPageBuild(root, "stand");
    try {
      const { js, worker } = await page.rebuild();
      writeFileSync(join(made, "viewer.js"), js);
      if (worker && scanFile.endsWith(".ply")) writeFileSync(join(made, "scan-worker.js"), worker.js);
    } finally {
      await page.dispose();
    }
    for (const [from, to] of [[join(STAND, "index.html"), "index.html"], [join(STAND, "stand.css"), "viewer.css"], [join(import.meta.dirname, "serve.mjs"), "serve.mjs"]]) {
      writeFileSync(join(made, to), text(from));
    }
    writeFileSync(join(made, "film.json"), JSON.stringify(stand));
    const three = pagePackage("three", root), radix = pagePackage("@sparkjsdev/radix", root);
    writeFileSync(join(made, "LICENSES.txt"), licenses(three, radix, credit, license));
    mkdirSync(join(made, "scan"));
    put(scan, join(made, "scan", scanFile));
    if (sky) put(join(root, "public", sky), join(made, "scan/sky.ply"));

    const names = [...readdirSync(made).filter(n => n !== "scan"), ...readdirSync(join(made, "scan")).map(n => "scan/" + n)].sort();
    const files: Record<string, { bytes: number; sha256: string }> = {};
    for (const name of names) {
      const { size } = statSync(join(made, name));
      files[name] = { bytes: size, sha256: await sha256(join(made, name)) };
      if (size > 100e6) say(`${name} is ${Math.round(size / 1e6)} MB. Many web hosts refuse files over 100 MB.`);
    }
    writeFileSync(join(made, "pack.json"), JSON.stringify({
      format: "splat-walkthrough-pack", version: 1, title, credit, license,
      scan: { file: scanFile, splats }, renderer: { three: version(three), radix: version(radix) }, files,
    }, null, 2) + "\n");
    if (existsSync(out)) rmdirSync(out); // It is empty. rmdir refuses anything else.
    renameWithRetry(made, out);
  } catch (error) {
    rmSync(made, { recursive: true, force: true }); // Our own new folder: plain files and hard links only.
    throw error;
  }
  say(`Packed ${stand.track.frames.length} frames and ${looks.length} look${looks.length === 1 ? "" : "s"} into ${out}`);
  return out;
}

export async function runPack(args: string[]) {
  const values: Record<string, string> = {};
  let project: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (["--out", "--credit", "--license", "--scan", "--looks", "--title"].includes(key)) {
      const value = args[++i];
      if (value === undefined || value.startsWith("--")) throw new PackError(`${key} needs a value.`);
      values[key.slice(2)] = value;
    } else if (key.startsWith("-") || project !== undefined) throw new PackError(`Unexpected argument ${quoted(key)}.`);
    else project = key;
  }
  if (!values.out) throw new PackError("--out <new folder> is required.");
  const out = await packProject({
    project: project ?? process.cwd(), out: values.out, credit: values.credit, license: values.license,
    scan: values.scan, title: values.title, looks: values.looks?.split(",").map(s => s.trim()).filter(Boolean),
  });
  console.log(`See it on this computer: node "${join(out, "serve.mjs")}"\nNothing was uploaded. The folder holds the scan, so its license applies to the folder too.`);
}
