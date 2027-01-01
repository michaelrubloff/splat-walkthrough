import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { FilmDoc } from "./film-types.ts";
import { editProjectFile, fileVersion } from "./filmEdit.mts";
import type { History } from "./history.mts";
import { readProgress } from "./progress.mts";
import { renderPython } from "./renderPython.mts";
import { verifyLock } from "./studioLock.mts";

type Progress = Awaited<ReturnType<typeof readProgress>>;
type State = "idle" | "planning" | "validating" | "blocked" | "proposal" | "ready" | "edited" | "stale";
type Route = { state: State; message: string; id?: string; details?: string[] };
type Report = {
  status: "ready" | "blocked"; reason: string; warnings?: string[]; rejected?: string[];
  metrics?: { frames: number; duration: number; clearance?: number };
};
type Sources = Record<string,string>;
type Proposal = {
  id: string; version: string; base: Sources; candidate: string; digest: string;
  frames: number; details: string[]; report: Report; installed?: boolean;
};
type Run = (root: string, out: string, signal: AbortSignal, update: (phase: string, message: string) => void) => Promise<Report>;
type Options = {
  history: History; film: () => FilmDoc | null; refresh: () => Promise<{film: FilmDoc}>;
  busy: () => boolean; progress?: typeof readProgress; run?: Run;
};
const blocking = "src/blocking.ts";
const saved = "review/out/first-walk.json";
const dependencies = [blocking, "src/scene.json", "src/gfxItems.ts", "src/motion.ts", "src/room.ts", "src/places.ts",
  "src/floor.ts", "src/shape.ts", "src/generated/afdepth.json"];
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const conflict = (message: string) => Object.assign(new Error(message), { status: 409 });
const changed = "Inputs changed. Check the current film and plan again.";
const recheck = "Notes and drafts retain their original times and positions. Recheck pins and timing against the new walk.";
const cleanError = (error: unknown) => String(error instanceof Error ? error.message : error).split(/\r?\n/)[0].slice(0, 320);

// Only the original generator's placeholder can be replaced automatically. Frame shape and
// background have separate Review controls and survive the planner's route-only rewrite.
function starter(root: string, p: Progress): boolean {
  const original = p.brief?.starterHash;
  if (typeof original !== "string" || !/^[a-f0-9]{64}$/.test(original)) return false;
  const normalize = (s: string) => s.replaceAll("\r\n", "\n").replace(/^export const (SHAPE|BACKGROUND): [^;\n]+;$/gm, "");
  const source = readFileSync(join(root, blocking), "utf8");
  const template = readFileSync(resolve(import.meta.dirname, "../../core", blocking), "utf8");
  if (normalize(source) !== normalize(template)) return false;
  return ["16:9", "4:5", "9:16", "1:1"].some(shape => {
    const starter = template.replace('SHAPE: Shape = "16:9"', 'SHAPE: Shape = "' + shape + '"');
    return original === hash(starter) || original === hash(starter.replaceAll("\r\n", "\n"));
  });
}

const runPlanner: Run = async (root, out, signal, update) => {
  const args = ["-I", "-B", "-X", "utf8", resolve(import.meta.dirname, "../../tools/first_walk.py"),
    "--project", root, "--out", out, "--node", process.execPath];
  await new Promise<void>((done, fail) => {
    const child = spawn(renderPython(root, process.platform), args, { cwd: root, windowsHide: true, signal, timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] });
    let errors = "";
    child.stderr.setEncoding("utf8").on("data", chunk => { errors = (errors + chunk).slice(-1024); });
    createInterface({input: child.stdout}).on("line", line => {
      try {
        const event = JSON.parse(line);
        if (typeof event.message === "string") update(event.phase, event.message);
      } catch { /* The final report, not console output, determines success. */ }
    });
    child.on("error", fail);
    child.on("close", code => code === 0 ? done() : fail(new Error(errors.trim().split(/\r?\n/).at(-1) || "The planner stopped. Check Python and retry.")));
  });
  return JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
};

export function firstWalk(root: string, o: Options) {
  const progress = o.progress ?? readProgress;
  const versions = () => Object.fromEntries(dependencies.map(name => [name, fileVersion(root, name)]));
  let job: AbortController | undefined;
  let running: Route | undefined;
  let failure: (Route & { version?: string }) | undefined;
  let offer: Proposal | undefined;
  let closed = false;
  const persist = (proposal: Proposal) => {
    editProjectFile(root, saved, () => JSON.stringify(proposal));
    offer = proposal;
  };
  if (existsSync(join(root, saved))) {
    try {
      const prior: Proposal = JSON.parse(readFileSync(join(root, saved), "utf8"));
      if (typeof prior.id !== "string" || !/^[a-f0-9-]{36}$/.test(prior.id) ||
          typeof prior.version !== "string" || typeof prior.candidate !== "string" ||
          hash(prior.candidate) !== prior.digest || !prior.base?.[blocking] ||
          !Array.isArray(prior.details) || !prior.details.every(s => typeof s === "string") ||
          !Number.isSafeInteger(prior.frames) || prior.frames <= 0 || prior.report?.metrics?.frames !== prior.frames) {
        throw new Error("Unreadable proposal");
      }
      offer = prior;
    } catch {
      failure = {state:"blocked", message:"The saved proposal is damaged. Plan again to replace it."};
    }
  }
  const unchanged = (plan: Proposal, p: Progress, installed = false) =>
    p.version === plan.version && p.canPlan && dependencies.every(rel =>
      fileVersion(root, rel) === (installed && rel === blocking ? plan.digest : plan.base[rel]));
  function status(p: Progress): Route {
    if (running) return running;
    if (failure && (!failure.version || failure.version === p.version || failure.state === "stale")) return failure;
    if (!offer) return { state: "idle", message: "" };
    const { id, details, digest } = offer;
    if (offer.version !== p.version || !p.canPlan) {
      return {state:"stale", message:"Survey or brief changed. Recheck points and note timing before planning again."};
    }
    const current = fileVersion(root, blocking);
    if (current === digest && unchanged(offer, p, true) && o.film()?.sourceVersions?.[blocking] === current) {
      return {state:"ready", message:"Measured walk ready", details};
    }
    if (unchanged(offer, p)) return {state:"proposal", id, details,
      message:offer.installed ? "Previous walk restored. The measured draft is available." : "Review the measured walk before replacing this route."};
    return offer.installed
      ? {state:"edited", message:"Walk edited. Recheck motion and focus.", details:[recheck]}
      : {state:"stale", message:changed};
  }
  function assertOpen() {
    if (closed || o.busy()) throw conflict("The project is busy. Wait for Review to finish and retry.");
  }
  async function install(plan: Proposal) {
    const p = await progress(root);
    assertOpen();
    if (!unchanged(plan, p)) throw conflict(changed);
    // No yield between the last source check, the atomic compare-and-swap and the history record.
    o.history.record([blocking], "outside", "file changed outside the window");
    const before = readFileSync(join(root, blocking), "utf8");
    if (hash(before) !== plan.base[blocking] || hash(plan.candidate) !== plan.digest) throw conflict(changed);
    const written = editProjectFile(root, blocking, () => plan.candidate, plan.base[blocking]);
    let step;
    try {
      step = o.history.record([blocking], "window", "measured first walk");
      if (!step) throw new Error("No camera change to apply.");
      const result = await o.refresh();
      verifyLock(root,result.film);
      if (result.film.sourceVersions?.[blocking] !== written || o.film()?.sourceVersions?.[blocking] !== written ||
          result.film.timeline.frames !== plan.frames || !unchanged(plan, await progress(root), true)) throw conflict(changed);
      persist({...plan, installed:true});
    } catch (error) {
      // Never roll back a later writer. A refused rollback is also visible in the history.
      if (fileVersion(root, blocking) === written) {
        if (step && o.history.list(1)[0]?.id === step.id) o.history.undo();
        else {
          editProjectFile(root, blocking, () => before, written);
          o.history.record([blocking], "window", "restore walk after failed preview");
        }
        if (!closed) await o.refresh().catch(() => {});
      }
      throw error;
    }
  }
  async function plan(p: Progress, signal: AbortSignal) {
    const version = p.version;
    const base = versions();
    const auto = starter(root, p) && !offer?.installed;
    const out = mkdtempSync(join(root, "review/out/measure-"));
    try {
      const report = await (o.run ?? runPlanner)(root, out, signal, (phase, message) => {
        running = {state:phase === "validation" ? "validating" : "planning", message};
      });
      if (closed) return;
      const latest = await progress(root);
      if (latest.version !== version || dependencies.some(rel => fileVersion(root, rel) !== base[rel])) throw conflict(changed);
      const details = [...(report.warnings ?? []), ...(report.rejected ?? []).map(r => "Rejected · " + r), recheck];
      if (report.status !== "ready" || !report.metrics || !Number.isSafeInteger(report.metrics.frames) || report.metrics.frames <= 0) {
        failure = {state:"blocked", message:report.reason || "No measured route. Check the anchors.", details, version};
        return;
      }
      const candidate = readFileSync(join(out,"blocking.ts"), "utf8");
      const {frames, duration, clearance} = report.metrics;
      details.unshift([frames + " frames", Number.isFinite(duration) && duration.toFixed(2) + " s",
        typeof clearance === "number" && clearance.toFixed(2) + " m minimum clearance"].filter(Boolean).join(" · "));
      if (report.reason) details.unshift(report.reason);
      const next: Proposal = {id:randomUUID(), version, base, candidate, digest:hash(candidate), frames, details, report};
      if (closed || !unchanged(next, await progress(root))) throw conflict(changed);
      if (next.digest === base[blocking]) {
        persist({...next, installed:true});
        return;
      }
      persist(next);
      if (auto) {
        running = {state:"validating", message:"Checking the rebuilt preview…"};
        await install(next);
      }
    } finally {
      rmSync(out, {recursive:true, force:true, maxRetries:3});
    }
  }
  return {
    status,
    active: () => !!job,
    close: () => { closed = true; job?.abort(); },
    start: async (body: unknown) => {
      const { action, version, id } = (body ?? {}) as Record<string,unknown>;
      if (action !== "plan" && action !== "replan" && action !== "apply") throw Object.assign(new Error("Choose plan, replan or apply."), {status:400});
      const p = await progress(root);
      assertOpen();
      if (job) throw conflict("A walk is already in progress.");
      if (!p.canPlan || (action !== "apply" && p.version !== version)) throw conflict(changed);
      const state = status(p).state;
      if (action === "plan" && (state === "ready" || state === "proposal" || state === "edited"))
        throw conflict("A draft already exists. Check it on the timeline.");
      if (action === "replan" && state !== "ready" && state !== "edited") throw conflict(changed);
      const existing = offer;
      if (action === "apply" && (!existing || existing.id !== id || !unchanged(existing, p))) throw conflict(changed);
      job = new AbortController();
      failure = undefined;
      running = action !== "apply" ? {state:"planning",message:"Measuring paths through the room…"} :
        {state:"validating",message:"Checking the rebuilt preview…"};
      const task = action !== "apply" ? plan(p, job.signal) : install(existing!);
      void task.catch(error => {
        failure = {state:error.status === 409 ? "stale" : "blocked", message:cleanError(error), version:p.version};
      }).finally(() => { job = undefined; running = undefined; });
    },
  };
}
