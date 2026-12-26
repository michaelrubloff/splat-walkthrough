import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  getMachineFacts,
  parseMacDisplaysOutput,
  parseMacVmStatOutput,
  parseNvidiaSmiOutput,
  parseNvidiaSmiUsedOutput,
  sampleGpuMemoryUsedMiB,
} from "../src/machine.mts";
import { SLOW, WAIT_MS } from "./helpers.mts";

test("parseNvidiaSmiOutput parses single and multi-GPU CSV lines and handles N/A", () => {
  const single = parseNvidiaSmiOutput("NVIDIA RTX 6000 Ada Generation, 49140, 5120\n");
  assert.deepEqual(single, {
    index: 0,
    gpuCount: 1,
    name: "NVIDIA RTX 6000 Ada Generation",
    memoryTotalMiB: 49140,
    memoryUsedMiB: 5120,
    memoryFreeMiB: 44020,
  });

  const multi = parseNvidiaSmiOutput(
    "NVIDIA T400, 4096, 512\nNVIDIA GeForce RTX 4090, 24564, 2000\n",
  );
  assert.equal(multi?.index, 1);
  assert.equal(multi?.gpuCount, 2);
  assert.equal(multi?.name, "NVIDIA GeForce RTX 4090");
  assert.equal(multi?.memoryTotalMiB, 24564);
  assert.equal(multi?.memoryFreeMiB, 22564);

  const na = parseNvidiaSmiOutput("NVIDIA Virtual GPU, [N/A], [Not Supported]\n");
  assert.equal(na?.name, "NVIDIA Virtual GPU");
  assert.equal(na?.memoryTotalMiB, null);
  assert.equal(na?.memoryUsedMiB, null);
  assert.equal(na?.memoryFreeMiB, null);

  assert.equal(parseNvidiaSmiOutput(""), null);
});

test("parseNvidiaSmiUsedOutput reads MiB used for the requested GPU", () => {
  assert.equal(parseNvidiaSmiUsedOutput("5120\n"), 5120);
  assert.equal(parseNvidiaSmiUsedOutput("512\n2048\n", 1), 2048);
  assert.equal(parseNvidiaSmiUsedOutput("[N/A]\n"), null);
});

test("parseMacDisplaysOutput reads Apple Silicon and discrete VRAM lines", () => {
  const apple = parseMacDisplaysOutput("Graphics/Displays:\n    Chipset Model: Apple M3 Max\n");
  assert.deepEqual(apple, { name: "Apple M3 Max", memoryTotalMiB: null, unified: true });

  const amd = parseMacDisplaysOutput(
    "Graphics/Displays:\n    Chipset Model: AMD Radeon Pro 5500M\n    VRAM (Total): 8 GB\n",
  );
  assert.deepEqual(amd, { name: "AMD Radeon Pro 5500M", memoryTotalMiB: 8192, unified: false });

  const vmStatSample = [
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
    "Pages free:                              131072.",
    "Pages active:                            500000.",
    "Pages inactive:                          524288.",
    "Pages speculative:                        65536.",
    "Pages purgeable:                         131072.",
  ].join("\n");
  // (131072 + 524288 + 65536 + 131072) * 16384 / (1024*1024) = 13312 MiB (13 GB)
  assert.equal(parseMacVmStatOutput(vmStatSample), 13312);
  assert.equal(parseMacVmStatOutput("not vm_stat output"), null);
});

test("getMachineFacts collects NVIDIA, macOS unified, and unknown/timeout fallbacks without throwing", { timeout: 15_000 }, async () => {
  // Windows + NVIDIA
  const winFacts = await getMachineFacts(".", {
    platform: "win32",
    exec: async (cmd) =>
      cmd === "nvidia-smi" ? "NVIDIA GeForce RTX 4090, 24564, 4564\n" : null,
    totalmem: () => 64 * 1024 * 1024 * 1024,
    freemem: () => 40 * 1024 * 1024 * 1024,
    cpus: () => 16,
    statfsFreeBytes: async () => 250 * 1024 * 1024 * 1024,
  });
  assert.equal(winFacts.gpu.source, "nvidia-smi");
  assert.equal(winFacts.gpu.name, "NVIDIA GeForce RTX 4090");
  assert.equal(winFacts.gpu.memoryTotalMiB, 24564);
  assert.equal(winFacts.gpu.memoryFreeMiB, 20000);
  assert.equal(winFacts.gpu.unified, false);
  assert.equal(winFacts.systemMemoryTotalMiB, 65536);
  assert.equal(winFacts.systemMemoryFreeMiB, 40960);
  assert.equal(winFacts.cpuCores, 16);
  assert.equal(winFacts.diskFreeMiB, 256000);

  // macOS Apple Silicon unified memory uses vm_stat available memory (not os.freemem)
  const vmStatOut = [
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
    "Pages free:                              131072.",
    "Pages inactive:                         1966080.",
    "Pages speculative:                            0.",
    "Pages purgeable:                              0.",
  ].join("\n");
  const macFacts = await getMachineFacts(".", {
    platform: "darwin",
    exec: async (cmd) => {
      if (cmd === "sysctl") return "Apple M3 Max\n";
      if (cmd === "vm_stat") return vmStatOut;
      return null;
    },
    totalmem: () => 64 * 1024 * 1024 * 1024,
    freemem: () => 1 * 1024 * 1024 * 1024, // intentionally low like macOS os.freemem()
    cpus: () => 14,
    statfsFreeBytes: async () => 100 * 1024 * 1024 * 1024,
  });
  assert.equal(macFacts.gpu.source, "macos");
  assert.equal(macFacts.gpu.name, "Apple M3 Max");
  assert.equal(macFacts.gpu.unified, true);
  assert.equal(macFacts.gpu.memoryTotalMiB, 65536);
  assert.equal(macFacts.gpu.memoryFreeMiB, 32768);
  assert.equal(macFacts.systemMemoryFreeMiB, 32768);

  // macOS without vm_stat treats free unified memory as unknown (null) rather than using os.freemem()
  const macNoVmStat = await getMachineFacts(".", {
    platform: "darwin",
    exec: async (cmd) => (cmd === "sysctl" ? "Apple M2\n" : null),
    totalmem: () => 32 * 1024 * 1024 * 1024,
    freemem: () => 1 * 1024 * 1024 * 1024,
    cpus: () => 8,
    statfsFreeBytes: async () => 50 * 1024 * 1024 * 1024,
  });
  assert.equal(macNoVmStat.gpu.memoryFreeMiB, null);
  assert.equal(macNoVmStat.systemMemoryFreeMiB, null);

  // Hanging probe times out cleanly without throwing
  const timedOut = await getMachineFacts(".", {
    platform: "linux",
    timeoutMs: 40,
    exec: () => new Promise<string | null>(() => {}),
    totalmem: () => {
      throw new Error("boom");
    },
    freemem: () => {
      throw new Error("boom");
    },
    cpus: () => 0,
    statfsFreeBytes: () => Promise.reject(new Error("no statfs")),
  });
  assert.equal(timedOut.gpu.source, "unknown");
  assert.equal(timedOut.gpu.name, null);
  assert.equal(timedOut.systemMemoryTotalMiB, null);
  assert.equal(timedOut.systemMemoryFreeMiB, null);
  assert.equal(timedOut.cpuCores, null);
  assert.equal(timedOut.diskFreeMiB, null);

  // sampleGpuMemoryUsedMiB
  const sample = await sampleGpuMemoryUsedMiB({
    platform: "win32",
    exec: async () => "6200\n",
  });
  assert.equal(sample, 6200);
  const macSample = await sampleGpuMemoryUsedMiB({
    platform: "darwin",
    exec: async () => "6200\n",
  });
  assert.equal(macSample, null);
});

test("getMachineFacts timeout keeps the event loop alive until the fallback resolves", SLOW, () => {
  const machineUrl = pathToFileURL(resolve(import.meta.dirname, "..", "src", "machine.mts")).href;
  const script = [
    `import { getMachineFacts } from ${JSON.stringify(machineUrl)};`,
    `const facts = await getMachineFacts(".", {`,
    `  platform: "linux",`,
    `  timeoutMs: 40,`,
    `  exec: () => new Promise(() => {}),`,
    `  statfsFreeBytes: async () => null,`,
    `});`,
    `console.log(JSON.stringify({ source: facts.gpu.source }));`,
  ].join("\n");
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: WAIT_MS,
  });
  assert.equal(res.status, 0, `child failed (status ${res.status}):\n${res.stderr}\n${res.stdout}`);
  assert.deepEqual(JSON.parse(res.stdout.trim()), { source: "unknown" });
});
