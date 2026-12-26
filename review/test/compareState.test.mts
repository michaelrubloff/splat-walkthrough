import assert from "node:assert/strict";
import { test } from "node:test";
import type { FilmDoc, FilmLook } from "../src/film-types.ts";
import { address, choices, filmChange, parseAddress, refusal, eventsUrl } from "../src/page/compare/compareState.ts";

const opts = { timeout: 10_000 };
const look = (id: string, problem: string | null = null) =>
  ({ id, name: id, fxKey: id, fx: { items: [{ kind: "snow", flakes: id.length }] }, background: null, problem } as FilmLook);
const film = { background: null, track: { fps: 30, frames: Array.from({ length: 601 }, (_, frame) => ({ frame })) },
  looks: [look("broken", "Bad"), look("other"), look("first-snow")] } as unknown as FilmDoc;

test("compare address round trips and rejects unknown, repeated and invalid values", opts, () => {
  const state = parseAddress(film, "?a=other&b=film&at=0&t=12.4");
  assert.deepEqual(state, { a: "other", b: "film", at: 0, frame: 372, message: "" });
  assert.deepEqual(parseAddress(film, address(state, 30)), state);
  for (const search of ["?a=film&b=film", "?b=broken", "?a=../file", "?a=missing"]) {
    const fallback = parseAddress(film, search + "&at=NaN&t=-2");
    assert.ok(fallback.message);
    assert.deepEqual([fallback.a, fallback.b, fallback.at, fallback.frame], ["film", "first-snow", 0.5, 0]);
  }
  assert.equal(parseAddress(film, "?t=999").frame, 600);
  assert.equal(parseAddress(film, "?at=2").at, 0.5);
  assert.equal(eventsUrl, "api/events");
});

test("compare defaults skip broken and already applied looks and allow a single film", opts, () => {
  const one = { ...film, looks: film.looks!.slice(0, 1) };
  assert.deepEqual(choices(one).map(v => v.id), ["film"]);
  assert.equal(parseAddress(one, "").b, null);
  assert.match(parseAddress(one, "").message, /src\/looks/);
  const applied = { ...film, track: { ...film.track, fx: film.looks![2].fx }, fxKey: "first-snow" };
  assert.deepEqual(choices(applied).map(v => v.id), ["film", "none", "other", "first-snow"]);
  assert.equal(parseAddress(applied, "").b, "other");
  assert.equal(parseAddress({ ...applied, looks: [] }, "").b, "none");
  assert.equal(parseAddress(film, "").b, "first-snow");
});

test("compare refuses unsupported engines, portals and morphs", opts, () => {
  assert.match(refusal(film, "spark", true)!, /Radix/);
  assert.match(refusal(film, "radix", false)!, /engine_sync/);
  const withTrack = (track: object) => refusal({ ...film, track: { ...film.track, ...track } }, "radix", true);
  assert.match(withTrack({ film: { portals: [{}] } })!, /portal/);
  assert.match(withTrack({ fx: { items: [{ kind: "morph" }] } })!, /morph/);
  assert.equal(withTrack({}), null);
});

test("compare replaces changed effects and skies but reloads new scans, frames or bundles", opts, () => {
  const next = structuredClone(film);
  next.looks![1].background = { color: [1, 0, 0] };
  next.track.fx = next.looks![2].fx;
  assert.equal(filmChange(film, next, "x", "x"), "replace");
  assert.equal(filmChange(film, film, "x", "y"), "reload");
  for (const change of [{ walkKey: "new" }, { sceneKey: "new" }, { viewKey: "new" }, { scanStamps: { a: "2" } }]) {
    assert.equal(filmChange(film, { ...next, ...change }, "x", "x"), "reload");
  }
  next.track.frames[0].ev = 1;
  assert.equal(filmChange(film, next, "x", "x"), "reload");
});

test("a look selected alone in the URL pairs with the film when B is omitted", opts, () => {
  const state = parseAddress(film, "?a=first-snow");
  assert.deepEqual([state.a, state.b], ["first-snow", "film"]);
  const single = parseAddress(film, "?a=first-snow&single=1");
  assert.deepEqual(parseAddress(film, address(single, 30)), single);
});

test("the applied look's removal keeps its authored effects separate from Without effects", opts, () => {
  const removal = look("none");
  const doc = { ...film, track: { ...film.track, fx: film.looks![2].fx }, looks: [removal, look("first-snow")] };
  const versions = choices(doc);
  assert.equal(versions.find(v => v.id === "none")?.fx, removal.fx);
  assert.equal(versions.find(v => v.label === "Without effects")?.fx, undefined);
  assert.equal(new Set(versions.map(v => v.id)).size, 4);
});

test("a word made of splats, which the page leaves out, does not offer Without effects", opts, () => {
  const withFx = (...kinds: string[]) => ({ ...film, looks: [],
    track: { ...film.track, fx: { items: kinds.map(kind => ({ kind })) } } }) as unknown as FilmDoc;
  const word = withFx("formation");
  assert.deepEqual(choices(word).map(v => v.id), ["film"]);
  const { b, message } = parseAddress(word, "?a=film&b=none");
  assert.equal(b, null);
  assert.match(message, /Add a look to src\/looks/);
  assert.equal(parseAddress(withFx("formation", "snow"), "").b, "none");
});
