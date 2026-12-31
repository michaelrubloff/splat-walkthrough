// Run with: node scripts/camheight.mts  -- lens height above the floor UNDERFOOT (the tread or level the walker stands
// on, src/floor.ts) and tilt over the path: QA for "how tall does the walker read". preflight parses the first line.
// Check an explicit walking height within 3 cm, otherwise use 1.62-1.68 m.
import * as blocking from "../src/blocking.ts";
import { camPositionAt, virtQuatAt, DURATION_S, timelineForTools } from "../src/motion.ts";
import * as THREE from "three";
const { perFrame: pf, move, glide } = timelineForTools();
let hs: number[] = [], ps: number[] = [];
for (let f = 0; f < pf.length; f++) {
  const t = f / 30;
  const p = camPositionAt(t);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(virtQuatAt(t));
  hs.push(p.y - pf[f].floor); // the floor under the body, in the place it is in
  ps.push((Math.asin(fwd.y) * 180) / Math.PI);
}
const q = (a: number[], x: number) => [...a].sort((m, n) => m - n)[Math.floor(x * (a.length - 1))];
// Viewers read eye height from near-level views; looking down pivots the phone at the wrist and lowers the lens a few
// cm (on a stepped floor the walker often looks down at a lower level), so the target is judged on frames within 6 deg of level.
const level = hs.filter((_, i) => Math.abs(ps[i]) <= 6);
const L = level.length >= 30 ? level : hs;
console.log(`camera height m: min ${q(L,0).toFixed(3)} p10 ${q(L,0.1).toFixed(3)} median ${q(L,0.5).toFixed(3)} p90 ${q(L,0.9).toFixed(3)} max ${q(L,1).toFixed(3)}  (above the floor underfoot, ${L === level ? `${level.length} near-level frames` : "all frames"})`);
console.log(`all frames: median ${q(hs,0.5).toFixed(3)} m, min ${q(hs,0).toFixed(3)}`);
console.log(`pitch deg (+ = up): p10 ${q(ps,0.1).toFixed(1)} median ${q(ps,0.5).toFixed(1)} p90 ${q(ps,0.9).toFixed(1)}`);
for (let s = 0; s < DURATION_S; s += 4) {
  const i = Math.round(s * 30);
  if (i < hs.length) console.log(`${s.toString().padStart(3)} s  h ${hs[i].toFixed(2)} m  pitch ${ps[i].toFixed(1)}°`);
}
if (move === "glide" && glide) {
  console.log(`glide: lens ${glide.height} m above the floor`);
  process.exit(0);
}
const med = q(L, 0.5);
const target = (blocking as { WALK_LENS_HEIGHT?: number }).WALK_LENS_HEIGHT;
const lo = target === undefined ? 1.62 : target - 0.03;
const hi = target === undefined ? 1.68 : target + 0.03;
const ok = med >= lo && med <= hi;
console.log(ok ? "PASS" : `FAIL: median ${med.toFixed(3)} m is outside ${lo.toFixed(2)}-${hi.toFixed(2)} m`);
process.exit(ok ? 0 : 1);
