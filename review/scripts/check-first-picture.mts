import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { windowSizePx } from "../src/page/previewShape.ts";
import { compareCaptures, decode, encode } from "./frames.mts";
import { inspect } from "./liveWindow.mts";
import { withPage, type Opened } from "./measure-speed.mts";

export const usage = `Usage: node scripts/check-first-picture.mts --port <n> --expect staged|plain --out <new dir>
       [--size 720p|1080p|4K] [--browser <chrome>] [--headed] [--timeout <seconds>]

Opens a running, idle review window twice: with ?firstpicture=0, which waits for the whole scan, and as usual. A capture, a
still and a note thumbnail asked for the moment the window is ready, and the first, middle and last frame, must be
identical both times. --expect staged fails unless the badge read "sharpening" when they were asked for. --expect plain
fails if it ever did. Open the window once before,
so that its saved decoded scan is there. A staged run also saves the labeled first picture beside the full one.`;

export function parseFirstPictureOptions(args: string[]) {
  const { values } = parseArgs({ args, options: {
    port: { type: "string" }, expect: { type: "string" }, out: { type: "string" }, size: { type: "string", default: "1080p" },
    browser: { type: "string" }, headed: { type: "boolean", default: false }, timeout: { type: "string", default: "120" },
  } });
  const port = Number(values.port), timeout = Number(values.timeout) * 1000;
  const size = (["720p", "1080p", "4K"] as const).find(s => s === values.size);
  const expect = (["staged", "plain"] as const).find(s => s === values.expect);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Give --port <n>\n\n" + usage);
  if (!expect) throw Error("Give --expect staged or --expect plain\n\n" + usage);
  if (!size) throw Error("Bad --size " + values.size);
  if (!values.out?.trim()) throw Error("Give --out <new dir>\n\n" + usage);
  if (!Number.isInteger(timeout) || timeout < 1) throw Error("Bad --timeout " + values.timeout);
  return { port, expect, size, out: resolve(values.out), browser: values.browser, headed: values.headed, timeout };
}

export const checkFrames = (count: number) => [...new Set([0, count >> 1, count - 1])];

/** Runs before the page's own scripts: pick the size, and note every state the badge shows, in order. */
export const watchScript = (size: string) => `(() => {
  try { localStorage.setItem("review.size", ${JSON.stringify(size)}); } catch {}
  const seen = window.__badgeStates = [];
  addEventListener("DOMContentLoaded", () => {
    const badge = document.getElementById("exact-badge");
    if (!badge) return;
    const note = () => { if (seen.at(-1) !== badge.dataset.status) seen.push(badge.dataset.status); };
    note();
    new MutationObserver(note).observe(badge, { attributes: true, attributeFilter: ["data-status"] });
  });
})()`;

// In the page's own turn: the first moment ready is true, before the rest of the scan can be up.
export const firstCapture = `(async () => {
  for (;;) {
    const state = window.__review?.state();
    if (state?.error) throw Error(state.error);
    if (state?.ready) {
      const [png, still, thumbnail] = await Promise.all(["canvasPng", "still", "thumbnail"].map(name => window.__review[name]()));
      return { status: state.exact, frame: state.frame, png, still, thumbnail };
    }
    await new Promise(resolve => setTimeout(resolve, 5));
  }
})()`;
export type Seen = { frame: number; status: string; badge: string[]; still: string; thumbnail: string };
/** What is wrong besides the pixels of the PNGs. `whole` waited for the scan, `usual` did not. */
export function firstPictureProblems(expect: "staged" | "plain", whole: Seen, usual: Seen) {
  const problems: string[] = [], staged = usual.badge.includes("sharpening");
  if (whole.frame !== usual.frame) problems.push("The two windows opened at different frames");
  for (const name of ["still", "thumbnail"] as const) if (whole[name] !== usual[name]) problems.push(`The first ${name} differs`);
  if (whole.badge.includes("sharpening")) problems.push("?firstpicture=0 still showed sharpening");
  if (staged !== (expect === "staged")) problems.push(staged ? "The badge read sharpening" : "The badge never read sharpening");
  else if (staged && usual.status !== "sharpening") {
    problems.push(`The first capture was asked for while the badge read ${usual.status}, so it does not show that captures wait`);
  }
  return problems;
}
const png = (url: string) => {
  if (!url.startsWith("data:image/png;base64,")) throw Error("The window gave no PNG");
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
};

export async function run(o: ReturnType<typeof parseFirstPictureOptions>) {
  const stop = new AbortController();
  const interrupt = () => stop.abort(Error("Interrupted"));
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const { film, base } = await inspect(o.port, AbortSignal.any([stop.signal, AbortSignal.timeout(o.timeout)]));
    const frames = checkFrames(film.track.frames.length);
    const [width, height] = windowSizePx(film.track.shape ?? "16:9", o.size);
    mkdirSync(o.out); // Never over an earlier check.
    const open = <T,>(query: string, work: (page: Opened) => Promise<T>) => withPage("about:blank", o, stop.signal, async (page, limit) => {
      await page.call("Page.addScriptToEvaluateOnNewDocument", { source: watchScript(o.size) });
      limit("the window to open");
      await page.send("Page.navigate", { url: `${base}/app?timing=1${query}` });
      while (!await page.evaluate("!!window.__review").catch(() => false)) await new Promise(ok => setTimeout(ok, 50));
      return work(page);
    });
    const capture = async (page: Opened) => {
      const first = await page.evaluate<Omit<Seen, "badge"> & { png: string }>(firstCapture);
      const pictures = new Map([["ready", png(first.png)]]);
      for (const frame of frames) {
        await page.settled();
        await page.evaluate(`window.__review.seek(${frame})`);
        await page.settled();
        pictures.set("frame " + frame, png(await page.evaluate<string>("window.__review.canvasPng()")));
      }
      const badge = await page.evaluate<string[]>("window.__badgeStates");
      return { ...first, pictures, badge, marks: { ...page.marks } };
    };
    const whole = await open("&firstpicture=0", capture);
    const usual = await open("", capture);
    const problems = firstPictureProblems(o.expect, whole, usual);
    const rows = [...whole.pictures].map(([name, a]) => {
      const b = usual.pictures.get(name)!;
      const { metrics, diff } = compareCaptures(decode(a), decode(b));
      const right = metrics.liveSize[0] === width && metrics.liveSize[1] === height;
      if (!metrics.equalBytes || !right) {
        problems.push(`${name}: ${right ? `${metrics.differingPixels} pixels differ, by up to ${metrics.maxChannelDiff}` : "wrong size " + metrics.liveSize.join(" x ")}`);
        const file = name.replace(" ", "-");
        writeFileSync(join(o.out, file + "-whole.png"), a);
        writeFileSync(join(o.out, file + "-usual.png"), b);
        writeFileSync(join(o.out, file + "-diff.png"), encode(diff));
      }
      return { name, identical: metrics.equalBytes, maxChannelDiff: metrics.maxChannelDiff, differingPixels: metrics.differingPixels };
    });
    const staged = usual.badge.includes("sharpening");
    if (staged) {
      // The canvas readers wait for the full picture, so take the labeled one from the browser.
      const { data } = await open("&measure=1&rest=hold", async page => {
        await page.settled(["sharpening"]);
        await new Promise(ok => setTimeout(ok, 500));
        return page.call<{ data: string }>("Page.captureScreenshot", { format: "png" });
      });
      writeFileSync(join(o.out, "first-picture-with-label.png"), Buffer.from(data, "base64"));
      writeFileSync(join(o.out, "full-picture.png"), usual.pictures.get("ready")!);
    }
    const report = { pass: !problems.length, expect: o.expect, size: o.size, problems, pictures: rows,
      askedAt: { whole: whole.status, usual: usual.status }, stillSame: whole.still === usual.still, thumbnailSame: whole.thumbnail === usual.thumbnail,
      badge: { whole: whole.badge, usual: usual.badge }, marks: { whole: whole.marks, usual: usual.marks } };
    writeFileSync(join(o.out, "result.json"), JSON.stringify(report, null, 2) + "\n");
    return report;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

if (import.meta.main) {
  try {
    if (process.argv.includes("--help")) console.log(usage);
    else {
      const report = await run(parseFirstPictureOptions(process.argv.slice(2)));
      console.log(JSON.stringify(report, null, 2));
      if (!report.pass) process.exitCode = 1;
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
