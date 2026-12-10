import type { JsonValue } from "./filmEdit-types.ts";

const isIdentStart = (ch: string): boolean => /[A-Za-z_$]/.test(ch);
const isIdentPart = (ch: string): boolean => /[A-Za-z0-9_$]/.test(ch);
const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9";

/**
 * Find the index of the first `{` at code level, skipping comments and quoted strings.
 * Returns -1 when no object literal appears in the example.
 */
const findFirstObjectStart = (src: string): number => {
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i + 2);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < n) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "{") return i;
    i += 1;
  }
  return -1;
};

/**
 * Parse the first JavaScript object literal in a catalog example string, accepting literal values only.
 * Returns an empty object when the example contains no object literal.
 */
export function cueFromExample(example: string): Record<string, JsonValue> {
  const start = findFirstObjectStart(example);
  if (start < 0) return {};

  let i = start;
  const n = example.length;

  const skipTrivia = (): void => {
    while (i < n) {
      const ch = example[i];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        i += 1;
        continue;
      }
      if (ch === "/" && example[i + 1] === "/") {
        const nl = example.indexOf("\n", i + 2);
        i = nl < 0 ? n : nl + 1;
        continue;
      }
      if (ch === "/" && example[i + 1] === "*") {
        const end = example.indexOf("*/", i + 2);
        if (end < 0) {
          throw new Error(`cueFromExample: unclosed block comment at offset ${i}`);
        }
        i = end + 2;
        continue;
      }
      break;
    }
  };

  const parseString = (): string => {
    const quote = example[i];
    const openAt = i;
    i += 1;
    let out = "";
    while (i < n) {
      const ch = example[i];
      if (ch === quote) {
        i += 1;
        return out;
      }
      if (ch === "\n" || ch === "\r") {
        throw new Error(`cueFromExample: unclosed string at offset ${openAt}`);
      }
      if (ch === "\\") {
        i += 1;
        if (i >= n) {
          throw new Error(`cueFromExample: unclosed escape at offset ${openAt}`);
        }
        const esc = example[i];
        i += 1;
        switch (esc) {
          case '"':
          case "'":
          case "\\":
          case "/":
            out += esc;
            break;
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
            break;
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case "u": {
            const hex = example.slice(i, i + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              throw new Error(`cueFromExample: invalid unicode escape at offset ${i - 2}`);
            }
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
            break;
          }
          default:
            out += esc;
            break;
        }
        continue;
      }
      out += ch;
      i += 1;
    }
    throw new Error(`cueFromExample: unclosed string at offset ${openAt}`);
  };

  const parseNumber = (): number => {
    const numStart = i;
    if (example[i] === "-") i += 1;
    let hasDigits = false;
    while (i < n && isDigit(example[i])) {
      hasDigits = true;
      i += 1;
    }
    if (i < n && example[i] === ".") {
      i += 1;
      while (i < n && isDigit(example[i])) {
        hasDigits = true;
        i += 1;
      }
    }
    if (!hasDigits) {
      throw new Error(`cueFromExample: expected literal value at offset ${numStart}`);
    }
    if (i < n && (example[i] === "e" || example[i] === "E")) {
      i += 1;
      if (i < n && (example[i] === "+" || example[i] === "-")) i += 1;
      const expStart = i;
      while (i < n && isDigit(example[i])) i += 1;
      if (i === expStart) {
        throw new Error(`cueFromExample: invalid number exponent at offset ${numStart}`);
      }
    }
    if (i < n && isIdentPart(example[i])) {
      throw new Error(`cueFromExample: invalid number token at offset ${numStart}`);
    }
    const num = Number(example.slice(numStart, i));
    if (!Number.isFinite(num)) {
      throw new Error(`cueFromExample: non-finite number at offset ${numStart}`);
    }
    return num;
  };

  const parseKey = (): string => {
    skipTrivia();
    if (i >= n) {
      throw new Error(`cueFromExample: unexpected end of object at offset ${i}`);
    }
    const ch = example[i];
    if (ch === '"' || ch === "'") return parseString();
    if (isIdentStart(ch)) {
      const keyStart = i;
      i += 1;
      while (i < n && isIdentPart(example[i])) i += 1;
      return example.slice(keyStart, i);
    }
    throw new Error(`cueFromExample: expected property name at offset ${i}`);
  };

  const parseArray = (): JsonValue[] => {
    const openAt = i;
    i += 1; // consume "["
    const arr: JsonValue[] = [];
    skipTrivia();
    while (i < n && example[i] !== "]") {
      arr.push(parseValue());
      skipTrivia();
      if (i >= n) break;
      if (example[i] === ",") {
        i += 1;
        skipTrivia();
      } else if (example[i] !== "]") {
        throw new Error(`cueFromExample: expected "," or "]" at offset ${i}`);
      }
    }
    if (i >= n || example[i] !== "]") {
      throw new Error(`cueFromExample: unclosed array at offset ${openAt}`);
    }
    i += 1; // consume "]"
    return arr;
  };

  const parseObject = (): Record<string, JsonValue> => {
    const openAt = i;
    i += 1; // consume "{"
    const obj: Record<string, JsonValue> = {};
    skipTrivia();
    while (i < n && example[i] !== "}") {
      const key = parseKey();
      skipTrivia();
      if (example[i] !== ":") {
        throw new Error(`cueFromExample: expected ":" after "${key}" at offset ${i}`);
      }
      i += 1; // consume ":"
      const val = parseValue();
      Object.defineProperty(obj, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      skipTrivia();
      if (i >= n) break;
      if (example[i] === ",") {
        i += 1;
        skipTrivia();
      } else if (example[i] !== "}") {
        throw new Error(`cueFromExample: expected "," or "}" at offset ${i}`);
      }
    }
    if (i >= n || example[i] !== "}") {
      throw new Error(`cueFromExample: unclosed object at offset ${openAt}`);
    }
    i += 1; // consume "}"
    return obj;
  };

  const parseKeyword = (word: "true" | "false" | "null", value: boolean | null): boolean | null => {
    const end = i + word.length;
    if (example.startsWith(word, i) && (end >= n || !isIdentPart(example[end]))) {
      i = end;
      return value;
    }
    throw new Error(`cueFromExample: expected literal value at offset ${i}`);
  };

  const parseValue = (): JsonValue => {
    skipTrivia();
    if (i >= n) {
      throw new Error(`cueFromExample: unexpected end of input at offset ${i}`);
    }
    const ch = example[i];
    if (ch === "{") return parseObject();
    if (ch === "[") return parseArray();
    if (ch === '"' || ch === "'") return parseString();
    if (ch === "-" || isDigit(ch)) return parseNumber();
    if (ch === "t") return parseKeyword("true", true);
    if (ch === "f") return parseKeyword("false", false);
    if (ch === "n") return parseKeyword("null", null);
    throw new Error(`cueFromExample: expected literal value at offset ${i}`);
  };

  return parseObject();
}
