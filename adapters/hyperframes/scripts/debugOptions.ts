/**
 * The page's diagnostics (src/phone.ts EngineDebug) from `--debug k=v,...` (scripts/hf-build.mts). A value that parses
 * as JSON is used as JSON, so objects pass too: whitePlate={"at":{"u":1,"v":2,"y":0.1}}. Commas inside JSON
 * (objects, arrays, strings) do not split options. Any other value is a number, or true or false. A value that starts
 * like JSON ({ or [) but does not parse is reported through `warn`: PowerShell 5.1 strips the double quotes from a
 * native command's argument unless each is written \", and the option would otherwise vanish without a word.
 */
export function parseDebugOptions(text: string,
  warn: (message: string) => void = console.warn): Record<string, unknown> {
  const options: string[] = [];
  let depth = 0, quoted = false, start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      options.push(text.slice(start, i));
      start = i + 1;
    }
  }
  options.push(text.slice(start));
  return Object.fromEntries(options.filter(option => option !== "").map(option => {
    const split = option.indexOf("=");
    const key = split < 0 ? option : option.slice(0, split), value = split < 0 ? "" : option.slice(split + 1);
    if (key === "backend") {
      if (value !== "webgl2") throw new Error("debug backend must be webgl2");
      return [key, value];
    }
    try {
      return [key, JSON.parse(value)];
    } catch {
      if (/^\s*[[{]/.test(value)) {
        warn(`--debug-opts: ${key} is not valid JSON (${value}), so it is ignored. In PowerShell 5.1 write each `
          + 'double quote inside it as \\" (for example whitePlate={\\"at\\":{\\"u\\":1,\\"v\\":2,\\"y\\":0.1}}).');
      }
      return [key, value === "true" ? true : value === "false" ? false : Number(value)];
    }
  }));
}
