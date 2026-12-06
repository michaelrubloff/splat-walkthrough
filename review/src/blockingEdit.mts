import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Background, Vec3 } from "./film-types.ts";
import { literalOf } from "./page/color.ts";

export const NO_BACKGROUND_LINE_ERROR =
  "blocking.ts has no BACKGROUND line: this project was made before backgrounds";

export class BackgroundConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackgroundConflictError";
  }
}

const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
const sleepSync = (ms: number): void => {
  Atomics.wait(sleepBuf, 0, 0, ms);
};

const isIdentChar = (ch: string | undefined): boolean => ch !== undefined && /[\w$]/.test(ch);

const skipString = (source: string, start: number): number => {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (quote === "`" && ch === "$" && source[i + 1] === "{") {
      i = skipBalanced(source, i + 2, "}");
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    i += 1;
  }
  return source.length;
};

const skipBalanced = (source: string, start: number, closeChar: string): number => {
  let i = start;
  let depth = 1;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      i = nl < 0 ? source.length : nl + 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipString(source, i);
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === closeChar) depth -= 1;
    i += 1;
  }
  return i;
};

const EXPORT_BG_RE = /^export[ \t\r\n]+const[ \t\r\n]+BACKGROUND(?![\w$])/;

const findBackgroundStatement = (source: string): { start: number; end: number } | null => {
  let i = 0;
  let depth = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      i = nl < 0 ? source.length : nl + 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipString(source, i);
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }
    if (depth === 0 && ch === "e" && !isIdentChar(source[i - 1])) {
      const m = EXPORT_BG_RE.exec(source.slice(i));
      if (m) {
        const start = i;
        let j = i + m[0].length;
        let stmtDepth = 0;
        while (j < source.length) {
          const c = source[j];
          if (c === "/" && source[j + 1] === "/") {
            const nl = source.indexOf("\n", j + 2);
            j = nl < 0 ? source.length : nl + 1;
            continue;
          }
          if (c === "/" && source[j + 1] === "*") {
            const end = source.indexOf("*/", j + 2);
            j = end < 0 ? source.length : end + 2;
            continue;
          }
          if (c === "'" || c === '"' || c === "`") {
            j = skipString(source, j);
            continue;
          }
          if (c === "(" || c === "[" || c === "{") {
            stmtDepth += 1;
            j += 1;
            continue;
          }
          if (c === ")" || c === "]" || c === "}") {
            stmtDepth = Math.max(0, stmtDepth - 1);
            j += 1;
            continue;
          }
          if (stmtDepth === 0 && c === ";") {
            return { start, end: j + 1 };
          }
          j += 1;
        }
        throw new BackgroundConflictError("blocking.ts has an unterminated BACKGROUND statement");
      }
    }
    i += 1;
  }
  return null;
};

export const hasBackgroundStatement = (source: string): boolean => {
  try {
    return findBackgroundStatement(source) !== null;
  } catch {
    return false;
  }
};

export const setBackground = (source: string, bg: Background | null): string => {
  const span = findBackgroundStatement(source);
  if (!span) {
    throw new BackgroundConflictError(NO_BACKGROUND_LINE_ERROR);
  }
  const replacement = `export const BACKGROUND: Background | null = ${literalOf(bg)};`;
  return source.slice(0, span.start) + replacement + source.slice(span.end);
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const checkUnitVec3 = (v: unknown, label: string): Vec3 => {
  if (
    !Array.isArray(v) ||
    v.length !== 3 ||
    typeof v[0] !== "number" ||
    typeof v[1] !== "number" ||
    typeof v[2] !== "number" ||
    !Number.isFinite(v[0]) ||
    !Number.isFinite(v[1]) ||
    !Number.isFinite(v[2]) ||
    v[0] < 0 ||
    v[0] > 1 ||
    v[1] < 0 ||
    v[1] > 1 ||
    v[2] < 0 ||
    v[2] > 1
  ) {
    throw new Error(`${label} must be three finite numbers from 0 to 1`);
  }
  return [v[0], v[1], v[2]];
};

export const checkBackgroundValue = (raw: unknown): Background | null => {
  if (raw === null) return null;
  if (!isRecord(raw)) {
    throw new Error("background must be null, { color: [r, g, b] }, or { sky: { top, low } }");
  }
  const keys = Object.keys(raw);
  if (keys.length === 1 && keys[0] === "color") {
    return { color: checkUnitVec3(raw.color, "background.color") };
  }
  if (keys.length === 1 && keys[0] === "sky" && isRecord(raw.sky)) {
    const skyKeys = Object.keys(raw.sky);
    if (skyKeys.length === 2 && "top" in raw.sky && "low" in raw.sky) {
      return {
        sky: {
          top: checkUnitVec3(raw.sky.top, "background.sky.top"),
          low: checkUnitVec3(raw.sky.low, "background.sky.low"),
        },
      };
    }
  }
  throw new Error("background must be null, { color: [r, g, b] }, or { sky: { top, low } }");
};

export const checkBackgroundBody = (raw: unknown): Background | null => {
  if (!isRecord(raw)) {
    throw new Error("request body must be an object with background");
  }
  const keys = Object.keys(raw);
  if (keys.length !== 1 || keys[0] !== "background") {
    throw new Error("request body must contain only background");
  }
  return checkBackgroundValue(raw.background);
};

export const writeBlockingBackground = (
  projectDir: string,
  bg: Background | null,
  hooks?: { beforeRename?: () => void },
): void => {
  const blockingPath = resolve(projectDir, "src", "blocking.ts");
  let origStat;
  let origBytes: Buffer;
  try {
    origStat = statSync(blockingPath);
    origBytes = readFileSync(blockingPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      throw new BackgroundConflictError(NO_BACKGROUND_LINE_ERROR);
    }
    throw err;
  }

  const origText = origBytes.toString("utf8");
  const nextText = setBackground(origText, bg);
  const nextBytes = Buffer.from(nextText, "utf8");

  const tmp = join(
    dirname(blockingPath),
    `.blocking.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );

  const verifyUnchanged = (): void => {
    let curStat;
    let curBytes: Buffer;
    try {
      curStat = statSync(blockingPath);
      curBytes = readFileSync(blockingPath);
    } catch {
      throw new BackgroundConflictError("src/blocking.ts changed on disk while saving; try again");
    }
    if (
      curStat.size !== origStat.size ||
      curStat.mtimeMs !== origStat.mtimeMs ||
      !curBytes.equals(origBytes)
    ) {
      throw new BackgroundConflictError("src/blocking.ts changed on disk while saving; try again");
    }
  };

  try {
    writeFileSync(tmp, nextBytes);
    hooks?.beforeRename?.();
    const deadline = Date.now() + 500;
    while (true) {
      verifyUnchanged();
      try {
        renameSync(tmp, blockingPath);
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if ((code === "EPERM" || code === "EACCES" || code === "EBUSY") && Date.now() < deadline) {
          sleepSync(10);
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
};
