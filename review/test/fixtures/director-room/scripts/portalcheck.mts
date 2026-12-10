// Run with: node scripts/portalcheck.mts
// The crossing check for a film of several places (src/places.ts): does the walk go through each portal the way the
// renderer assumes? Fails if, for any portal,
//   - the lens does not pass through its disc exactly once, well inside the rim (within 70% of the radius);
//   - the ring is not fully open at that moment, or starts to shut less than 1 s after it;
//   - the lens brushes the ring going round it (less than 0.45 m from its rim while it is open; 1.5 m when the
//     ring glows, [glow-near]), or walks through the disc from behind;
// and for the film as a whole, if
//   - two rings are alight at once (the next may ignite only after the last one's sparks have died), or the walk
//     returns to a place it has left: both are out of scope and would be drawn wrongly;
//   - the route on the floor plan and the lens disagree about the place for more than a moment (the floor underfoot
//     would be the wrong place's).
// preflight runs it. A film of one place passes with nothing to check.
import { DURATION_IN_FRAMES, DURATION_S, FPS, bodyPlaceAt } from "../src/motion.ts";
import { PORTAL_LOOK } from "../src/blocking.ts";
import { PLACES, PORTALS, UNREACHED } from "../src/places.ts";
import { PLANE_CROSSINGS, SPARE_KEYS, THROUGH, UNKEYED, clockOf, morphOnly, placeAt, radiusAt } from "../src/portalState.ts";
import type { PortalLook } from "../src/track.ts";

// sparks leave the ring until it has shut and then live up to 1.45 s (src/portalFx.ts): the next ring waits for them
const SPARK_TAIL_S = 1.6;
const RIM = 0.7; // the lens passes within this share of the radius
// m clear of the rim when walking round an open ring. A ring that glows burns out the frame from close by: its
// bright points, far out of focus and stacked edge-on, spread into a white band ([glow-near])
const look = PORTAL_LOOK as PortalLook | null; // (a film may declare it as plain null)
const ROUND = look && look.glow > 0 ? 1.5 : 0.45;
const DISAGREE_S = 1.5; // the lens leads the feet through the disc by about a third of a meter

let bad = 0;
const failAll = (m: string) => {
  bad++;
  console.log(`  FAIL: ${m}`);
};
const fail = failAll;
if (!PORTALS.length && PLACES.length === 1) {
  console.log("no portals in src/scene.json: nothing to check");
  console.log("PASS");
  process.exit(0);
}
const name = (k: number) => PLACES[k].name;
console.log(`places: ${PLACES.map((p) => p.name).join(" -> ")}; the walk is ${DURATION_S.toFixed(2)} s`);
if (UNREACHED.length) fail(`no portal leads to ${UNREACHED.join(", ")} (src/scene.json "portals")`);
if (UNKEYED.length) fail(`portal ${UNKEYED.join(", ")} has no clock in src/blocking.ts PORTAL_KEYS: it never opens`);
if (SPARE_KEYS) fail(`src/blocking.ts PORTAL_KEYS has ${SPARE_KEYS} more clock(s) than src/scene.json has portals`);

const seen = new Set<number>([0]);
for (const c of THROUGH) {
  if (!morphOnly(c.portal) && seen.has(c.to)) fail(`at ${c.t.toFixed(2)} s the walk returns to ${name(c.to)}, a place it has left`);
  seen.add(c.to);
}
PORTALS.forEach((p, i) => {
  if (UNKEYED.includes(i) || morphOnly(i)) return;
  const fail = (m: string) => failAll(`portal ${i}: ${m}`);
  const ck = clockOf(i);
  const shut = ck.close + ck.closeS;
  console.log(
    `portal ${i} (${name(p.from)} -> ${name(p.to)}): ring ignites ${ck.ignite.toFixed(2)} s, open ${(ck.ignite + ck.openS).toFixed(2)} s, shuts ${ck.close.toFixed(2)}-${shut.toFixed(2)} s`,
  );
  if (!(ck.openS > 0 && ck.closeS > 0 && ck.close > ck.ignite + ck.openS)) fail("its clock is out of order (ignite, open, then close)");
  if (shut > DURATION_S) fail("the ring is still open when the recording stops");
  const through = THROUGH.filter((c) => c.portal === i);
  if (through.length !== 1) fail(`the lens goes through its disc ${through.length} times: it must be exactly once`);
  for (const c of through) {
    const r = radiusAt(i, c.t);
    console.log(
      `  through at ${c.t.toFixed(2)} s: lens ${c.off.toFixed(2)} m from the disc's center (limit ${(RIM * p.radius).toFixed(2)}), ring radius ${r.toFixed(2)} m of ${p.radius}`,
    );
    if (c.off > RIM * p.radius) fail("the lens passes too near the rim");
    if (r < 0.999 * p.radius) fail("the ring is not fully open at the crossing");
    if (ck.close < c.t + 1) fail("the ring starts to shut less than 1 s after the walker is through");
  }
  for (const c of PLANE_CROSSINGS) {
    if (c.portal !== i || through.some((x) => x.t === c.t)) continue;
    const here = placeAt(c.t - 1e-3);
    if (radiusAt(i, c.t) < 0.02 || (here !== p.from && here !== p.to)) continue; // shut, or the lens is elsewhere
    if (c.inDisc) {
      fail(`at ${c.t.toFixed(2)} s the lens walks through the disc from behind (${c.off.toFixed(2)} m from its center)`);
      continue;
    }
    console.log(`  round the ring at ${c.t.toFixed(2)} s, ${c.off.toFixed(2)} m from the disc's center (at least ${(p.radius + ROUND).toFixed(2)})`);
    if (c.off < p.radius + ROUND) fail(`the lens passes ${(c.off - p.radius).toFixed(2)} m from the ring's rim going round it`);
  }
});
// one ring at a time
const order = PORTALS.map((_, i) => i)
  .filter((i) => !UNKEYED.includes(i) && !morphOnly(i))
  .sort((a, b) => clockOf(a).ignite - clockOf(b).ignite);
for (let k = 1; k < order.length; k++) {
  const prev = clockOf(order[k - 1]);
  const next = clockOf(order[k]);
  const free = prev.close + prev.closeS + SPARK_TAIL_S;
  if (next.ignite < free) {
    fail(
      `portal ${order[k]} ignites at ${next.ignite.toFixed(2)} s, before portal ${order[k - 1]}'s last sparks have died (${free.toFixed(2)} s): one ring at a time`,
    );
  }
}
// the feet and the lens
let differ = 0;
let run = 0;
let worst = 0;
for (let f = 0; f < DURATION_IN_FRAMES; f++) {
  const t = f / FPS;
  if (bodyPlaceAt(t) !== placeAt(t)) {
    differ++;
    run++;
    worst = Math.max(worst, run);
  } else run = 0;
}
console.log(`feet and lens in different places for ${(differ / FPS).toFixed(2)} s in all (longest stretch ${(worst / FPS).toFixed(2)} s)`);
if (worst / FPS > DISAGREE_S) fail("the route on the floor plan and the lens disagree about the place: check the route through the disc");
if (bodyPlaceAt(DURATION_S) !== placeAt(DURATION_S)) fail("the walk ends with the feet and the lens in different places");
console.log(bad ? "FAIL" : "PASS");
process.exit(bad ? 1 : 0);
