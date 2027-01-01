// One trusted project per child. Evaluate candidate blocking with its own walker
// and no filesystem changes outside the transaction. No modules leak into Review.
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fitAim, type AimFix } from "../src/aimTiming.ts";
import { applyToSources } from "../src/filmEdit.mts";

const folder = process.argv[2];
const plan: { aim?: number; move?: boolean; frames: number; adjust: number; dwell: number } = JSON.parse(readFileSync(join(folder, "fit.json"), "utf8"));
const project = (file: string) => pathToFileURL(join(process.cwd(), "src", file)).href;
const original = project("blocking.ts");
let candidate = "";
registerHooks({
  resolve(specifier, context, next) {
    try {
      const result = next(specifier, context.parentURL === candidate ? { ...context, parentURL: original } : context);
      if (result.url === original) return { ...result, url: candidate };
      return result;
    } catch (err) {
      if (specifier !== "three" && !specifier.startsWith("three/")) throw err;
      return next(specifier, { ...context, parentURL: import.meta.url });
    }
  },
});

let code = readFileSync(join(folder, "candidate.ts"), "utf8");
let serial = 0;
async function evaluate() {
  const file = join(folder, "variant-" + serial++ + ".ts");
  writeFileSync(file, code, { flag: "wx" });
  candidate = pathToFileURL(file).href;
  return await import(project("motion.ts") + "?studio=" + serial) as typeof import("../../core/src/motion.ts");
}

let motion = await evaluate();
if (plan.frames && motion.DURATION_IN_FRAMES !== plan.frames) {
  // The walker's stopping clock runs at 240 Hz and duration rounds down to
  // full output frames. Aim just inside the requested frame, then verify it.
  const dwell = Number((plan.dwell + (plan.frames + .35) / motion.FPS - motion.DURATION_S).toFixed(5));
  if (plan.adjust < 0 || dwell < .1) {
    // Earlier arrival-tied turns do not move when the final hold shrinks.
    const trial = motion.timelineForTools();
    const spare = plan.adjust < 0 ? 0 : plan.dwell - .1;
    const settle = trial.looks.map(l => l.t + l.dur + 1.25 - (trial.stops.at(-1)?.wp === plan.adjust ? 0 : spare));
    const min = Math.ceil(Math.max(1.95, motion.DURATION_S - spare, ...settle) * motion.FPS) / motion.FPS;
    throw Error("No spare hold. Allow duration to change (at least " + min.toFixed(2) + " s) or shorten another beat.");
  }
  code = applyToSources({ "src/blocking.ts": code }, {
    op: "set", ref: { list: "PATH", index: plan.adjust }, path: ["dwell"], value: dwell,
  }).sources["src/blocking.ts"]!;
  motion = await evaluate();
  if (motion.DURATION_IN_FRAMES !== plan.frames)
    throw Error("The simulated walk needs " + (motion.DURATION_IN_FRAMES / motion.FPS).toFixed(2) + " s. Allow duration to change.");
}

if (plan.aim !== undefined || plan.move) {
  const index = plan.aim;
  const base = code;
  const keys = (await import(candidate)).LOOKS;
  const advice = await fitAim(motion.timelineForTools(), index, keys.map((k:{o?:number})=>k.o ?? 0), async (fix:AimFix) => {
    code = base;
    function set(list:"LOOKS"|"PATH", i:number, key:string, value:number) {
      code = applyToSources({"src/blocking.ts":code}, list==="PATH"
        ? {op:"set",ref:{list,index:i},path:["dwell"],value}
        : {op:"set",ref:{list,index:i},path:[key],value}).sources["src/blocking.ts"]!;
    }
    if (fix.duration && index !== undefined) set("LOOKS",index,"dur",fix.duration);
    if (fix.hold) set("PATH",fix.hold.index,"dwell",fix.hold.dwell);
    if (fix.offset) set("LOOKS",fix.offset.index,"o",fix.offset.value);
    motion = await evaluate();
    return motion.timelineForTools();
  });
  if (advice) writeFileSync(join(folder,"aim.json"),JSON.stringify(advice));
  else if (code!==base) {
    code=base;
    motion=await evaluate();
  }
}

const tl = motion.timelineForTools();
if (tl.frames < motion.FPS || tl.frames > motion.FPS * 120 || tl.stops.some(s => !Number.isFinite(s.arr + s.dep)))
  throw Error("Choose a complete walk lasting 1–120 seconds.");
for (let i = 1; i < tl.looks.length; i++) {
  const last = tl.looks[i - 1];
  if (tl.looks[i].t < last.t + last.dur)
    throw Error("The turns overlap. Start the next turn at " + (last.t + last.dur).toFixed(2) + " s or later.");
}
const { frameInputs, PHONE } = await import(project("track.ts")) as typeof import("../../core/src/track.ts");
const samples = Array.from({ length: tl.frames }, (_, f) => {
  const { pos, quat, qTab } = frameInputs(f, motion, PHONE);
  return { pos, quat, qTab };
});
const block = await import(candidate);
writeFileSync(join(folder, "cues.json"), JSON.stringify({
  hfov: tl.hfov, size: tl.size,
  sounds: (block.SOUNDS ?? []).map((cue: {at?: unknown}) => cue.at ?? null),
}));
writeFileSync(join(folder, "samples.json"), JSON.stringify(samples));
writeFileSync(join(folder, "result.ts"), code);
writeFileSync(join(folder, "timeline.json"), JSON.stringify({
  ...tl, focusSource: motion.FOCUS_SOURCE, requestedHeight: block.WALK_LENS_HEIGHT, handles: motion.ROUTE,
  passes: motion.waypointPasses?.map(w => w.passedAt) ?? tl.stops.map(s => s.arr),
}));
