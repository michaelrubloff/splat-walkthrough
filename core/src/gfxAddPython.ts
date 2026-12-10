import { posix, win32 } from "node:path";

export type PythonChoice = { exe: string; from: string };

/**
 * The interpreter gfx-add runs the Python tools with: --python, else PYTHON, else the first `venv:` line in the skill's
 * projects.local.md (searched as tools/ff.py does: the skill this project was made from, then the usual install place)
 * when that venv's interpreter exists, else `python3` on the PATH (`python` on Windows: a stock Mac or Ubuntu has no
 * `python`). `from` says where it came from.
 */
export function pythonFor(flag: string | undefined, env: Record<string, string | undefined>, platform: string,
    readText: (file: string) => string | undefined, exists: (file: string) => boolean, home: string): PythonChoice {
  if (flag) return { exe: flag, from: "--python" };
  if (env.PYTHON) return { exe: env.PYTHON, from: "PYTHON" };
  const path = platform === "win32" ? win32 : posix;
  const onPath = platform === "win32" ? "python" : "python3";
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
    return { exe: onPath, from: `the PATH; the venv: line in ${file} names ${exe}, which does not exist` };
  }
  return { exe: onPath, from: "the PATH; no --python, PYTHON or venv: line" };
}

/**
 * What to do when `choice` cannot run the tools. A Python the user named is theirs to change. The venv: line's
 * interpreter is the one that failed, so setup (run with Python 3.12, as INSTALL-mac.md and INSTALL-windows.md say)
 * installs what the venv lacks, or says how to make it again; without a usable venv: line, setup makes it.
 */
export function pythonAdvice(choice: PythonChoice, platform: string): string {
  if (choice.from === "--python" || choice.from === "PYTHON")
    return "Pass --python <the venv's python> (the venv: line in the skill's projects.local.md).";
  const setup = `${platform === "win32" ? "py -3.12" : "python3.12"} tools/setup.py in the skill folder`;
  const or = "or pass --python <a Python with numpy, scipy and Pillow>.";
  return choice.from.startsWith("the venv: line")
    ? `Run ${setup} again (it installs what the venv lacks, or says how to make it again), ${or}`
    : `Run ${setup} (it makes the venv and writes the venv: line), ${or}`;
}
