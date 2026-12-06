import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { FilmDoc } from "./film-types.ts";
import { getMachineFacts, sampleGpuMemoryUsedMiB } from "./machine.mts";
import {
  appendRenderHistory,
  computeProjectRenderPlan,
  parseProgressLine,
  UNKNOWN_ENGINE_REASON,
} from "./renderPlan.mts";
import type {
  MachineFacts,
  RenderChoiceId,
  RenderPlan,
  RenderState,
} from "./render-types.ts";

const MAX_LAST_LINES = 20;
const GPU_SAMPLE_INTERVAL_MS = 2000;
const HF_LOG_POLL_MS = 500;
const PROGRESS_EMIT_MIN_MS = 200;
const CANCEL_WAIT_MS = 5000;
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;

export type RenderSpawnFn = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => ChildProcess;

export type RenderRunnerDeps = {
  spawn?: RenderSpawnFn;
  killProcessTree?: (child: ChildProcess) => Promise<void>;
  getMachineFacts?: (projectDir: string) => Promise<MachineFacts>;
  sampleGpuUsedMiB?: () => Promise<number | null>;
  revealFile?: (filePath: string) => void;
  gpuSampleIntervalMs?: number;
  hfLogPollMs?: number;
  now?: () => number;
};

export type StartRenderResult =
  | { ok: true; state: RenderState }
  | { ok: false; status: number; error: string };

export type RevealRenderResult =
  | { ok: true; path: string }
  | { ok: false; status: number; error: string };

export type RenderRunner = {
  plan: (film: FilmDoc) => Promise<RenderPlan>;
  state: () => RenderState;
  start: (film: FilmDoc, choice: RenderChoiceId, force: boolean) => Promise<StartRenderResult>;
  cancel: () => Promise<RenderState>;
  reveal: () => RevealRenderResult;
  close: () => Promise<void>;
};

const defaultSpawn: RenderSpawnFn = (command, args, options) => {
  // On Windows, `npx` is a `.cmd` batch file (used only when tools/prio.py is absent);
  // Node 22+ requires spawning `.cmd` through `cmd.exe`.
  if (process.platform === "win32" && command.toLowerCase() === "npx") {
    return spawn("cmd.exe", ["/d", "/s", "/c", "npx", ...args], options);
  }
  return spawn(command, args, options);
};

export const killProcessTree = (child: ChildProcess): Promise<void> =>
  new Promise((res) => {
    const pid = child.pid;
    if (!pid) {
      try {
        child.kill();
      } catch {
        // ignore
      }
      res();
      return;
    }
    if (process.platform === "win32") {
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
      return;
    }
    // POSIX: child was spawned with detached: true, so -pid targets its whole process group.
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
    res();
  });

const defaultRevealFile = (filePath: string): void => {
  if (process.platform === "win32") {
    spawn("explorer.exe", [`/select,${filePath}`], { detached: true, stdio: "ignore" }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", ["-R", filePath], { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("xdg-open", [dirname(filePath)], { detached: true, stdio: "ignore" }).unref();
  }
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

const createLineSplitter = (onLine: (line: string) => void): { push: (chunk: string) => void; flush: () => void } => {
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
  const spawnFn = deps?.spawn ?? defaultSpawn;
  const killTreeFn = deps?.killProcessTree ?? killProcessTree;
  const machineFn = deps?.getMachineFacts ?? getMachineFacts;
  const sampleGpuFn = deps?.sampleGpuUsedMiB ?? (() => sampleGpuMemoryUsedMiB());
  const revealFn = deps?.revealFile ?? defaultRevealFile;
  const gpuIntervalMs = deps?.gpuSampleIntervalMs ?? GPU_SAMPLE_INTERVAL_MS;
  const hfPollMs = deps?.hfLogPollMs ?? HF_LOG_POLL_MS;
  const nowFn = deps?.now ?? (() => Date.now());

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
    startedAtIso: string;
    startedAtMs: number;
    canceling: boolean;
    lastLines: string[];
    lastEmitMs: number;
    lastEmittedFrame: number;
    progressTimer: ReturnType<typeof setTimeout> | null;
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
  let lastFinishedPath: string | null = null;
  let closed = false;

  const computeRunningState = (job: ActiveJob): RenderState => {
    const elapsedSeconds = Math.max(0, (nowFn() - job.startedAtMs) / 1000);
    let etaSeconds: number | null = null;
    if (job.frame > 0 && job.totalFrames > 0 && elapsedSeconds > 0) {
      const remaining = Math.max(0, job.totalFrames - job.frame);
      etaSeconds = (elapsedSeconds / job.frame) * remaining;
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
      elapsedSeconds: Number(elapsedSeconds.toFixed(1)),
      etaSeconds: etaSeconds !== null ? Number(etaSeconds.toFixed(1)) : null,
      canceling: job.canceling,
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
    }
    const progress = parseProgressLine(job.engine, rawLine, job.totalFrames);
    if (!progress) return;
    const nextFrame = Math.max(job.frame, progress.frame);
    const nextTotal = progress.totalFrames > 0 ? progress.totalFrames : job.totalFrames;
    if (nextFrame !== job.frame || nextTotal !== job.totalFrames) {
      job.frame = nextFrame;
      job.totalFrames = nextTotal;
      const now = nowFn();
      const firstProgress = job.lastEmittedFrame === 0 && job.frame > 0;
      if (firstProgress || now - job.lastEmitMs >= PROGRESS_EMIT_MIN_MS || job.frame >= job.totalFrames) {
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
        // hf_render.py opens hf_render.log with "wb" (truncating it) when hyperframes starts.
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
      void sampleGpuFn()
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

  const plan = async (film: FilmDoc): Promise<RenderPlan> => {
    const machine = await machineFn(root);
    return computeProjectRenderPlan(root, film, machine);
  };

  const start = async (
    film: FilmDoc,
    choice: RenderChoiceId,
    force: boolean,
  ): Promise<StartRenderResult> => {
    if (closed) {
      return { ok: false, status: 503, error: "The review server is stopping." };
    }
    if (active || starting) {
      return { ok: false, status: 409, error: "A render is already running." };
    }
    if (film.project.engine === "unknown") {
      return { ok: false, status: 400, error: UNKNOWN_ENGINE_REASON };
    }

    starting = true;
    try {
      const renderPlan = await plan(film);
      if (closed) {
        return { ok: false, status: 503, error: "The review server is stopping." };
      }
      if (active) {
        return { ok: false, status: 409, error: "A render is already running." };
      }
      const chosen = renderPlan.choices.find((c) => c.id === choice);
      if (!chosen || !chosen.command) {
        return { ok: false, status: 400, error: UNKNOWN_ENGINE_REASON };
      }
      if (chosen.verdict.kind === "not_enough" && !force) {
        return { ok: false, status: 409, error: chosen.verdict.message };
      }

      const absOutPath = resolve(root, chosen.outputFile);
      if (existsSync(absOutPath)) {
        return {
          ok: false,
          status: 409,
          error: `Output file ${chosen.outputFile} already exists.`,
        };
      }
      mkdirSync(dirname(absOutPath), { recursive: true });

      const baselineGpuMiB = await sampleGpuFn().catch(() => null);
      if (closed) {
        return { ok: false, status: 503, error: "The review server is stopping." };
      }

      const spawnOpts: SpawnOptions = {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      };
      const child = spawnFn(chosen.command.command, chosen.command.args, spawnOpts);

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
        startedAtIso: new Date(startedAtMs).toISOString(),
        startedAtMs,
        canceling: false,
        lastLines: [],
        lastEmitMs: startedAtMs,
        lastEmittedFrame: 0,
        progressTimer: null,
        baselineGpuMiB,
        peakGpuDeltaMiB: null,
        gpuTimer: null,
        hfLogTimer: null,
        donePromise,
        resolveDone,
      };
      active = job;

      const stdoutSplitter = createLineSplitter((line) => handleOutputLine(job, line, true));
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
        stdoutSplitter.flush();
        stderrSplitter.flush();
        stopJobTimers(job);
        const elapsedSeconds = Number(Math.max(0, (nowFn() - job.startedAtMs) / 1000).toFixed(2));
        const finishedAt = new Date(nowFn()).toISOString();

        if (active === job) {
          active = null;
        }

        if (job.canceling || closed) {
          cleanupPartialOutputs(job.absOutPath);
          broadcast({ status: "idle" });
          job.resolveDone();
          return;
        }

        if (spawnErr) {
          pushLastLine(job, spawnErr.message);
          cleanupPartialOutputs(job.absOutPath);
          broadcast({
            status: "failed",
            choice: job.choice,
            label: job.label,
            engine: job.engine,
            outputFile: job.outputFile,
            message: spawnErr.message,
            exitCode: null,
            lastLines: [...job.lastLines],
            elapsedSeconds,
            finishedAt,
          });
          job.resolveDone();
          return;
        }

        if (code !== 0) {
          // Remove any leftover .raw.mp4 staging file on failure
          const rawSibling = job.absOutPath.replace(/\.mp4$/i, "") + ".raw.mp4";
          try {
            if (existsSync(rawSibling)) rmSync(rawSibling, { force: true });
          } catch {
            // ignore
          }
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
            message: `Render exited with code ${code ?? "unknown"}.`,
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
            message: msg,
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
            seconds: elapsedSeconds,
            splatCount: job.splatCount,
            gpuName: job.gpuName,
            peakGpuMemoryMiB: job.peakGpuDeltaMiB,
            outputBytes,
            outputFile: job.outputFile,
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
      child.once("close", (code) => finalize(code));

      const runningState = computeRunningState(job);
      broadcast(runningState);
      return { ok: true, state: runningState };
    } finally {
      starting = false;
    }
  };

  const cancel = async (): Promise<RenderState> => {
    const job = active;
    if (!job) {
      return getState();
    }
    job.canceling = true;
    broadcast(computeRunningState(job));
    await killTreeFn(job.child);
    await Promise.race([
      job.donePromise,
      new Promise<void>((res) => setTimeout(res, CANCEL_WAIT_MS).unref()),
    ]);
    // Ensure partial files are cleaned up even if the process took longer than CANCEL_WAIT_MS to close.
    cleanupPartialOutputs(job.absOutPath);
    if (active === job) {
      stopJobTimers(job);
      active = null;
      broadcast({ status: "idle" });
    }
    return getState();
  };

  const reveal = (): RevealRenderResult => {
    if (!lastFinishedPath || !existsSync(lastFinishedPath)) {
      return {
        ok: false,
        status: 404,
        error: "There is no finished render file to show.",
      };
    }
    try {
      revealFn(lastFinishedPath);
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
    if (active) {
      await cancel();
    }
  };

  return {
    plan,
    state: getState,
    start,
    cancel,
    reveal,
    close,
  };
};
