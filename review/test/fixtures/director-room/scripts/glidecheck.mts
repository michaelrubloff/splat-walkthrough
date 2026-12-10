import { LEANS } from "../src/blocking.ts";
import { anchorTime, camPositionAt, DURATION_S, FPS, glidePathPositionAt, MOVE, STEPS, timelineForTools } from "../src/motion.ts";

if (MOVE !== "glide") {
  console.log("walk film: nothing to check");
  process.exit(0);
}

const { glide, stops, perFrame, taps } = timelineForTools();
if (!glide) throw new Error("The glide settings are missing from the timeline.");
const { speed, height, ease } = glide;
const start = stops[0].dep;
const end = stops[stops.length - 1].arr;
const leans = LEANS.map((lean) => {
  const from = anchorTime(lean.a, lean.o);
  return { from, to: from + lean.inDur + lean.hold + lean.outDur };
});
const failures: string[] = [];
function check(name: string, result: string, ok: boolean) {
  console.log(`${name}: ${result}`);
  if (!ok) failures.push(name);
}

check("steps", `${STEPS.length} (${taps.length} taps)`, STEPS.length === 0 && taps.length === 0);

let minSpeed = Infinity;
let maxSpeed = -Infinity;
let pathMeasurements = 0;
let firstTurn = 0;
let badPairs = 0;
const withinSpeed = (v: number) => v >= speed * 0.995 && v <= speed * 1.005;
function pathLength(from: number, to: number, positionAt: typeof camPositionAt) {
  let previous = positionAt(from);
  let distance = 0;
  for (let j = 1; j <= 256; j++) {
    const next = positionAt(from + (to - from) * j / 256);
    distance += previous.distanceTo(next);
    previous = next;
  }
  return distance;
}
let heightError = 0;
for (let i = 1; i < perFrame.length; i++) {
  const a = perFrame[i - 1];
  const b = perFrame[i];
  if (a.t < start + ease || b.t > end - ease || leans.some(({ from, to }) => a.t < to && b.t > from)) continue;
  let v = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) * FPS;
  if (!withinSpeed(v)) {
    v = pathLength(a.t, b.t, camPositionAt) * FPS;
    if (withinSpeed(v)) {
      if (!pathMeasurements) firstTurn = a.t;
      pathMeasurements++;
    }
  }
  if (withinSpeed(v)) {
    minSpeed = Math.min(minSpeed, v);
    maxSpeed = Math.max(maxSpeed, v);
  } else {
    badPairs++;
  }
  heightError = Math.max(heightError, Math.abs(a.y - a.base - height), Math.abs(b.y - b.base - height));
}
check("speed", `${minSpeed.toFixed(6)} to ${maxSpeed.toFixed(6)} m/s`,
  minSpeed <= maxSpeed && badPairs === 0);
if (pathMeasurements) {
  console.log(`note: the route turns sharply in ${pathMeasurements} frame(s) (first at ${firstTurn.toFixed(6)} s); speed there is measured along the path`);
}
check("height", `${heightError.toFixed(6)} m maximum error`, heightError <= 0.005);
const roll = perFrame.reduce((max, f) => Math.max(max, Math.abs(f.rawRoll), Math.abs(f.virtRoll)), 0);
check("roll", String(roll), roll < 1e-9);

// Include the partial frame intervals at both ends of the move.
let length = 0;
let previousTime = start;
for (const f of perFrame) {
  if (f.t <= start || f.t >= end) continue;
  length += pathLength(previousTime, f.t, glidePathPositionAt);
  previousTime = f.t;
}
length += pathLength(previousTime, end, glidePathPositionAt);
const last = stops[stops.length - 1];
const expected = start + length / speed + ease + (last.dep - last.arr);
check("length", `${length.toFixed(6)} m, expected ${expected.toFixed(6)} s, actual ${DURATION_S.toFixed(6)} s`,
  Math.abs(DURATION_S - expected) <= 2 / FPS);
const middle = stops.slice(1, -1);
const passed = middle.filter((s) => s.arr === s.dep).length;
check("pass-through", `${passed} of ${middle.length} middle stops`, passed === middle.length);
console.log(failures.length ? `FAIL: ${failures.join(", ")}` : "PASS");
process.exitCode = failures.length ? 1 : 0;
