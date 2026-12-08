import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { statfs } from "node:fs/promises";
import os from "node:os";
import { dirname, resolve } from "node:path";
import type { GpuFacts, MachineFacts } from "./render-types.ts";

export const PROBE_TIMEOUT_MS = 3000;
const MIB = 1024 * 1024;

export type ProbeCommand = (
  command: string,
  args: string[],
  timeoutMs: number,
) => Promise<string | null>;

export type MachineProbeDeps = {
  platform?: string;
  exec?: ProbeCommand;
  totalmem?: () => number;
  freemem?: () => number;
  cpus?: () => number;
  statfsFreeBytes?: (path: string) => Promise<number | null>;
  timeoutMs?: number;
};

export const runProbeCommand: ProbeCommand = (command, args, timeoutMs) =>
  new Promise((res) => {
    try {
      execFile(
        command,
        args,
        {
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: 256 * 1024,
          encoding: "utf8",
        },
        (err, stdout) => {
          if (err || typeof stdout !== "string") {
            res(null);
            return;
          }
          res(stdout);
        },
      );
    } catch {
      res(null);
    }
  });

const parseMiBField = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed || /^\[?n\/?a\]?$/i.test(trimmed) || /^\[?not supported\]?$/i.test(trimmed)) {
    return null;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};

export type NvidiaGpuRow = {
  index: number;
  gpuCount: number;
  name: string;
  memoryTotalMiB: number | null;
  memoryUsedMiB: number | null;
  memoryFreeMiB: number | null;
};

/**
 * Parse `nvidia-smi --query-gpu=name,memory.total,memory.used --format=csv,noheader,nounits`.
 * Picks the GPU with the largest total memory when multiple rows are present.
 */
export const parseNvidiaSmiOutput = (stdout: string): NvidiaGpuRow | null => {
  const rows: NvidiaGpuRow[] = [];
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i].split(",");
    if (parts.length < 3) continue;
    const usedRaw = parts[parts.length - 1];
    const totalRaw = parts[parts.length - 2];
    const name = parts.slice(0, parts.length - 2).join(",").trim();
    if (!name) continue;
    const memoryTotalMiB = parseMiBField(totalRaw);
    const memoryUsedMiB = parseMiBField(usedRaw);
    const memoryFreeMiB =
      memoryTotalMiB !== null && memoryUsedMiB !== null
        ? Math.max(0, memoryTotalMiB - memoryUsedMiB)
        : null;
    rows.push({
      index: i,
      gpuCount: 0,
      name,
      memoryTotalMiB,
      memoryUsedMiB,
      memoryFreeMiB,
    });
  }
  if (rows.length === 0) return null;
  const count = rows.length;
  for (const r of rows) r.gpuCount = count;
  rows.sort((a, b) => (b.memoryTotalMiB ?? -1) - (a.memoryTotalMiB ?? -1));
  return rows[0];
};

/**
 * Parse `nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits`.
 */
export const parseNvidiaSmiUsedOutput = (stdout: string, gpuIndex = 0): number | null => {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return null;
  const row = lines[gpuIndex] ?? lines[0];
  return parseMiBField(row);
};

/**
 * Parse macOS `sysctl -n machdep.cpu.brand_string` (Apple Silicon unified memory)
 * or `system_profiler SPDisplaysDataType` text.
 */
export const parseMacDisplaysOutput = (
  stdout: string,
): { name: string | null; memoryTotalMiB: number | null; unified: boolean } => {
  const chipMatch = /^\s*Chipset Model:\s*(.+)$/im.exec(stdout);
  const name = chipMatch ? chipMatch[1].trim() : null;
  const vramMatch = /^\s*VRAM[^:]*:\s*(\d+(?:\.\d+)?)\s*(GB|MB|MiB|GiB)\b/im.exec(stdout);
  let memoryTotalMiB: number | null = null;
  if (vramMatch) {
    const val = Number(vramMatch[1]);
    const unit = vramMatch[2].toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      memoryTotalMiB = unit.startsWith("g") ? Math.round(val * 1024) : Math.round(val);
    }
  }
  const unified = Boolean(name && /\bapple\b/i.test(name));
  return { name, memoryTotalMiB, unified };
};

/**
 * Parse macOS `vm_stat` output and return reclaimable/available memory in MiB
 * (Pages free + Pages inactive + Pages speculative + Pages purgeable).
 * On macOS `os.freemem()` excludes inactive and purgeable pages and underreports
 * available memory dramatically. Returns null if `vm_stat` output cannot be parsed.
 */
export const parseMacVmStatOutput = (stdout: string): number | null => {
  const pageSizeMatch = /page size of (\d+) bytes/i.exec(stdout);
  if (!pageSizeMatch) return null;
  const pageSize = Number(pageSizeMatch[1]);
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null;

  const readPages = (label: string): number | null => {
    const m = new RegExp(`^\\s*${label}:\\s*(\\d+)\\.?\\s*$`, "im").exec(stdout);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  const free = readPages("Pages free");
  const inactive = readPages("Pages inactive");
  if (free === null && inactive === null) return null;
  const speculative = readPages("Pages speculative") ?? 0;
  const purgeable = readPages("Pages purgeable") ?? 0;
  const totalPages = (free ?? 0) + (inactive ?? 0) + speculative + purgeable;
  return Math.round((totalPages * pageSize) / MIB);
};

const unknownGpu = (): GpuFacts => ({
  index: null,
  gpuCount: null,
  name: null,
  memoryTotalMiB: null,
  memoryUsedMiB: null,
  memoryFreeMiB: null,
  unified: false,
  source: "unknown",
});

const defaultStatfsFreeBytes = async (targetPath: string): Promise<number | null> => {
  try {
    let cur = resolve(targetPath);
    while (!existsSync(cur)) {
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    const st = await statfs(cur);
    const bytes = Number(st.bavail) * Number(st.bsize);
    return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
  } catch {
    return null;
  }
};

const withTimeout = async <T,>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((res) => {
        timer = setTimeout(() => res(fallback), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
};

const probeGpu = async (
  platform: string,
  exec: ProbeCommand,
  timeoutMs: number,
  sysTotalMiB: number | null,
  macAvailableMiB: number | null,
): Promise<GpuFacts> => {
  if (platform === "darwin") {
    const brandRaw = await withTimeout(
      exec("sysctl", ["-n", "machdep.cpu.brand_string"], timeoutMs),
      timeoutMs,
      null,
    );
    const brand = brandRaw?.trim() || null;
    if (brand && /\bapple\b/i.test(brand)) {
      const freeMiB =
        macAvailableMiB !== null && sysTotalMiB !== null
          ? Math.min(sysTotalMiB, macAvailableMiB)
          : macAvailableMiB;
      const memUsed =
        sysTotalMiB !== null && freeMiB !== null ? Math.max(0, sysTotalMiB - freeMiB) : null;
      return {
        index: null,
        gpuCount: 1,
        name: brand,
        memoryTotalMiB: sysTotalMiB,
        memoryUsedMiB: memUsed,
        memoryFreeMiB: freeMiB,
        unified: true,
        source: "macos",
      };
    }
    const profilerRaw = await withTimeout(
      exec("system_profiler", ["SPDisplaysDataType"], timeoutMs),
      timeoutMs,
      null,
    );
    if (profilerRaw) {
      const parsed = parseMacDisplaysOutput(profilerRaw);
      if (parsed.name) {
        if (parsed.unified) {
          const freeMiB =
            macAvailableMiB !== null && sysTotalMiB !== null
              ? Math.min(sysTotalMiB, macAvailableMiB)
              : macAvailableMiB;
          const memUsed =
            sysTotalMiB !== null && freeMiB !== null ? Math.max(0, sysTotalMiB - freeMiB) : null;
          return {
            index: null,
            gpuCount: 1,
            name: parsed.name,
            memoryTotalMiB: sysTotalMiB,
            memoryUsedMiB: memUsed,
            memoryFreeMiB: freeMiB,
            unified: true,
            source: "macos",
          };
        }
        return {
          index: null,
          gpuCount: 1,
          name: parsed.name,
          memoryTotalMiB: parsed.memoryTotalMiB,
          memoryUsedMiB: null,
          memoryFreeMiB: null,
          unified: false,
          source: "macos",
        };
      }
    }
    return unknownGpu();
  }

  const smiRaw = await withTimeout(
    exec(
      "nvidia-smi",
      ["--query-gpu=name,memory.total,memory.used", "--format=csv,noheader,nounits"],
      timeoutMs,
    ),
    timeoutMs,
    null,
  );
  if (!smiRaw) return unknownGpu();
  const parsed = parseNvidiaSmiOutput(smiRaw);
  if (!parsed) return unknownGpu();
  return {
    index: parsed.index,
    gpuCount: parsed.gpuCount,
    name: parsed.name,
    memoryTotalMiB: parsed.memoryTotalMiB,
    memoryUsedMiB: parsed.memoryUsedMiB,
    memoryFreeMiB: parsed.memoryFreeMiB,
    unified: false,
    source: "nvidia-smi",
  };
};

export const getMachineFacts = async (
  projectDir: string,
  deps?: MachineProbeDeps,
): Promise<MachineFacts> => {
  const platform = deps?.platform ?? process.platform;
  const exec = deps?.exec ?? runProbeCommand;
  const timeoutMs = deps?.timeoutMs ?? PROBE_TIMEOUT_MS;

  let systemMemoryTotalMiB: number | null = null;
  let systemMemoryFreeMiB: number | null = null;
  let cpuCores: number | null = null;

  try {
    const totalBytes = deps?.totalmem ? deps.totalmem() : os.totalmem();
    if (Number.isFinite(totalBytes) && totalBytes > 0) {
      systemMemoryTotalMiB = Math.round(totalBytes / MIB);
    }
  } catch {
    systemMemoryTotalMiB = null;
  }

  if (platform !== "darwin") {
    try {
      const freeBytes = deps?.freemem ? deps.freemem() : os.freemem();
      if (Number.isFinite(freeBytes) && freeBytes >= 0) {
        systemMemoryFreeMiB = Math.round(freeBytes / MIB);
      }
    } catch {
      systemMemoryFreeMiB = null;
    }
  }

  try {
    const count = deps?.cpus
      ? deps.cpus()
      : os.cpus().length || (typeof os.availableParallelism === "function" ? os.availableParallelism() : 0);
    if (Number.isFinite(count) && count > 0) {
      cpuCores = Math.round(count);
    }
  } catch {
    cpuCores = null;
  }

  let macAvailableMiB: number | null = null;
  if (platform === "darwin") {
    const vmStatRaw = await withTimeout(exec("vm_stat", [], timeoutMs), timeoutMs, null);
    if (vmStatRaw) {
      const parsedMiB = parseMacVmStatOutput(vmStatRaw);
      if (parsedMiB !== null) {
        macAvailableMiB =
          systemMemoryTotalMiB !== null ? Math.min(systemMemoryTotalMiB, parsedMiB) : parsedMiB;
      }
    }
    // On macOS, os.freemem() omits inactive/purgeable pages; treat free memory as unknown if vm_stat fails.
    systemMemoryFreeMiB = macAvailableMiB;
  }

  const statfsFn = deps?.statfsFreeBytes ?? defaultStatfsFreeBytes;
  const [gpu, diskBytes] = await Promise.all([
    probeGpu(platform, exec, timeoutMs, systemMemoryTotalMiB, macAvailableMiB),
    withTimeout(statfsFn(projectDir), timeoutMs, null),
  ]);

  const diskFreeMiB =
    typeof diskBytes === "number" && Number.isFinite(diskBytes) && diskBytes >= 0
      ? Math.floor(diskBytes / MIB)
      : null;

  return {
    platform,
    gpu,
    systemMemoryTotalMiB,
    systemMemoryFreeMiB,
    cpuCores,
    diskFreeMiB,
  };
};

/**
 * Lightweight poll of current NVIDIA GPU memory in use (MiB), used every 500 ms during a render
 * to measure the peak above the pre-render baseline. Returns null if unavailable.
 */
export const sampleGpuMemoryUsedMiB = async (
  deps?: { platform?: string; exec?: ProbeCommand; timeoutMs?: number; gpuIndex?: number },
): Promise<number | null> => {
  const platform = deps?.platform ?? process.platform;
  if (platform === "darwin") return null;
  const exec = deps?.exec ?? runProbeCommand;
  const timeoutMs = deps?.timeoutMs ?? PROBE_TIMEOUT_MS;
  const out = await withTimeout(
    exec("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"], timeoutMs),
    timeoutMs,
    null,
  );
  if (!out) return null;
  return parseNvidiaSmiUsedOutput(out, deps?.gpuIndex ?? 0);
};
