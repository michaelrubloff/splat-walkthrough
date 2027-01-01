import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { PageBuild } from "../src/build.mts";
import type { NewNote } from "../src/notes.mts";
import type { ServerOptions } from "../src/server.mts";

export const REVIEW_DIR = resolve(import.meta.dirname, "..");
export const REVIEW_NODE_MODULES = resolve(REVIEW_DIR, "node_modules");
export const FIXTURES_DIR = resolve(import.meta.dirname, "fixtures");
export const RADIX_FIXTURE = resolve(FIXTURES_DIR, "radix-room");
export const DIRECTOR_FIXTURE = resolve(FIXTURES_DIR, "director-room");
export const SPARK_FIXTURE = resolve(FIXTURES_DIR, "spark-minimal");

/**
 * Fail this test process if a fixture file it started with is changed or gone when it ends, even if every test passed.
 * `out` and `node_modules` are scratch. Every test file that makes a project copy imports this module, so all are guarded.
 */
export const guardFixtures = (root: string): void => {
  const before = new Map<string, string>();
  const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
  const scan = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "out" || entry.name === "node_modules") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) scan(full);
      else if (entry.isFile()) before.set(full, sha(full));
    }
  };
  scan(root);
  process.on("exit", () => {
    const changed = [...before].filter(([file, was]) => !existsSync(file) || sha(file) !== was).map(([file]) => file);
    if (!changed.length) return;
    console.error(`A test changed a tracked fixture: ${changed.join(", ")}. Work on a copy (tempProject).`);
    process.exitCode = 1;
  });
};
guardFixtures(FIXTURES_DIR);

/**
 * The limit of a test that starts a process, a server or a bundle, and the one of a single wait inside a test. Only a
 * real fault reaches them: they say nothing about speed, so a loaded machine passes too.
 */
export const SLOW = { timeout: 120_000 };
export const WAIT_MS = 60_000;

// Check the interpreter the tool will use, with the same isolated package search.
// Leave broken installations and unexpected probe failures visible to the test.
export function missingPython(exe: string, ...packages: string[]): string | undefined {
  function unavailable(reason: string) {
    if (process.env.CI !== undefined) assert.fail(reason);
    return reason;
  }
  const probe = "import importlib.util, sys; print(', '.join(p for p in sys.argv[1:] if importlib.util.find_spec(p) is None))";
  const result = spawnSync(exe, ["-I", "-B", "-c", probe, ...packages],
    { encoding: "utf8", timeout: 10000, windowsHide: true });
  if ((result.error as NodeJS.ErrnoException)?.code === "ENOENT" || result.status === 9009) return unavailable("Python is missing");
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const missing = result.stdout.trim();
  return missing ? unavailable("Missing Python packages: " + missing) : undefined;
}

/** A process id that belongs to no process: Linux ids never go that high, and the id of a process that has just ended can be given out again. */
export const DEAD_PID = 0x7ffffffc;

/** Waits for a condition; `what` is named when it never comes. Checks at least once more after the deadline has passed. */
export const eventually = async (what: string, ok: () => boolean | Promise<boolean>, ms = WAIT_MS): Promise<void> => {
  const end = performance.now() + ms;
  for (;;) {
    const late = performance.now() >= end;
    if (await ok()) return;
    assert.ok(!late, `timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

/**
 * Starts a window for a test. Its clean-up is registered before the start and waits for it, so a test that runs out of
 * time while the window is starting leaves no server behind (that would keep the whole run from ending). `after` runs
 * once the window is closed: remove the project there. `close` may be called early, and more than once.
 */
export const serve = async (
  t: TestContext,
  o: ServerOptions,
  after?: () => void | Promise<void>,
): Promise<{ url: string; close: () => Promise<void> }> => {
  if (t.signal.aborted) {
    await after?.();
    throw new Error("the test is over: no window is started");
  }
  // Passed on as it is: a test may give options with getters.
  const starting = import("../src/server.mts").then(({ startServer }) => startServer(o));
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= starting.then((s) => s.close()));
  t.after(async () => {
    try {
      if (await starting.then(() => true, () => false)) await close();
    } finally {
      await after?.();
    }
  });
  return { url: (await starting).url, close };
};

/**
 * Stops the clock of `setTimeout` for a test, which then moves it with `t.mock.timers.tick`. The mock covers the whole
 * process, and its `clearTimeout` ignores a timer that was started before it. A connection an earlier test's `fetch`
 * left open can close meanwhile: its keep-alive timer would then stay on and throw, seconds later, once the connection
 * is garbage collected. So a real timer is still cleared for real here. A timer that is left over from an earlier test's
 * stopped clock must not reach the mock either: it still holds its old place in line, and the mock would drop whatever
 * timer of this test has that place now. `t.mock.timers.reset()`, or the test's end,
 * puts both functions back. A test that has run out of time has had its end, so nothing would: it is refused.
 */
export const stopTimeouts = (t: TestContext): void => {
  if (t.signal.aborted) throw new Error("the test is over: its clock is not stopped");
  const clearReal = globalThis.clearTimeout;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const setMocked = globalThis.setTimeout, clearMocked = globalThis.clearTimeout;
  const own = new WeakSet<NodeJS.Timeout>();
  globalThis.setTimeout = Object.assign((...args: Parameters<typeof setTimeout>) => {
    const timer = setMocked(...args);
    own.add(timer);
    return timer;
  }, setMocked) as typeof setTimeout;
  globalThis.clearTimeout = ((timer?: NodeJS.Timeout) => {
    if (timer && own.has(timer)) clearMocked(timer);
    else clearReal(timer);
  }) as typeof clearTimeout;
};

/** A page build for tests that never read the page bundle or its hash: a real one takes seconds. */
export const stubPageBuild = (hash = "stub"): PageBuild => ({
  rebuild: async () => ({ hash, js: new Uint8Array(), report: { arrow: false, holds: [] } }),
  dispose: async () => {},
});

export const TEST_PROJECT: string = process.env.REVIEW_TEST_PROJECT || RADIX_FIXTURE;
export const TEST_GLIDE: string | undefined = process.env.REVIEW_TEST_GLIDE || undefined;

/** Three.js REVISION string bundled in review/node_modules (e.g. "187" for 0.187.0). */
export const REVIEW_THREE_REVISION: string = (() => {
  const pkg = JSON.parse(readFileSync(join(REVIEW_NODE_MODULES, "three", "package.json"), "utf8")) as {
    version: string;
  };
  const m = /^\d+\.(\d+)\./.exec(pkg.version);
  if (!m) throw new Error(`unexpected three version: ${pkg.version}`);
  return m[1];
})();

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

const removeTree = (dir: string): void => {
  if (!lstatSync(dir).isDirectory()) { // a junction or symlink too: only the link itself goes
    unlinkSync(dir);
    return;
  }
  for (const name of readdirSync(dir)) {
    try {
      removeTree(join(dir, name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; // gone by itself
    }
  }
  rmdirSync(dir);
};

/**
 * Remove a tempProject copy without ever following junctions or symlinks into the donor project. A closed window's
 * last export can still be writing there for a moment, so files that come, go or are held are tried again for 10 s.
 */
export const removeTempProject = (dir: string): void => {
  const end = performance.now() + 10_000;
  for (;;) {
    try {
      removeTree(dir);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (code === "ENOENT" && !existsSync(dir)) return;
      if (!["ENOENT", "ENOTEMPTY", "EBUSY", "EPERM", "EACCES"].includes(code) || performance.now() >= end) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
};

/** Link review's node_modules into a temp project copy if it has none (for project scripts like export-timeline). */
export const ensureTempNodeModules = (projectDir: string): void => {
  const nm = join(projectDir, "node_modules");
  try {
    lstatSync(nm);
  } catch {
    symlinkSync(REVIEW_NODE_MODULES, nm, "junction");
  }
};

/** Remove a project copy's node_modules entry (junction, symlink, or directory) if present. */
export const removeProjectNodeModules = (projectDir: string): void => {
  const nm = join(projectDir, "node_modules");
  let st;
  try {
    st = lstatSync(nm);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) {
    unlinkSync(nm);
  } else {
    removeTempProject(nm);
  }
};

/** Find the `[ ... ]` span of an `export const <NAME>... = [...]` declaration in blocking.ts. */
const findExportArraySpan = (source: string, exportName: string): { stmtStart: number; arrStart: number; arrEnd: number; stmtEnd: number } | null => {
  const re = new RegExp(`^export\\s+const\\s+${exportName}\\b[^=\\n]*=\\s*\\[`, "m");
  const m = re.exec(source);
  if (!m) return null;
  const stmtStart = m.index;
  const arrStart = m.index + m[0].length - 1;
  let depth = 0;
  let i = arrStart;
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
      const q = ch;
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === q) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        let stmtEnd = i + 1;
        while (stmtEnd < source.length && /[ \t]/.test(source[stmtEnd])) stmtEnd += 1;
        if (source[stmtEnd] === ";") stmtEnd += 1;
        return { stmtStart, arrStart, arrEnd: i + 1, stmtEnd };
      }
    }
    i += 1;
  }
  return null;
};

/**
 * Edit the `o` (offset) field of a look entry in `export const LOOKS = [...]`.
 * Works with both unquoted (`o: 0`) and quoted (`"o": 0`) keys and guarantees the value changes.
 */
export const editLookOffset = (blockingText: string, nextOffset: number, preferIndex = 0): string => {
  const span = findExportArraySpan(blockingText, "LOOKS");
  if (!span) throw new Error("expected export const LOOKS = [...] in src/blocking.ts");
  const body = blockingText.slice(span.arrStart, span.arrEnd);
  const matches = [...body.matchAll(/((?:"o"|\bo)\s*:\s*)(-?\d+(?:\.\d+)?)/g)];
  if (matches.length === 0) {
    throw new Error("expected at least one LOOKS entry with an o field in src/blocking.ts");
  }
  const chosen = matches[Math.min(preferIndex, matches.length - 1)];
  const current = Number(chosen[2]);
  const target = current === nextOffset ? Number((nextOffset + 0.13).toFixed(2)) : nextOffset;
  const absStart = span.arrStart + chosen.index! + chosen[1].length;
  const absEnd = absStart + chosen[2].length;
  return blockingText.slice(0, absStart) + String(target) + blockingText.slice(absEnd);
};

/**
 * Edit the lens FOV of a project (LENS_HFOV in src/blocking.ts, or legacy H_FOV in src/Walkthrough.tsx)
 * to a strictly different numeric value so engineKey changes.
 */
export const editProjectLensFov = (projectDir: string): { file: string; nextFov: number } => {
  const hasTrack = existsSync(join(projectDir, "src", "track.ts"));
  if (hasTrack) {
    const file = join(projectDir, "src", "blocking.ts");
    const orig = readFileSync(file, "utf8");
    const re = /^(export\s+const\s+LENS_HFOV(?:\s*:\s*number)?\s*=\s*)([\d.]+)/m;
    const m = re.exec(orig);
    if (!m) throw new Error("expected export const LENS_HFOV in src/blocking.ts");
    const current = Number(m[2]);
    const nextFov = current === 70 ? 74 : 70;
    const updated = orig.replace(re, `$1${nextFov}`);
    writeFileSync(file, updated, "utf8");
    return { file, nextFov };
  }
  const file = join(projectDir, "src", "Walkthrough.tsx");
  const orig = readFileSync(file, "utf8");
  const re = /^(const\s+H_FOV\s*=\s*)([0-9.eE+\-*/ ()]+)(;)/m;
  const m = re.exec(orig);
  if (!m) throw new Error("expected const H_FOV in src/Walkthrough.tsx");
  const current = Number(new Function(`return (${m[2]});`)());
  const nextFov = current === 70 ? 74 : 70;
  const updated = orig.replace(re, `$1${nextFov}$3`);
  writeFileSync(file, updated, "utf8");
  return { file, nextFov };
};

/**
 * Edit a walk timing parameter (`speed` on a waypoint after PATH[0], or `dwell` / `GLIDE.speed`)
 * so the walk duration and step times always change. Works with quoted or unquoted keys.
 */
export const editPathTiming = (blockingText: string): string => {
  const span = findExportArraySpan(blockingText, "PATH");
  if (!span) throw new Error("expected export const PATH = [...] in src/blocking.ts");
  const body = blockingText.slice(span.arrStart, span.arrEnd);
  const isGlide = /^export\s+const\s+MOVE\b[^=\n]*=\s*["']glide["']/m.test(blockingText);

  if (!isGlide) {
    // PATH[0].speed is unused (speed applies to the leg arriving at a waypoint), so skip the first object in PATH.
    const firstObjStart = body.indexOf("{");
    let afterFirstObj = 0;
    if (firstObjStart >= 0) {
      let depth = 0;
      for (let i = firstObjStart; i < body.length; i++) {
        if (body[i] === "{") depth += 1;
        else if (body[i] === "}") {
          depth -= 1;
          if (depth === 0) {
            afterFirstObj = i + 1;
            break;
          }
        }
      }
    }
    const rest = body.slice(afterFirstObj);
    const speedMatches = [...rest.matchAll(/((?:"speed"|\bspeed)\s*:\s*)([0-9.]+)/g)];
    if (speedMatches.length > 0) {
      const chosen = speedMatches[0];
      const current = Number(chosen[2]);
      const next = current === 0.8 ? 0.65 : 0.8;
      const absStart = span.arrStart + afterFirstObj + chosen.index! + chosen[1].length;
      const absEnd = absStart + chosen[2].length;
      return blockingText.slice(0, absStart) + String(next) + blockingText.slice(absEnd);
    }
  }

  const dwellMatches = [...body.matchAll(/((?:"dwell"|\bdwell)\s*:\s*)([0-9.]+)/g)];
  if (dwellMatches.length > 0) {
    const chosen = dwellMatches[0];
    const current = Number(chosen[2]);
    const next = Number((current + 0.5).toFixed(2));
    const absStart = span.arrStart + chosen.index! + chosen[1].length;
    const absEnd = absStart + chosen[2].length;
    return blockingText.slice(0, absStart) + String(next) + blockingText.slice(absEnd);
  }
  throw new Error("expected speed (after PATH[0]) or dwell inside PATH in src/blocking.ts");
};

/** Remove any top-level `export const BACKGROUND ...;` statement from blocking.ts. */
export const stripBackgroundExport = (blockingText: string): string =>
  blockingText.replace(/^export\s+const\s+BACKGROUND\b[\s\S]*?;\r?\n?/m, "");

/** Replace `export const EFFECTS ... = [...];` with the given array literal expression (or append if absent). */
export const replaceEffectsExport = (blockingText: string, arrayLiteral: string): string => {
  const span = findExportArraySpan(blockingText, "EFFECTS");
  const replacement = `export const EFFECTS: FxCue[] = ${arrayLiteral};`;
  if (!span) {
    return `${blockingText.trimEnd()}\n${replacement}\n`;
  }
  return blockingText.slice(0, span.stmtStart) + replacement + blockingText.slice(span.stmtEnd);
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
 * A copy of a tracked fixture gets its own public/, so nothing a test writes can reach the fixture.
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

  const fixture = !relative(FIXTURES_DIR, srcRoot).startsWith("..") && !isAbsolute(relative(FIXTURES_DIR, srcRoot));
  try {
    const dropTargets = validateDrop(dest, opts?.drop ?? []);

    for (const entry of readdirSync(srcRoot, { withFileTypes: true })) {
      const name = entry.name;
      if (SKIP_DIRS.has(name) || name.startsWith(".venv")) continue;
      const srcPath = join(srcRoot, name);
      const destPath = join(dest, name);
      if (LINK_DIRS.has(name) && fixture) {
        if (name === "public") cpSync(srcPath, destPath, { recursive: true, preserveTimestamps: true });
      } else if (LINK_DIRS.has(name)) {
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

/** The director test project's `engineKey` as recorded when the fixture was made; a change to the fixture changes it. */
export const DIRECTOR_ENGINE_KEY = "7c77e441c2ff9d069a27e4394a8c556df73668103881898c914610e5ea71e6a2";

/** Copy the director fixture to a fresh temp folder (node_modules linked) and return its path; tests write only to the copy. */
export const directorFixture = async (): Promise<string> => {
  const dir = tempProject(DIRECTOR_FIXTURE, { name: "director" });
  ensureTempNodeModules(dir);
  return dir;
};

/** A tiny valid JPEG (1x1, base64) that `fakePageClient` answers every still request with. */
export const FAKE_JPEG_BASE64 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

/**
 * Stands in for the review page: listens to `<baseUrl>/api/events` and answers each `still` event with
 * `POST /api/v1/still/:id` carrying `FAKE_JPEG_BASE64` (at the event's `t`, or 0 for the playhead).
 * It opens the stream as a page does (`?page=1`); `{ page: false }` makes it an ordinary listener (like the MCP server).
 * `ready` resolves once the stream is open; `events` collects what arrived; `close()` ends the stream.
 */
export const fakePageClient = (
  baseUrl: string,
  opts: { answer?: boolean; page?: boolean } = {},
): { close(): void; ready: Promise<void>; events: { type: string; [k: string]: unknown }[] } => {
  const ac = new AbortController();
  const events: { type: string; [k: string]: unknown }[] = [];
  const answer = opts.answer ?? true;
  const ready = (async () => {
    const res = await fetch(`${baseUrl}/api/events${opts.page === false ? "" : "?page=1"}`, { signal: ac.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          buf += decoder.decode(value, { stream: true });
          let at: number;
          while ((at = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, at);
            buf = buf.slice(at + 2);
            if (!block.startsWith("data: ")) continue;
            const ev = JSON.parse(block.slice(6)) as { type: string; id?: string; t?: number | null };
            events.push(ev);
            if (ev.type === "still" && answer) {
              void fetch(`${baseUrl}/api/v1/still/${ev.id}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ jpeg: FAKE_JPEG_BASE64, t: ev.t ?? 0 }),
                signal: ac.signal,
              }).catch(() => {});
            }
          }
        }
      } catch {
        // closed
      }
    })();
  })();
  return { close: () => ac.abort(), ready, events };
};
