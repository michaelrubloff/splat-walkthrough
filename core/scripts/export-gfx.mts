// Run with: node scripts/export-gfx.mts
// The graphics inside the scan (src/gfxItems.ts; experimental), projected through the film's camera frame by frame,
// each in its finished pose: when it draws itself, when it is wholly in the frame (a route: its middle and far end; a ticker: a
// third of its length), and how tall its main text's
// capitals stand on a 1080p frame (they should not be under about 18 px while it is meant to be read). The capital
// heights here come from the layout; the render logs the measured ones as `gfx-metrics` lines.
// Writes tools/out/gfx_projection.json, which tools/gfxcover.py reads to find what in the scan passes in front.
import { writeFileSync, mkdirSync } from "node:fs";
import * as THREE from "three";
import * as MOTION from "../src/motion.ts";
import { PHONE, frameInputs } from "../src/track.ts";
import { GFX } from "../src/gfxItems.ts";
import { faceOf, settled, type V3 } from "../src/gfxPlan.ts";

if (!GFX.items.length) {
  console.log("src/gfxItems.ts has no items: nothing to project");
  process.exit(0);
}
const [W, H] = MOTION.FRAME_SIZE;
const cam = { ...PHONE, hFov: MOTION.FRAME_HFOV };
const tx = Math.tan((MOTION.FRAME_HFOV / 2) * (Math.PI / 180));
const ty = (tx * H) / W;
const FPS = MOTION.FPS;
const N = MOTION.DURATION_IN_FRAMES;
const project = (p: V3, pos: THREE.Vector3, qi: THREE.Quaternion) => {
  const c = new THREE.Vector3(...p).sub(pos).applyQuaternion(qi);
  if (c.z >= -0.01) return null;
  return { x: (1 + c.x / -c.z / tx) * (W / 2), y: (1 - c.y / -c.z / ty) * (H / 2), d: -c.z };
};
const mid = (a: V3, b: V3): V3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const lerp3 = (a: V3, b: V3, k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const poses = Array.from({ length: N }, (_, f) => {
  const inp = frameInputs(f, MOTION, cam);
  return { pos: new THREE.Vector3(...inp.pos), qi: new THREE.Quaternion(...inp.quat).invert() };
});
const runs = (ok: boolean[]) => {
  const out: string[] = [];
  let s = -1;
  ok.forEach((v, i) => {
    if (v && s < 0) s = i;
    if ((!v || i === ok.length - 1) && s >= 0) {
      out.push(`${(s / FPS).toFixed(2)}-${((v ? i : i - 1) / FPS).toFixed(2)} s`);
      s = -1;
    }
  });
  return out.join(", ") || "never";
};
mkdirSync("tools/out", { recursive: true });
const report: unknown[] = [];
console.log(`film: ${N} frames (${(N / FPS).toFixed(2)} s); ${GFX.items.length} item(s)`);
for (const it of GFX.items) {
  const face = faceOf(it);
  const f0 = Math.max(0, Math.round(it.t0 * FPS));
  const f1 = Math.min(N, it.until === undefined ? N : Math.round(it.until * FPS));
  const done = Math.min(N, Math.round((it.t0 + settled(it)) * FPS));
  const inFrame: boolean[] = [];
  const capPx: number[] = [];
  const dist: number[] = [];
  for (let f = 0; f < N; f++) {
    const { pos, qi } = poses[f];
    // a route starts at the walker's feet: it counts as in frame when its middle and its far end are
    const ps = (it.kind === "route" ? face.corners.slice(1) : face.corners).map((p) => project(p, pos, qi));
    const inside = (p: ReturnType<typeof project>) => !!p && p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H;
    // a ticker is a long band, rarely all in view: it counts as in frame when a third of its length is
    const along = it.kind === "ticker" ? Array.from({ length: 9 }, (_, k) => project(lerp3(mid(face.corners[0], face.corners[2]), mid(face.corners[1], face.corners[3]), k / 8), pos, qi)) : [];
    const all = f >= f0 && f < f1 && (it.kind === "ticker" ? along.filter(inside).length >= 3 : ps.every(inside));
    inFrame.push(all);
    const c = project(face.center, pos, qi);
    dist.push(c ? c.d : NaN);
    // a face of height H meters standing upright at depth d covers H / (2 d ty) of the frame's height
    // (a ticker's letters are judged at its nearest point in view, where they are read)
    const near = it.kind === "ticker" ? Math.min(...along.filter(inside).map((p) => p!.d), Infinity) : c ? c.d : Infinity;
    capPx.push(Number.isFinite(near) && face.capM > 0 ? (face.capM / (2 * near * ty)) * H : 0);
  }
  const read = inFrame.map((v, f) => v && f >= done);
  const px = capPx.filter((_, f) => read[f]);
  console.log(`\n${it.kind} "${it.name}": draws ${it.t0.toFixed(2)}-${(it.t0 + settled(it)).toFixed(2)} s${it.until === undefined ? "" : `, taken away at ${it.until.toFixed(2)} s`}`);
  console.log(`  wholly in frame: ${runs(inFrame)}`);
  console.log(`  finished and wholly in frame: ${runs(read)}${read.some(Boolean) ? "" : "   <-- it is never seen finished: move it, turn it, or start it earlier"}`);
  if (face.capM > 0 && px.length) {
    const lo = Math.min(...px);
    console.log(`  capitals about ${lo.toFixed(0)}-${Math.max(...px).toFixed(0)} px on a ${W}x${H} (${MOTION.SHAPE}) frame while it can be read${lo < 18 ? "   <-- under 18 px: make it larger or bring it nearer" : ""}`);
  }
  report.push({
    name: it.name,
    kind: it.kind,
    f0,
    f1,
    done,
    center: face.center,
    corners: face.corners,
    inFrame: inFrame.map((v) => (v ? 1 : 0)),
    dist: dist.map((d) => (Number.isFinite(d) ? +d.toFixed(3) : null)),
  });
}
writeFileSync("tools/out/gfx_projection.json", JSON.stringify({ fps: FPS, frames: N, cam: poses.map((p) => p.pos.toArray().map((v) => +v.toFixed(4))), items: report }));
console.log("\nwrote tools/out/gfx_projection.json (next: python -I tools/gfxcover.py)");
