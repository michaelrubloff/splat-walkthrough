import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { pythonFor, type PythonChoice } from "../../core/src/gfxAddPython.ts";

export type RenderPythonDeps = {
  env?: Record<string, string | undefined>;
  home?: string;
  readText?: (file: string) => string | undefined;
  exists?: (file: string) => boolean;
};

const readFile = (file: string): string | undefined => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

/** Windows keeps `python`. A stock Mac or Linux has no such command, so there it is found as gfx-add finds it. */
export const renderPythonChoice = (root: string, platform: string, deps: RenderPythonDeps = {}): PythonChoice => {
  if (platform === "win32") return { exe: "python", from: "the PATH" };
  const readText = deps.readText ?? readFile;
  // pythonFor asks for .forked_from by its bare name, which would be the server's folder.
  return pythonFor(undefined, deps.env ?? process.env, platform,
    (file) => readText(file === ".forked_from" ? join(root, file) : file), deps.exists ?? existsSync, deps.home ?? os.homedir());
};

export const renderPython = (root: string, platform: string, deps?: RenderPythonDeps): string =>
  renderPythonChoice(root, platform, deps).exe;

/** pythonAdvice's counterpart for the window, which has no --python flag. */
export const renderPythonAdvice = (choice: PythonChoice, platform: string): string => {
  const start = `Could not start Python (${choice.exe}). `;
  if (platform === "win32") return start + "Install Python 3.12 with its folder on the PATH (INSTALL-windows.md), then start the window again.";
  if (choice.from === "PYTHON") return start + "Correct or remove the PYTHON variable, then start the window again.";
  return start + "Run python3.12 tools/setup.py in the skill folder: it makes the venv and writes the venv: line.";
};

const HOMEBREW = ["/opt/homebrew/bin", "/usr/local/bin"];

/** A window started from a macOS desktop app often lacks Homebrew's folders, where ffmpeg and npx are. */
export const childPath = (platform: string, path: string | undefined): string | undefined => {
  if (platform !== "darwin") return path;
  const own = (path || "/usr/bin:/bin:/usr/sbin:/sbin").split(":");
  const missing = HOMEBREW.filter((folder) => !own.includes(folder));
  return missing.length ? [...own, ...missing].join(":") : path;
};
