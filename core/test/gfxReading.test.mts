import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { SignItem } from "../src/gfxPlan.ts";

// A room frame equal to the world's (u = x, v = z), so the poses below read directly.
const review = new URL("../../review/package.json", import.meta.url).href;
const coreSrcUrl = new URL("../src/", import.meta.url).href;
const stubJson: Record<string, string> = {
  "stub:scene.json": JSON.stringify({ scale: 1, flipX: false, rot: [0, 0, 0], floor: 0, room: { C: [0, 0], A: [1, 0], N: [0, 1] } }),
  "stub:floor.json": JSON.stringify({ res: 0.05, x0: 0, z0: 0, nx: 0, nz: 0, h: [] }),
  "stub:floors.json": "[]",
  "stub:afdepth.json": JSON.stringify({ fps: 30, frames: 0, checksum: 0, depth: [] }),
  "stub:package.json": JSON.stringify({ name: "test-project" }),
};
const hook = registerHooks({
  resolve(name, context, next) {
    if (/^(three(\/|$)|@sparkjsdev\/radix)/.test(name)) return next(name, { ...context, parentURL: review });
    if (context.parentURL?.startsWith(coreSrcUrl)) {
      if (name === "./scene.json") return { url: "stub:scene.json", shortCircuit: true };
      if (name === "./generated/floor.json") return { url: "stub:floor.json", shortCircuit: true };
      if (name === "./generated/floors.json") return { url: "stub:floors.json", shortCircuit: true };
      if (name === "./generated/afdepth.json") return { url: "stub:afdepth.json", shortCircuit: true };
      if (name === "../package.json") return { url: "stub:package.json", shortCircuit: true };
    }
    return next(name, context);
  },
  load(url, context, next) {
    if (url in stubJson) return { format: "json", source: stubJson[url], shortCircuit: true };
    return next(url, context);
  },
});
const gfxReading = await import("../src/gfxReading.ts");
const { readingDistance } = gfxReading;
const { faceOf } = await import("../src/gfxPlan.ts");
const { projectPoint } = await import("../src/gfxResolve.ts");
hook.deregister();

const timeout = { timeout: 10_000 };
// A sign 10 m down -z from the origin, facing it; it draws for 2.3 s from t0.
const sign: SignItem = { kind: "sign", name: "far", t0: 0, at: { u: 0, v: -10, y: 3 }, faceToward: { u: 0, v: 0 },
  w: 1, h: 0.6, text: "EXIT", hangTo: 3.45 };
const AHEAD: [number, number, number, number] = [0, 0, 0, 1]; // looks down -z
const BEHIND: [number, number, number, number] = [0, 1, 0, 0]; // turned half round: looks down +z
const cam = (z: (f: number) => number, quat: (f: number) => [number, number, number, number] = () => AHEAD) => ({
  fps: 10, frames: 100, frameSize: [1920, 1080] as [number, number], hFov: 90,
  pose: (f: number) => ({ pos: [0, 1.6, z(f)] as [number, number, number], quat: quat(f) }),
});

test("the reading distance is the farthest the camera is from the face while the piece is finished and wholly in frame", timeout, () => {
  // walking backwards away from it, the whole film: the last frame is the farthest
  const away = readingDistance(sign, cam(f => f * 0.1));
  assert.equal(away?.frame, 99);
  assert.ok(Math.abs(away!.distance - (10 + 9.9)) < 1e-9, `${away?.distance}`);
  // its depth in the view, as scripts/export-gfx.mts measures the capitals
  assert.equal(away!.distance, projectPoint(faceOf(sign).center, cam(f => f * 0.1).pose(99), cam(f => f * 0.1))!.d);
  // turned away from it from frame 80: those frames do not count
  const turned = readingDistance(sign, cam(f => f * 0.1, f => f >= 80 ? BEHIND : AHEAD));
  assert.equal(turned?.frame, 79);
  // walking toward it: the frames before it is finished (2.3 s) do not count, however far
  const toward = readingDistance(sign, cam(f => 10 - f * 0.1));
  assert.equal(toward?.frame, 23);
  assert.ok(Math.abs(toward!.distance - (20 - 2.3)) < 1e-9);
  // taken away at 5 s: nothing after counts
  assert.equal(readingDistance({ ...sign, until: 5 }, cam(f => f * 0.1))?.frame, 49);
  // a later start shifts the finish
  assert.equal(readingDistance({ ...sign, t0: 9 }, cam(f => 10 - f * 0.1)), undefined, "finished at 11.3 s, after the film");
  assert.equal(readingDistance(sign, cam(f => f * 0.1, () => BEHIND)), undefined, "never in frame");
});

test("only the front of a face that reads one way counts: a sign seen from behind has no reading distance", timeout, () => {
  // the same sign turned to face away from the camera (toward -z): the camera sees its back the whole film
  const back = { ...sign, faceToward: { u: 0, v: -20 } };
  assert.equal(readingDistance(back, cam(f => f * 0.1)), undefined, "its back");
  assert.equal(readingDistance(sign, cam(f => f * 0.1))?.frame, 99, "its front");
});

test("a frame the scan hides the piece on is not a reading moment: the farthest clear frame is", timeout, () => {
  // walking backwards away from it; from frame 60 a column of the scan stands in front of it
  const away = cam(f => f * 0.1);
  const seen = readingDistance(sign, away, f => f < 60);
  assert.equal(seen?.frame, 59);
  assert.ok(Math.abs(seen!.distance - (10 + 5.9)) < 1e-9, `${seen?.distance}`);
  // hidden the whole time it is finished and in frame: no reading moment (gfx-add falls back to the note's camera)
  assert.equal(readingDistance(sign, away, () => false), undefined);
  // the probe gfxcover tests it with: the film's lens, its face and the frames it is finished and wholly in frame
  const { readingProbe } = gfxReading;
  const probe = readingProbe(sign, away);
  assert.equal(probe.frames, 100);
  assert.equal(probe.cam.length, 100);
  assert.deepEqual(probe.cam[10], [0, 1.6, 1]);
  const [item] = probe.items;
  assert.equal(item.name, "far");
  assert.equal(item.done, 23);
  assert.deepEqual(item.corners, faceOf(sign).corners);
  assert.equal(item.inFrame.filter(Boolean).length, 100, "wholly in frame from its front the whole walk");
  assert.equal(readingProbe({ ...sign, until: 5 }, away).items[0].inFrame.lastIndexOf(1), 49);
});
