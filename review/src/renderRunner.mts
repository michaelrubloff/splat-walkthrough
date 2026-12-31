import {
  execFile,
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FilmDoc } from "./film-types.ts";
import { getMachineFacts, sampleGpuMemoryUsedMiB } from "./machine.mts";
import {
  appendRenderHistory,
  computeProjectRenderPlan,
  parseProgressLine,
  UNKNOWN_ENGINE_REASON,
} from "./renderPlan.mts";
import { childPath, renderPythonAdvice, renderPythonChoice, type RenderPythonDeps } from "./renderPython.mts";
import type {
  MachineFacts,
  RenderChoiceId,
  RenderPlan,
  RenderState,
} from "./render-types.ts";

const MAX_LAST_LINES = 20;
export const GPU_SAMPLE_INTERVAL_MS = 500;
const HF_LOG_POLL_MS = 500;
const PROGRESS_EMIT_MIN_MS = 200;
const CANCEL_WAIT_MS = 5000;
const CANCEL_FORCE_TIMEOUT_MS = 15_000;
const EXIT_FINALIZE_DELAY_MS = 500;
const POSIX_TERM_GRACE_MS = 2500;
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
// Characters that cmd.exe interprets as command separators, pipes, redirection, escapes, or env expansion.
const CMD_META_RE = /[&|<>^%!()"\r\n]/;

export const hasCmdMetacharacters = (args: readonly string[]): boolean =>
  args.some((arg) => CMD_META_RE.test(arg));

export const CMD_META_ERROR =
  "Cannot start npx without tools/prio.py because a path or argument contains a shell character (&, |, <, >, ^, %, !, parentheses, or quotes).";

// Module-level registry of live render PIDs so a synchronous `exit` handler can end them on crashes.
const liveRenderPids = new Set<number>();
let exitHookRegistered = false;

const parsePsDescendants = (psOutput: string, rootPid: number): number[] => {
  const childrenByParent = new Map<number, number[]>();
  for (const rawLine of psOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || pid <= 0) continue;
    const list = childrenByParent.get(ppid);
    if (list) list.push(pid);
    else childrenByParent.set(ppid, [pid]);
  }
  const descendants: number[] = [];
  const seen = new Set<number>([rootPid]);
  const queue: number[] = [rootPid];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const kid of childrenByParent.get(cur) ?? []) {
      if (seen.has(kid)) continue;
      seen.add(kid);
      descendants.push(kid);
      queue.push(kid);
    }
  }
  return descendants;
};

const listPosixDescendants = (rootPid: number): Promise<number[]> =>
  new Promise((res) => {
    try {
      execFile(
        "ps",
        ["-A", "-o", "pid=,ppid="],
        { timeout: 2000, maxBuffer: 1024 * 1024, encoding: "utf8" },
        (err, stdout) => {
          if (err || typeof stdout !== "string") {
            res([]);
            return;
          }
          res(parsePsDescendants(stdout, rootPid));
        },
      );
    } catch {
      res([]);
    }
  });

const listPosixDescendantsSync = (rootPid: number): number[] => {
  try {
    const out = execFileSync("ps", ["-A", "-o", "pid=,ppid="], {
      timeout: 2000,
      maxBuffer: 1024 * 1024,
      encoding: "utf8",
    });
    return parsePsDescendants(out, rootPid);
  } catch {
    return [];
  }
};

const signalPidSafe = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(pid, signal);
  } catch {
    // ignore ESRCH / EPERM
  }
};

export const killProcessTreeSync = (pid: number): void => {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 3000,
      });
    } catch {
      signalPidSafe(pid, "SIGKILL");
    }
    return;
  }
  const descendants = listPosixDescendantsSync(pid);
  signalPidSafe(-pid, "SIGTERM");
  signalPidSafe(pid, "SIGTERM");
  for (const d of descendants) signalPidSafe(d, "SIGTERM");
  signalPidSafe(-pid, "SIGKILL");
  signalPidSafe(pid, "SIGKILL");
  for (const d of descendants) signalPidSafe(d, "SIGKILL");
};

const ensureExitHook = (): void => {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.on("exit", () => {
    for (const pid of Array.from(liveRenderPids)) {
      killProcessTreeSync(pid);
    }
    liveRenderPids.clear();
  });
};

export type RenderSpawnFn = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => ChildProcess;

export type RevealFileFn = (filePath: string) => Promise<void> | void;

export type RenderRunnerDeps = {
  spawn?: RenderSpawnFn;
  killProcessTree?: (child: ChildProcess) => Promise<void>;
  getMachineFacts?: (projectDir: string) => Promise<MachineFacts>;
  sampleGpuUsedMiB?: (gpuIndex?: number) => Promise<number | null>;
  revealFile?: RevealFileFn;
  gpuSampleIntervalMs?: number;
  hfLogPollMs?: number;
  cancelWaitMs?: number;
  cancelTimeoutMs?: number;
  exitFinalizeDelayMs?: number;
  now?: () => number;
  platform?: string;
  python?: RenderPythonDeps;
};

export type StartRenderResult =
  | { ok: true; state: RenderState }
  | { ok: false; status: number; error: string };

export type DismissRenderResult =
  | { ok: true; state: RenderState }
  | { ok: false; status: number; error: string };

export type RevealRenderResult =
  | { ok: true; path: string }
  | { ok: false; status: number; error: string };

export type RenderRunner = {
  plan: (film: FilmDoc, look?: string) => Promise<RenderPlan>;
  state: () => RenderState;
  start: (film: FilmDoc, choice: RenderChoiceId, force: boolean, look?: string) => Promise<StartRenderResult>;
  cancel: () => Promise<RenderState>;
  dismiss: () => DismissRenderResult;
  reveal: () => Promise<RevealRenderResult>;
  close: () => Promise<void>;
};

// Resolve the guard in this installation, never in an older film. The server still
// owns the whole subprocess tree and its existing cancellation and progress pipes.
const gpuGuard = fileURLToPath(new URL("../../tools/gpulock.py", import.meta.url));
export function guardedRender(python: string, root: string, command: string, args: string[], output: string) {
  return [python, "-I", "-B", gpuGuard, "run", "--name", "Review render", "--wait", "0",
    "--project", root, "--warn-low-memory", "--new-output", output, "--", command, ...args];
}

export const killProcessTree = async (
  child: ChildProcess,
  opts?: { graceMs?: number },
): Promise<void> => {
  const pid = child.pid;
  if (!pid) {
    try {
      child.kill();
    } catch {
      // ignore
    }
    return;
  }
  if (process.platform === "win32") {
    await new Promise<void>((res) => {
      try {
        const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        let done = false;
        const finish = (): void => {
          if (done) return;
          done = true;
          res();
        };
        killer.once("error", () => {
          try {
            child.kill();
          } catch {
            // ignore
          }
          finish();
        });
        killer.once("close", finish);
        setTimeout(finish, 3000).unref();
      } catch {
        try {
          child.kill();
        } catch {
          // ignore
        }
        res();
      }
    });
    return;
  }

  // POSIX:
  // 1. Find descendants by parent PID (catches headless Chrome launched in its own detached group by
  //    Remotion / Puppeteer).
  // 2. Send SIGTERM to the process group (-pid), pid, and descendants so drivers can close Chrome cleanly.
  // 3. Wait briefly for child close, then send SIGKILL to the group and any remaining descendants.
  const initialDescendants = await listPosixDescendants(pid);
  signalPidSafe(-pid, "SIGTERM");
  signalPidSafe(pid, "SIGTERM");
  for (const d of initialDescendants) {
    signalPidSafe(d, "SIGTERM");
  }

  const graceMs = opts?.graceMs ?? POSIX_TERM_GRACE_MS;
  if (child.exitCode === null && child.signalCode === null && graceMs > 0) {
    await new Promise<void>((res) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.removeListener("close", done);
        child.removeListener("exit", done);
        res();
      };
      const timer = setTimeout(done, graceMs);
      timer.unref();
      child.once("close", done);
      child.once("exit", done);
    });
  }

  const remainingDescendants = await listPosixDescendants(pid);
  const allToKill = new Set<number>([...initialDescendants, ...remainingDescendants]);
  signalPidSafe(-pid, "SIGKILL");
  signalPidSafe(pid, "SIGKILL");
  for (const d of allToKill) {
    signalPidSafe(d, "SIGKILL");
  }
};

export const spawnRevealCommand = (
  command: string,
  args: string[],
  spawnImpl: typeof spawn = spawn,
): Promise<void> =>
  new Promise((res, rej) => {
    let settled = false;
    let child: ChildProcess;
    try {
      child = spawnImpl(command, args, { detached: true, stdio: "ignore", windowsHide: true });
    } catch (err) {
      rej(new Error(`Could not open the folder: ${err instanceof Error ? err.message : String(err)}`));
      return;
    }
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.unref();
      } catch {
        // ignore
      }
      res();
    }, 1000);
    timer.unref();

    // Always keep an error listener attached so async spawn errors never crash the server.
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (err.code === "ENOENT") {
        rej(new Error(`Could not open the folder: ${command} was not found.`));
      } else {
        rej(new Error(`Could not open the folder: ${err.message}`));
      }
    });

    child.once("spawn", () => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      try {
        child.unref();
      } catch {
        // ignore
      }
      res();
    });
  });

export const defaultRevealFile: RevealFileFn = (filePath: string): Promise<void> => {
  if (process.platform === "win32") {
    return spawnRevealCommand("explorer.exe", [`/select,${filePath}`]);
  }
  if (process.platform === "darwin") {
    return spawnRevealCommand("open", ["-R", filePath]);
  }
  return spawnRevealCommand("xdg-open", [dirname(filePath)]);
};

const cleanupPartialOutputs = (absOutPath: string): void => {
  const candidates = [absOutPath, absOutPath.replace(/\.mp4$/i, "") + ".raw.mp4"];
  for (const file of candidates) {
    try {
      if (existsSync(file)) {
        rmSync(file, { force: true });
      }
    } catch {
      // ignore cleanup failures
    }
  }
};

const createLineSplitter = (
  onLine: (line: string) => void,
): { push: (chunk: string) => void; flush: () => void } => {
  let pending = "";
  return {
    push: (chunk: string) => {
      pending += chunk;
      const parts = pending.split(/\r\n|\n|\r/);
      pending = parts.pop() ?? "";
      for (const part of parts) {
        onLine(part);
      }
    },
    flush: () => {
      if (pending.length > 0) {
        const tail = pending;
        pending = "";
        onLine(tail);
      }
    },
  };
};

export const createRenderRunner = (
  projectDir: string,
  emit: (state: RenderState) => void,
  deps?: RenderRunnerDeps,
): RenderRunner => {
  const root = resolve(projectDir);
  const killTreeFn = deps?.killProcessTree ?? killProcessTree;
  const machineFn = deps?.getMachineFacts ?? getMachineFacts;
  const sampleGpuFn =
    deps?.sampleGpuUsedMiB ?? ((gpuIndex?: number) => sampleGpuMemoryUsedMiB({ gpuIndex }));
  const revealFn = deps?.revealFile ?? defaultRevealFile;
  const gpuIntervalMs = deps?.gpuSampleIntervalMs ?? GPU_SAMPLE_INTERVAL_MS;
  const hfPollMs = deps?.hfLogPollMs ?? HF_LOG_POLL_MS;
  const cancelWaitMs = deps?.cancelWaitMs ?? CANCEL_WAIT_MS;
  const cancelTimeoutMs = deps?.cancelTimeoutMs ?? CANCEL_FORCE_TIMEOUT_MS;
  const exitFinalizeDelayMs = deps?.exitFinalizeDelayMs ?? EXIT_FINALIZE_DELAY_MS;
  const nowFn = deps?.now ?? (() => Date.now());
  const platform = deps?.platform ?? process.platform;

  ensureExitHook();

  type ActiveJob = {
    child: ChildProcess;
    choice: RenderChoiceId;
    label: string;
    engine: FilmDoc["project"]["engine"];
    outputFile: string;
    absOutPath: string;
    width: number;
    height: number;
    frame: number;
    totalFrames: number;
    splatCount: number | null;
    gpuName: string | null;
    gpuIndex: number;
    startedAtIso: string;
    startedAtMs: number;
    look?: string;
    /** When the counted pass began. A look can meter first, and that pass prints its own frame counts. */
    countedFromMs: number;
    metering: boolean;
    canceling: boolean;
    /** Set when the cancel timeout gave up waiting: a late exit must not touch newer state or files. */
    abandoned: boolean;
    lastLines: string[];
    warning?: string;
    ownsOutput: boolean;
    lastEmitMs: number;
    lastEmittedFrame: number;
    progressTimer: ReturnType<typeof setTimeout> | null;
    exitTimer: ReturnType<typeof setTimeout> | null;
    cancelForceTimer: ReturnType<typeof setTimeout> | null;
    baselineGpuMiB: number | null;
    peakGpuDeltaMiB: number | null;
    gpuTimer: ReturnType<typeof setInterval> | null;
    hfLogTimer: ReturnType<typeof setInterval> | null;
    donePromise: Promise<void>;
    resolveDone: () => void;
  };

  let currentState: RenderState = { status: "idle" };
  let active: ActiveJob | null = null;
  let starting = false;
  let cancelRequestedWhileStarting = false;
  let startingDonePromise: Promise<void> | null = null;
  let lastFinishedPath: string | null = null;
  let closed = false;
  // Output paths of canceled renders that were given up on after the cancel timeout but have not exited yet.
  // The planner skips them, so a newer render never writes (or later loses) the same file.
  const abandonedOutputs = new Set<string>();

  const computeRunningState = (job: ActiveJob): RenderState => {
    const elapsedRaw = Math.max(0, (nowFn() - job.startedAtMs) / 1000);
    let etaSeconds: number | null = null;
    if (job.frame > 0 && job.totalFrames > 0 && elapsedRaw > 0) {
      const remaining = Math.max(0, job.totalFrames - job.frame);
      const counted = Math.max(0, (nowFn() - job.countedFromMs) / 1000);
      etaSeconds = Math.round((counted / job.frame) * remaining);
    }
    return {
      status: "running",
      choice: job.choice,
      label: job.label,
      engine: job.engine,
      outputFile: job.outputFile,
      width: job.width,
      height: job.height,
      frame: job.frame,
      totalFrames: job.totalFrames,
      startedAt: job.startedAtIso,
      elapsedSeconds: Math.round(elapsedRaw),
      etaSeconds,
      canceling: job.canceling,
      ...(job.warning && { warning: job.warning }),
    };
  };

  const getState = (): RenderState => {
    if (active) return computeRunningState(active);
    if (currentState.status === "failed") {
      return { ...currentState, lastLines: [...currentState.lastLines] };
    }
    return { ...currentState };
  };

  const broadcast = (next: RenderState): void => {
    currentState = next;
    if (!closed) {
      emit(getState());
    }
  };

  const pushLastLine = (job: ActiveJob, rawLine: string): void => {
    const cleaned = rawLine.replace(ANSI_RE, "").trimEnd();
    if (!cleaned.trim()) return;
    job.lastLines.push(cleaned);
    while (job.lastLines.length > MAX_LAST_LINES) {
      job.lastLines.shift();
    }
  };

  const handleOutputLine = (job: ActiveJob, rawLine: string, recordLine: boolean): void => {
    if (recordLine) {
      pushLastLine(job, rawLine);
      // tools/render_look.py names each pass as it starts
      if (job.look && /^look: (metering|rendering)$/.test(rawLine)) {
        job.metering = rawLine === "look: metering";
        job.countedFromMs = nowFn();
        return;
      }
    }
    if (job.metering) return;
    const progress = parseProgressLine(job.engine, rawLine, job.totalFrames);
    if (!progress) return;
    const nextFrame = Math.max(job.frame, progress.frame);
    const nextTotal = progress.totalFrames > 0 ? progress.totalFrames : job.totalFrames;
    if (nextFrame !== job.frame || nextTotal !== job.totalFrames) {
      job.frame = nextFrame;
      job.totalFrames = nextTotal;
      const now = nowFn();
      const firstProgress = job.lastEmittedFrame === 0 && job.frame > 0;
      if (
        firstProgress ||
        now - job.lastEmitMs >= PROGRESS_EMIT_MIN_MS ||
        job.frame >= job.totalFrames
      ) {
        if (job.progressTimer !== null) {
          clearTimeout(job.progressTimer);
          job.progressTimer = null;
        }
        job.lastEmitMs = now;
        job.lastEmittedFrame = job.frame;
        broadcast(computeRunningState(job));
      } else if (job.progressTimer === null) {
        const wait = Math.max(10, PROGRESS_EMIT_MIN_MS - (now - job.lastEmitMs));
        job.progressTimer = setTimeout(() => {
          job.progressTimer = null;
          if (active !== job || job.frame === job.lastEmittedFrame) return;
          job.lastEmitMs = nowFn();
          job.lastEmittedFrame = job.frame;
          broadcast(computeRunningState(job));
        }, wait);
        job.progressTimer.unref();
      }
    }
  };

  const stopJobTimers = (job: ActiveJob): void => {
    if (job.progressTimer !== null) {
      clearTimeout(job.progressTimer);
      job.progressTimer = null;
    }
    if (job.exitTimer !== null) {
      clearTimeout(job.exitTimer);
      job.exitTimer = null;
    }
    if (job.cancelForceTimer !== null) {
      clearTimeout(job.cancelForceTimer);
      job.cancelForceTimer = null;
    }
    if (job.gpuTimer !== null) {
      clearInterval(job.gpuTimer);
      job.gpuTimer = null;
    }
    if (job.hfLogTimer !== null) {
      clearInterval(job.hfLogTimer);
      job.hfLogTimer = null;
    }
  };

  const startHfLogTail = (job: ActiveJob): void => {
    const logPath = resolve(root, "tools", "out", "hf_render.log");
    let offset = 0;
    let initialMtimeMs = 0;
    let sawFreshLog = false;
    try {
      if (existsSync(logPath)) {
        const st = statSync(logPath);
        initialMtimeMs = st.mtimeMs;
        offset = st.size;
      }
    } catch {
      // ignore
    }
    const splitter = createLineSplitter((line) => handleOutputLine(job, line, false));

    job.hfLogTimer = setInterval(() => {
      if (active !== job) return;
      try {
        if (!existsSync(logPath)) return;
        const st = statSync(logPath);
        if (!sawFreshLog && (st.size < offset || st.mtimeMs > initialMtimeMs)) {
          sawFreshLog = true;
          if (st.size < offset) offset = 0;
        }
        if (st.size < offset) {
          offset = 0;
        }
        if (st.size <= offset) return;
        const toRead = st.size - offset;
        const fd = openSync(logPath, "r");
        try {
          const buf = Buffer.allocUnsafe(toRead);
          const n = readSync(fd, buf, 0, toRead, offset);
          offset += n;
          if (n > 0) {
            splitter.push(buf.subarray(0, n).toString("utf8"));
          }
        } finally {
          closeSync(fd);
        }
      } catch {
        // ignore transient read errors while hf_render.py writes
      }
    }, hfPollMs);
    job.hfLogTimer.unref();
  };

  const startGpuSampler = (job: ActiveJob): void => {
    if (job.baselineGpuMiB === null) return;
    let sampling = false;
    job.gpuTimer = setInterval(() => {
      if (active !== job || sampling) return;
      sampling = true;
      void Promise.resolve()
        .then(() => sampleGpuFn(job.gpuIndex))
        .then((used) => {
          if (active !== job || used === null || job.baselineGpuMiB === null) return;
          const delta = Math.max(0, Math.round(used - job.baselineGpuMiB));
          if (job.peakGpuDeltaMiB === null || delta > job.peakGpuDeltaMiB) {
            job.peakGpuDeltaMiB = delta;
          }
        })
        .catch(() => {
          // ignore probe errors
        })
        .finally(() => {
          sampling = false;
        });
    }, gpuIntervalMs);
    job.gpuTimer.unref();
  };

  const plan = async (film: FilmDoc, look?: string): Promise<RenderPlan> => {
    const machine = await machineFn(root);
    const python = renderPythonChoice(root, machine.platform, deps?.python).exe;
    return computeProjectRenderPlan(root, film, machine, { look, python, reservedOutputs: abandonedOutputs });
  };

  const start = async (
    film: FilmDoc,
    choice: RenderChoiceId,
    force: boolean,
    look?: string,
  ): Promise<StartRenderResult> => {
    if (closed) {
      return { ok: false, status: 503, error: "The review server is stopping." };
    }
    if (active || starting) {
      return {
        ok: false,
        status: 409,
        error: active?.canceling
          ? "The previous render is still stopping."
          : "A render is already running.",
      };
    }
    if (film.project.engine === "unknown") {
      return { ok: false, status: 400, error: UNKNOWN_ENGINE_REASON };
    }

    starting = true;
    cancelRequestedWhileStarting = false;
    let resolveStarting!: () => void;
    startingDonePromise = new Promise<void>((res) => {
      resolveStarting = res;
    });

    try {
      const renderPlan = await plan(film, look);
      if (closed) {
        return { ok: false, status: 503, error: "The review server is stopping." };
      }
      if (cancelRequestedWhileStarting) {
        return { ok: false, status: 409, error: "The render was canceled before it started." };
      }
      if (active) {
        return { ok: false, status: 409, error: "A render is already running." };
      }
      const chosen = renderPlan.choices.find((c) => c.id === choice);
      if (!chosen || !chosen.command) {
        return { ok: false, status: 400, error: renderPlan.disabledReason ?? UNKNOWN_ENGINE_REASON };
      }
      if (chosen.verdict.kind === "not_enough" && !force) {
        return { ok: false, status: 409, error: chosen.verdict.message };
      }
      if (
        platform === "win32" &&
        chosen.command.command.toLowerCase() === "npx" &&
        hasCmdMetacharacters(chosen.command.args)
      ) {
        return { ok: false, status: 400, error: CMD_META_ERROR };
      }

      const absOutPath = resolve(root, chosen.outputFile);
      if (existsSync(absOutPath) || abandonedOutputs.has(absOutPath)) {
        return {
          ok: false,
          status: 409,
          error: `Output file ${chosen.outputFile} already exists.`,
        };
      }
      mkdirSync(dirname(absOutPath), { recursive: true });

      const gpuIndex = renderPlan.machine.gpu.index ?? 0;
      const baselineGpuMiB = await sampleGpuFn(gpuIndex).catch(() => null);
      if (closed) {
        return { ok: false, status: 503, error: "The review server is stopping." };
      }
      if (cancelRequestedWhileStarting) {
        return { ok: false, status: 409, error: "The render was canceled before it started." };
      }

      const spawnOpts: SpawnOptions = {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
        detached: platform !== "win32",
        windowsHide: true,
      };
      const env = deps?.python?.env ?? process.env;
      const path = childPath(renderPlan.machine.platform, env.PATH);
      if (path !== env.PATH) spawnOpts.env = { ...env, PATH: path };
      const { command, args } = chosen.command;
      const python = renderPythonChoice(root, platform, deps?.python).exe;
      const [exe, ...argv] = guardedRender(python, root, command, args, absOutPath);
      const child = deps?.spawn ? deps.spawn(command, args, spawnOpts) : spawn(exe, argv, spawnOpts);
      const trackedPid = typeof child.pid === "number" && child.pid > 0 ? child.pid : null;
      if (trackedPid !== null && !deps?.spawn) {
        liveRenderPids.add(trackedPid);
      }

      let resolveDone!: () => void;
      const donePromise = new Promise<void>((res) => {
        resolveDone = res;
      });

      const startedAtMs = nowFn();
      const job: ActiveJob = {
        child,
        choice: chosen.id,
        label: chosen.label,
        engine: renderPlan.engine,
        outputFile: chosen.outputFile,
        absOutPath,
        width: chosen.width,
        height: chosen.height,
        frame: 0,
        totalFrames: chosen.frames,
        splatCount: renderPlan.splatCount,
        gpuName: renderPlan.machine.gpu.name,
        gpuIndex,
        startedAtIso: new Date(startedAtMs).toISOString(),
        startedAtMs,
        look: renderPlan.look,
        countedFromMs: startedAtMs,
        metering: false,
        canceling: false,
        abandoned: false,
        lastLines: [],
        ownsOutput: !!deps?.spawn,
        lastEmitMs: startedAtMs,
        lastEmittedFrame: 0,
        progressTimer: null,
        exitTimer: null,
        cancelForceTimer: null,
        baselineGpuMiB,
        peakGpuDeltaMiB: null,
        gpuTimer: null,
        hfLogTimer: null,
        donePromise,
        resolveDone,
      };
      active = job;

      const stdoutSplitter = createLineSplitter((line) => {
        if (line.trim() === "[gpulock] output reserved") job.ownsOutput = true;
        else if (line.startsWith("[gpulock] warning ")) {
          job.warning = line.slice("[gpulock] warning ".length);
          if (active === job) broadcast(computeRunningState(job));
        } else handleOutputLine(job, line, true);
      });
      const stderrSplitter = createLineSplitter((line) => handleOutputLine(job, line, true));

      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string | Buffer) => {
        stdoutSplitter.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      });
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string | Buffer) => {
        stderrSplitter.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      });

      startGpuSampler(job);
      if (job.engine === "hyperframes") {
        startHfLogTail(job);
      }

      let settled = false;
      const finalize = (code: number | null, spawnErr?: Error): void => {
        if (settled) return;
        settled = true;
        if (trackedPid !== null) {
          liveRenderPids.delete(trackedPid);
        }
        stdoutSplitter.flush();
        stderrSplitter.flush();
        stopJobTimers(job);
        const elapsedRaw = Math.max(0, (nowFn() - job.startedAtMs) / 1000);
        const elapsedSeconds = Math.round(elapsedRaw);
        const historySeconds =
          elapsedRaw >= 10 ? Math.round(elapsedRaw) : Number(elapsedRaw.toFixed(2));
        const finishedAt = new Date(nowFn()).toISOString();

        if (job.abandoned) {
          // The cancel timeout already returned the panel to idle and removed the partial file; a newer render
          // may be running now. Only tidy what this late tree may have written to its own (reserved) path.
          abandonedOutputs.delete(job.absOutPath);
          if (job.ownsOutput) cleanupPartialOutputs(job.absOutPath);
          job.resolveDone();
          return;
        }

        if (active === job) {
          active = null;
        }

        if (job.canceling || closed) {
          if (job.ownsOutput) cleanupPartialOutputs(job.absOutPath);
          broadcast({ status: "idle" });
          job.resolveDone();
          return;
        }

        const failure = (message: string) => job.warning ? message + " " + job.warning : message;
        if (spawnErr) {
          const python = renderPythonChoice(root, renderPlan.machine.platform, deps?.python);
          const error = spawnErr as NodeJS.ErrnoException;
          const missing = error.code === "ENOENT" && (error.path ?? (deps?.spawn ? command : exe)) === python.exe;
          const reason = missing ? renderPythonAdvice(python, renderPlan.machine.platform) : spawnErr.message;
          pushLastLine(job, spawnErr.message);
          if (job.ownsOutput) cleanupPartialOutputs(job.absOutPath);
          broadcast({
            status: "failed",
            choice: job.choice,
            label: job.label,
            engine: job.engine,
            outputFile: job.outputFile,
            message: failure(reason),
            exitCode: null,
            lastLines: [...job.lastLines],
            elapsedSeconds,
            finishedAt,
          });
          job.resolveDone();
          return;
        }

        if (code !== 0) {
          // A rejected launch owns no files. Another server could be rendering to this same name.
          const busy = code === 75 && job.lastLines.some(line => line.startsWith("gpulock:"));
          if (job.ownsOutput && !busy) cleanupPartialOutputs(job.absOutPath);
          const lines =
            job.lastLines.length > 0
              ? [...job.lastLines]
              : [`Render process exited with code ${code ?? "unknown"}.`];
          broadcast({
            status: "failed",
            choice: job.choice,
            label: job.label,
            engine: job.engine,
            outputFile: job.outputFile,
            message: failure(busy ? lines.find(line => line.startsWith("gpulock:"))!
              : `Render exited with code ${code ?? "unknown"}.`),
            exitCode: code,
            lastLines: lines,
            elapsedSeconds,
            finishedAt,
          });
          job.resolveDone();
          return;
        }

        if (!existsSync(job.absOutPath)) {
          const msg = `Render finished without writing ${job.outputFile}.`;
          pushLastLine(job, msg);
          broadcast({
            status: "failed",
            choice: job.choice,
            label: job.label,
            engine: job.engine,
            outputFile: job.outputFile,
            message: failure(msg),
            exitCode: 0,
            lastLines: [...job.lastLines],
            elapsedSeconds,
            finishedAt,
          });
          job.resolveDone();
          return;
        }

        let outputBytes: number | null = null;
        try {
          outputBytes = statSync(job.absOutPath).size;
        } catch {
          outputBytes = null;
        }

        try {
          appendRenderHistory(root, {
            finishedAt,
            choice: job.choice,
            engine: job.engine,
            width: job.width,
            height: job.height,
            frames: job.totalFrames,
            seconds: historySeconds > 0 ? historySeconds : 0.01,
            splatCount: job.splatCount,
            gpuName: job.gpuName,
            peakGpuMemoryMiB: job.peakGpuDeltaMiB,
            outputBytes,
            outputFile: job.outputFile,
            ...(job.look && { look: job.look }),
          });
        } catch {
          // Do not fail a completed render if history could not be written.
        }

        lastFinishedPath = job.absOutPath;
        broadcast({
          status: "done",
          choice: job.choice,
          label: job.label,
          engine: job.engine,
          outputFile: job.outputFile,
          outputPath: job.absOutPath,
          width: job.width,
          height: job.height,
          frames: job.totalFrames,
          elapsedSeconds,
          peakGpuMemoryMiB: job.peakGpuDeltaMiB,
          finishedAt,
        });
        job.resolveDone();
      };

      child.once("error", (err) => finalize(null, err));
      child.once("exit", (code) => {
        if (settled) return;
        // If a grandchild inherited stdout/stderr pipes, `close` may never arrive after `exit`.
        // Wait briefly for `close` to drain remaining output, then finalize on `exit`.
        if (job.exitTimer !== null) clearTimeout(job.exitTimer);
        job.exitTimer = setTimeout(() => {
          job.exitTimer = null;
          finalize(code);
        }, exitFinalizeDelayMs);
        job.exitTimer.unref();
      });
      child.once("close", (code) => finalize(code));

      const runningState = computeRunningState(job);
      broadcast(runningState);
      return { ok: true, state: runningState };
    } finally {
      starting = false;
      cancelRequestedWhileStarting = false;
      const done = resolveStarting;
      startingDonePromise = null;
      done();
    }
  };

  const cancel = async (): Promise<RenderState> => {
    if (starting && !active) {
      cancelRequestedWhileStarting = true;
      if (startingDonePromise) {
        await startingDonePromise;
      }
      if (!active) {
        return getState();
      }
    }
    const job = active;
    if (!job) {
      return getState();
    }
    job.canceling = true;
    broadcast(computeRunningState(job));
    if (job.cancelForceTimer === null && cancelTimeoutMs > 0) {
      job.cancelForceTimer = setTimeout(() => {
        job.cancelForceTimer = null;
        if (active !== job) return;
        stopJobTimers(job);
        active = null;
        job.abandoned = true;
        abandonedOutputs.add(job.absOutPath);
        if (job.ownsOutput) cleanupPartialOutputs(job.absOutPath);
        broadcast({
          status: "idle",
          warning: "The render was canceled, but some background processes may still be running.",
        });
        job.resolveDone();
      }, cancelTimeoutMs);
      job.cancelForceTimer.unref();
    }
    await killTreeFn(job.child);
    await Promise.race([
      job.donePromise,
      new Promise<void>((res) => setTimeout(res, cancelWaitMs).unref()),
    ]);
    // Keep `active` (with `canceling: true`) until `close`/`exit` runs finalize() or the
    // cancel timeout fires, so a second render cannot start beside a still-exiting tree.
    return getState();
  };

  const dismiss = (): DismissRenderResult => {
    if (active || starting) {
      return {
        ok: false,
        status: 409,
        error: "Cannot clear render status while a render is running.",
      };
    }
    if (
      currentState.status === "done" ||
      currentState.status === "failed" ||
      (currentState.status === "idle" && currentState.warning)
    ) {
      broadcast({ status: "idle" });
    }
    return { ok: true, state: getState() };
  };

  const reveal = async (): Promise<RevealRenderResult> => {
    if (!lastFinishedPath || !existsSync(lastFinishedPath)) {
      return {
        ok: false,
        status: 404,
        error: "There is no finished render file to show.",
      };
    }
    try {
      await revealFn(lastFinishedPath);
      return { ok: true, path: lastFinishedPath };
    } catch (err) {
      return {
        ok: false,
        status: 500,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };

  const close = async (): Promise<void> => {
    closed = true;
    if (starting || active) {
      await cancel();
    }
  };

  return {
    plan,
    state: getState,
    start,
    cancel,
    dismiss,
    reveal,
    close,
  };
};
