import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { PageBuild } from "./build.mts";
import type { FilmDoc } from "./film-types.ts";

export type ChangeEvent =
  | { type: "film"; engineKey: string; bundleHash: string; ms: number }
  | { type: "error"; message: string }
  | { type: "notes" };

type EsbuildErrorLike = {
  errors?: Array<{
    text?: unknown;
    location?: { file?: unknown; line?: unknown; column?: unknown } | null;
  }>;
};

const reviewDir = resolve(import.meta.dirname, "..");
const reviewCli = resolve(reviewDir, "review.mts");

const DEBOUNCE_MS = 200;
const SOUND_FILE_RE = /\.(?:wav|mp3|m4a|ogg)$/i;
const FILE_LINE_RE = /[^\s"'(]+\.(?:[cm]?[tj]sx?|json)(?::\d+(?::\d+)?)?(?:[\s:),]|$)/i;
const BARE_FILE_LOC_RE = /:\d+(?::\d+)?$/;
const ERROR_HEAD_RE = /^(?:[A-Z]\w*Error|Error)\b/;

const sameName = (actual: string | null | undefined, expected: string): boolean => {
  if (!actual) return false;
  const base = basename(actual);
  return process.platform === "win32"
    ? base.toLowerCase() === expected.toLowerCase()
    : base === expected;
};

const flattenOneLine = (text: string): string => text.replace(/[\r\n]+/g, " ").trim();

export const extractStderrLine = (stderr: string, fallback = "unknown error"): string => {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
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

export const runExportChild = (
  projectDir: string,
  onSpawn?: (child: ChildProcess) => void,
): Promise<{ film: FilmDoc; json: Buffer }> =>
  new Promise((res, rej) => {
    const child = spawn(process.execPath, [reviewCli, "export", projectDir], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    onSpawn?.(child);
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", rej);
    child.on("close", (code) => {
      if (code !== 0) {
        const msg = extractStderrLine(stderr, `review.mts export exited with code ${code}`);
        rej(new Error(msg));
        return;
      }
      try {
        const outPath = resolve(projectDir, "review", "out", "film.json");
        const json = readFileSync(outPath);
        const film = JSON.parse(json.toString("utf8")) as FilmDoc;
        res({ film, json });
      } catch (err) {
        rej(err);
      }
    });
  });

export const watchProject = (
  projectDir: string,
  build: PageBuild,
  emit: (e: ChangeEvent) => void,
): { close: () => void } => {
  const root = resolve(projectDir);
  const srcDir = join(root, "src");
  const publicDir = join(root, "public");
  const toolsDir = join(root, "tools");
  const toolsOutDir = join(toolsDir, "out");
  const reviewOutDir = join(root, "review");

  const watchers = new Set<FSWatcher>();
  let closed = false;
  let filmTimer: ReturnType<typeof setTimeout> | null = null;
  let notesTimer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let rerunQueued = false;
  let activeChild: ChildProcess | null = null;

  let watchingTools = false;
  let watchingToolsOut = false;
  let watchingReview = false;

  const safeEmit = (event: ChangeEvent): void => {
    if (closed) return;
    emit(event);
  };

  const scheduleNotes = (): void => {
    if (closed) return;
    if (notesTimer !== null) clearTimeout(notesTimer);
    notesTimer = setTimeout(() => {
      notesTimer = null;
      safeEmit({ type: "notes" });
    }, DEBOUNCE_MS);
  };

  const scheduleFilm = (): void => {
    if (closed) return;
    if (running) {
      rerunQueued = true;
      return;
    }
    if (filmTimer !== null) clearTimeout(filmTimer);
    filmTimer = setTimeout(() => {
      filmTimer = null;
      void runFilmBuild();
    }, DEBOUNCE_MS);
  };

  const runFilmBuild = async (): Promise<void> => {
    if (closed || running) return;
    running = true;
    const started = performance.now();
    try {
      const [expRes, buildRes] = await Promise.allSettled([
        runExportChild(root, (child) => {
          activeChild = child;
          if (closed) {
            child.kill();
          }
        }),
        build.rebuild(),
      ]);
      activeChild = null;
      if (closed) return;

      if (expRes.status === "rejected") {
        safeEmit({ type: "error", message: oneLineError(expRes.reason) });
      } else if (buildRes.status === "rejected") {
        safeEmit({ type: "error", message: oneLineError(buildRes.reason) });
      } else {
        safeEmit({
          type: "film",
          engineKey: expRes.value.film.engineKey,
          bundleHash: buildRes.value.hash,
          ms: Math.round(performance.now() - started),
        });
      }
    } finally {
      activeChild = null;
      running = false;
      if (!closed && rerunQueued) {
        rerunQueued = false;
        scheduleFilm();
      }
    }
  };

  const addWatcher = (
    target: string,
    opts: { recursive: boolean },
    onEvent: (eventType: string, filename: string | null) => void,
  ): boolean => {
    if (closed || !existsSync(target)) return false;
    try {
      const w = watch(target, opts, (eventType, filename) => {
        if (closed) return;
        const name =
          typeof filename === "string"
            ? filename
            : filename !== null && filename !== undefined
              ? String(filename)
              : null;
        onEvent(eventType, name);
      });
      w.on("error", () => {
        watchers.delete(w);
        try {
          w.close();
        } catch {
          // ignore close errors
        }
      });
      watchers.add(w);
      return true;
    } catch {
      return false;
    }
  };

  const attachToolsOutWatcher = (): void => {
    if (watchingToolsOut || !existsSync(toolsOutDir)) return;
    watchingToolsOut = addWatcher(toolsOutDir, { recursive: false }, (_ev, filename) => {
      if (sameName(filename, "timeline.json")) {
        scheduleFilm();
      }
    });
  };

  const attachToolsWatcher = (): void => {
    if (watchingTools || !existsSync(toolsDir)) return;
    watchingTools = addWatcher(toolsDir, { recursive: false }, (_ev, filename) => {
      if (sameName(filename, "out") && existsSync(toolsOutDir)) {
        const wasWatching = watchingToolsOut;
        attachToolsOutWatcher();
        if (!wasWatching && existsSync(join(toolsOutDir, "timeline.json"))) {
          scheduleFilm();
        }
      }
    });
    attachToolsOutWatcher();
  };

  const attachReviewWatcher = (notifyIfNotesExist: boolean): void => {
    if (watchingReview || !existsSync(reviewOutDir)) return;
    watchingReview = addWatcher(reviewOutDir, { recursive: false }, (_ev, filename) => {
      if (sameName(filename, "notes.json")) {
        scheduleNotes();
      }
    });
    if (notifyIfNotesExist && watchingReview && existsSync(join(reviewOutDir, "notes.json"))) {
      scheduleNotes();
    }
  };

  // Watch <project>/src recursively (all depths).
  addWatcher(srcDir, { recursive: true }, () => {
    scheduleFilm();
  });

  // Watch <project>/public for sound files only (non-recursive).
  addWatcher(publicDir, { recursive: false }, (_ev, filename) => {
    if (filename && SOUND_FILE_RE.test(basename(filename))) {
      scheduleFilm();
    }
  });

  // Watch <project>/tools/out/timeline.json and <project>/review/notes.json (never review/out).
  attachToolsWatcher();
  attachReviewWatcher(false);

  // If tools/ or review/ did not exist at startup, watch only top-level directory creation.
  if (!watchingReview || !watchingTools) {
    addWatcher(root, { recursive: false }, (_ev, filename) => {
      if (sameName(filename, "review") && !watchingReview && existsSync(reviewOutDir)) {
        attachReviewWatcher(true);
      } else if (sameName(filename, "tools") && !watchingTools && existsSync(toolsDir)) {
        attachToolsWatcher();
        if (existsSync(join(toolsOutDir, "timeline.json"))) {
          scheduleFilm();
        }
      }
    });
  }

  return {
    close: (): void => {
      if (closed) return;
      closed = true;
      if (filmTimer !== null) {
        clearTimeout(filmTimer);
        filmTimer = null;
      }
      if (notesTimer !== null) {
        clearTimeout(notesTimer);
        notesTimer = null;
      }
      if (activeChild) {
        try {
          activeChild.kill();
        } catch {
          // ignore
        }
        activeChild = null;
      }
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
      watchers.clear();
    },
  };
};
