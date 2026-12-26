import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  addressOf, failureText, filmOf, lookButtons, lookSwitcher, loadText, nextLook, parseAddress, readPack, readStandFilm, type StandFilm,
} from "../src/page/stand/standState.ts";
import type { FilmDoc } from "../src/film-types.ts";

const opts = { timeout: 3000 };
const HOSTILE = '<img src=x onerror="alert(1)">';
const snow = { items: [{ kind: "snow" }], glow: 0.5, glowKey: 1.05 };
const doc = (): StandFilm => ({
  format: "splat-walkthrough-stand", version: 1, move: "walk", background: { sky: { top: [0, 0, 1], low: [1, 1, 1] } },
  supports: { background: true, sky: true }, durationS: 1, fxKey: "film",
  track: { fps: 30, frames: Array.from({ length: 30 }, (_, frame) => ({ frame })), shape: "16:9" },
  looks: [
    { id: "first-snow", name: "First snow", note: "Steady snowfall.", fx: snow, fxKey: "s", fxWindows: [[0, 1]], background: null },
    { id: "odd", name: HOSTILE, note: HOSTILE, fx: snow, fxKey: "o", fxWindows: [], background: { color: [0, 0, 0] } },
  ],
} as unknown as StandFilm);

test("the film file is read strictly enough to draw it", opts, () => {
  assert.equal(readStandFilm(doc()).track.frames.length, 30);
  assert.throws(() => readStandFilm({ ...doc(), format: "splat-walkthrough-film" }), /viewer's film/);
  assert.throws(() => readStandFilm({ ...doc(), version: 2 }), /viewer's film/);
  assert.throws(() => readStandFilm({ ...doc(), track: { ...doc().track, frames: [] } }), /no frames/);
  assert.throws(() => readStandFilm(null), /viewer's film/);
  const film = filmOf(doc());
  assert.equal(film.timeline.durationS, 1);
  assert.deepEqual(film.looks!.map(l => [l.id, l.problem]), [["first-snow", null], ["odd", null]]);
});

test("the pack file gives the scan, its credit and its size", opts, () => {
  const pack = { format: "splat-walkthrough-pack", version: 1, title: "Street", credit: "Someone", license: "CC BY-NC",
    scan: { file: "scene.spz", splats: 10_911_308 }, files: { "scan/scene.spz": { bytes: 273_000_000, sha256: "0" }, "film.json": { bytes: 1_000_000, sha256: "0" } } };
  const read = readPack(pack);
  assert.equal(read.download, 274_000_000);
  assert.match(loadText(read), /downloads 274 MB/);
  assert.match(loadText(read), /1\.\d GB/);
  for (const file of ["../secret.ply", "a/b.ply", "", "scene.exe"]) {
    assert.throws(() => readPack({ ...pack, scan: { ...pack.scan, file } }), /pack\.json/);
  }
  assert.throws(() => readPack({}), /pack\.json/);
});

test("the address picks a look and a time, and unknown values fall back", opts, () => {
  const film = filmOf(doc());
  assert.deepEqual(parseAddress("?look=first-snow&t=0.5", film), { look: "first-snow", frame: 15 });
  assert.deepEqual(parseAddress("", film), { look: null, frame: 0 });
  for (const bad of ["?look=nothing&t=abc", "?look=__proto__&t=-4", "?t=Infinity"]) assert.deepEqual(parseAddress(bad, film), { look: null, frame: 0 }, bad);
  assert.deepEqual(parseAddress("?t=99", film), { look: null, frame: 29 });
  assert.equal(addressOf("first-snow", 15, 30), "?look=first-snow&t=0.5");
  assert.equal(addressOf(null, 0, 30), "?");
  assert.deepEqual(parseAddress(addressOf("odd", 7, 30), film), { look: "odd", frame: 7 });
});

test("the buttons start with the scan as it is, and L goes round", opts, () => {
  const film = filmOf(doc());
  assert.deepEqual(lookButtons(film).map(b => b.id), [null, "first-snow", "odd"]);
  assert.equal(lookButtons(film)[0].name, "As scanned");
  assert.equal(nextLook(film, null), "first-snow");
  assert.equal(nextLook(film, "odd"), null);
});

test("hostile names stay text, and the page has no way to turn text into markup", opts, () => {
  assert.equal(lookButtons(filmOf(doc()))[2].name, HOSTILE);
  for (const file of ["main.ts", "standState.ts"]) {
    const source = readFileSync(resolve(import.meta.dirname, "../src/page/stand", file), "utf8");
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|\beval\b|new Function/, file);
  }
});

test("each failure is one plain sentence, and never shows the raw error", opts, () => {
  const cases: [unknown, RegExp][] = [
    [Object.assign(Error("x"), { name: "GPUOutOfMemoryError" }), /graphics card ran out of memory/],
    [Error("exceeds the available GPU memory"), /graphics card ran out of memory/],
    [Error("plyStream: 404 for scan/scene.ply"), /scan file could not be read/],
    [Error("device lost"), /graphics card stopped/],
    [Error(HOSTILE), /could not be drawn/],
  ];
  for (const [error, message] of cases) {
    assert.match(failureText(error), message);
    assert.doesNotMatch(failureText(error), /[<>]/);
  }
});

function fakeView(fail: (id: string | undefined) => boolean = () => false) {
  const calls: string[] = [];
  const name = (film: FilmDoc) => film.fxKey;
  return {
    calls,
    swapFx: async (film: FilmDoc) => {
      calls.push("swap " + name(film));
      await new Promise(r => setImmediate(r));
      if (fail(film.fxKey)) throw Error("swap failed");
    },
    setBackground: async (bg: unknown) => { calls.push("background " + JSON.stringify(bg)); },
  };
}

test("fast clicks end on the last look, with its own background", opts, async () => {
  const film = filmOf(doc()), view = fakeView();
  const shown: (string | null)[] = [];
  const looks = lookSwitcher(film, view, () => { shown.push(looks.id); }, () => assert.fail("reload"));
  await Promise.all([looks.show("first-snow"), looks.show(null), looks.show("odd")]);
  assert.equal(looks.id, "odd");
  assert.deepEqual(shown, ["odd"]);
  assert.deepEqual(view.calls, ["swap o", 'background {"color":[0,0,0]}']);
  await looks.show(null);
  assert.equal(view.calls.at(-1), "background " + JSON.stringify(film.background));
});

test("a failed look goes back to the film, and a second failure reloads the page", opts, async () => {
  const film = filmOf(doc());
  const view = fakeView(key => key === "s");
  let reloads = 0;
  const looks = lookSwitcher(film, view, () => {}, () => { reloads++; });
  await assert.rejects(looks.show("first-snow"), /swap failed/);
  assert.equal(looks.id, null);
  assert.equal(reloads, 0);
  assert.deepEqual(view.calls.slice(0, 2), ["swap s", "swap film"]);
  const broken = lookSwitcher(film, fakeView(() => true), () => {}, () => { reloads++; });
  await assert.rejects(broken.show("first-snow"));
  assert.equal(reloads, 1);
});
