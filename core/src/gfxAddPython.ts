import { posix, win32 } from "node:path";

export type PythonChoice = { exe: string; from: string };

/**
 * The interpreter gfx-add runs the Python tools with: --python, else PYTHON, else the first `venv:` line in the skill's
 * projects.local.md (searched as tools/ff.py does: the skill this project was made from, then the usual install place)
 * when that venv's interpreter exists, else `python` on the PATH. `from` says where it came from.
 */
export function pythonFor(flag: string | undefined, env: Record<string, string | undefined>, platform: string,
    readText: (file: string) => string | undefined, exists: (file: string) => boolean, home: string): PythonChoice {
  if (flag) return { exe: flag, from: "--python" };
  if (env.PYTHON) return { exe: env.PYTHON, from: "PYTHON" };
  const path = platform === "win32" ? win32 : posix;
  const files: string[] = [];
  const forked = readText(".forked_from")?.split(/\r?\n/)[0].trim().replace(/[/\\]+$/, "");
  if (forked && path.basename(forked) === "core") files.push(path.join(path.dirname(forked), "projects.local.md"));
  files.push(path.join(home, ".claude", "skills", "splat-walkthrough", "projects.local.md"));
  for (const file of files) {
    // The key is matched at the start of a line, so `tts-venv:` never matches.
    const line = readText(file)?.split(/\r?\n/).find(l => l.toLowerCase().startsWith("venv:") && l.slice(5).trim());
    if (!line) continue;
    const venv = line.slice(5).trim().replace(/^~(?=$|[/\\])/, home);
    const exe = platform === "win32" ? path.join(venv, "Scripts", "python.exe") : path.join(venv, "bin", "python");
    if (exists(exe)) return { exe, from: `the venv: line in ${file}` };
    return { exe: "python", from: `the PATH; the venv: line in ${file} names ${exe}, which does not exist` };
  }
  return { exe: "python", from: "the PATH; no --python, PYTHON or venv: line" };
}
