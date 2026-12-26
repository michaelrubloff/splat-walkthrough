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

const KEY = "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}";
const names = (...list: string[]) => list.map((name, i) => `${KEY}\\000${i}\n    DriverDesc    REG_SZ    ${name}\n`).join("\n") +
  `\nEnd of search: ${list.length} match(es) found.\n`;
const sizes = (map: Record<number, string>) => "\n" + Object.entries(map).map(([i, hex]) =>
  `${KEY}\\000${i}\n    HardwareInformation.qwMemorySize    REG_QWORD    ${hex}\n`).join("\n") + "\nEnd of search.\n";
const GIB = 1024 ** 3;

/** A Windows machine whose registry holds these adapters and which has no nvidia-smi. */
const windows = async (driver: string | null, memory: string | null, platform = "win32") => {
  const asked: string[] = [];
  const facts = await getMachineFacts(".", {
    platform,
    exec: async (cmd, args) => {
      asked.push(cmd);
      return cmd !== "reg" ? null : args.includes("DriverDesc") ? driver : memory;
    },
    totalmem: () => 32 * GIB, freemem: () => 20 * GIB, cpus: () => 8, statfsFreeBytes: async () => 100 * GIB,
  });
  return { gpu: facts.gpu, asked };
};

test("a working nvidia-smi is the only GPU probe on Windows", { timeout: 15_000 }, async () => {
  const asked: string[] = [];
  const facts = await getMachineFacts(".", {
    platform: "win32",
    exec: async (cmd) => { asked.push(cmd); return cmd === "nvidia-smi" ? "NVIDIA RTX, 24564, 4564\n" : names("Other"); },
  });
  assert.deepEqual(asked, ["nvidia-smi"]);
  assert.deepEqual(facts.gpu, { index: 0, gpuCount: 1, name: "NVIDIA RTX", memoryTotalMiB: 24564, memoryUsedMiB: 4564,
    memoryFreeMiB: 20000, unified: false, source: "nvidia-smi" });
});

test("without nvidia-smi the registry gives a separate card's total memory, never its free memory", { timeout: 15_000 }, async () => {
  const card = (name: string, total: number, gpuCount: number) => ({ index: null, gpuCount, name, memoryTotalMiB: total,
    memoryUsedMiB: null, memoryFreeMiB: null, unified: false, source: "windows" });
  // The virtual display has no memory value. Intel's value is shared system memory.
  const three = names("NVIDIA RTX PRO 6000", "Intel(R) Graphics", "Virtual Display Adapter");
  const memory = sizes({ 0: "0x17e5f00000", 1: "0x1240000000" });
  assert.deepEqual((await windows(three, memory)).gpu, card("NVIDIA RTX PRO 6000", 97887, 2));
  assert.deepEqual((await windows(three.replaceAll("\n", "\r\n"), memory.replaceAll("\n", "\r\n"))).gpu,
    card("NVIDIA RTX PRO 6000", 97887, 2));
  for (const name of ["AMD Radeon RX 7800 XT", "Intel(R) Arc(TM) A770 Graphics", "Intel(R) Arc(TM) B580 Graphics", "Intel(R) Arc(TM) A370M Graphics",
    "Intel(R) Arc(TM) Pro A40 Graphics", "AMD Radeon Pro W7600", "AMD Radeon RX 6800M", "AMD Radeon RX 7600S", "AMD Radeon RX Vega 56"]) {
    assert.deepEqual((await windows(names(name), sizes({ 0: "0x400000000" }))).gpu, card(name, 16384, 1));
  }
  const two = await windows(names("AMD Radeon RX 6400", "AMD Radeon RX 7800 XT"), sizes({ 0: "0x100000000", 1: "0x400000000" }));
  assert.deepEqual(two.gpu, card("AMD Radeon RX 7800 XT", 16384, 2));
  // A built-in chip may report more memory than the card beside it.
  const laptop = await windows(names("Intel(R) Arc(TM) 140V GPU (16GB)", "NVIDIA GeForce RTX 4050 Laptop GPU"),
    sizes({ 0: "0x480000000", 1: "0x180000000" }));
  assert.deepEqual(laptop.gpu, card("NVIDIA GeForce RTX 4050 Laptop GPU", 6144, 2));
});

test("a built-in chip is reported with the system's memory", { timeout: 15_000 }, async () => {
  for (const name of ["AMD Radeon(TM) Graphics", "AMD Radeon(TM) 780M", "AMD Radeon 890M Graphics", "AMD Radeon(TM) 8060S Graphics",
    "AMD Radeon(TM) Vega 8 Graphics", "AMD Radeon(TM) RX Vega 10 Graphics", "AMD Radeon(TM) Vega 3 Mobile Graphics", "AMD Radeon(TM) R7 Graphics",
    "Intel(R) UHD Graphics 770", "Intel(R) Iris(R) Xe Graphics", "Intel(R) Arc(TM) Graphics", "Intel(R) Arc(TM) 140V GPU (16GB)",
    "Intel(R) Arc(TM) Pro 140T GPU", "Arc(TM) 140V GPU"]) {
    assert.deepEqual((await windows(names(name), sizes({ 0: "0x20000000" }))).gpu, { index: null, gpuCount: 1, name,
      memoryTotalMiB: 32768, memoryUsedMiB: 12288, memoryFreeMiB: 20480, unified: true, source: "windows" }, name);
  }
});

test("an empty, cut off or failed registry answer is unknown, and other systems never ask", { timeout: 15_000 }, async () => {
  const good = sizes({ 0: "0x400000000" });
  for (const [driver, memory] of [["", ""], [null, null], [names("AMD Radeon RX 7800 XT"), null], [null, good],
    [names("AMD Radeon RX 7800 XT").slice(0, 150), good], [names("AMD Radeon RX 7800 XT"), good.slice(0, 160)],
    [names("AMD Radeon RX 7800 XT"), sizes({ 0: "0x0" })]] as const) {
    assert.equal((await windows(driver, memory)).gpu.source, "unknown");
  }
  for (const platform of ["darwin", "linux"]) {
    const { gpu, asked } = await windows(names("AMD Radeon RX 7800 XT"), good, platform);
    assert.equal(asked.includes("reg"), false);
    assert.equal(gpu.source, "unknown");
  }
});
