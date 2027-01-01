import { test } from "node:test";
import assert from "node:assert/strict";
import { rowsFromFilm, type TimelineInput } from "../src/timeline.ts";
import { starter } from "./exampleRoute.mts";
import { filmForLaunch } from "../src/page/earlyTimeline.ts";
import type { FilmDoc } from "../src/film-types.ts";

const base: TimelineInput = {
  fps: 30, frames: 300, durationS: 10, move: "walk",
  stops: [{ wp: 0, arr: 0, dep: 2 }, { wp: 3, arr: 5, dep: 10 }],
  looks: [{ t: 0, dur: 0.01, target: "door" }, { t: 5.5, dur: 1.5, target: "path" }],
  leans: [], effects: [], portals: [], graphics: [],
  speed: Array.from({ length: 300 }, (_, f) => (f >= 60 && f < 150 ? 0.6 : 0)),
  steps: [], voice: [], marks: [],
};
const row = (rows: ReturnType<typeof rowsFromFilm>, id: string) => rows.find((r) => r.id === id);

test("walk row: stops, and the legs between them named with their mean speed", () => {
  const walk = row(rowsFromFilm(base), "walk");
  assert.deepEqual(walk, { id: "walk", label: "Walk", kind: "segments", segments: [
    { t0: 0, t1: 2, label: "stop 0" },
    { t0: 2, t1: 5, label: "walk 0.60 m/s" },
    { t0: 5, t1: 10, label: "stop 1" },
  ] });
});
test("a glide names its legs glide", () => {
  const walk = row(rowsFromFilm({ ...base, move: "glide" }), "walk");
  assert.equal(walk?.kind === "segments" && walk.segments[1].label, "glide 0.60 m/s");
});
test("a stop that is passed through (arr = dep) is a mark-width segment, not dropped", () => {
  const i = { ...base, stops: [{ wp: 0, arr: 0, dep: 0 }, { wp: 2, arr: 3, dep: 3 }, { wp: 3, arr: 10, dep: 10 }] };
  const walk = row(rowsFromFilm(i), "walk");
  assert.equal(walk?.kind === "segments" && walk.segments.filter((s) => s.label.startsWith("stop")).length, 3);
});
test("looks: one segment per key, from its start for its duration", () => {
  const looks = row(rowsFromFilm(base), "looks");
  assert.deepEqual(looks?.kind === "segments" && looks.segments[1], { t0: 5.5, t1: 7, label: "path" });
});
test("empty rows are left out; speed is always there, one value per frame", () => {
  const rows = rowsFromFilm(base);
  assert.deepEqual(rows.map((r) => r.id), ["walk", "looks", "speed"]);
  const speed = row(rows, "speed");
  assert.equal(speed?.kind === "graph" && speed.values.length, 300);
});
test("effects are clipped to the film; graphics run from t0 to the end; marks group by row", () => {
  const rows = rowsFromFilm({ ...base,
    effects: [{ kind: "snow", place: "hall", from: 8, to: 1e9 }],
    graphics: [{ name: "ticker", kind: "ticker", t0: 1 }],
    marks: [{ t: 3, label: "figure forms", row: "Ghost" }, { t: 4, label: "plain" }],
  });
  assert.deepEqual(row(rows, "effects"), { id: "effects", label: "Effects", kind: "segments", segments: [{ t0: 8, t1: 10, label: "snow", detail: "hall" }] });
  assert.deepEqual(row(rows, "graphics"), { id: "graphics", label: "Graphics", kind: "segments", segments: [{ t0: 1, t1: 10, label: "ticker", detail: "ticker" }] });
  assert.deepEqual(rows.slice(-2).map((r) => r.id), ["marks:Ghost", "marks:Marks"]);
});
test("a portal gives: ring opens, open, shuts, and a crossing mark inside the open segment's detail", () => {
  const rows = rowsFromFilm({ ...base, portals: [{ ignite: 1, openS: 2, close: 6, closeS: 1, cross: 4.5 }] });
  assert.deepEqual(row(rows, "portals"), { id: "portals", label: "Portals", kind: "segments", segments: [
    { t0: 1, t1: 3, label: "ring opens" }, { t0: 3, t1: 6, label: "open", detail: "crossed at 4.50 s" }, { t0: 6, t1: 7, label: "shuts" },
  ] });
});

test("refs, anchors, until and wake given with the input ride on the segments; none given, none added", () => {
  const ref = { list: "EFFECTS", index: 2 } as const;
  const rows = rowsFromFilm({ ...base,
    effects: [{ kind: "snow", place: "hall", from: 1, to: 3, ref, anchor: { a: ["dep", 0], o: 1 } }],
    graphics: [{ name: "a", kind: "label", t0: 1, until: 4, ref: { list: "GFX", index: 0, name: "a" } }, { name: "b", kind: "label", t0: 2, wake: true }],
  });
  const fx = row(rows, "effects");
  assert.deepEqual(fx?.kind === "segments" && fx.segments[0], { t0: 1, t1: 3, label: "snow", detail: "hall", ref, anchor: { a: ["dep", 0], o: 1 } });
  const g = row(rows, "graphics");
  assert.deepEqual(g?.kind === "segments" && g.segments, [
    { t0: 1, t1: 4, label: "a", detail: "label", ref: { list: "GFX", index: 0, name: "a" }, endAnchor: null, endAt: 4 },
    { t0: 2, t1: 10, label: "b", detail: "label", wake: true },
  ]);
});

test("a provisional walk shows no measured speed", {timeout:2000}, () => {
  const film = { ...starter, starterScene: true, timeline: { rows: rowsFromFilm(base) } } as unknown as FilmDoc;
  const { rows } = filmForLaunch(film, "?timeline=1").timeline;
  assert.match(JSON.stringify(filmForLaunch(film, "").timeline.rows), /walk 0.60 m\/s/);
  assert.equal(row(rows,"speed"),undefined);
  assert.doesNotMatch(JSON.stringify(rows), /m\/s/);
  const walk = row(rows,"walk");
  assert.equal(walk?.kind==="segments" && walk.segments[1].label,"walk");
});
