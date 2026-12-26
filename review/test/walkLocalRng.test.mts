// A film whose src/blocking.ts says RANDOM_DRAWS = "per-event" draws each heel strike's, pivot step's and hand
// correction's random values from the event itself (src/motion.ts), so a fix that adds or drops a step changes the
// camera only around the fix. Without the line a film keeps the single random sequence it was approved with.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RADIX_FIXTURE, SLOW, WAIT_MS, ensureTempNodeModules, removeTempProject, tempProject } from "./helpers.mts";

const CORE_MOTION = resolve(import.meta.dirname, "../../core/src/motion.ts");
const TEST_TIMEOUT = SLOW;
const PER_EVENT_LINE = '\nexport const RANDOM_DRAWS = "per-event";\n';

// "Unchanged" means within 1e-6 (meters or radians): 0.002 px at 1080p.
// The stabilizer is a zero-phase low-pass (src/motion.ts runs it forward and backward over the film), so a change also
// reaches the frames before it, falling about 100-fold per second. Measured on the film below: under 1e-6 from 0.8 s
// before the glance, and from 1.6 s before the old ending's 3 deg stop-button dip (a larger change reaches further).
// After the glance, the turn that follows it ends, then the head, the body and the stabilizer settle: under 1e-6 from
// 2.1 s after that turn ends. The windows leave room for all three.
const TOL = 1e-6;
const BEFORE_S = 2;
const AFTER_S = 3;
// A difference that a viewer could see in a diff of the two films: 1e-4 rad is 0.17 px at 1080p.
const VISIBLE = 1e-4;

const POSE = ["x", "y", "z", "yaw", "pitch", "rawYaw", "rawPitch", "rawRoll", "virtRoll"] as const;
// what the stabilizer does not touch: these are exactly as before up to the first changed moment
const UNSTABILIZED = ["x", "y", "z", "rawYaw", "rawPitch", "rawRoll"] as const;
type Frame = { t: number } & Record<(typeof POSE)[number], number>;
type Step = { t: number; foot: -1 | 1; strength: number; pivot?: boolean };
type Look = { t: number; dur: number; target: string };
type Timeline = { durationS: number; perFrame: Frame[]; steps: Step[]; looks: Look[] };

// The fixture's room and subjects with a longer walk: three stops (a 4 s hold in the middle), and a last look at the
// side panel that turns the walker round at the end (pivot steps there too).
const film = (opts: { perEvent: boolean; glance?: boolean; longerEnd?: boolean }): string => {
  const base = readFileSync(join(RADIX_FIXTURE, "src/blocking.ts"), "utf8");
  const path = `export const PATH: WP[] = [
  { u: 0.0, v: 0.0, dwell: 1.5 },
  { u: 1.5, v: 0.2, dwell: 4.0, speed: 0.65 },
  { u: 3.0, v: 0.0, dwell: ${opts.longerEnd ? 12.0 : 8.0}, speed: 0.55 },
];`;
  const looks = `export const LOOKS: KeyOf<keyof typeof SUBJ>[] = [
  { a: ["arr", 0], o: 0, target: "ahead", dur: 0.01 },
  { a: ["dep", 0], o: 0.3, target: "frame", dur: 1.2 },${
    // the fix: a glance back at the pedestal during the middle stop turns the gaze far enough off the body for one
    // more pivot step
    opts.glance ? '\n  { a: ["arr", 1], o: 0.3, target: "ahead" },' : ""}
  { a: ["dep", 1], o: 0.2, target: "ahead", dur: 1.2 },
  { a: ["arr", 2], o: 0.5, target: "frame" },${
    // the fix: hold 4 s longer at the end and turn back to the pedestal
    opts.longerEnd ? '\n  { a: ["arr", 2], o: 8.0, target: "ahead" },' : ""}
];`;
  const text = base
    .replace(/^export const PATH: WP\[\] = \[[\s\S]*?\];/m, path)
    .replace(/^export const LOOKS\b[^=]*= \[[\s\S]*?\];/m, looks);
  assert.ok(text.includes("dwell: 4.0") && text.includes('o: 0.5, target: "frame"'), "expected PATH and LOOKS in the fixture");
  assert.doesNotMatch(base, /RANDOM_DRAWS/, "the fixture stands for a film made before RANDOM_DRAWS");
  return opts.perEvent ? text + PER_EVENT_LINE : text;
};

const timeline = (dir: string, blocking: string): Timeline => {
  writeFileSync(join(dir, "src/blocking.ts"), blocking, "utf8");
  const res = spawnSync(process.execPath, ["--no-warnings", "scripts/export-timeline.mts"], {
    cwd: dir,
    encoding: "utf8",
    timeout: WAIT_MS,
  });
  assert.equal(res.status, 0, `export-timeline.mts failed:\n${res.stderr}\n${res.stdout}`);
  return JSON.parse(readFileSync(join(dir, "tools/out/timeline.json"), "utf8")) as Timeline;
};

// The project as a film made with core's src/motion.ts.
const project = (name: string): string => {
  const dir = tempProject(RADIX_FIXTURE, { name });
  cpSync(CORE_MOTION, join(dir, "src/motion.ts"));
  ensureTempNodeModules(dir);
  return dir;
};

const cleanup = (dir: string): void => {
  try {
    removeTempProject(dir);
  } catch (err) {
    console.warn(`warning: failed to remove temp project ${dir}: ${err instanceof Error ? err.message : String(err)}`);
  }
};

const pivots = (tl: Timeline) => tl.steps.filter((s) => s.pivot).length;

// The largest difference between two timelines over the frames that `where` picks.
const maxDiff = (
  a: Timeline,
  b: Timeline,
  where: (t: number) => boolean,
  fields: readonly (typeof POSE)[number][] = POSE,
): { diff: number; at: number } => {
  let worst = { diff: 0, at: -1 };
  for (let k = 0; k < Math.min(a.perFrame.length, b.perFrame.length); k++) {
    const t = a.perFrame[k].t;
    if (!where(t)) continue;
    for (const f of fields) {
      const d = Math.abs(a.perFrame[k][f] - b.perFrame[k][f]);
      if (d > worst.diff) worst = { diff: d, at: t };
    }
  }
  return worst;
};

test("with per-event draws, a gaze fix that adds a pivot step changes the camera only around the fix", TEST_TIMEOUT, () => {
  const dir = project("walkrng-pivot");
  try {
    for (const perEvent of [false, true]) {
      const before = timeline(dir, film({ perEvent }));
      const after = timeline(dir, film({ perEvent, glance: true }));
      assert.equal(pivots(after), pivots(before) + 1, "the glance should add one pivot step");
      assert.ok(pivots(before) >= 3, "the film should have pivot steps after the fix as well as before it");

      const tFix = after.looks[2].t;
      // the gaze differs until the turn that follows the fix has ended in both versions
      const ends = [before, after].map((tl) => {
        const next = tl.looks.find((k) => k.t > tFix + 1e-9)!;
        return next.t + next.dur;
      });
      const settled = Math.max(...ends);
      const far = maxDiff(before, after, (t) => t < tFix - BEFORE_S || t > settled + AFTER_S);
      const earlier = maxDiff(before, after, (t) => t < tFix - BEFORE_S);
      if (perEvent) {
        assert.ok(far.diff <= TOL, `per-event: the camera moved by ${far.diff} at ${far.at.toFixed(2)} s, far from the fix at ${tFix.toFixed(2)} s`);
        const exact = maxDiff(before, after, (t) => t < tFix, UNSTABILIZED);
        assert.equal(exact.diff, 0, `per-event: the unstabilized pose changed at ${exact.at.toFixed(2)} s, before the fix`);
      } else {
        // one random sequence: every later draw moves, so the hand's corrections change all through the film
        assert.ok(earlier.diff > VISIBLE, `legacy draws should move the frames before the fix (max ${earlier.diff})`);
      }
    }
  } finally {
    cleanup(dir);
  }
});

test("with per-event draws, a longer ending leaves every frame before it as it was", TEST_TIMEOUT, () => {
  const dir = project("walkrng-longer");
  try {
    for (const perEvent of [false, true]) {
      const before = timeline(dir, film({ perEvent }));
      const after = timeline(dir, film({ perEvent, longerEnd: true }));
      assert.ok(after.durationS > before.durationS + 3, "the ending should be longer");
      assert.ok(pivots(after) > pivots(before), "the turn back at the end should add pivot steps");

      // the old film's stop-button dip starts 0.7 s before its end (src/motion.ts handling)
      const tChange = before.durationS - 0.7;
      const earlier = maxDiff(before, after, (t) => t < tChange - BEFORE_S);
      if (perEvent) {
        assert.ok(earlier.diff <= TOL, `per-event: the camera moved by ${earlier.diff} at ${earlier.at.toFixed(2)} s`);
        const exact = maxDiff(before, after, (t) => t < tChange, UNSTABILIZED);
        assert.equal(exact.diff, 0, `per-event: the unstabilized pose changed at ${exact.at.toFixed(2)} s`);
      } else {
        assert.ok(earlier.diff > VISIBLE, `legacy draws should move the frames before the change (max ${earlier.diff})`);
      }
    }
  } finally {
    cleanup(dir);
  }
});

test("without RANDOM_DRAWS, a film with several pivot steps moves exactly as before", TEST_TIMEOUT, () => {
  // The fixture's own src/motion.ts stands for the engine such a film was approved with.
  const dir = project("walkrng-legacy");
  try {
    const blocking = film({ perEvent: false, glance: true });
    const current = timeline(dir, blocking);
    cpSync(join(RADIX_FIXTURE, "src/motion.ts"), join(dir, "src/motion.ts"));
    const approved = timeline(dir, blocking);
    assert.ok(pivots(approved) >= 4);
    assert.deepEqual(current.perFrame, approved.perFrame);
    assert.deepEqual(current.steps, approved.steps);
  } finally {
    cleanup(dir);
  }
});

// Runs in the temp project, next to its scripts: the per-event values over many events, and the film's own steps.
const DRAWS_SCRIPT = `
import { SR, STEPS, eventDraws, speedAt } from "../src/motion.ts";
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const stats = {};
const add = (name, v) => {
  const s = (stats[name] ??= { min: Infinity, max: -Infinity, sum: 0, n: 0 });
  s.min = Math.min(s.min, v); s.max = Math.max(s.max, v); s.sum += v; s.n++;
};
for (let i = 0; i < 100000; i++) {
  const s = eventDraws.strike(i);
  add("stepJit", s.stepJit); add("ampJit", s.ampJit); add("strength", s.strength);
  add("pivot", eventDraws.pivot(i));
  const c = eventDraws.correction(i);
  add(i === 0 ? "start" : "gap", c.gap); add("dur", c.dur);
}
// a walking strike's strength is the walk's weight (smoothstep of the speed) times its draw
let worst = 0;
for (const st of STEPS) {
  const i = Math.round(st.t * SR);
  const want = st.pivot ? eventDraws.pivot(i) : smoothstep(0.04, 0.4, speedAt(st.t)) * eventDraws.strike(i).strength;
  worst = Math.max(worst, Math.abs(st.strength - want));
}
console.log(JSON.stringify({ stats, worst, strikes: STEPS.filter((s) => !s.pivot).length, pivots: STEPS.filter((s) => s.pivot).length }));
`;

test("per-event draws keep every value in its old range, and the film's steps use them", TEST_TIMEOUT, () => {
  const dir = project("walkrng-ranges");
  try {
    writeFileSync(join(dir, "src/blocking.ts"), film({ perEvent: true }), "utf8");
    writeFileSync(join(dir, "scripts/walkrng-draws.mts"), DRAWS_SCRIPT, "utf8");
    const res = spawnSync(process.execPath, ["--no-warnings", "scripts/walkrng-draws.mts"], {
      cwd: dir,
      encoding: "utf8",
      timeout: WAIT_MS,
    });
    assert.equal(res.status, 0, `the draws script failed:\n${res.stderr}\n${res.stdout}`);
    const out = JSON.parse(res.stdout) as {
      stats: Record<string, { min: number; max: number; sum: number; n: number }>;
      worst: number;
      strikes: number;
      pivots: number;
    };
    // the ranges of the single sequence (src/motion.ts before RANDOM_DRAWS)
    const ranges: Record<string, [number, number]> = {
      stepJit: [0.95, 1.05],
      ampJit: [0.85, 1.15],
      strength: [0.8, 1.15], // times the walk's weight
      pivot: [0.35, 0.5],
      start: [1.2, 2.2], // the first correction
      gap: [2.2, 4.2], // between corrections
      dur: [0.22, 0.38],
    };
    assert.deepEqual(Object.keys(out.stats).sort(), Object.keys(ranges).sort());
    for (const [name, [lo, hi]] of Object.entries(ranges)) {
      const s = out.stats[name];
      assert.ok(s.min >= lo && s.max <= hi, `${name}: ${s.min}..${s.max} is outside ${lo}..${hi}`);
      if (s.n < 2) continue;
      // uniform over the whole range, as before: spread and mean (the mean's spread is 0.0009 of the range here)
      assert.ok(s.max - s.min > 0.99 * (hi - lo), `${name}: ${s.min}..${s.max} does not cover ${lo}..${hi}`);
      const mean = s.sum / s.n;
      assert.ok(Math.abs(mean - (lo + hi) / 2) < 0.005 * (hi - lo), `${name}: mean ${mean} is off the middle of ${lo}..${hi}`);
    }
    assert.ok(out.strikes > 10 && out.pivots >= 3, `expected walking strikes and pivot steps (${out.strikes}, ${out.pivots})`);
    assert.ok(out.worst < 1e-9, `a step's strength differs from its event's draw by ${out.worst}`);
  } finally {
    cleanup(dir);
  }
});
