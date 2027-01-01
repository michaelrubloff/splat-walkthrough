import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import type { PageBuild } from "./build.mts";
import type { FilmDoc } from "./film-types.ts";
import type { EntryRef, JsonValue } from "./filmEdit-types.ts";
import { coveredPath, openHistory } from "./history.mts";
import type { RenderState } from "./render-types.ts";

export type FilmTimings = { debounceMs: number; exportMs: number; bundleMs: number; totalMs: number };

export type ChangeEvent =
  | {
      type: "film"; engineKey: string; compileKey?: string; bundleHash: string; ms: number;
      viewKey?: string; sceneKey?: string; fxKey?: string; walkKey?: string; timings?: FilmTimings;
    }
  | { type: "versions" } // only the film files' versions changed (a comment or spacing): the server updates its film quietly and tells the pages, which refresh only the film's sourceVersions
  | { type: "error"; message: string }
  | { type: "air" }
  | { type: "notes" }
  | { type: "requests" }
  | { type: "history" }
  | { type: "agent" }
  | { type: "seek"; t: number; highlight?: EntryRef | { draftId: number } }
  | { type: "still"; id: string; t: number | null }
  | { type: "render"; state: RenderState };

/** The film JSON text without its sourceVersions, to tell a changed film from a changed file. */
const withoutVersions = (json: Buffer): string => {
  try {
    const { sourceVersions: _versions, ...rest } = JSON.parse(json.toString("utf8")) as Record<string, unknown>;
    return JSON.stringify(rest);
  } catch {
    return json.toString("utf8");
  }
};

export type ExportCommandSpec = {
  command: string;
  args: string[];
};

export type ExportChildOptions = {
  onSpawn?: (child: ChildProcess) => void;
  timeoutMs?: number;
  exportCommand?: (projectDir: string) => ExportCommandSpec;
};

export type WatchTestOptions = {
  onStandbyReady?: (child: ChildProcess) => void;
  exportTimeoutMs?: number;
  exportCommand?: (projectDir: string) => ExportCommandSpec;
  initialFilmJson?: Buffer | null;
  initialBundleHash?: string | null;
  reattachMs?: number;
  useDirectoryTreeWatcher?: boolean;
};

type WatchHandle = { close: () => void };

/**
 * Watch `rootDir` and its subdirectories using non-recursive directory `fs.watch` handles.
 * On Linux, Node's built-in `{ recursive: true }` watches individual file inodes and stops
 * reporting changes after an atomic replace (`writeFileSync(tmp)` + `renameSync(tmp, file)`).
 * Non-recursive directory watches stay bound to each directory's inode across file replacements.
 */
export const watchDirectoryTree = (
  rootDir: string,
  onChange: (filename: string | null) => void,
  onRootError: () => void,
): WatchHandle => {
  const watchers = new Map<string, { watcher: FSWatcher; ino: bigint }>(); // bigint: Windows numbers can be too large for number
  let closed = false;

  const closeOne = (dir: string): void => {
    const entry = watchers.get(dir);
    if (!entry) return;
    watchers.delete(dir);
    try {
      entry.watcher.close();
    } catch {
      // ignore close errors
    }
  };

  const closeSubtree = (prefix: string): void => {
    for (const dir of Array.from(watchers.keys())) {
      if (dir === prefix || dir.startsWith(prefix + sep)) {
        closeOne(dir);
      }
    }
  };

  const closeAll = (): void => {
    if (closed) return;
    closed = true;
    for (const dir of Array.from(watchers.keys())) {
      closeOne(dir);
    }
  };

  const attachDir = (dir: string, isRoot: boolean, ino: bigint): void => {
    if (closed) return;
    const existing = watchers.get(dir);
    if (existing) {
      if (ino === 0n || existing.ino === ino) return;
      closeSubtree(dir);
    }
    let w: FSWatcher;
    try {
      w = watch(dir, { recursive: false }, (eventType, filename) => {
        if (closed || watchers.get(dir)?.watcher !== w) return;
        const name =
          typeof filename === "string"
            ? filename
            : filename !== null && filename !== undefined
              ? String(filename)
              : null;
        if (name && name.startsWith("\\\\?\\")) {
          if (isRoot) {
            closeAll();
            onRootError();
          } else {
            closeSubtree(dir);
          }
          return;
        }
        if (eventType === "rename" && name) {
          const childPath = join(dir, name);
          try {
            const st = lstatSync(childPath, { bigint: true });
            if (st.isDirectory() && !st.isSymbolicLink()) {
              scanDir(childPath, st.ino);
            }
          } catch {
            closeSubtree(childPath);
          }
        }
        const rel = name ? relative(rootDir, join(dir, name)) : null;
        onChange(rel);
      });
    } catch (err) {
      if (isRoot) throw err;
      return;
    }
    w.on("error", () => {
      if (watchers.get(dir)?.watcher !== w) return;
      if (isRoot) {
        closeAll();
        onRootError();
      } else {
        closeSubtree(dir);
      }
    });
    watchers.set(dir, { watcher: w, ino });
  };

  const scanDir = (dir: string, knownIno?: bigint): void => {
    if (closed) return;
    let ino = knownIno ?? 0n;
    if (knownIno === undefined) {
      try {
        ino = lstatSync(dir, { bigint: true }).ino;
      } catch (err) {
        if (dir === rootDir) throw err;
        return;
      }
    }
    attachDir(dir, dir === rootDir, ino);
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        scanDir(join(dir, entry.name));
      }
    }
  };

  scanDir(rootDir);
  return { close: closeAll };
};

type EsbuildErrorLike = {
  errors?: Array<{
    text?: unknown;
    location?: { file?: unknown; line?: unknown; column?: unknown } | null;
  }>;
};

const reviewDir = resolve(import.meta.dirname, "..");
const reviewCli = resolve(reviewDir, "review.mts");

export const EXPORT_TIMEOUT_MS = 60_000;
const MAX_STDERR_BYTES = 64 * 1024;
const DEBOUNCE_MS = 200;
const REATTACH_MS = 1000;
const SOUND_FILE_RE = /\.(?:wav|mp3|m4a|ogg)$/i;
const FILE_LINE_RE = /[^\s"'(]+\.(?:[cm]?[tj]sx?|json)(?::\d+(?::\d+)?)?(?:[\s:),]|$)/i;
const BARE_FILE_LOC_RE = /:\d+(?::\d+)?$/;
const ERROR_HEAD_RE = /^(?:[A-Z]\w*Error|Error)\b/;
const TYPELESS_CONT_RE =
  /^(?:Reparsing as ES module because module syntax was detected\.|To eliminate this warning, add "type": "module" to )/;

export const sameName = (actual: string | null | undefined, expected: string): boolean => {
  if (!actual) return false;
  const base = basename(actual);
  return process.platform === "win32"
    ? base.toLowerCase() === expected.toLowerCase()
    : base === expected;
};

const flattenOneLine = (text: string): string => text.replace(/[\r\n]+/g, " ").trim();

const formatTimeoutSeconds = (ms: number): string => {
  if (ms % 1000 === 0) return `${ms / 1000} s`;
  return `${Number((ms / 1000).toFixed(2))} s`;
};

const killProcess = (child: ChildProcess): void => {
  try {
    if (process.platform === "win32") {
      child.kill();
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
};

export const extractStderrLine = (stderr: string, fallback = "unknown error"): string => {
  const rawLines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const lines: string[] = [];
  let inTypelessWarn = false;
  for (const line of rawLines) {
    if (line.startsWith("(node:")) {
      inTypelessWarn = line.includes("MODULE_TYPELESS_PACKAGE_JSON");
      continue;
    }
    if (line.startsWith("(Use `node --trace-")) {
      inTypelessWarn = false;
      continue;
    }
    if (inTypelessWarn && TYPELESS_CONT_RE.test(line)) {
      continue;
    }
    inTypelessWarn = false;
    lines.push(line);
  }
  if (lines.length === 0) return flattenOneLine(fallback) || "unknown error";

  const fileIdx = lines.findIndex(
    (line) => FILE_LINE_RE.test(line) && !line.includes("node:internal/"),
  );
  if (fileIdx >= 0) {
    const fileLine = lines[fileIdx];
    if (BARE_FILE_LOC_RE.test(fileLine)) {
      const errLine = lines.slice(fileIdx + 1).find((line) => ERROR_HEAD_RE.test(line));
      if (errLine) {
        return flattenOneLine(`${fileLine}: ${errLine}`);
      }
    }
    return flattenOneLine(fileLine);
  }

  const nonStack = lines.find((line) => !/^at\s/.test(line));
  return flattenOneLine(nonStack ?? lines[0]);
};

export const oneLineError = (err: unknown): string => {
  if (typeof err === "object" && err !== null && "errors" in err) {
    const list = (err as EsbuildErrorLike).errors;
    if (Array.isArray(list) && list.length > 0) {
      const first = list[0];
      const text = extractStderrLine(
        typeof first?.text === "string" ? first.text : "build failed",
        "build failed",
      );
      const loc = first?.location;
      if (loc && typeof loc.file === "string" && loc.file.length > 0) {
        const lineCol =
          typeof loc.line === "number"
            ? typeof loc.column === "number"
              ? `:${loc.line}:${loc.column}`
              : `:${loc.line}`
            : "";
        return flattenOneLine(`${loc.file}${lineCol}: ${text}`);
      }
      return text;
    }
  }
  const raw = err instanceof Error ? err.message : String(err);
  return extractStderrLine(raw);
};

const readExport = (projectDir: string) => {
  const json = readFileSync(resolve(projectDir, "review", "out", "film.json"));
  return { film: JSON.parse(json.toString("utf8")) as FilmDoc, json };
};

export const runExportChild = (
  projectDir: string,
  opts?: ExportChildOptions | ((child: ChildProcess) => void),
): Promise<{ film: FilmDoc; json: Buffer }> => {
  const resolvedOpts: ExportChildOptions =
    typeof opts === "function" ? { onSpawn: opts } : (opts ?? {});
  const timeoutMs =
    typeof resolvedOpts.timeoutMs === "number" &&
    Number.isFinite(resolvedOpts.timeoutMs) &&
    resolvedOpts.timeoutMs > 0
      ? resolvedOpts.timeoutMs
      : EXPORT_TIMEOUT_MS;
  const spec = resolvedOpts.exportCommand
    ? resolvedOpts.exportCommand(projectDir)
    : {
        command: process.execPath,
        args: ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", reviewCli, "export", projectDir],
      };

  return new Promise((res, rej) => {
    const child = spawn(spec.command, spec.args, {
      stdio: ["ignore", "ignore", "pipe"],
    });
    resolvedOpts.onSpawn?.(child);

    let settled = false;
    let stderrBuf: Buffer = Buffer.alloc(0);

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      killProcess(child);
      try {
        child.stderr?.destroy();
      } catch {
        // ignore
      }
      const msg = `the film export timed out after ${formatTimeoutSeconds(timeoutMs)}`;
      finish(() => rej(new Error(msg)));
    }, timeoutMs);

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      if (part.byteLength >= MAX_STDERR_BYTES) {
        stderrBuf = part.subarray(part.byteLength - MAX_STDERR_BYTES);
        return;
      }
      const combined = stderrBuf.byteLength === 0 ? part : Buffer.concat([stderrBuf, part]);
      stderrBuf =
        combined.byteLength > MAX_STDERR_BYTES
          ? combined.subarray(combined.byteLength - MAX_STDERR_BYTES)
          : combined;
    });

    child.on("error", (err) => {
      finish(() => rej(err));
    });

    child.on("close", (code) => {
      if (settled) return;
      if (code !== 0) {
        const stderrText = stderrBuf.toString("utf8");
        const msg = extractStderrLine(stderrText, `review.mts export exited with code ${code}`);
        finish(() => rej(new Error(msg)));
        return;
      }
      try {
        const result = readExport(projectDir);
        finish(() => res(result));
      } catch (err) {
        finish(() => rej(err));
      }
    });
  });
};

const CHECK_TIMEOUT_MS = 15_000;

/**
 * Would the project's own engine take this effect cue? Runs `review.mts check-draft` as a child, the way the
 * export runs (the server can't import project modules itself). A project whose engine has no `resolve` can't be
 * checked: it answers ok, and the draft shows a marker. `reason` is the engine's text without its
 * `src/blocking.ts EFFECTS[i] (kind):` prefix.
 */
export const runDraftCheck = (
  projectDir: string,
  cue: Record<string, JsonValue>,
  onSpawn?: (child: ChildProcess) => void,
): Promise<{ ok: true } | { ok: false; reason: string }> =>
  new Promise((res, rej) => {
    const child = spawn(
      process.execPath,
      ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", reviewCli, "check-draft", projectDir, "--cue", "-"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    onSpawn?.(child);
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(cue));
    let out = "";
    let err: Buffer = Buffer.alloc(0);
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      killProcess(child);
      finish(() => rej(new Error("checking the effect took too long; try again")));
    }, CHECK_TIMEOUT_MS);
    child.stdout?.on("data", (c: Buffer | string) => {
      out += c.toString();
      if (out.length > 4 * MAX_STDERR_BYTES) out = out.slice(-MAX_STDERR_BYTES);
    });
    child.stderr?.on("data", (c: Buffer | string) => {
      const part = Buffer.isBuffer(c) ? c : Buffer.from(c, "utf8");
      const all = Buffer.concat([err, part]);
      err = all.byteLength > MAX_STDERR_BYTES ? all.subarray(all.byteLength - MAX_STDERR_BYTES) : all;
    });
    child.on("error", (e) => finish(() => rej(e)));
    child.on("close", (code) => {
      if (code !== 0) {
        return finish(() => rej(new Error(extractStderrLine(err.toString("utf8"), `review.mts check-draft exited with code ${code}`))));
      }
      try {
        const line = out.split(/\r?\n/).reverse().find((l) => l.startsWith("@@check-draft@@ "));
        if (line === undefined) throw new Error("checking the effect gave no answer; try again");
        const got = JSON.parse(line.slice("@@check-draft@@ ".length)) as { ok: boolean; reason?: string };
        finish(() => res(got.ok ? { ok: true } : { ok: false, reason: String(got.reason ?? "the engine refused it") }));
      } catch (e) {
        finish(() => rej(e));
      }
    });
  });

type FilmExport = Awaited<ReturnType<typeof runExportChild>>;

type DraftResult = Awaited<ReturnType<typeof runDraftCheck>>;
type Job = { type: "export" } | { type: "check"; cue: Record<string, JsonValue> };
type Answer = { type: "export" } | { type: "check"; result: DraftResult } | { type: "error"; message: string };

// Two slots let a drop check its cue and immediately export without waiting
// for the replacement to boot. An unready slot never delays a request.
function createStandbys(root: string, options?: WatchTestOptions) {
  const children = new Set<ChildProcess>();
  const ready = new Set<ChildProcess>();
  let closed = false;
  const track = (child: ChildProcess) => {
    children.add(child);
    child.once("close", () => {
      children.delete(child);
      if (ready.delete(child)) start();
    });
  };
  const start = () => {
    if (closed || options?.exportCommand) return;
    let child: ChildProcess;
    try {
      child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", reviewCli, "standby"],
        { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    } catch {
      return; // A fresh spawn will report the error if it persists.
    }
    track(child);
    child.on("error", () => killProcess(child));
    child.once("message", message => {
      if (closed || (message as { type: string }).type !== "ready") return;
      ready.add(child);
      options?.onStandbyReady?.(child);
    });
  };
  start();
  start();

  // An absent answer means transport failure. A project error is an answer
  // and must be reported without running the project's code a second time.
  const dispatch = async (job: Job, timeout: number): Promise<Answer | undefined> => {
    if (closed) throw new Error("The window closed.");
    const child = ready.values().next().value;
    if (!child) return;
    ready.delete(child);
    try {
      return await new Promise<Answer | undefined>((resolve, reject) => {
        const timer = setTimeout(() => {
          killProcess(child);
          reject(new Error(job.type === "check" ? "checking the effect took too long; try again"
            : `the film export timed out after ${formatTimeoutSeconds(timeout)}`));
        }, timeout);
        child.once("close", () => {
          clearTimeout(timer);
          if (closed) reject(new Error("The window closed."));
          else resolve(undefined);
        });
        child.once("message", message => {
          clearTimeout(timer);
          const answer = message as Answer;
          if (answer.type === "error") reject(new Error(extractStderrLine(answer.message)));
          else resolve(answer.type === job.type ? answer : undefined);
        });
        try {
          child.send({ ...job, root }, err => { if (err) killProcess(child); });
        } catch {
          killProcess(child); // close resolves the job without an answer
        }
      });
    } finally {
      start();
    }
  };
  return {
    async exportFilm(): Promise<FilmExport> {
      const ms = options?.exportTimeoutMs;
      const timeoutMs = ms && Number.isFinite(ms) && ms > 0 ? ms : EXPORT_TIMEOUT_MS;
      const answer = await dispatch({ type: "export" }, timeoutMs);
      if (closed) throw new Error("The window closed.");
      if (answer?.type === "export") return readExport(root);
      return runExportChild(root, { timeoutMs, exportCommand: options?.exportCommand, onSpawn: track });
    },
    async checkDraft(cue: Record<string, JsonValue>): Promise<DraftResult> {
      const answer = await dispatch({ type: "check", cue }, CHECK_TIMEOUT_MS);
      if (closed) throw new Error("The window closed.");
      if (answer?.type === "check") return answer.result;
      return runDraftCheck(root, cue, track);
    },
    close() {
      closed = true;
      ready.clear();
      for (const child of children) killProcess(child);
    },
  };
}

type FolderSlot = {
  label: string;
  dir: string;
  recursive: boolean;
  onChange: (filename: string | null) => void;
  onRecover: () => void;
  watcher: WatchHandle | null;
  watching: boolean;
  lost: boolean;
  retryTimer: ReturnType<typeof setInterval> | null;
};

const readInitialFilmJson = (root: string, provided?: Buffer | null): Buffer | null => {
  if (provided !== undefined) return provided;
  const outPath = resolve(root, "review", "out", "film.json");
  if (!existsSync(outPath)) return null;
  try {
    return readFileSync(outPath);
  } catch {
    return null;
  }
};

export const watchProject = (
  projectDir: string,
  build: PageBuild,
  emit: (e: ChangeEvent) => void,
  testOpts?: WatchTestOptions,
) => {
  const root = resolve(projectDir);
  const srcDir = join(root, "src");
  const publicDir = join(root, "public");
  const toolsDir = join(root, "tools");
  const toolsOutDir = join(toolsDir, "out");
  const reviewOutDir = join(root, "review");

  const reattachMs =
    typeof testOpts?.reattachMs === "number" &&
    Number.isFinite(testOpts.reattachMs) &&
    testOpts.reattachMs > 0
      ? testOpts.reattachMs
      : REATTACH_MS;

  const extraWatchers = new Set<FSWatcher>();
  let closed = false;
  let filmTimer: ReturnType<typeof setTimeout> | null = null;
  let airTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleAir = () => {
    clearTimeout(airTimer);
    airTimer = setTimeout(() => safeEmit({ type: "air" }), DEBOUNCE_MS);
  };
  let notesTimer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let scheduledAt: number | undefined;
  let immediate = false;

  let lastFilmJson: Buffer | null = readInitialFilmJson(root, testOpts?.initialFilmJson);
  let lastBundleHash: string | null = testOpts?.initialBundleHash ?? null;
  let hadError = false;

  let toolsWatcher: FSWatcher | null = null;
  let watchingTools = false;

  const safeEmit = (event: ChangeEvent): void => {
    if (closed) return;
    if (event.type === "error") {
      hadError = true;
    }
    emit(event);
  };

  const scheduleNotes = (): void => {
    if (closed) return;
    if (notesTimer !== null) clearTimeout(notesTimer);
    notesTimer = setTimeout(() => {
      notesTimer = null;
      safeEmit({ type: "notes" });
      // Notes are requests too: a Submit of notes alone writes only notes.json, and the live push listens for this.
      safeEmit({ type: "requests" });
    }, DEBOUNCE_MS);
  };

  const history = openHistory(root, () => safeEmit({ type: "history" }));
  let historyTimer: ReturnType<typeof setTimeout> | undefined;
  const observeHistory = (rels?: string[]) => {
    clearTimeout(historyTimer);
    try {
      if (rels) {
        historyTimer = setTimeout(observeHistory, DEBOUNCE_MS);
        history.observe(rels);
      } else history.flushNewFiles();
    } catch (err) {
      safeEmit({ type: "error", message: oneLineError(err) });
    }
  };

  const scheduleFilm = (now = false): void => {
    if (closed) return;
    scheduledAt ??= performance.now();
    immediate ||= now;
    if (running) return;
    if (filmTimer !== null) clearTimeout(filmTimer);
    if (immediate) {
      filmTimer = null;
      void runFilmBuild();
      return;
    }
    filmTimer = setTimeout(() => {
      filmTimer = null;
      void runFilmBuild();
    }, DEBOUNCE_MS);
  };

  type Refresh = { resolve: (result: FilmExport) => void; reject: (reason: Error) => void };
  let waiting: Refresh[] = [];
  const runFilmBuild = async (): Promise<void> => {
    if (closed || running) return;
    running = true;
    const requests = waiting;
    waiting = [];
    const started = performance.now();
    const first = scheduledAt ?? started;
    scheduledAt = undefined;
    immediate = false;
    const timings = { debounceMs: started - first, exportMs: 0, bundleMs: 0, totalMs: 0 };
    const timed = async <T,>(key: "exportMs" | "bundleMs", run: () => Promise<T>) => {
      const start = performance.now();
      try {
        return await run();
      } finally {
        timings[key] = performance.now() - start;
      }
    };
    try {
      const [expRes, buildRes] = await Promise.allSettled([
        timed("exportMs", standby.exportFilm),
        timed("bundleMs", () => build.rebuild()),
      ]);
      if (closed) {
        requests.forEach(r => r.reject(new Error("The window closed.")));
        return;
      }

      // A page bundle error does not undo an exported project setting.
      for (const request of requests) {
        if (expRes.status === "fulfilled") request.resolve(expRes.value);
        else request.reject(new Error(oneLineError(expRes.reason)));
      }
      if (expRes.status === "rejected") {
        safeEmit({ type: "error", message: oneLineError(expRes.reason) });
      } else if (buildRes.status === "rejected") {
        safeEmit({ type: "error", message: oneLineError(buildRes.reason) });
      } else {
        const nextJson = expRes.value.json;
        const nextHash = buildRes.value.hash;
        const sameFilm = lastFilmJson !== null && nextJson.equals(lastFilmJson);
        // A save that changes only a film file's bytes changes sourceVersions and nothing else: not a film event.
        const sameFilmBody = sameFilm || (lastFilmJson !== null && withoutVersions(nextJson) === withoutVersions(lastFilmJson));
        const sameBundle = lastBundleHash !== null && nextHash === lastBundleHash;
        lastFilmJson = nextJson;
        lastBundleHash = nextHash;

        if (hadError || !sameFilmBody || !sameBundle) {
          hadError = false;
          timings.totalMs = performance.now() - first;
          safeEmit({
            type: "film",
            engineKey: expRes.value.film.engineKey,
            compileKey: expRes.value.film.compileKey,
            viewKey: expRes.value.film.viewKey,
            sceneKey: expRes.value.film.sceneKey,
            fxKey: expRes.value.film.fxKey,
            walkKey: expRes.value.film.walkKey,
            bundleHash: nextHash,
            ms: Math.round(performance.now() - started),
            timings,
          });
        } else if (!sameFilm) {
          safeEmit({ type: "versions" });
        }
      }
    } finally {
      running = false;
      if (!closed && scheduledAt !== undefined) scheduleFilm();
    }
  };

  const closeWatcherSafe = (w: WatchHandle | null): void => {
    if (!w) return;
    extraWatchers.delete(w as FSWatcher);
    try {
      w.close();
    } catch {
      // ignore close errors
    }
  };

  const stopSlotRetry = (slot: FolderSlot): void => {
    if (slot.retryTimer !== null) {
      clearInterval(slot.retryTimer);
      slot.retryTimer = null;
    }
  };

  const detachSlot = (slot: FolderSlot): void => {
    const prev = slot.watcher;
    slot.watcher = null;
    slot.watching = false;
    closeWatcherSafe(prev);
  };

  const startSlotRetry = (slot: FolderSlot): void => {
    if (closed || slot.retryTimer !== null) return;
    slot.retryTimer = setInterval(() => {
      if (closed) {
        stopSlotRetry(slot);
        return;
      }
      if (slot.watching) {
        stopSlotRetry(slot);
        return;
      }
      if (existsSync(slot.dir)) {
        attachSlot(slot, true);
      }
    }, reattachMs);
    slot.retryTimer.unref();
  };

  const markSlotLost = (slot: FolderSlot, emitError: boolean): void => {
    if (closed) return;
    detachSlot(slot);
    if (!slot.lost) {
      slot.lost = true;
      if (emitError) {
        safeEmit({
          type: "error",
          message: `stopped watching ${slot.label}: watching again when it is back`,
        });
      }
      if (slot.dir === srcDir && !existsSync(srcDir)) observeHistory(["src"]);
    }
    startSlotRetry(slot);
  };

  const attachSlot = (slot: FolderSlot, triggerRecover: boolean): boolean => {
    if (closed || slot.watching || !existsSync(slot.dir)) return false;
    try {
      const useTree =
        slot.recursive &&
        (testOpts?.useDirectoryTreeWatcher === true ||
          (process.platform !== "win32" && process.platform !== "darwin"));
      let handle: WatchHandle;
      if (useTree) {
        handle = watchDirectoryTree(
          slot.dir,
          (name) => {
            if (closed || slot.watcher !== handle) return;
            slot.onChange(name);
          },
          () => {
            if (slot.watcher !== handle) return;
            markSlotLost(slot, true);
          },
        );
      } else {
        const w = watch(slot.dir, { recursive: slot.recursive }, (_eventType, filename) => {
          if (closed || slot.watcher !== w) return;
          const name =
            typeof filename === "string"
              ? filename
              : filename !== null && filename !== undefined
                ? String(filename)
                : null;
          // On Windows, deleting a watched folder can spin with "\\?\" device paths.
          if (name && name.startsWith("\\\\?\\")) {
            markSlotLost(slot, true);
            return;
          }
          slot.onChange(name);
        });
        w.on("error", () => {
          if (slot.watcher !== w) return;
          markSlotLost(slot, true);
        });
        handle = w;
      }
      slot.watcher = handle;
      slot.watching = true;
      stopSlotRetry(slot);
      const wasLost = slot.lost;
      slot.lost = false;
      if (triggerRecover || wasLost) {
        slot.onRecover();
      }
      return true;
    } catch {
      return false;
    }
  };

  const handleSlotParentEvent = (slot: FolderSlot): void => {
    if (closed) return;
    const exists = existsSync(slot.dir);
    if (slot.watching) {
      if (!exists) {
        markSlotLost(slot, true);
      } else {
        // Folder may have been replaced in place (e.g., rename away + new folder created).
        detachSlot(slot);
        attachSlot(slot, true);
      }
    } else if (exists) {
      attachSlot(slot, true);
    }
  };

  const srcSlot: FolderSlot = {
    label: "src",
    dir: srcDir,
    recursive: true,
    onChange: (filename) => {
      const rel = filename ? "src/" + filename : "src";
      if (!filename || coveredPath(rel)) observeHistory([rel]);
      scheduleFilm();
    },
    onRecover: () => {
      observeHistory(["src"]);
      scheduleFilm();
    },
    watcher: null,
    watching: false,
    lost: false,
    retryTimer: null,
  };

  const publicSlot: FolderSlot = {
    label: "public",
    dir: publicDir,
    recursive: false,
    onChange: (filename) => {
      if (sameName(filename, "air.json")) scheduleAir();
      if (filename && SOUND_FILE_RE.test(basename(filename))) {
        scheduleFilm();
      }
    },
    onRecover: () => {
      scheduleFilm();
    },
    watcher: null,
    watching: false,
    lost: false,
    retryTimer: null,
  };

  const toolsOutSlot: FolderSlot = {
    label: "tools/out",
    dir: toolsOutDir,
    recursive: false,
    onChange: (filename) => {
      if (sameName(filename, "timeline.json")) {
        scheduleFilm();
      }
    },
    onRecover: () => {
      scheduleFilm();
    },
    watcher: null,
    watching: false,
    lost: false,
    retryTimer: null,
  };

  // Only Library items appear in a film. Text, take and close notifications
  // still go to every tab, but must not re-export a walk for a typed direction.
  const draftBytes = (): string => {
    let raw: string;
    try { raw = readFileSync(join(reviewOutDir, "drafts.json"), "utf8"); }
    catch { return "[]"; }
    try {
      const doc = JSON.parse(raw) as { format: string; version: number; drafts: import("./drafts.mts").Draft[] };
      if (doc.format === "splat-walkthrough-drafts" && doc.version === 1) {
        return JSON.stringify(doc.drafts.filter(d => d.status === "open" && d.item !== null));
      }
    } catch { /* An unreadable or older store may still need a fresh build. */ }
    return "raw:" + raw;
  };
  let scheduledDrafts = draftBytes();
  const reviewSlot: FolderSlot = {
    label: "review",
    dir: reviewOutDir,
    recursive: false,
    onChange: (filename) => {
      if (sameName(filename, "notes.json")) {
        scheduleNotes();
      }
      if (sameName(filename, "drafts.json")) {
        safeEmit({ type: "requests" });
        const bytes = draftBytes();
        if (bytes === scheduledDrafts) return;
        scheduledDrafts = bytes;
        scheduleFilm();
      }
    },
    onRecover: () => {
      if (existsSync(join(reviewOutDir, "notes.json"))) {
        scheduleNotes();
      }
      if (existsSync(join(reviewOutDir, "drafts.json"))) {
        safeEmit({ type: "requests" });
        scheduleFilm();
      }
    },
    watcher: null,
    watching: false,
    lost: false,
    retryTimer: null,
  };

  const slots = [srcSlot, publicSlot, toolsOutSlot, reviewSlot];

  const attachToolsParentWatcher = (): void => {
    if (closed || watchingTools || !existsSync(toolsDir)) return;
    try {
      const w = watch(toolsDir, { recursive: false }, (eventType, filename) => {
        if (closed || toolsWatcher !== w) return;
        const name =
          typeof filename === "string"
            ? filename
            : filename !== null && filename !== undefined
              ? String(filename)
              : null;
        if (name && name.startsWith("\\\\?\\")) {
          watchingTools = false;
          toolsWatcher = null;
          closeWatcherSafe(w);
          if (toolsOutSlot.watching && !existsSync(toolsOutDir)) {
            markSlotLost(toolsOutSlot, true);
          }
          return;
        }
        if (eventType === "rename" && sameName(name, "out")) {
          handleSlotParentEvent(toolsOutSlot);
        }
      });
      w.on("error", () => {
        if (toolsWatcher !== w) return;
        watchingTools = false;
        toolsWatcher = null;
        closeWatcherSafe(w);
      });
      toolsWatcher = w;
      watchingTools = true;
      extraWatchers.add(w);
    } catch {
      // ignore
    }
  };

  // Attach initial watchers for all four target folders.
  attachSlot(srcSlot, false);
  attachSlot(publicSlot, false);
  attachToolsParentWatcher();
  attachSlot(toolsOutSlot, false);
  attachSlot(reviewSlot, false);

  // Always watch top-level <project> (non-recursive) so renamed/deleted/late-appearing
  // src, public, tools, and review folders are detected without watching node_modules, out,
  // hyperframes, or review/out.
  try {
    const rootWatcher = watch(root, { recursive: false }, (eventType, filename) => {
      if (closed) return;
      const name =
        typeof filename === "string"
          ? filename
          : filename !== null && filename !== undefined
            ? String(filename)
            : null;
      if (eventType !== "rename") return;
      if (sameName(name, "src")) {
        handleSlotParentEvent(srcSlot);
      } else if (sameName(name, "public")) {
        handleSlotParentEvent(publicSlot);
      } else if (sameName(name, "review")) {
        handleSlotParentEvent(reviewSlot);
      } else if (sameName(name, "tools")) {
        if (!existsSync(toolsDir)) {
          if (toolsWatcher) {
            const prev = toolsWatcher;
            toolsWatcher = null;
            watchingTools = false;
            closeWatcherSafe(prev);
          }
          if (toolsOutSlot.watching) {
            markSlotLost(toolsOutSlot, true);
          }
        } else {
          if (toolsWatcher) {
            const prev = toolsWatcher;
            toolsWatcher = null;
            watchingTools = false;
            closeWatcherSafe(prev);
          }
          attachToolsParentWatcher();
          handleSlotParentEvent(toolsOutSlot);
        }
      }
    });
    rootWatcher.on("error", () => {
      closeWatcherSafe(rootWatcher);
    });
    extraWatchers.add(rootWatcher);
  } catch {
    // ignore
  }

  const standby = createStandbys(root, testOpts);
  return {
    history,
    buildNow: () => {
      scheduledDrafts = draftBytes();
      scheduleFilm(true);
    },
    checkDraft: standby.checkDraft,
    refresh: (now = false) => new Promise<FilmExport>((resolve, reject) => {
      if (closed) {
        reject(new Error("The window closed."));
        return;
      }
      waiting.push({ resolve, reject });
      scheduleFilm(now);
    }),
    close: (): void => {
      waiting.forEach(r => r.reject(new Error("The window closed.")));
      waiting = [];
      if (closed) return;
      observeHistory();
      closed = true;
      if (filmTimer !== null) {
        clearTimeout(filmTimer);
        filmTimer = null;
      }
      clearTimeout(airTimer);
      if (notesTimer !== null) {
        clearTimeout(notesTimer);
        notesTimer = null;
      }
      standby.close();
      for (const slot of slots) {
        stopSlotRetry(slot);
        detachSlot(slot);
      }
      if (toolsWatcher) {
        const prev = toolsWatcher;
        toolsWatcher = null;
        watchingTools = false;
        closeWatcherSafe(prev);
      }
      for (const w of Array.from(extraWatchers)) {
        closeWatcherSafe(w);
      }
      extraWatchers.clear();
    },
  };
};
