/**
 * Make the tutorial's project: the same files tools/new_scan.py makes for Remotion, with the tutorial's film in them.
 * tools/tests/test_tutorial_start.py holds the two to the same list. Node only, so nothing has to be installed first.
 */
import {
  closeSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync,
  readSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { quote, REPO, type Scan } from "./levels.mts";

export const PROJECT_NAME = "queensboro-tutorial";
const MARK = "tutorial: " + PROJECT_NAME;

/** A plain reason to stop, for one line on the screen. */
export class Refusal extends Error {}

// The lists of tools/project_files.py.
const TOP_LEVEL = ["package.json", "package-lock.json", "remotion.config.ts", "tsconfig.json", "eslint.config.mjs",
  ".prettierrc", ".gitignore", ".puppeteerrc.cjs", "TOOLS.md", "ENGINE.md"];
const SCRIPTS = [".py", ".ps1"];
const TREES: [string, string[] | null, string[]][] = [
  ["src", null, ["generated"]],
  ["scripts", null, []],
  ["tools", [...SCRIPTS, ".json"], ["out", "__pycache__", "morphlab-parity", "morphlab-stills"]],
  ["vendor", null, []],
];
const STALE_TOOLS = ["tools/youtube.ps1", "tools/finish.ps1"];
const PACKAGE_NAMES: [string, number][] = [["package.json", 1], ["package-lock.json", 2]];
// The placeholders of tools/new_scan.py.
const GENERATED: Record<string, string> = {
  "exposure.json": '{"ev":[],"wb":[]}',
  "survey.json": "[]",
  "afdepth.json": '{"fps":30,"frames":0,"checksum":0,"depth":[]}',
  "floor.json": '{"res":0.05,"x0":0,"z0":0,"nx":0,"nz":0,"h":[]}',
  "floors.json": "[]",
};

function copyStarter(from: string, to: string) {
  for (const name of TOP_LEVEL) if (existsSync(join(from, name))) copyFileSync(join(from, name), join(to, name));
  for (const [tree, kinds, skip] of TREES) {
    const walk = (dir: string) => {
      mkdirSync(join(to, relative(from, dir)), { recursive: true });
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = join(dir, entry.name), rel = relative(from, file);
        if (entry.isDirectory()) {
          if (!skip.includes(entry.name)) walk(file);
        } else if (!STALE_TOOLS.includes(rel.replaceAll("\\", "/")) && (!kinds || kinds.includes(extname(entry.name).toLowerCase()))) {
          copyFileSync(file, join(to, rel));
        }
      }
    };
    if (existsSync(join(from, tree))) walk(join(from, tree));
  }
}

const HEADER_BYTES = 64 * 1024;
/** Is this the tutorial's scan? Reads the first 64 KiB at most. Throws a Refusal that says what is wrong. */
export function checkScan(file: string, scan: Scan) {
  const get = `Get ${scan.file}, from ${scan.page}`;
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat) throw new Refusal(`There is no file at ${quote(file)}.`);
  if (!stat.isFile()) throw new Refusal(`${quote(file)} is a folder. Give the scan file itself.`);
  const buffer = Buffer.alloc(Math.min(HEADER_BYTES, stat.size));
  const fd = openSync(file, "r");
  try { readSync(fd, buffer, 0, buffer.length, 0); } finally { closeSync(fd); }
  const text = buffer.toString("latin1");
  const end = /\r?\nend_header\r?\n/.exec(text);
  if (!/^ply\r?\n/.test(text) || !end) throw new Refusal(`${quote(file)} is not a PLY scan. ${get}`);
  const header = text.slice(0, end.index);
  const splats = Number(/^element vertex (\d+)\s*$/m.exec(header)?.[1]);
  const fields = [...header.matchAll(/^property (\w+) (\w+)\s*$/gm)];
  if (!/^format binary_little_endian /m.test(header) || !["x", "y", "z", "f_dc_0", "opacity"].every(n => fields.some(f => f[2] === n))) {
    throw new Refusal(`${quote(file)} is a compressed copy. The tutorial needs the original. ${get}`);
  }
  if (splats !== scan.splats) {
    throw new Refusal(`This is not the tutorial's scan: it holds ${splats || "no"} splats, not ${scan.splats}. ${get}. ` +
      "For a scan of your own, start with README.md, \"Quick start\".");
  }
  // Every field of a standard scan is a 4-byte float. Other layouts are not measured here.
  const bytes = end.index + end[0].length + splats * fields.length * 4;
  if (fields.every(f => f[1] === "float") && stat.size < bytes) {
    throw new Refusal(`${quote(file)} is not complete: ${stat.size} of ${bytes} bytes. Download it again.`);
  }
}

/** The tutorial's folder in `folder` if it is there, undefined if the name is free, a Refusal if it is something else. */
export function existingProject(folder: string): string | undefined {
  const dir = join(resolve(folder), PROJECT_NAME);
  if (!lstatSync(dir, { throwIfNoEntry: false })) return undefined;
  const mark = join(dir, ".forked_from");
  if (existsSync(mark) && readFileSync(mark, "utf8").split(/\r?\n/).includes(MARK) && existsSync(join(dir, "src/motion.ts"))) return dir;
  throw new Refusal(`${quote(dir)} is there and is not the tutorial's folder. Choose another place with --folder.`);
}

const HOW = "The project links the scan and does not copy it. Put both on one drive that has hard links (NTFS, APFS or " +
  "ext4, not exFAT or FAT32): use --folder <a folder on the scan's drive>, or copy the scan to the other drive and give that copy as --scan.";

/** Can a project in `folder` link the scan? */
export function checkFolder(scan: string, folder: string) {
  const stat = statSync(folder, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isDirectory()) throw new Refusal(`There is no folder at ${quote(folder)}. Make it first.`);
  if (stat.dev !== statSync(scan, { bigint: true }).dev) throw new Refusal(`The scan and ${quote(folder)} are on different drives. ${HOW}`);
}

const short = (json: string) => json.replace(/\[\s+([-\d.eE+,\s]+?)\s+\]/g, (_, n: string) => `[${n.replace(/\s+/g, " ")}]`);

/** Remove a half-made folder of ours. Links go first, so that nothing behind them can be reached. */
function removeMade(dir: string) {
  for (const link of ["node_modules/three", "public/scene.ply"]) {
    if (lstatSync(join(dir, link), { throwIfNoEntry: false })) unlinkSync(join(dir, link));
  }
  rmSync(dir, { recursive: true, force: true });
}

/** Another program (a virus scanner) can hold a new folder for a moment on Windows. */
function rename(from: string, to: string) {
  for (let tries = 0; ; tries++) {
    try { return renameSync(from, to); } catch (error) {
      if (tries >= 20 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

/** Make <folder>/queensboro-tutorial and return its path. It appears whole or not at all, and never over another folder. */
export function makeProject({ scan, folder, now = new Date() }: { scan: string; folder: string; now?: Date }): string {
  const source = resolve(scan), parent = resolve(folder), dest = join(parent, PROJECT_NAME);
  if (lstatSync(dest, { throwIfNoEntry: false })) throw new Refusal(`${quote(dest)} is already there.`);
  checkFolder(source, parent);
  const made = mkdtempSync(join(parent, PROJECT_NAME + ".making-"));
  try {
    mkdirSync(join(made, "public"));
    try { linkSync(source, join(made, "public/scene.ply")); } catch (error) {
      throw new Refusal(`The scan could not be linked into ${quote(parent)} (${(error as NodeJS.ErrnoException).code}). ${HOW}`);
    }
    copyStarter(join(REPO, "core"), made);
    copyStarter(join(REPO, "adapters/remotion"), made);
    for (const [name, times] of PACKAGE_NAMES) {
      let left = times;
      const file = join(made, name);
      writeFileSync(file, readFileSync(file, "utf8").replace(/"name": "[^"]*"/g, m => left-- > 0 ? `"name": "${PROJECT_NAME}"` : m));
    }
    mkdirSync(join(made, "src/generated"));
    for (const [name, text] of Object.entries(GENERATED)) writeFileSync(join(made, "src/generated", name), text);
    for (const dir of ["tools/out", "out"]) mkdirSync(join(made, dir), { recursive: true });

    copyFileSync(join(REPO, "tutorial/film/blocking.ts"), join(made, "src/blocking.ts"));
    const scene = JSON.parse(readFileSync(join(REPO, "tutorial/film/scene.json"), "utf8"));
    writeFileSync(join(made, "src/scene.json"), short(JSON.stringify({ ply: source.replaceAll("\\", "/"), ...scene }, null, 2)) + "\n");
    writeFileSync(join(made, ".forked_from"), `${join(REPO, "core")}\n${now.toISOString().slice(0, 19)}\nengine: remotion\n${MARK}\n`);
    const day = now.toISOString().slice(0, 10);
    writeFileSync(join(made, "README.md"), `# ${PROJECT_NAME}: the tutorial's practice film (Remotion)

Made on ${day} by \`tutorial/start.mjs\` of the splat-walkthrough skill (\`${REPO.replaceAll("\\", "/")}\`).
The lessons are in that folder: \`tutorial/README.md\`.

- The scan is Queensboro Plaza, CC BY-NC: credit its author, no commercial use. A film made from it follows the same terms.
- \`src/blocking.ts\` is the film. The levels change \`EFFECTS\` and \`BACKGROUND\` in it.
- Delete this folder when you are done. Your downloaded scan stays where it is.
`);
    writeFileSync(join(made, "STATE.md"), `# ${PROJECT_NAME}: where this project stands
Updated: ${day}, after: the tutorial's project was made

- This is a practice film. The survey and the walk are done, so skip Stages 1 and 2.
- Next step: the level the person chose in the skill's \`tutorial/README.md\`
- To render a video: \`tools/setup.py\`, then \`tools/deps.py install <this folder>\`, then \`ENGINE.md\`
`);
    // The project's own checks (scripts/fxcheck.mts, scripts/export-look.mts) need this one package. tools/deps.py
    // replaces links with the engine's packages when the person goes on to a video.
    mkdirSync(join(made, "node_modules"));
    symlinkSync(join(REPO, "review/node_modules/three"), join(made, "node_modules/three"), "junction");
    if (lstatSync(dest, { throwIfNoEntry: false })) throw new Refusal(`${quote(dest)} is already there.`);
    rename(made, dest);
  } catch (error) {
    removeMade(made);
    throw error;
  }
  return dest;
}
