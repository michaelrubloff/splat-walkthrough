// Run with: node scripts/export-gfx.mts
// The graphics inside the scan (src/gfxItems.ts; experimental), projected through the film's camera frame by frame,
// in its finished pose (an arrow follows its animated pose): when it draws itself, when it is wholly in the frame (a route: its middle and far end; a ticker or a string of lights: a
// third of its length; a face that reads one way, from its front: from behind the walker sees its back), and how tall its main text's
// capitals stand on a 1080p frame (they should not be under about 18 px while it is meant to be read). The capital
// heights here come from the layout; the render logs the measured ones as `gfx-metrics` lines.
// Writes tools/out/gfx_projection.json, which tools/gfxcover.py reads to find what in the scan passes in front.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as MOTION from "../src/motion.ts";
import { PHONE, frameInputs, refTargetSize } from "../src/track.ts";
import { apertureFor, dofRadius } from "../src/dof.ts";
import { frameRuns, readingFrames, sharpLetters } from "../src/gfxFocus.ts";
import { contactOf, letterEnds } from "../src/gfxContact.ts";
import { maxSplatRadius } from "../src/shape.ts";
import { GFX as AUTHORED } from "../src/gfxItems.ts";
import "../src/kinds/designs.ts";
import { designOf, needsFit, withoutFormations } from "../src/gfxDesign.ts";
import { treatmentsFor } from "../src/themes.ts";
import { boardFront, boardGrid, boardSettle, boardSpan } from "../src/kinds/boardPlan.ts";
import { marqueeFront, marqueeLayout, marqueeChaseRate, type MarqueeDesign } from "../src/kinds/marqueePlan.ts";
import { neonChaseCycle, neonFront, neonSpan, type NeonDesign } from "../src/kinds/neonPlan.ts";
import { bladeDefaults, bladeLettering, type BladeDesign } from "../src/kinds/bladePlan.ts";
import { PYLON_RISE, PYLON_SETTLE, pylonLayout, pylonProblems } from "../src/kinds/pylonPlan.ts";
import { FESTOON, festoonLayout } from "../src/kinds/festoonPlan.ts";
import { lanternLayout } from "../src/kinds/lanternPlan.ts";
import { screenOn, screenSpan } from "../src/kinds/screenPlan.ts";
import { faceOf, festoonPoints, lightSpots, paintGroundAt, paintLayout, readableFacing, settled, world, type GfxItem, type V3 } from "../src/gfxPlan.ts";
import { budgetLights, lightsLine } from "../src/lightBudget.ts";
import { arrowFaceAt } from "../src/kinds/arrowMotion.ts";
import { inFrameFromFront, projectPoint, resolveGfx, type FilmCam } from "../src/gfxResolve.ts";

// A word made of the scan's splats (kind gather) is an effect: it has no plate to project.
const GFX = withoutFormations(AUTHORED), formed = AUTHORED.items.length - GFX.items.length;
if (formed) console.log(`${formed} graphic(s) made of the scan's own splats: not projected here`);
const { unknown } = treatmentsFor(GFX.theme);
if (unknown.length) console.warn(`Warning: unknown theme words: ${unknown.join(", ")}`);
for (const it of GFX.items) designOf(it);
if (!GFX.items.length) {
  console.log("src/gfxItems.ts has no items: nothing to project");
  process.exit(0);
}
const [W, H] = MOTION.FRAME_SIZE;
const cam = { ...PHONE, hFov: MOTION.FRAME_HFOV };
const tx = Math.tan((MOTION.FRAME_HFOV / 2) * (Math.PI / 180));
const ty = (tx * H) / W;
const focalPx = W / (2 * tx);
const { refW, refTan } = refTargetSize(cam, W, H);
// The compositor caps sigma on its supersampled target. Report it in the same output pixels as the letters.
const blurCapPx = maxSplatRadius(W, H) * focalPx / (refW / (2 * refTan[0]));
const fitLayer = needsFit(GFX);
const FPS = MOTION.FPS;
const N = MOTION.DURATION_IN_FRAMES;
const mid = (a: V3, b: V3): V3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const lerp3 = (a: V3, b: V3, k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const poses = Array.from({ length: N }, (_, f) => {
  const inp = frameInputs(f, MOTION, cam);
  return { pos: inp.pos, quat: inp.quat, focus: inp.focus, aperture: apertureFor(inp.pupilMm, inp.focus) };
});
const filmCam: FilmCam = {
  fps: FPS,
  frames: N,
  frameSize: [W, H],
  hFov: MOTION.FRAME_HFOV,
  pose: (f) => poses[f],
};
// A screen's frames (tools/screenframes.py): its picture takes the clip's shape when its entry gives no h.
const clipOf = (src: string) => {
  const file = `public/screens/${src}/manifest.json`;
  return /^[\w-]+$/.test(src) && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as { fps: number; count: number; w: number; h: number } : undefined;
};
const resolved = resolveGfx({ ...GFX, items: GFX.items.map((it): GfxItem => {
  if (it.kind !== "screen" || it.h !== undefined || it.design === "crtStack") return it;
  const clip = clipOf(it.src);
  return clip ? { ...it, h: it.w * clip.h / clip.w } : it;
}) }, filmCam);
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
console.log(`film: ${N} frames (${(N / FPS).toFixed(2)} s); ${resolved.items.length} item(s)`);
const inside = (p: ReturnType<typeof projectPoint>) => !!p && p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H;
for (const it of resolved.items) {
  const faceAt = it.kind === "arrow" ? arrowFaceAt(it, MOTION) : undefined;
  const face = it.kind === "arrow" ? faceAt!(it.t0 + settled(it)) : faceOf(it);
  const coverageFaces: Record<number, typeof face> = {};
  const frameAt = (t: number) => faceAt ? Math.ceil(t * FPS - 1e-9) : Math.round(t * FPS);
  const f0 = Math.max(0, frameAt(it.t0));
  const f1 = Math.min(N, it.until === undefined ? N : frameAt(it.until));
  const done = Math.min(N, frameAt(it.t0 + settled(it)));
  // A capital lying on the road foreshortens with the viewing angle. Measure its projected endpoints.
  const paintCap = it.kind === "paint" ? (() => {
    const { cap, room } = paintLayout(it);
    return [-cap / 2, cap / 2].map(y => {
      const [u, v] = room(0, y);
      return world(u, v, paintGroundAt(it.ground, u, v).y);
    });
  })() : undefined;
  const inFrameFlags: boolean[] = [];
  const backFlags: boolean[] = []; // wholly in frame, but from behind
  const front = it.kind === "arrow" ? undefined : readableFacing(it);
  const capPx: number[] = [];
  // The glass etching and frit are drawn after the solid-piece blur. Haze alone does not exempt opaque letters.
  const seeThroughLetters = designOf(it).seeThroughLetters;
  const blurLetters = face.capM > 0 && fitLayer && !seeThroughLetters;
  const blurPx: number[] = [];
  const endBlurPx: number[] = [], endCaps: number[] = [], endAt: string[] = [];
  let contact, ends: ReturnType<typeof letterEnds>;
  try {
    contact = contactOf(it);
    if (blurLetters) ends = letterEnds(it);
  } catch (error) {
    contact = { error: String(error) };
  }
  const uprightCaps = (d: number) => Number.isFinite(d) && face.capM > 0 ? (face.capM / (2 * d * ty)) * H : 0;
  const sharp: boolean[] = [];
  const paintHalfDepth: number[] = [];
  const paintCapScale: number[] = [];
  const dist: number[] = [];
  for (let f = 0; f < N; f++) {
    const pose = poses[f];
    const moving = faceAt?.(f / FPS);
    const current = moving ?? face;
    const active = f >= f0 && f < f1;
    const visible = (active || blurLetters) && (moving
      ? moving.bounds.every(p => inside(projectPoint(p, pose, filmCam)))
      : inFrameFromFront(it, pose, filmCam));
    const all = active && visible;
    if (moving && all && f >= done) coverageFaces[f] = { corners: moving.corners, center: moving.center, capM: 0 };
    inFrameFlags.push(all);
    backFlags.push(!all && !!front && f >= f0 && f < f1 && face.corners.every(p => inside(projectPoint(p, pose, filmCam)))
      && front.reduce((sum, v, i) => sum + v * (pose.pos[i] - face.center[i]), 0) <= 0);
    const c = projectPoint(current.center, pose, filmCam);
    dist.push(c ? c.d : NaN);
    // a face of height H meters standing upright at depth d covers H / (2 d ty) of the frame's height
    // (a ticker's letters are judged at its nearest point in view, where they are read)
    const along =
      it.kind === "ticker"
        ? Array.from({ length: 9 }, (_, k) =>
            projectPoint(lerp3(mid(face.corners[0], face.corners[2]), mid(face.corners[1], face.corners[3]), k / 8), pose, filmCam),
          )
        : [];
    const near = it.kind === "ticker" ? Math.min(...along.filter(inside).map((p) => p!.d), Infinity) : c ? c.d : Infinity;
    let depth = near;
    if (paintCap) {
      const [a, b] = paintCap.map(p => projectPoint(p, pose, filmCam));
      capPx.push(a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0);
      const h = a && b ? Math.abs(a.d - b.d) / 2 : 0;
      depth = a && b ? (a.d + b.d) / 2 : Infinity;
      paintHalfDepth.push(h);
      paintCapScale.push(a && b ? capPx[f] * (depth - h * h / depth) : 0);
    } else capPx.push(uprightCaps(near));
    if (blurLetters) {
      const blur = (d: number) => Number.isFinite(d)
        ? Math.min(blurCapPx, dofRadius(d, pose.focus, pose.aperture, cam.focusBand) * focalPx / d) : 0;
      const sigma = blur(depth);
      blurPx.push(sigma);
      sharp.push(visible && f >= frameAt(settled(it)) && capPx[f] >= 18 && sharpLetters(sigma, capPx[f]));
      if (ends) {
        let worst = sigma, caps = capPx[f], where = "middle";
        const projected = ends.map(p => projectPoint(p, pose, filmCam));
        if (projected[0] && projected[1] && projected[0].x > projected[1].x) projected.reverse();
        for (const [i, p] of projected.entries()) {
          if (!p) continue;
          const radius = blur(p.d), height = uprightCaps(p.d);
          if (caps > 0 && radius * caps <= worst * height) continue;
          worst = radius;
          caps = height;
          where = i === 0 ? "left" : "right";
        }
        endBlurPx.push(worst);
        endCaps.push(caps);
        endAt.push(where);
      }
    }
  }
  const read = inFrameFlags.map((v, f) => v && f >= done);
  const px = capPx.filter((_, f) => read[f]);
  console.log(`\n${it.kind} "${it.name}": draws ${it.t0.toFixed(2)}-${(it.t0 + settled(it)).toFixed(2)} s${it.until === undefined ? "" : `, taken away at ${it.until.toFixed(2)} s`}`);
  console.log(`  wholly in frame: ${runs(inFrameFlags)}`);
  console.log(`  finished and wholly in frame: ${runs(read)}${read.some(Boolean) ? "" : "   <-- it is never seen finished: move it, turn it, or start it earlier"}`);
  if (backFlags.some(Boolean)) console.log(`  seen only from behind (its back): ${runs(backFlags)}`);
  if (it.kind === "arrow") console.log(`  ${it.design ?? "foldedMetal"}, ${it.size ?? 1.2} m long, no lettering`);
  if (it.kind === "neon") {
    const span = neonSpan(it);
    console.log(`  ${designOf(it).id}, ${it.text === undefined ? it.shape : `"${it.text}"`}, tubes ${span.w.toFixed(2)} x ${span.h.toFixed(2)} m with backing, `
      + `front ${neonFront(designOf(it).id as NeonDesign).face.toFixed(3)} m off the wall${neonChaseCycle(it) ? `, chase ${neonChaseCycle(it)} s` : ""}`);
  }
  if (it.kind === "board") {
    const { design, cols, rows } = boardGrid(it), span = boardSpan(it), scale = it.scale ?? 1;
    console.log(`  ${design}, ${cols} x ${rows}${scale === 1 ? "" : ` at scale ${scale}`}, ${span.w.toFixed(2)} x ${span.h.toFixed(2)} m, `
      + (it.mount === "wall" ? `on the wall, front ${boardFront(design, scale).face.toFixed(3)} m off it` : `hung ${(it.hangTo - it.at.y).toFixed(2)} m from rods`)
      + `, flips for ${boardSettle(it).toFixed(1)} s from t0`);
  }
  if (it.kind === "blade") {
    const { out, w, h } = bladeDefaults(it), design = designOf(it).id as BladeDesign;
    console.log(`  ${design}, "${it.text}"${it.sub ? ` / "${it.sub}"` : ""}, sign ${w} x ${h} m out to ${out} m from the wall (face square to the wall: it reads along the wall, from both sides, and is edge-on to a camera facing the wall), `
      + `capitals ${bladeLettering(it, design).cap.toFixed(3)} m`);
  }
  if (it.kind === "pylon") {
    const layout = pylonLayout(it);
    console.log(`  ${designOf(it).id}, ${layout.h} m tall, panel ${layout.w.toFixed(2)} m wide, ${layout.rows.length} line(s) at capitals of ${layout.cap.toFixed(3)} m; `
      + `rises for ${PYLON_RISE} s, panels square on at ${PYLON_SETTLE} s`);
    for (const problem of pylonProblems(it)) console.log(`  does not fit: ${problem}`);
  }
  if (it.kind === "marquee") {
    const layout = marqueeLayout(it);
    console.log(`  ${designOf(it).id}, "${it.text}", ${layout.w.toFixed(2)} x ${layout.h.toFixed(2)} m, ${layout.bulbs.length} bulbs, `
      + `front ${marqueeFront(designOf(it).id as MarqueeDesign).face.toFixed(3)} m off the wall, chase ${marqueeChaseRate(it)} bulbs a second`);
  }
  if (it.kind === "screen") {
    const clip = clipOf(it.src), span = screenSpan(it);
    const grid = span.design === "ledWall" ? `${span.cols} x ${span.rows} modules of 0.192 m, ` : span.design === "crtStack" ? "3 x 2 monitors, " : "";
    const many = (n: number) => `${n} frame${n === 1 ? "" : "s"}`;
    console.log(`  ${span.design}, ${grid}picture ${span.picture.w.toFixed(2)} x ${span.picture.h.toFixed(2)} m, `
      + `${span.w.toFixed(2)} x ${span.h.toFixed(2)} m in all, `
      + (it.mount === "wall" ? `on the wall, front ${span.face.toFixed(3)} m off it` : `hung ${(it.hangTo - it.at.y).toFixed(2)} m below what it hangs from`)
      + (clip ? `, clip "${it.src}" ${many(clip.count)} at ${clip.fps} fps from ${screenOn(it).toFixed(2)} s, ${it.loop ? "looping" : "holding its last frame"}`
        : `; no public/screens/${it.src}/manifest.json yet: add the clip with gfx-add --src`));
  }
  if (it.kind === "festoon") {
    const { design, run, sag, bulbs, low } = festoonLayout(it);
    console.log(`  ${design}, ${run.toFixed(2)} m between its ends, sag ${sag.toFixed(2)} m, ${bulbs.length} bulbs, lowest glass ${low.toFixed(2)} m; `
      + `the cable is under 1.5 px past ${(2 * FESTOON[design].cable * focalPx / 1.5).toFixed(1)} m`);
  }
  if (it.kind === "lantern") {
    const { design, h, w, bottom } = lanternLayout(it);
    console.log(`  ${design}, ${w.toFixed(2)} x ${h.toFixed(2)} m, ${it.mount === "wall" ? "on a wall bracket" : "hung"}, lowest point ${bottom.toFixed(2)} m`);
  }
  if (face.capM > 0 && px.length) {
    const lo = Math.min(...px);
    console.log(`  capitals about ${lo.toFixed(0)}-${Math.max(...px).toFixed(0)} px on a ${W}x${H} (${MOTION.SHAPE}) frame while it can be read${lo < 18 ? "   <-- under 18 px: make it larger or bring it nearer" : ""}`);
  }
  report.push({
    contact,
    ...(ends ? { endBlurPx, endCaps, endAt } : {}),
    name: it.name,
    kind: it.kind,
    f0,
    f1,
    done,
    center: face.center,
    corners: face.corners,
    ...(it.kind === "festoon" ? { coveragePoints: festoonPoints(it) } : {}),
    ...(faceAt ? { coverageFaces } : {}),
    inFrame: inFrameFlags.map((v) => (v ? 1 : 0)),
    dist: dist.map((d) => (Number.isFinite(d) ? +d.toFixed(3) : null)),
    // per frame, so the check judges them on the frames read clear of the scan (gfxAddReport.ts clearCaps)
    ...(face.capM > 0 ? { caps: capPx } : {}),
    ...(seeThroughLetters ? { seeThroughLetters } : {}),
    ...(blurLetters ? { blurPx, settle: settled(it), capScale: paintCap ? paintCapScale : face.capM * focalPx,
      ...(paintCap ? { paintHalfDepth } : {}), sharpRuns: frameRuns(sharp, readingFrames(FPS)),
      hasWake: !!GFX.items.find(original => original.name === it.name)?.wake } : {}),
  });
}
// A film draws at most 8 piece lights: more merge, closest first (budgetLights), as the render does.
const lights = lightsLine(budgetLights(resolved.items.flatMap(it => lightSpots(it, designOf(it).id))
  .map(spot => ({ ...spot, color: [1, 1, 1], radius: 1, power: () => 1 }))));
if (lights) console.log(`\n${lights}`);
writeFileSync("tools/out/gfx_projection.json", JSON.stringify({ fps: FPS, frames: N, focus: poses.map(p => p.focus),
  lens: { gainPx: poses.map(p => focalPx * Math.tan(p.aperture / 2)), blurCapPx, band: cam.focusBand },
  cam: poses.map((p) => p.pos.map((v) => +v.toFixed(4))), items: report }));
console.log("\nwrote tools/out/gfx_projection.json (next: python -I tools/gfxcover.py)");
