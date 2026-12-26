import { test } from "node:test";
import assert from "node:assert/strict";
import type { FilmDoc } from "../src/film-types.ts";
import type { Shape } from "../../core/src/shape.ts";
import { createPlayer } from "../src/page/player.ts";
import { createSwitches, filmEventIsCurrent } from "../src/page/switches.ts";
import { previewFilm } from "../src/page/previewShape.ts";
import { projectPoint, rayOf } from "../src/page/noteData.ts";

const opts = { timeout: 10_000 };
const film = { track: { shape: "16:9", camera: { hFov: 64 }, size: [1920, 1080],
  frames: [{ pos: [2, 1, 3], quat: [0, Math.SQRT1_2, 0, Math.SQRT1_2] }] } } as FilmDoc;
const setup = (kind: "radix" | "spark" = "radix", hasGraphics = false) => {
  let stored = "720p";
  let released = false;
  let doc = film;
  const calls: unknown[] = [];
  let allocate = async (_size: [number, number]) => {};
  const view = { hasGraphics, setFilm: (f: FilmDoc) => { doc = f; }, resize: async (px: [number, number], next = doc) => {
    calls.push(px); await allocate(px); doc = next;
  } };
  const switches = createSwitches(kind, film, {
    storage: { getItem: () => stored, setItem: (_k: string, v: string) => { stored = v; } } as unknown as Storage,
    startSize: "1080p", view: () => view, unavailable: () => released, changed: () => {},
    remount: async () => {
      calls.push(["remount", switches!.film.track.shape, switches!.size]);
      doc = switches!.film;
    },
    save: async (s: Shape) => { calls.push(s); return previewFilm(film, s); }, saved: () => {},
  });
  return { switches, calls, stored: () => stored, doc: () => doc,
    release: (v: boolean) => { released = v; }, allocate: (f: typeof allocate) => { allocate = f; } };
};

test("setProject follows a SHAPE edit when the window shows the project's shape", { timeout: 30_000 }, () => {
  const s = setup().switches!;
  const next = previewFilm(film, "9:16");
  assert.equal(s.setProject(next), next);
  assert.equal(s.shape, "9:16");
  assert.equal(s.previewing, false);
});

test("setProject keeps the preview shape while previewing another", { timeout: 30_000 }, async () => {
  const s = setup().switches!;
  await s.chooseShape("1:1");
  const next = previewFilm(film, "9:16");
  assert.deepEqual(s.setProject(next), previewFilm(next, "1:1"));
  assert.equal(s.projectShape, "9:16");
  assert.equal(s.shape, "1:1");
});

test("choose remounts instead of resizing when the view has graphics", { timeout: 30_000 }, async () => {
  const f = setup("radix", true), s = f.switches!;
  await s.chooseShape("9:16");
  await s.chooseSize("1080p");
  assert.deepEqual(f.calls, [["remount", "9:16", "720p"], ["remount", "9:16", "1080p"]]);
  assert.equal(f.doc(), s.film);
  assert.equal(f.stored(), "1080p");
});

test("filmEventIsCurrent compares the walkKey", { timeout: 30_000 }, async () => {
  const event = { engineKey: "e", bundleHash: "b", viewKey: "v", sceneKey: "s", fxKey: "f", walkKey: "w" };
  const latest = async () => ({ ...event, walkKey: "new" });
  assert.equal(await filmEventIsCurrent(event, undefined, () => false, () => true, latest), false);
});

test("stored size and project shape are active on load, and choosing 4K persists", opts, async () => {
  const f = setup(), s = f.switches!;
  assert.equal(s.size, "720p");
  assert.equal(s.shape, "16:9");
  await s.chooseSize("4K");
  assert.deepEqual(f.calls, [[3840, 2160]]);
  assert.equal(f.stored(), "4K");
});

test("a preview retains the track frames and saves only on Use this shape", opts, async () => {
  const f = setup(), s = f.switches!;
  await s.chooseShape("9:16");
  assert.deepEqual(f.doc(), previewFilm(film, "9:16"));
  assert.equal(f.doc().track.frames, film.track.frames);
  assert.deepEqual(f.calls, [[720, 1280]]);
  assert.equal(s.message, "Previewing 9:16. The project is 16:9.");
  assert.equal(s.previewing, true);
  await s.useShape();
  assert.deepEqual(f.calls, [[720, 1280], "9:16"]);
  assert.equal(s.projectShape, "9:16");
  assert.equal(s.previewing, false);
});

test("both switches lock during resizing and while the render panel holds the scan", opts, async () => {
  const f = setup(), s = f.switches!;
  let release!: () => void;
  f.allocate(() => new Promise<void>(resolve => { release = resolve; }));
  const change = s.chooseSize("4K");
  assert.equal(s.disabled, true);
  await s.chooseShape("1:1");
  release();
  await change;
  f.release(true);
  assert.equal(s.disabled, true);
  await s.chooseSize("720p");
  await s.chooseShape("4:5");
  assert.deepEqual(f.calls, [[3840, 2160]]);
  f.release(false);
  assert.equal(s.disabled, false);
});

test("a failed change retains the active film, dimensions and preference", opts, async () => {
  const f = setup(), s = f.switches!;
  f.allocate(async () => { throw Error("could not draw at this size"); });
  await assert.rejects(s.chooseShape("9:16"), /could not draw/);
  assert.equal(f.doc(), film);
  assert.equal(s.shape, "16:9");
  assert.equal(f.stored(), "720p");
  assert.equal(s.disabled, false);
});

test("4K startup and remount retry once at 1080p and clear the size preference", opts, async () => {
  for (const stored of ["4K", null]) {
    const values = new Map<string, string>(stored ? [["review.size", stored]] : []);
    const storage = { getItem: values.get.bind(values), removeItem: values.delete.bind(values) } as unknown as Storage;
    const s = createSwitches("radix", film, { storage, startSize: stored ? "720p" : "4K", view: () => null,
      unavailable: () => true, save: async () => film, saved: () => {}, changed: () => {}, remount: async () => {} })!;
    // Also exercise a successful initial mount followed by a failed remount after a render.
    if (stored) await s.mount(async () => { assert.equal(s.size, "4K"); }, () => assert.fail());
    const attempts: string[] = [];
    let notices = 0;
    const mount = () => s.mount(async () => {
      attempts.push(s.size);
      if (s.size === "4K") throw Error("allocation failed");
    }, () => { notices++; });
    await mount();
    await mount();
    assert.deepEqual(attempts, ["4K", "1080p", "1080p"]);
    assert.equal(values.has("review.size"), false);
    assert.equal(notices, 1);
    await assert.rejects(s.mount(async () => { throw Error("second failure"); }, () => assert.fail()), /second failure/);
  }
});

test("film events waiting on a shape save ignore superseded versions and keep later edits", opts, async () => {
  const old = { engineKey: "old", bundleHash: "bundle" };
  const saved = { engineKey: "saved", bundleHash: "bundle" };
  let finish!: () => void;
  const idle = new Promise<void>(resolve => { finish = resolve; });
  let savedFilm = false;
  let queued = false;
  const check = (event: typeof old, latest = saved) =>
    filmEventIsCurrent(event, idle, () => queued, () => savedFilm, async () => latest);
  const waiting = check(old);
  const replaced = check(saved);
  savedFilm = true;
  queued = true;
  finish();
  assert.equal(await replaced, false);
  assert.equal(await waiting, false);
  queued = false;
  assert.equal(await check(old), false);
  assert.equal(await check({ ...saved, bundleHash: "previous bundle" }), false);
  assert.equal(await check(saved), true);
  assert.equal(await check(old, old), true);
});

test("Spark creates no switch controller", opts, () => { assert.equal(setup("spark").switches, null); });

test("the saved-film check compares the new keys", { timeout: 30_000 }, async () => {
  const saved = { engineKey: "e", bundleHash: "b", viewKey: "v", sceneKey: "s", fxKey: "f" };
  for (const key of ["viewKey", "sceneKey", "fxKey"]) {
    const current = async () => ({ ...saved, [key]: "new" });
    assert.equal(await filmEventIsCurrent(saved, undefined, () => false, () => true, current), false);
  }
});

test("an older event can still match a saved film by engine key and bundle", { timeout: 30_000 }, async () => {
  const event = { engineKey: "e", bundleHash: "b" };
  const latest = async () => ({ ...event, viewKey: "v", sceneKey: "s", fxKey: "f" });
  assert.ok(await filmEventIsCurrent(event, undefined, () => false, () => true, latest));
});

test("a picked world point projects back onto its ray after changing shape", opts, () => {
  const ray = rayOf(film, 0, 1400, 620, [1920, 1080]);
  const world = ray.origin.map((v, i) => v + 3 * ray.dir[i]) as [number, number, number];
  const square = previewFilm(film, "1:1");
  const pixel = projectPoint(square, 0, world, [1080, 1080])!;
  assert.notDeepEqual(pixel, [1400, 620]);
  const picked = rayOf(square, 0, ...pixel, [1080, 1080]);
  picked.dir.forEach((v, i) => assert.ok(Math.abs(v - ray.dir[i]) < 1e-12));
});

test("switching shape leaves the playback clock and loop running from the current frame", opts, async () => {
  let now = 0;
  const player = createPlayer({ fps: 30, frames: 100, now: () => now });
  player.setLoop(20, 45);
  player.seek(28);
  player.play();
  const f = setup();
  f.allocate(async () => {
    assert.equal(player.tick(), 28);
    now += 100;
  });
  await f.switches!.chooseShape("4:5");
  assert.equal(player.tick(), 31);
  assert.deepEqual(player.state(), { frame: 31, playing: true, loop: [20, 45] });
});

test("shape and look compose through film events and Use ends only the look", opts, async () => {
  const s = setup().switches!;
  const next = { ...film, fxKey: "film", background: null, looks: [
    { id: "blue", fxKey: "night", background: { color: [0, 0, 1] }, problem: null },
  ] } as FilmDoc;
  s.setProject(next);
  s.setLook("blue");
  await s.chooseShape("9:16");
  assert.equal(s.film.fxKey, "night");
  assert.equal(s.setProject({ ...next, walkKey: "changed" }).track.shape, "9:16");
  assert.equal(s.look, "blue");
  assert.equal(next.background, null);
  s.setProject({ ...next, fxKey: "night", background: next.looks![0].background });
  assert.equal(s.look, null);
  assert.equal(s.shape, "9:16");
});
