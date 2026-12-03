// Run with: node scripts/aimcheck.mts
// Does each look land on its subject? For every look at a subject that is held at least 0.5 s, 0.5 s after its turn
// ends: the angle between the (stabilised) camera's forward vector and the direction from the lens to the subject.
// Fails above 3 degrees. Catches aim computed for the wrong lens height (e.g. a flat-floor model on a stepped floor).
import * as THREE from "three";
import { SUBJECTS, camPositionAt, timelineForTools, virtQuatAt } from "../src/motion.ts";

const LIMIT = 3;
const tl = timelineForTools();
const subj = new Map(SUBJECTS.map((s) => [s.name, s]));
let bad = 0;
let checked = 0;
tl.looks.forEach((k, j) => {
  const g = subj.get(k.target);
  if (!g) return; // "path" / "pathLow"
  // the record tap tips the phone 7 deg down and it comes up over 1.1 s: judge the aim after that
  // ...and before the last 0.8 s, where the thumb goes for the stop button and the phone dips 3 deg
  const settled = Math.min(Math.max(k.t + k.dur + 0.5, 1.2), tl.durationS - 0.8);
  const next = j + 1 < tl.looks.length ? tl.looks[j + 1].t : tl.durationS;
  if (next < settled || settled > tl.durationS) return;
  const p = camPositionAt(settled);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(virtQuatAt(settled));
  const dir = new THREE.Vector3(g.x - p.x, g.y - p.y, g.z - p.z).normalize();
  const ang = (Math.acos(Math.min(1, fwd.dot(dir))) * 180) / Math.PI;
  const flag = ang > LIMIT ? "  FAIL" : "";
  if (ang > LIMIT) bad++;
  checked++;
  console.log(`${k.target.padEnd(14)} at ${settled.toFixed(2).padStart(6)} s: ${ang.toFixed(2)} deg off${flag}`);
});
console.log(`${checked} looks checked, ${bad} off by more than ${LIMIT} deg: ${bad ? "FAIL" : "PASS"}`);
process.exit(bad ? 1 : 0);
