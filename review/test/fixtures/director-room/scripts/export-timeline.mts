// Run with: node scripts/export-timeline.mts
// Writes tools/out/timeline.json (camera per frame + footsteps) for QA and audio. For a film of several places it
// also writes tools/out/places.json: where each place sits in the world, the portals, and per frame which place the
// lens is in and how far open the ring is (the Python tools read it: tools/scene.py film()). For a film whose
// src/blocking.ts SOUNDS has entries it writes tools/out/sound.json: when each effect is heard (tools/effectsound.py).
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import * as BLOCKING from "../src/blocking.ts";
import { FOCUS_SOURCE, bodyPlaceAt, timelineForTools } from "../src/motion.ts";
import { PLACES, PORTALS } from "../src/places.ts";
import { THROUGH, clockOf, crossTime, filmStateAt } from "../src/portalState.ts";

mkdirSync("tools/out", { recursive: true });
const tl = timelineForTools();
writeFileSync("tools/out/timeline.json", JSON.stringify(tl));
// subjects (room frame) for tools/roomplan.py
writeFileSync(
  "tools/subjects.json",
  JSON.stringify(tl.subjects.map((s) => ({ name: s.name, u: s.u, v: s.v, h: s.y, y: s.y, x: s.x, z: s.z }))),
);
console.log(
  `frames=${tl.frames} (${tl.durationS.toFixed(2)} s), route=${tl.routeLen.toFixed(2)} m, steps=${tl.steps.length}`,
);
console.log(`focus: ${FOCUS_SOURCE}`);
if (PLACES.length > 1) {
  const fin = (x: number) => (Number.isFinite(x) ? x : null);
  writeFileSync(
    "tools/out/places.json",
    JSON.stringify({
      fps: tl.fps,
      frames: tl.frames,
      // unfold: the place's own frame -> the world; matrices are 4x4, column-major (three.js)
      places: PLACES.map((p) => ({ name: p.name, unfold: p.unfold.toArray(), y0: p.y0 })),
      portals: PORTALS.map((p, i) => ({
        from: p.from,
        to: p.to,
        radius: p.radius,
        center: p.C.toArray(),
        normal: p.N.toArray(), // toward the `from` side
        matrix: p.matrix.toArray(),
        clock: clockOf(i),
        tCross: fin(crossTime(i)),
      })),
      // place: where the lens is; body: where the feet are; portal: whose turn it is; r: its radius; d: the lens's
      // signed distance to its plane (> 0 on its `from` side)
      perFrame: tl.perFrame.map((f) => {
        const s = filmStateAt(f.t);
        return { place: s.place, body: bodyPlaceAt(f.t), portal: s.portal, r: +s.radius.toFixed(4), d: +s.planeDist.toFixed(3) };
      }),
    }),
  );
  console.log(
    `places: ${PLACES.map((p) => p.name).join(" -> ")}; through the portals at ${THROUGH.map((c) => `${c.t.toFixed(2)} s`).join(", ") || "(never)"}`,
  );
} else {
  rmSync("tools/out/places.json", { force: true });
}

// The effects' sounds come last, so that a mistake in SOUNDS cannot stop the walk's own files.
const { SOUNDS }: { SOUNDS?: unknown } = BLOCKING;
rmSync("tools/out/sound.json", { force: true });
if (Array.isArray(SOUNDS) ? SOUNDS.length : SOUNDS) {
  const { filmSounds } = await import("../src/soundState.ts");
  try {
    const { doc, notes } = filmSounds();
    writeFileSync("tools/out/sound.json", JSON.stringify(doc));
    console.log(`sounds: ${doc.cues.length} for the film's effects (tools/out/sound.json)`);
    for (const note of notes) console.log(`  note: ${note}`);
  } catch (err) {
    if (!(err instanceof Error && err.message.startsWith("src/blocking.ts SOUNDS"))) throw err;
    console.error(err.message);
    process.exitCode = 1;
  }
}
