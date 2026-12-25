import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { MeasureSpec } from "../src/page/measure.ts";

const windows = ["plain", "signs", "large"] as const;
export type WindowName = typeof windows[number];
export const usage = `Usage: node scripts/measure-speed.mts --window plain=<port> [--window signs=<port>] [--window large=<port>]
       --out <file.jsonl> [--cases A1,B2 | all] [--browser <chrome>] [--headed] [--from 505] [--runs 3]
       [--timeout <seconds>] [--list]

Times drawing (A), opening (B) and the WebGL2 fallback (C) in review windows that are already running at 1080p.
plain: a scan with view-dependent color and no graphics. signs: a film with fitted graphics. large: a scan of about
30 million splats. Serve idle throwaway projects, open each once and let it save its decoded scan first. Keep the
graphics card free of other work. --from is the first of the 60 frames, --runs how often each B case opens the window.
The two ways of opening take turns, after an open that is not recorded, so neither is the one that reads a cold disk.
A case whose window is not given is listed as not run. --list prints the plan and starts nothing.`;

type Setting = { label: string } & Omit<MeasureSpec, "frames" | "passes">;
type Opening = { label: string; query?: string };
type Size = "720p" | "1080p" | "4K";
type SpeedCase = { id: string; window: WindowName; sizes: Size[]; query?: string } & (
  | { settings: Setting[] }
  | { jump: true }
  | { switches: number }
  | { profile: "new" | "used"; openings: Opening[] });

const all: Size[] = ["720p", "1080p", "4K"], one: Size[] = ["1080p"];
const full = { label: "full", light: false }, light = { label: "light", light: true };
const culls = { minPixelRadius: 1, minContribution: 0.75, minAlpha: 1 / 255 };
const culled = { ...light, label: "light, small splats culled", params: culls };
const order: Opening[] = [
  { label: "whole scan before the first picture", query: "firstpicture=0" }, { label: "base color first" },
];
const held: Opening[] = [{ label: "view-dependent color left out", query: "measure=1&rest=hold" }];

export const speedCases: SpeedCase[] = [
  { id: "A1", window: "plain", sizes: all, settings: [full] },
  { id: "A2", window: "plain", sizes: all, settings: [light] },
  { id: "A3", window: "plain", sizes: one, settings: [culled,
    { ...culled, label: culled.label + ", splats drawn to 2.4 sigma", params: { ...culls, maxStdDev: 2.4 } }] },
  { id: "A4", window: "signs", sizes: one, settings: [full] },
  { id: "A5", window: "signs", sizes: one, settings: [light] },
  { id: "A6", window: "signs", sizes: one, settings: [{ ...full, label: "full, no light thrown on the scan", noSpill: true }] },
  { id: "A7", window: "signs", sizes: one, settings: [{ ...full, label: "full, pieces hidden", hidePieces: true }] },
  { id: "A8", window: "signs", sizes: one, jump: true },
  { id: "A9", window: "plain", sizes: one, switches: 10 },
  { id: "A10", window: "large", sizes: one, settings: [full, light] },
  { id: "B1", window: "plain", sizes: one, profile: "new", openings: order },
  { id: "B2", window: "plain", sizes: one, profile: "used", openings: order },
  { id: "B3", window: "large", sizes: one, profile: "new", openings: order },
  { id: "B4", window: "large", sizes: one, profile: "used", openings: order },
  { id: "B5", window: "plain", sizes: one, profile: "used", openings: held },
  { id: "B6", window: "large", sizes: one, profile: "used", openings: held },
  { id: "C1", window: "plain", sizes: one, query: "backend=webgl2", settings: [{ ...full, label: "full, WebGL2" }] },
];

export function parseSpeedOptions(args: string[]) {
  const { values } = parseArgs({ args, options: {
    window: { type: "string", multiple: true, default: [] }, cases: { type: "string", default: "all" }, out: { type: "string" },
    browser: { type: "string" }, headed: { type: "boolean", default: false }, from: { type: "string", default: "505" },
    runs: { type: "string", default: "3" }, timeout: { type: "string", default: "120" }, list: { type: "boolean", default: false },
  } });
  const ports: Partial<Record<WindowName, number>> = {};
  for (const text of values.window) {
    const [name, port, ...more] = text.split("=");
    const known = windows.find(w => w === name);
    if (!known) throw Error(`Unknown window ${name}: use ${windows.join(", ")}`);
    if (!/^\d+$/.test(port ?? "") || !+port || +port > 65535 || more.length) throw Error(`Bad port in --window ${text}`);
    if (ports[known]) throw Error(`Window ${known} is given twice`);
    const other = windows.find(w => ports[w] === +port);
    if (other) throw Error(`Windows ${other} and ${known} have the same port ${port}`);
    ports[known] = +port;
  }
  const count = (name: "from" | "runs" | "timeout", least: number) => {
    const n = Number(values[name]);
    if (!/^\d+$/.test(values[name]) || n < least || n > 1e6) throw Error(`Bad --${name} ${values[name]}`);
    return n;
  };
  const ids = values.cases.trim().toLowerCase() === "all" ? speedCases.map(c => c.id) :
    [...new Set(values.cases.split(",").map(id => id.trim().toUpperCase()))];
  for (const id of ids) if (!speedCases.some(c => c.id === id)) throw Error(`Unknown case ${id}: use all or ${speedCases.map(c => c.id).join(", ")}`);
  if (!values.list && !Object.keys(ports).length) throw Error("Give at least one --window name=port\n\n" + usage);
  if (!values.list && !values.out?.trim()) throw Error("Give --out <file.jsonl>\n\n" + usage);
  return { ports, ids, out: values.out ? resolve(values.out) : "", browser: values.browser, headed: values.headed,
    from: count("from", 0), runs: count("runs", 1), timeout: count("timeout", 1) * 1000, list: values.list };
}
export type SpeedOptions = ReturnType<typeof parseSpeedOptions>;

const FRAMES = 60;
export const frameList = (from: number) => Array.from({ length: FRAMES }, (_, i) => from + i);

export type SpeedRun = {
  id: string; run: number; window: WindowName; port: number; size: Size; label: string; query: string;
  /** What the page is asked to time. Absent for an open. */
  spec?: MeasureSpec;
  profile?: "new" | "used";
  /** Open once without recording before the first run of this name: the disk, and a used profile's GPU programs, are then warm. */
  warmUp?: string;
};

/** The runs in the study's order, and one line for each case that has no window. */
export function plan({ ports, ids, from, runs: repeats }: Pick<SpeedOptions, "ports" | "ids" | "from" | "runs">) {
  const runs: SpeedRun[] = [], skipped: string[] = [];
  const last = from + FRAMES - 1;
  for (const c of speedCases.filter(c => ids.includes(c.id))) {
    const port = ports[c.window];
    if (!port) {
      skipped.push(`${c.id}: not run: no window for ${c.window}`);
      continue;
    }
    for (const size of c.sizes) {
      const add = (label: string, query: string, more: Partial<SpeedRun>) =>
        runs.push({ id: c.id, run: 1, window: c.window, port, size, label, query: ["timing=1", query].filter(Boolean).join("&"), ...more });
      const measure = (label: string, spec: MeasureSpec) => add(label, ["measure=1", c.query].filter(Boolean).join("&"), { spec });
      if ("openings" in c) {
        for (let run = 1; run <= repeats; run++) for (const { label, query = "" } of c.openings) {
          const warmUp = [c.window, c.profile, ...(c.profile === "used" ? [query] : [])].join(" ");
          add(`${label}, ${c.profile} browser profile`, query, { run, profile: c.profile, warmUp });
        }
      } else if ("jump" in c) {
        measure(`full, jump from ${last} to ${from}`, { frames: [last, from], passes: 3, light: false, gpu: false });
      } else if ("switches" in c) {
        measure("light on and off", { frames: [from], passes: 0, light: false, switches: c.switches });
      } else {
        for (const { label, ...setting } of c.settings) measure(label, { frames: frameList(from), passes: 2, ...setting });
      }
    }
  }
  return { runs, skipped };
}

/** Why an open does not measure what its label says, if so. `lines` is the page's console. */
export function openingProblem(query: string, marks: Record<string, number>, lines: string[]) {
  const copies = lines.filter(line => line.startsWith("[timing] open:cache "));
  if (!copies.length || copies.some(line => line.endsWith(" miss"))) {
    return "no saved copy of the scan was used: open the window once, wait until review/out/scan-cache is written, and run this case again";
  }
  if (query.includes("rest=hold") && marks["exact-frame"] !== undefined) {
    return "the view-dependent color was not left out: the scan opened in full (too little of it, WebGL2 or fitted graphics)";
  }
}

export function percentile(values: number[], share: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.ceil(share * sorted.length) - 1] : null;
}

export function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  if (!sorted.length) return null;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** A pass starts with a jump, so its first frame is told apart. */
export function stats(passes: number[][]) {
  const rest = passes.flatMap(pass => pass.slice(1));
  return { firstMs: passes.map(pass => pass[0]), medianMs: median(rest), p90Ms: percentile(rest, 0.9) };
}

export type Row = {
  case: string; run: number; window: WindowName; size: string; settings: string; error?: string;
  frames?: number; firstMs?: number[]; medianMs?: number | null; p90Ms?: number | null; updateMedianMs?: number | null;
  /** The first number of each list is the first switch. */
  switchMs?: { on: number[]; off: number[] };
  gpu?: Record<string, number> | null;
  /** Milliseconds after the page started to load (review/src/page/timing.ts). */
  marks?: Record<string, number>;
  splats?: number; reference?: [number, number]; backend?: string; adapter?: string; browser?: string;
  /** Percent of the graphics card that something else was using before the case. */
  busy?: number | null; cpuProfile?: string;
};

export const rowLine = (row: Row) => JSON.stringify(row) + "\n";

export function table(rows: Row[]) {
  const ms = (n: number | null | undefined) => typeof n === "number" ? n.toFixed(1) : "-";
  const lines = rows.map(row => {
    const { marks, switchMs, gpu } = row;
    let numbers = "";
    if (row.error) numbers = "FAILED: " + row.error;
    else if (marks) numbers = ["first-frame", "exact-frame"].map(name => `${name} ${marks[name] === undefined ? "-" : Math.round(marks[name])}`).join("  ");
    else if (switchMs) numbers = `on ${ms(median(switchMs.on))}  off ${ms(median(switchMs.off))}`;
    else {
      const steps = gpu ? Object.entries(gpu).map(([name, n]) => `${name} ${ms(n)}`).join(" ") : gpu === null ? "none" : "-";
      numbers = `median ${ms(row.medianMs)}  p90 ${ms(row.p90Ms)}  first ${row.firstMs?.map(ms).join("/") ?? "-"}  gpu ${steps}`;
    }
    return [row.case, "#" + row.run, row.size, row.settings, numbers].map((s, i) => String(s).replace(/\s+/g, " ").padEnd([4, 3, 6, 62, 0][i])).join(" ");
  });
  return lines.join("\n");
}
