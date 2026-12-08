import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { NewNote } from "../src/notes.mts";

export const TEST_PROJECT: string | undefined = process.env.REVIEW_TEST_PROJECT || undefined;
export const TEST_GLIDE: string | undefined = process.env.REVIEW_TEST_GLIDE || undefined;

export const SAMPLE_NOTE: NewNote = {
  t: 13.4,
  frame: 402,
  text: "look left sooner",
  where: { u: -2.1, v: 5.2, y: 3.4, place: 0, world: [4.1, 3.4, -7.7] },
  looking: { yawDeg: 172, pitchDeg: -8, target: "below" },
  active: { walk: "walk 1.50 m/s", effects: ["snow"], graphics: ["ticker"], speed: 1.5 },
  point: { u: 1.6, v: 5.3, y: 1.0, world: [1.2, 1.0, -3.3] },
  background: null,
};

const LINK_DIRS = new Set(["node_modules", "public"]);
const SKIP_DIRS = new Set(["out", "hyperframes", "tts"]);

/** Remove a tempProject copy without ever following junctions or symlinks into the donor project. */
export const removeTempProject = (dir: string): void => {
  if (!existsSync(dir)) return;
  const st = lstatSync(dir);
  if (st.isSymbolicLink()) {
    unlinkSync(dir);
    return;
  }
  if (!st.isDirectory()) {
    unlinkSync(dir);
    return;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink() || lstatSync(full).isSymbolicLink()) {
      unlinkSync(full);
    } else if (entry.isDirectory()) {
      removeTempProject(full);
    } else {
      unlinkSync(full);
    }
  }
  rmdirSync(dir);
};

const validateDrop = (dest: string, drop: string[]): string[] => {
  const root = resolve(dest);
  const targets: string[] = [];
  for (const rel of drop) {
    const target = resolve(root, rel);
    const fromRoot = relative(root, target);
    if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
      throw new Error(`tempProject: drop path escapes copy: ${rel}`);
    }
    const firstSeg = fromRoot.split(/[\\/]/)[0];
    const key = process.platform === "win32" ? firstSeg.toLowerCase() : firstSeg;
    if (LINK_DIRS.has(key)) {
      throw new Error(`tempProject: drop cannot touch linked directory ${firstSeg}: ${rel}`);
    }
    targets.push(target);
  }
  return targets;
};

/**
 * Make a cheap working copy of a project: everything is copied except node_modules and public
 * (directory junctions to the original's) and out/, hyperframes/, tts/ and .venv* (left out).
 */
export const tempProject = (
  from: string,
  opts?: { name?: string; into?: string; drop?: string[] },
): string => {
  const srcRoot = resolve(from);
  const parent = opts?.into ? resolve(opts.into) : tmpdir();
  mkdirSync(parent, { recursive: true });

  let dest: string;
  if (opts?.name && opts?.into) {
    dest = join(parent, opts.name);
    if (existsSync(dest)) {
      throw new Error(`tempProject: destination already exists: ${dest}`);
    }
    mkdirSync(dest, { recursive: true });
  } else {
    const prefix = opts?.name ? `${opts.name}-` : "review-proj-";
    dest = mkdtempSync(join(parent, prefix));
  }

  try {
    const dropTargets = validateDrop(dest, opts?.drop ?? []);

    for (const entry of readdirSync(srcRoot, { withFileTypes: true })) {
      const name = entry.name;
      if (SKIP_DIRS.has(name) || name.startsWith(".venv")) continue;
      const srcPath = join(srcRoot, name);
      const destPath = join(dest, name);
      if (LINK_DIRS.has(name)) {
        symlinkSync(srcPath, destPath, "junction");
      } else if (entry.isSymbolicLink()) {
        continue;
      } else if (entry.isDirectory()) {
        cpSync(srcPath, destPath, { recursive: true, verbatimSymlinks: true });
      } else {
        cpSync(srcPath, destPath);
      }
    }

    for (const target of dropTargets) {
      if (existsSync(target)) removeTempProject(target);
    }
  } catch (err) {
    removeTempProject(dest);
    throw err;
  }

  return dest;
};

const isMain = (() => {
  if (!process.argv[1]) return false;
  const a = resolve(process.argv[1]);
  const b = resolve(fileURLToPath(import.meta.url));
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
})();

if (isMain) {
  const [project, name, into] = process.argv.slice(2);
  if (!project || !name) {
    console.error("usage: node review/test/helpers.mts <project> <name> [parent folder]");
    process.exit(1);
  }
  const dir = tempProject(project, into ? { name, into } : { name });
  console.log(dir);
}
