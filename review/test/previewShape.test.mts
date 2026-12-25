import { test } from "node:test";
import assert from "node:assert/strict";
import { frameHFov, type Shape } from "../../core/src/shape.ts";
import type { FilmDoc } from "../src/film-types.ts";
import { previewFilm, readStoredSize, storeSize, windowSizePx } from "../src/page/previewShape.ts";
import { rayOf } from "../src/page/noteData.ts";

const opts = { timeout: 10_000 };
const film = { track: { shape: "16:9", size: [1920, 1080], lensFov: 70, lensMode: "diagonal",
  camera: { hFov: 70 }, frames: [{ pos: [0, 0, 0], quat: [0, 0, 0, 1] }] } } as FilmDoc;

test("window sizes follow the short side", opts, () => {
  assert.deepEqual(windowSizePx("9:16", "720p"), [720, 1280]);
  assert.deepEqual(windowSizePx("4:5", "4K"), [2160, 2700]);
});

test("only the preview copy gets the new frame and lens", opts, () => {
  const original = structuredClone(film);
  assert.equal(previewFilm(film, "16:9"), film);
  const track = previewFilm(film, "9:16").track;
  assert.equal(track.shape, "9:16");
  assert.deepEqual(track.size, [1080, 1920]);
  assert.equal(track.camera.hFov, frameHFov(70, 1080, 1920, "diagonal"));
  assert.deepEqual(film, original);
});

test("older tracks recover the lens from the project's frame", opts, () => {
  for (const shape of ["16:9", "9:16"] as Shape[]) {
    const older = structuredClone(previewFilm(film, shape));
    delete older.track.lensFov;
    assert.ok(Math.abs(previewFilm(older, "4:5").track.camera.hFov - frameHFov(70, 1080, 1350)) < 1e-10);
  }
});

test("storage tolerates missing, invalid and inaccessible preferences", opts, () => {
  const values = new Map([["review.size", "8K"]]);
  const storage = { getItem: values.get.bind(values), setItem: values.set.bind(values) } as unknown as Storage;
  const fail = () => { throw Error("unavailable"); };
  const blocked = { getItem: fail, setItem: fail } as unknown as Storage;
  for (const source of [null, storage, blocked]) assert.equal(readStoredSize(source), "1080p");
  for (const source of [storage, blocked]) assert.equal(readStoredSize(source, "720p"), "720p");
  storeSize(blocked, "720p");
  storeSize(storage, "4K");
  assert.equal(readStoredSize(storage), "4K");
});

test("the same off-center world point lies on different pixel rays in a square frame", opts, () => {
  const pixelX = (doc: FilmDoc) => {
    const [w, h] = doc.track.size!;
    // Project (1, 0, -4), then pick that pixel through the preview lens.
    const x = w / 2 * (1 + 0.25 / Math.tan(doc.track.camera.hFov * Math.PI / 360));
    const ray = rayOf(doc, 0, x, h / 2, [w, h]);
    assert.ok(Math.abs(ray.dir[0] * (-4 / ray.dir[2]) - 1) < 1e-12);
    return x;
  };
  assert.notEqual(pixelX(film), pixelX(previewFilm(film, "1:1")));
});
