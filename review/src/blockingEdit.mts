import { createRequire } from "node:module";
import { SHAPE_LIST, type Shape } from "../../core/src/shape.ts";
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Background, Vec3 } from "./film-types.ts";
import { literalOf } from "./page/color.ts";

export const NO_BACKGROUND_LINE_ERROR =
  "blocking.ts has no BACKGROUND line: this project was made before backgrounds";

export const UNSAFE_BACKGROUND_EDIT_ERROR =
  "blocking.ts: the BACKGROUND line could not be changed safely; edit it by hand";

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
const isIdentStart = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z_$]/.test(ch);

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "instanceof",
  "typeof",
  "void",
  "delete",
  "new",
  "yield",
  "await",
  "else",
  "do",
]);

const STATEMENT_START_KEYWORDS = new Set([
  "export",
  "import",
  "const",
  "let",
  "var",
  "function",
  "class",
  "type",
  "interface",
  "enum",
  "declare",
  "if",
  "for",
  "while",
  "switch",
  "try",
  "return",
  "throw",
  "do",
]);

const CONTINUATION_AFTER_NEWLINE = new Set([".", "?", ":", "|", "&", ",", "+", "-", "*", "/", "="]);

const EXPECTING_VALUE_TOKENS = new Set([
  "=",
  ":",
  "|",
  "&",
  "?",
  ",",
  "+",
  "-",
  "*",
  "/",
  "as",
  "satisfies",
]);

const canStartRegexAfter = (prevToken: string): boolean => {
  if (prevToken === "") return true;
  if (REGEX_PRECEDING_KEYWORDS.has(prevToken)) return true;
  const last = prevToken[prevToken.length - 1];
  return "(=[,;:!&|?{}~+-*%<>^".includes(last);
};

const skipRegexLiteral = (source: string, start: number): number => {
  let i = start + 1;
  let inClass = false;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      // Unterminated regex literal; stop before newline so scanning stays bounded.
      return i;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      i += 1;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      i += 1;
      continue;
    }
    if (ch === "/") {
      i += 1;
      while (i < source.length && /[a-zA-Z]/.test(source[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return source.length;
};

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
  let prevToken = "{";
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
    if (ch === "/" && canStartRegexAfter(prevToken)) {
      i = skipRegexLiteral(source, i);
      prevToken = "regex";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipString(source, i);
      prevToken = "str";
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (ch === "{") {
      depth += 1;
      prevToken = "{";
      i += 1;
      continue;
    }
    if (ch === closeChar) {
      depth -= 1;
      prevToken = closeChar;
      i += 1;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < source.length && isIdentChar(source[end])) end += 1;
      prevToken = source.slice(i, end);
      i = end;
      continue;
    }
    prevToken = ch;
    i += 1;
  }
  return i;
};

const isAtLineStart = (source: string, pos: number): boolean => {
  let k = pos - 1;
  while (k >= 0 && (source[k] === " " || source[k] === "\t")) {
    k -= 1;
  }
  if (k < 0) return true;
  if (k === 0 && source[0] === "\uFEFF") return true;
  return source[k] === "\n" || source[k] === "\r";
};

const readWordAt = (source: string, pos: number): string => {
  if (!isIdentStart(source[pos])) return "";
  let end = pos + 1;
  while (end < source.length && isIdentChar(source[end])) end += 1;
  return source.slice(pos, end);
};

const skipTrivia = (source: string, start: number): number => {
  let i = start;
  while (i < source.length) {
    const ch = source[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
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
    break;
  }
  return i;
};

const EXPORT_BG_RE = /^export[ \t\r\n]+const[ \t\r\n]+BACKGROUND(?![\w$])/;

const findBackgroundStatement = (source: string): { start: number; end: number } | null => {
  let i = 0;
  let depth = 0;
  let prevToken = "";
  while (i < source.length) {
    const ch = source[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\uFEFF") {
      i += 1;
      continue;
    }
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
    if (ch === "/" && canStartRegexAfter(prevToken)) {
      i = skipRegexLiteral(source, i);
      prevToken = "regex";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipString(source, i);
      prevToken = "str";
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
      prevToken = ch;
      i += 1;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
      prevToken = ch;
      i += 1;
      continue;
    }
    if (depth === 0 && ch === "e" && !isIdentChar(source[i - 1])) {
      const m = EXPORT_BG_RE.exec(source.slice(i));
      if (m) {
        if (!isAtLineStart(source, i)) {
          throw new BackgroundConflictError(UNSAFE_BACKGROUND_EDIT_ERROR);
        }
        const start = i;
        let j = i + m[0].length;
        let stmtDepth = 0;
        let stmtPrevToken = "BACKGROUND";
        let sawNewlineAtZero = false;

        while (j < source.length) {
          const c = source[j];
          if (c === " " || c === "\t") {
            j += 1;
            continue;
          }
          if (c === "\r" || c === "\n") {
            if (stmtDepth === 0) sawNewlineAtZero = true;
            j += 1;
            continue;
          }
          if (c === "/" && source[j + 1] === "/") {
            const nl = source.indexOf("\n", j + 2);
            if (stmtDepth === 0 && nl >= 0) sawNewlineAtZero = true;
            j = nl < 0 ? source.length : nl + 1;
            continue;
          }
          if (c === "/" && source[j + 1] === "*") {
            const end = source.indexOf("*/", j + 2);
            const blockEnd = end < 0 ? source.length : end + 2;
            if (stmtDepth === 0 && /[\r\n]/.test(source.slice(j, blockEnd))) {
              sawNewlineAtZero = true;
            }
            j = blockEnd;
            continue;
          }
          if (stmtDepth === 0 && c === ";") {
            return { start, end: j + 1 };
          }
          if (stmtDepth === 0 && sawNewlineAtZero) {
            sawNewlineAtZero = false;
            const nextWord = readWordAt(source, j);
            if (STATEMENT_START_KEYWORDS.has(nextWord)) {
              throw new BackgroundConflictError(UNSAFE_BACKGROUND_EDIT_ERROR);
            }
            if (!EXPECTING_VALUE_TOKENS.has(stmtPrevToken)) {
              const isContinuation =
                CONTINUATION_AFTER_NEWLINE.has(c) ||
                nextWord === "as" ||
                nextWord === "satisfies";
              if (!isContinuation) {
                throw new BackgroundConflictError(UNSAFE_BACKGROUND_EDIT_ERROR);
              }
            }
          }
          if (c === "/" && canStartRegexAfter(stmtPrevToken)) {
            j = skipRegexLiteral(source, j);
            stmtPrevToken = "regex";
            continue;
          }
          if (c === "'" || c === '"' || c === "`") {
            j = skipString(source, j);
            stmtPrevToken = "str";
            continue;
          }
          if (c === "(" || c === "[" || c === "{") {
            stmtDepth += 1;
            stmtPrevToken = c;
            j += 1;
            continue;
          }
          if (c === ")" || c === "]" || c === "}") {
            stmtDepth = Math.max(0, stmtDepth - 1);
            stmtPrevToken = c;
            j += 1;
            continue;
          }
          if (isIdentStart(c)) {
            const word = readWordAt(source, j);
            stmtPrevToken = word;
            j += word.length;
            continue;
          }
          stmtPrevToken = c;
          j += 1;
        }
        throw new BackgroundConflictError(UNSAFE_BACKGROUND_EDIT_ERROR);
      }
    }
    if (isIdentStart(ch)) {
      const word = readWordAt(source, i);
      prevToken = word;
      i += word.length;
      continue;
    }
    prevToken = ch;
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
  const before = source.slice(0, span.start);
  const after = source.slice(span.end);
  const replacement = `export const BACKGROUND: Background | null = ${literalOf(bg)};`;
  const next = before + replacement + after;

  let verify: { start: number; end: number } | null;
  try {
    verify = findBackgroundStatement(next);
  } catch {
    throw new BackgroundConflictError(UNSAFE_BACKGROUND_EDIT_ERROR);
  }
  if (
    !verify ||
    next.slice(verify.start, verify.end) !== replacement ||
    next.slice(0, verify.start) !== before ||
    next.slice(verify.end) !== after
  ) {
    throw new BackgroundConflictError(UNSAFE_BACKGROUND_EDIT_ERROR);
  }
  return next;
};

const EXPORT_EFFECTS_RE = /^export[ \t\r\n]+const[ \t\r\n]+EFFECTS(?![\w$])/;

const readStringLiteralValue = (source: string, start: number): { value: string; end: number } | null => {
  const quote = source[start];
  if (quote !== "'" && quote !== '"' && quote !== "`") return null;
  const end = skipString(source, start);
  const inner = source.slice(start + 1, end - 1);
  if (quote === "`" && inner.includes("${")) return null;
  return { value: inner, end };
};

const inspectEffectsObjectLiteral = (source: string, objStart: number, objEnd: number): "night-sky" | "other" | "unknown" => {
  let i = objStart + 1;
  let depth = 0;
  let prevToken = "{";
  let isNight = false;
  let hasSky = false;
  let sawSpread = false;

  while (i < objEnd) {
    i = skipTrivia(source, i);
    if (i >= objEnd) break;
    const ch = source[i];
    if (ch === ",") {
      prevToken = ",";
      i += 1;
      continue;
    }
    if (depth === 0) {
      if (source.startsWith("...", i)) {
        sawSpread = true;
        i += 3;
        prevToken = "...";
        continue;
      }
      let key: string | null = null;
      let keyEnd = i;
      if (ch === "'" || ch === '"') {
        const parsed = readStringLiteralValue(source, i);
        if (parsed) {
          key = parsed.value;
          keyEnd = parsed.end;
        }
      } else if (isIdentStart(ch)) {
        key = readWordAt(source, i);
        keyEnd = i + key.length;
      }
      const afterKey = skipTrivia(source, keyEnd);
      if (key !== null && source[afterKey] === ":") {
        const valStart = skipTrivia(source, afterKey + 1);
        if (key === "kind") {
          const strVal = readStringLiteralValue(source, valStart);
          if (strVal && strVal.value === "night") {
            isNight = true;
          }
        } else if (key === "sky") {
          const wordVal = readWordAt(source, valStart);
          if (wordVal !== "null" && wordVal !== "undefined") {
            hasSky = true;
          }
        }
        // Advance to next comma at depth 0 inside this object literal.
        let j = valStart;
        let vDepth = 0;
        let vPrev = ":";
        while (j < objEnd) {
          const c = source[j];
          if (c === " " || c === "\t" || c === "\r" || c === "\n") {
            j += 1;
            continue;
          }
          if (c === "/" && source[j + 1] === "/") {
            const nl = source.indexOf("\n", j + 2);
            j = nl < 0 ? objEnd : Math.min(nl + 1, objEnd);
            continue;
          }
          if (c === "/" && source[j + 1] === "*") {
            const end = source.indexOf("*/", j + 2);
            j = end < 0 ? objEnd : Math.min(end + 2, objEnd);
            continue;
          }
          if (c === "/" && canStartRegexAfter(vPrev)) {
            j = Math.min(skipRegexLiteral(source, j), objEnd);
            vPrev = "regex";
            continue;
          }
          if (c === "'" || c === '"' || c === "`") {
            j = Math.min(skipString(source, j), objEnd);
            vPrev = "str";
            continue;
          }
          if (c === "(" || c === "[" || c === "{") {
            vDepth += 1;
            vPrev = c;
            j += 1;
            continue;
          }
          if (c === ")" || c === "]" || c === "}") {
            if (vDepth === 0) break;
            vDepth -= 1;
            vPrev = c;
            j += 1;
            continue;
          }
          if (vDepth === 0 && c === ",") {
            j += 1;
            break;
          }
          if (isIdentStart(c)) {
            const w = readWordAt(source, j);
            vPrev = w;
            j += w.length;
            continue;
          }
          vPrev = c;
          j += 1;
        }
        i = j;
        prevToken = ",";
        continue;
      }
    }
    if (ch === "/" && canStartRegexAfter(prevToken)) {
      i = Math.min(skipRegexLiteral(source, i), objEnd);
      prevToken = "regex";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i = Math.min(skipString(source, i), objEnd);
      prevToken = "str";
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    prevToken = ch;
    i += 1;
  }

  if (isNight && hasSky) return "night-sky";
  if (sawSpread) return "unknown";
  return "other";
};

/**
 * Inspects `export const EFFECTS = [...]` in blocking.ts directly.
 * Returns true if any object literal item is a `night` effect with `sky`,
 * false if `EFFECTS` is an array literal of inspectable items with none,
 * or null if `EFFECTS` could not be statically classified (fall back to exported film).
 */
export const hasNightSkyInBlocking = (source: string): boolean | null => {
  let i = 0;
  let depth = 0;
  let prevToken = "";
  while (i < source.length) {
    const ch = source[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\uFEFF") {
      i += 1;
      continue;
    }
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
    if (ch === "/" && canStartRegexAfter(prevToken)) {
      i = skipRegexLiteral(source, i);
      prevToken = "regex";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipString(source, i);
      prevToken = "str";
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
      prevToken = ch;
      i += 1;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
      prevToken = ch;
      i += 1;
      continue;
    }
    if (depth === 0 && ch === "e" && !isIdentChar(source[i - 1]) && isAtLineStart(source, i)) {
      const m = EXPORT_EFFECTS_RE.exec(source.slice(i));
      if (m) {
        // Find `=` at depth 0 in this declaration.
        let j = i + m[0].length;
        let d = 0;
        let eqIdx = -1;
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
          if (c === "(" || c === "[" || c === "{") d += 1;
          else if (c === ")" || c === "]" || c === "}") d = Math.max(0, d - 1);
          else if (d === 0 && c === "=") {
            eqIdx = j;
            break;
          } else if (d === 0 && c === ";") {
            return null;
          }
          j += 1;
        }
        if (eqIdx < 0) return null;
        const arrStart = skipTrivia(source, eqIdx + 1);
        if (source[arrStart] !== "[") return null;

        // Walk items inside `[ ... ]`.
        let k = arrStart + 1;
        let anyUnknown = false;
        while (k < source.length) {
          k = skipTrivia(source, k);
          if (k >= source.length) return null;
          if (source[k] === "]") {
            return anyUnknown ? null : false;
          }
          if (source[k] === ",") {
            k += 1;
            continue;
          }
          if (source[k] === "{") {
            const objEnd = skipBalanced(source, k + 1, "}");
            const kind = inspectEffectsObjectLiteral(source, k, objEnd - 1);
            if (kind === "night-sky") return true;
            if (kind === "unknown") anyUnknown = true;
            k = objEnd;
            continue;
          }
          // Non-literal entry (identifier, function call, spread): skip to next `,` or `]`.
          anyUnknown = true;
          let itemDepth = 0;
          let itemPrev = ",";
          while (k < source.length) {
            const c = source[k];
            if (c === "/" && source[k + 1] === "/") {
              const nl = source.indexOf("\n", k + 2);
              k = nl < 0 ? source.length : nl + 1;
              continue;
            }
            if (c === "/" && source[k + 1] === "*") {
              const end = source.indexOf("*/", k + 2);
              k = end < 0 ? source.length : end + 2;
              continue;
            }
            if (c === "/" && canStartRegexAfter(itemPrev)) {
              k = skipRegexLiteral(source, k);
              itemPrev = "regex";
              continue;
            }
            if (c === "'" || c === '"' || c === "`") {
              k = skipString(source, k);
              itemPrev = "str";
              continue;
            }
            if (c === "(" || c === "[" || c === "{") {
              itemDepth += 1;
              itemPrev = c;
              k += 1;
              continue;
            }
            if (c === ")" || c === "]" || c === "}") {
              if (itemDepth === 0 && c === "]") break;
              itemDepth = Math.max(0, itemDepth - 1);
              itemPrev = c;
              k += 1;
              continue;
            }
            if (itemDepth === 0 && c === ",") {
              k += 1;
              break;
            }
            itemPrev = c;
            k += 1;
          }
        }
        return null;
      }
    }
    if (isIdentStart(ch)) {
      const word = readWordAt(source, i);
      prevToken = word;
      i += word.length;
      continue;
    }
    prevToken = ch;
    i += 1;
  }
  return null;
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
  hooks?: { beforeRename?: () => void; checkNightSky?: (source: string) => void },
): void => editBlocking(projectDir, source => {
  hooks?.checkNightSky?.(source);
  return setBackground(source, bg);
}, NO_BACKGROUND_LINE_ERROR, hooks?.beforeRename);

export const writeBlockingShape = (projectDir: string, shape: Shape): void => {
  // Parse declarations so mentions inside comments or strings cannot be edited.
  const ts: typeof import("typescript") = createRequire(import.meta.url)("typescript");
  editBlocking(projectDir, source => {
    const file = ts.createSourceFile("blocking.ts", source, ts.ScriptTarget.Latest, true);
    let insertion = source.length;
    let hasShapeType = false;
    for (const statement of file.statements) {
      if (ts.isImportDeclaration(statement)) {
        const bindings = statement.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
          hasShapeType ||= bindings.elements.some(element => element.name.text === "Shape");
        }
      }
      if (ts.isTypeAliasDeclaration(statement) && statement.name.text === "Shape") hasShapeType = true;
      if (!ts.isVariableStatement(statement)) continue;
      for (const decl of statement.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        if (decl.name.text === "LENS_HFOV") insertion = statement.getFullStart();
        if (decl.name.text !== "SHAPE") continue;
        if (!decl.initializer || !statement.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)) {
          throw new BackgroundConflictError("Edit the SHAPE setting in blocking.ts by hand.");
        }
        return source.slice(0, decl.initializer.getStart(file)) + JSON.stringify(shape) + source.slice(decl.initializer.end);
      }
    }
    const newline = source.includes("\r\n") ? "\r\n" : "\n";
    const line = `export const SHAPE: Shape = ${JSON.stringify(shape)};`;
    let prefix = "";
    if (!hasShapeType) {
      prefix = existsSync(resolve(projectDir, "src", "shape.ts"))
        ? 'import type { Shape } from "./shape.ts";' + newline
        : `type Shape = ${SHAPE_LIST.map(value => JSON.stringify(value)).join(" | ")};${newline}`;
    }
    return source.slice(0, insertion) + newline + prefix + line + newline + source.slice(insertion);
  }, "The project has no src/blocking.ts file.");
};

const editBlocking = (
  projectDir: string,
  edit: (source: string) => string,
  missingFileError: string,
  beforeRename?: () => void,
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
      throw new BackgroundConflictError(missingFileError);
    }
    throw err;
  }

  const origText = origBytes.toString("utf8");
  if (!Buffer.from(origText, "utf8").equals(origBytes)) {
    throw new BackgroundConflictError("src/blocking.ts is not valid UTF-8 text");
  }

  const nextText = edit(origText);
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
    beforeRename?.();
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
    try {
      rmSync(tmp, { force: true });
    } catch {
      // preserve the original error
    }
    throw err;
  }
};
