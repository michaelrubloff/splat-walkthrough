import { execFile } from "node:child_process";
import { promisify } from "node:util";

export type MemorySample = { swap: number; gpuMiB: number[] | null; heapBytes: number };

/** Used memory per NVIDIA GPU in MiB, or null on a computer without nvidia-smi. Any other failure throws. */
export async function gpuMemory(read: () => Promise<string>): Promise<number[] | null> {
  let out: string;
  try {
    out = await read();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  const lines = out.trim().split(/\r?\n/);
  if (!lines.every(line => /^\d+$/.test(line.trim()))) throw Error("Invalid GPU memory reading");
  return lines.map(Number);
}

export const readNvidiaMemory = (signal: AbortSignal, timeout: number) => async () =>
  (await promisify(execFile)("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"],
    { windowsHide: true, signal, timeout })).stdout;

/** Growth in MiB since the first sample. */
export function memoryGrowth(samples: MemorySample[]) {
  const first = samples[0];
  return samples.map(({ swap, gpuMiB, heapBytes }) => {
    if (first.gpuMiB && !gpuMiB) throw Error("GPU memory reading was lost");
    if (gpuMiB?.length !== first.gpuMiB?.length) throw Error("GPU count changed");
    return { swap, heap: (heapBytes - first.heapBytes) / 2 ** 20, gpu: gpuMiB?.map((n, i) => n - first.gpuMiB![i]) ?? null };
  });
}
