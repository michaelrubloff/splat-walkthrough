/** The tutorial's level list (tutorial/levels.json), read strictly. Node only: it runs before anything is installed. */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export const REPO = resolve(import.meta.dirname, "../..");
export const LEVELS_FILE = resolve(REPO, "tutorial/levels.json");

export type Scan = {
  name: string; page: string; file: string; splats: number; bytes: number; license: string; credit: string;
};
/** A word in a file of this repository: the feature a level teaches is there when both are. */
export type Need = { file: string; has: string };
export type Level = {
  id: string; title: string; teaches: string;
  page: string | null; // in tutorial/. null: not written yet
  needs: Need[];
  held?: string; // why the level is not offered yet, in one line
  effects?: Record<string, unknown>[]; // EFFECTS in the finished film
  look?: string; // the look in tutorial/looks that does the same
  fit?: Record<string, unknown>; // that look's fit in src/looks/looks.json
};
export type LevelState = "ready" | "held" | "needs-update";
export type Tutorial = { scan: Scan; levels: Level[] };

/** Text from outside, for a message: quoted, on one line, and cut. */
export function quote(value: string): string {
  const text = JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  return text.length <= 300 ? text.replaceAll("\\\\", "\\") : text.slice(0, 297) + '..."';
}

type Obj = Record<string, unknown>;
function fail(path: string, why: string): never {
  throw new Error(`levels.json ${path}: ${why}`);
}
function object(value: unknown, path: string, fields: string[], optional: string[] = []): Obj {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(path, "expected an object");
  for (const key of Object.keys(value)) {
    if (!fields.includes(key) && !optional.includes(key)) fail(path === "file" ? key : `${path}.${key}`, "unknown field");
  }
  for (const key of fields) if (!(key in value)) fail(`${path}.${key}`, "required field");
  return value as Obj;
}
function line(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim() || /[\r\n]/.test(value)) fail(path, "expected one line of text");
  return value;
}
function count(value: unknown, path: string) {
  if (!Number.isInteger(value) || Number(value) <= 0) fail(path, "expected a whole number");
}
/** A file inside `root`, or a failure. */
function inside(root: string, file: string, path: string): string {
  const full = resolve(root, file), rel = relative(root, full);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) fail(path, "expected a file inside the repository");
  return full;
}

export function readLevels(file = LEVELS_FILE): Tutorial {
  const data = object(JSON.parse(readFileSync(file, "utf8")), "file", ["format", "version", "scan", "levels"]);
  if (data.format !== "splat-walkthrough-tutorial") fail("format", "expected splat-walkthrough-tutorial");
  if (data.version !== 1) fail("version", "expected 1");
  const scan = object(data.scan, "scan", ["name", "page", "file", "splats", "bytes", "license", "credit"]);
  for (const key of ["name", "page", "file", "license", "credit"]) line(scan[key], "scan." + key);
  for (const key of ["splats", "bytes"]) count(scan[key], "scan." + key);
  if (!Array.isArray(data.levels)) fail("levels", "expected a list");
  const ids = new Set<string>();
  data.levels.forEach((item, i) => {
    const p = `levels[${i}]`;
    const level = object(item, p, ["id", "title", "teaches", "page", "needs"], ["held", "effects", "look", "fit"]);
    for (const key of ["id", "title", "teaches"]) line(level[key], `${p}.${key}`);
    if (!/^[a-z][a-z0-9-]*$/.test(level.id as string) || ids.has(level.id as string)) fail(p + ".id", "expected a new lowercase id");
    ids.add(level.id as string);
    if (level.page !== null) inside(REPO, line(level.page, p + ".page"), p + ".page");
    if (!Array.isArray(level.needs)) fail(p + ".needs", "expected a list");
    level.needs.forEach((entry, k) => {
      const q = `${p}.needs[${k}]`;
      const need = object(entry, q, ["file", "has"]);
      inside(REPO, line(need.file, q + ".file"), q + ".file");
      line(need.has, q + ".has");
    });
    if ("held" in level) line(level.held, p + ".held");
    if ("look" in level) line(level.look, p + ".look");
    if ("effects" in level && !Array.isArray(level.effects)) fail(p + ".effects", "expected a list");
    if ("fit" in level) object(level.fit, p + ".fit", [], ["when", "moments", "subject", "places", "set"]);
  });
  return data as unknown as Tutorial;
}

/** Worked out from the files, so a level opens by itself when its feature and its page arrive. */
export function levelState(level: Level, root = REPO): LevelState {
  if (level.held) return "held";
  if (!level.page || !existsSync(resolve(root, "tutorial", level.page))) return "needs-update";
  for (const { file, has } of level.needs) {
    const full = inside(root, file, "needs");
    if (!existsSync(full) || !readFileSync(full, "utf8").includes(has)) return "needs-update";
  }
  return "ready";
}
