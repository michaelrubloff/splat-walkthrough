import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { buildFilm } from "../src/film.mts";
import type { FilmDoc, Segment } from "../src/film-types.ts";
import { libraryForFilm } from "../src/library.mts";
import { fieldsFor, fieldOps, fixWakeOps, deleteOps, describeChange, runEdits, editBase, planBase, nextChain, chainAfterFilm, sameFilm, KNOWN_THEMES, type Field, type InspectorOptions, type Versions } from "../src/page/inspectorView.ts";
import { ApiV1Error, editBody } from "../src/page/apiV1.ts";
import { retimeOps } from "../src/retime.ts";
import { stopsFromFilm } from "../src/page/dropView.ts";

const ms = (x: number): number => Math.round(x * 1000) / 1000;
import type { EditOp } from "../src/filmEdit-types.ts";
import type { Request } from "../src/requests.mts";
import { directorFixture, removeTempProject } from "./helpers.mts";

const TEST_TIMEOUT = { timeout: 60_000 };

const segments = (film: FilmDoc, row: string): Segment[] => {
  const r = film.timeline.rows.find((x) => x.id === row);
  return r && r.kind === "segments" ? r.segments : [];
};
const labels = (fields: Field[]) => fields.map((f) => f.label);
const byPath = (fields: Field[], ...path: (string | number)[]) =>
  fields.find((f) => JSON.stringify(f.path) === JSON.stringify(path));

test("fieldsFor: a dissolve gets its classic numbers, never a point", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const library = libraryForFilm(film).entries;
    const dissolve = segments(film, "effects").find((s) => s.ref?.list === "EFFECTS" && s.ref.index === 0)!;
    const fields = fieldsFor(dissolve, film, library);
    assert.equal(byPath(fields, "speed")?.value, 4);
    assert.equal(byPath(fields, "reach")?.value, 4);
    assert.ok(fields.every((f) => f.kind === "number" && !f.live), "classic settings are numbers written on release");
    assert.ok(!fields.some((f) => ["from", "at", "back"].includes(String(f.path[0]))), "no point and no clock here");
  } finally {
    removeTempProject(dir);
  }
});

test("fieldsFor: a grade offers its times, amount and saturation", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const library = libraryForFilm(film).entries;
    const block = segments(film, "effects").find((s) => s.ref?.list === "EFFECTS" && s.ref.index === 0)!;
    const grade = { kind: "grade", at: 1, grow: 3, clear: 8, clearS: 2, amount: 0.7, saturation: 1.5 };
    film.values!.effects[0] = grade;
    const fields = fieldsFor(block, film, library);
    assert.deepEqual(fields.map((f) => [f.label, f.value, f.live]), [["grow", 3, false], ["clearS", 2, false], ["amount", 0.7, false], ["saturation", 1.5, false]]);
  } finally {
    removeTempProject(dir);
  }
});

test("fieldsFor: a pattern's Morph Lab settings are live; its ramp is classic", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const library = libraryForFilm(film).entries;
    const pattern = segments(film, "effects").find((s) => s.ref?.list === "EFFECTS" && s.ref.index === 2)!;
    const fields = fieldsFor(pattern, film, library);
    assert.equal(byPath(fields, "ramp")?.live, false);
    assert.equal(byPath(fields, "ramp")?.value, 2);
    const radius = byPath(fields, "settings", "radiusMeters");
    assert.equal(radius?.live, true);
    assert.equal(radius?.value, 3, "the value the film sets");
    const falloff = byPath(fields, "settings", "falloff");
    assert.equal(falloff?.live, true);
    assert.equal(falloff?.value, 2, "a setting the film leaves out shows the default");
  } finally {
    removeTempProject(dir);
  }
});

test("fieldsFor: a named graphic and an inline graphic offer design and seed, and the designs are listed", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const library = libraryForFilm(film).entries;
    const graphics = segments(film, "graphics");
    const named = graphics.find((s) => s.ref?.list === "GFX" && s.ref.name === "Hanging sign" && s.fxIndex === undefined)!;
    const inline = graphics.find((s) => s.ref?.list === "GFX" && s.ref.name === "Pedestal label" && s.fxIndex === undefined)!;
    assert.ok(named && inline);
    for (const [seg, kind] of [[named, "sign"], [inline, "label"]] as const) {
      const fields = fieldsFor(seg, film, library);
      const design = byPath(fields, "design");
      const expected = library.find((e) => e.group === "Graphics" && e.id === kind)!.designs!.map((d) => d.id);
      assert.ok(expected.length > 0);
      assert.equal(design?.kind, "pick");
      assert.deepEqual(design?.options, expected);
      assert.ok(expected.includes(String(design?.value)), "the current design is one of the list");
      assert.equal(byPath(fields, "seed")?.kind, "number");
      for (const f of fields) {
        const head = String(f.path[0]);
        assert.ok(!["at", "w", "h", "anchor", "faceToward", "hangTo", "from", "to", "y", "ground", "top"].includes(head), `${kind}: ${head} needs measuring`);
      }
    }
    assert.equal(byPath(fieldsFor(inline, film, library), "seed")?.value, 7);
  } finally {
    removeTempProject(dir);
  }
});

test("fieldsFor: a graphic's companion effect edits the graphic's fx entry", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const library = libraryForFilm(film).entries;
    const companion = segments(film, "effects").find((s) => s.fxIndex === 0)!;
    const fields = fieldsFor(companion, film, library);
    const amp = byPath(fields, "fx", 0, "amp");
    assert.equal(amp?.value, 0.1);
  } finally {
    removeTempProject(dir);
  }
});

test("fieldsFor: the theme offers the known themes and keeps an unknown current value", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const library = libraryForFilm(film).entries;
    const seg = segments(film, "graphics").find((s) => s.fxIndex === undefined)!;
    const theme = fieldsFor(seg, film, library).find((f) => f.label === "Film theme")!;
    assert.equal(theme.kind, "text");
    assert.equal(theme.value, "winter");
    assert.deepEqual(theme.options, KNOWN_THEMES);
    const odd: FilmDoc = { ...film, values: { ...film.values!, theme: "rainy dusk" } };
    const kept = fieldsFor(seg, odd, library).find((f) => f.label === "Film theme")!;
    assert.equal(kept.value, "rainy dusk");
    assert.ok(kept.options!.includes("rainy dusk"), "the unknown current value stays in the list");
    assert.ok(KNOWN_THEMES.includes("horror"));
  } finally {
    removeTempProject(dir);
  }
});

test("fieldsFor: looks, portal clocks, and blocks that need nothing", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const library = libraryForFilm(film).entries;
    const look = segments(film, "looks").find((s) => s.ref?.list === "LOOKS" && s.ref.index === 1)!;
    const fields = fieldsFor(look, film, library);
    const target = byPath(fields, "target");
    assert.equal(target?.value, "frame");
    assert.ok(target?.options?.includes("frame"));
    assert.equal(byPath(fields, "dur")?.value, 1.2);
    assert.deepEqual(fieldsFor({ t0: 0, t1: 1, label: "stop 0" }, film, library), [], "a block with no entry has no fields");
    assert.deepEqual(labels(fieldsFor(segments(film, "leans")[0], film, library)), ["start", "end"], "a lean has a start and an end");
  } finally {
    removeTempProject(dir);
  }
});

test("fieldsFor: a draft's fields edit its cue", () => {
  const film = { values: undefined } as unknown as FilmDoc;
  const draft = {
    kind: "draft", id: "d4", stage: "draft", item: { group: "Effects", id: "ripple", name: "ripple" },
    cue: { kind: "ripple", at: 2, from: [0, 0, 0], speed: 1.5, amp: 0.2, wave: 2, life: 2 },
  } as unknown as Request;
  const seg: Segment = { t0: 2, t1: 5, label: "ripple", draftId: 4 };
  const fields = fieldsFor(seg, film, [], [draft]);
  assert.equal(byPath(fields, "amp")?.value, 0.2);
  assert.ok(!byPath(fields, "from"));
});

test("fieldOps: a setting is a set of one path; a pattern with no settings object creates it", () => {
  const ref = { list: "EFFECTS", index: 2 } as const;
  const seg: Segment = { t0: 2, t1: 10, label: "pattern", ref };
  const film = { values: { effects: [{}, {}, { kind: "pattern", ramp: 2 }], graphics: [], graphicFx: [], theme: null } } as unknown as FilmDoc;
  const f: Field = { path: ["settings", "radiusMeters"], label: "radiusMeters", kind: "number", value: 3, live: true };
  assert.deepEqual(fieldOps(seg, f, 5, film), [{ op: "set", ref, path: ["settings"], value: { radiusMeters: 5 } }]);
  const withSettings = { values: { ...film.values!, effects: [{}, {}, { kind: "pattern", settings: { radiusMeters: 3 } }] } } as unknown as FilmDoc;
  assert.deepEqual(fieldOps(seg, f, 5, withSettings), [{ op: "set", ref, path: ["settings", "radiusMeters"], value: 5 }]);
  const theme: Field = { path: [], label: "Film theme", kind: "text", value: "winter", live: false, ref: { list: "SCENE", key: "theme" } };
  assert.deepEqual(fieldOps(seg, theme, "horror", film), [{ op: "set", ref: { list: "SCENE", key: "theme" }, path: [], value: "horror" }]);
});

const v = (n: string): Versions => ({ "src/blocking.ts": n, "src/gfxItems.ts": n, "src/scene.json": n });
const ref = { list: "EFFECTS", index: 0 } as const;
const setOp = (value: number): EditOp => ({ op: "set", ref, path: ["at"], value });

test("runEdits: all the ops go in one call against the versions the page holds", async () => {
  const calls: { ops: EditOp[]; base: string }[] = [];
  const out = await runEdits([setOp(1), setOp(2), setOp(3)], v("a"), async (ops, base) => {
    calls.push({ ops, base: base["src/blocking.ts"] });
    return { versions: v("b"), step: { id: 7 }, note: "n" };
  });
  assert.equal(calls.length, 1, "one request, so one history step and no half-done write");
  assert.equal(calls[0].ops.length, 3);
  assert.equal(calls[0].base, "a");
  assert.deepEqual(out, { kind: "done", versions: v("b"), step: 7, notes: ["n"] });
});

test("runEdits: a 409 says to reload; a 422 says it was refused and nothing landed", async () => {
  const conflict = await runEdits([setOp(1)], v("a"), async () => { throw new ApiV1Error(409, "src/blocking.ts changed; reload the page and try again."); });
  assert.equal(conflict.kind, "conflict");
  const refused = await runEdits([setOp(1), setOp(2)], v("a"), async () => {
    throw new ApiV1Error(422, "Cannot locate this property. Send it to the agent instead.");
  });
  assert.deepEqual(refused, { kind: "refused", message: "Cannot locate this property. Send it to the agent instead." });
  const failed = await runEdits([setOp(1)], v("a"), async () => { throw new Error("offline"); });
  assert.deepEqual(failed, { kind: "failed", message: "offline" });
});

test("a move with a stored end is one ops request; a single op stays an op request", () => {
  const g = { list: "GFX", index: 0, name: "Sign" } as const;
  const seg: Segment = { t0: 2, t1: 6, label: "Sign", ref: g, anchor: null, endAnchor: null, endAt: 6 };
  const ops = retimeOps(seg, [], "move", 3);
  assert.equal(ops.length, 2, "t0 and until");
  const body = editBody(ops, v("a"));
  assert.deepEqual(body, { ops, base: v("a") });
  assert.equal("op" in body, false, "exactly one of op and ops");
  const one = editBody([setOp(1)], v("a")) as { op?: EditOp; ops?: EditOp[] };
  assert.deepEqual(one, { op: setOp(1), base: v("a") });
  const wake = fixWakeOps({ t0: 3, t1: 8, label: "Panel", ref: g, wake: true, endAt: 8 }, 5, "move");
  assert.equal(wake.length, 3);
  assert.equal(((editBody(wake, v("a")) as { ops: EditOp[] }).ops).length, 3, "the wake fix is one request too");
});

test("editBase: the film's own versions are the base; the page's versions fill what the film lacks", () => {
  const film = { sourceVersions: { "src/blocking.ts": "film-b", "src/gfxItems.ts": "film-g" } } as unknown as FilmDoc;
  assert.deepEqual(editBase(film, v("held")), { "src/blocking.ts": "film-b", "src/gfxItems.ts": "film-g", "src/scene.json": "held" });
  assert.deepEqual(editBase({} as FilmDoc, v("held")), v("held"), "an older server's film has none");
  assert.equal(editBase(film, null), null, "nothing to send when neither is known");
  assert.deepEqual(editBase({ sourceVersions: v("f") } as unknown as FilmDoc, null), v("f"));
});

test("a wake graphic fixed to a time is an unset wake then a set t0; the words for the agent name the change", () => {
  const g = { list: "GFX", index: 2, name: "Panel label" } as const;
  const seg: Segment = { t0: 3, t1: 10, label: "Panel label", ref: g, wake: true };
  assert.deepEqual(fixWakeOps(seg, 4.25), [
    { op: "unset", ref: g, path: ["wake"] },
    { op: "set", ref: g, path: ["t0"], value: 4.25 },
  ]);
  assert.equal(describeChange(seg, { retime: "Move", t: 4.25 }), 'Move "Panel label" at 3 s to 4.25 s.');
  assert.equal(describeChange(seg, { remove: true }), 'Delete "Panel label" at 3 s.');
  const f: Field = { path: ["speed"], label: "speed", kind: "number", value: 4, live: false };
  assert.equal(describeChange(seg, { field: f, value: 6 }), 'Change speed of "Panel label" at 3 s to 6.');
});

test("a moved wake graphic keeps its length: until moves with t0", () => {
  const g = { list: "GFX", index: 2, name: "Panel label" } as const;
  const seg: Segment = { t0: 3, t1: 8, label: "Panel label", ref: g, wake: true, endAt: 8 };
  assert.deepEqual(fixWakeOps(seg, 5, "move"), [
    { op: "unset", ref: g, path: ["wake"] },
    { op: "set", ref: g, path: ["t0"], value: 5 },
    { op: "set", ref: g, path: ["until"], value: 10 },
  ]);
  assert.equal(fixWakeOps(seg, 5, "start").length, 2);
  assert.equal(fixWakeOps({ ...seg, endAt: undefined }, 5, "move").length, 2);
});

test("deleting a companion effect is never a delete of its graphic", () => {
  const g = { list: "GFX", index: 0, name: "Sign" } as const;
  assert.equal(deleteOps({ t0: 3, t1: 6, label: "ripple", ref: g, fxIndex: 0 }), null);
  assert.deepEqual(deleteOps({ t0: 2, t1: 9, label: "Sign", ref: g }), [{ op: "delete", ref: g }]);
  assert.equal(deleteOps({ t0: 0, t1: 1, label: "stop 0" }), null);
});

test("fieldsFor: a morph's radius and softness are live; its dur is not (portal timing derives from it)", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const library = libraryForFilm(film).entries;
    const seg = segments(film, "effects").find((s) => s.ref?.list === "EFFECTS" && s.ref.index === 0)!;
    const values = { ...film.values!, effects: [{ kind: "morph", dur: 2, radius: 5, softness: 0.5 }, ...film.values!.effects.slice(1)] };
    const fields = fieldsFor(seg, { ...film, values }, library);
    assert.equal(byPath(fields, "radius")?.live, true);
    assert.equal(byPath(fields, "softness")?.live, true);
    assert.equal(byPath(fields, "dur")?.live, false);
    assert.equal(byPath(fields, "dur")?.value, 2);
  } finally {
    removeTempProject(dir);
  }
});

test("looks: start keeps its tie (only o changes), duration, and a target from the film's subjects or the path", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const library = libraryForFilm(film).entries;
    const look = segments(film, "looks").find((s) => s.ref?.list === "LOOKS" && s.ref.index === 1)!;
    const fields = fieldsFor(look, film, library);
    const start = byPath(fields, "start");
    assert.equal(start?.label, "start");
    assert.equal(start?.value, Math.round(look.t0 * 1000) / 1000);
    const target = byPath(fields, "target")!;
    assert.deepEqual(target.options, [...film.subjects.map((s) => s.name), "path", "pathLow"], "no target that needs measuring the scan");
    assert.ok(!target.options!.includes("window"), "an unknown name is not offered");
    // the glance is tied to the departure of stop 0 with an offset of 0.3: moving it 0.5 s later changes only o
    const ops = fieldOps(look, start!, (start!.value as number) + 0.5, film);
    assert.deepEqual(ops, [{ op: "set", ref: look.ref!, path: ["o"], value: ms((start!.value as number) + 0.5 - stopsFromFilm(film)[0].dep) }]);
    assert.equal(ops.length, 1, "nothing but the offset: the tie is kept");
    // a target the film already uses stays in the list even when it is not a subject
    const odd = { ...film, values: { ...film.values!, looks: film.values!.looks.map((l, i) => (i === 1 ? { ...l, target: "ahead" } : l)) } };
    assert.ok(byPath(fieldsFor(look, odd, library), "target")!.options!.includes("ahead"));
  } finally {
    removeTempProject(dir);
  }
});

test("leans: start and end; the end is the hold, the start keeps its tie", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const library = libraryForFilm(film).entries;
    const lean = segments(film, "leans")[0];
    const fields = fieldsFor(lean, film, library);
    assert.deepEqual(labels(fields), ["start", "end"]);
    const [start, end] = fields;
    assert.equal(end.value, Math.round(lean.t1 * 1000) / 1000);
    assert.deepEqual(fieldOps(lean, start, (start.value as number) + 0.25, film), [{ op: "set", ref: lean.ref!, path: ["o"], value: ms((start.value as number) + 0.25 - stopsFromFilm(film)[2].arr) }]);
    // inDur 0.5, hold 0.3, outDur 0.5: ending 1 s later holds about 1.3 s
    assert.deepEqual(fieldOps(lean, end, (end.value as number) + 1, film), [{ op: "set", ref: lean.ref!, path: ["hold"], value: ms((end.value as number) + 1 - lean.t0 - 1) }]);
    assert.deepEqual(fieldOps(lean, end, lean.t0 + 0.2, film), [], "an end before the lean has come in and out cannot be written");
  } finally {
    removeTempProject(dir);
  }
});

test("portal clocks: ignite and close keep their ties; the opening and shutting durations are plain numbers", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const library = libraryForFilm(film).entries;
    const ring = segments(film, "portals").find((s) => s.label === "ring opens")!;
    const open = segments(film, "portals").find((s) => s.label === "open")!;
    for (const seg of [ring, open]) {
      const fields = fieldsFor(seg, film, library);
      assert.deepEqual(labels(fields), ["ignite", "close", "openS", "closeS"]);
    }
    const fields = fieldsFor(ring, film, library);
    const ignite = byPath(fields, "ignite")!;
    const close = byPath(fields, "close")!;
    assert.equal(ignite.value, Math.round(ring.t0 * 1000) / 1000);
    const stops = stopsFromFilm(film);
    assert.deepEqual(fieldOps(ring, ignite, (ignite.value as number) + 0.5, film), [{ op: "set", ref: ring.ref!, path: ["ignite", "o"], value: ms((ignite.value as number) + 0.5 - stops[0].dep) }]);
    assert.deepEqual(fieldOps(ring, close, (close.value as number) + 1, film), [{ op: "set", ref: ring.ref!, path: ["close", "o"], value: ms((close.value as number) + 1 - stops[1].dep) }]);
    assert.deepEqual(fieldOps(ring, byPath(fields, "openS")!, 2, film), [{ op: "set", ref: ring.ref!, path: ["openS"], value: 2 }]);
    assert.equal(byPath(fields, "closeS")!.value, 1);
  } finally {
    removeTempProject(dir);
  }
});

test("a look block runs for the turn the camera model makes, and says when that is longer than what was written", TEST_TIMEOUT, async () => {
  const dir = await directorFixture();
  try {
    const film = await buildFilm(dir);
    const looks = segments(film, "looks");
    const glance = looks.find((s) => s.ref?.list === "LOOKS" && s.ref.index === 1)!;
    assert.ok(glance.t1 - glance.t0 > Number(film.values!.looks[1].dur) + 0.5, "the 30 deg/s cap lengthens the written 1.2 s");
    assert.match(glance.detail ?? "", /turns \d+ deg in [\d.]+ s \(written 1\.2 s/);
    assert.equal(looks.find((s) => s.ref?.list === "LOOKS" && s.ref.index === 0)!.detail, undefined, "an unchanged look says nothing");
  } finally {
    removeTempProject(dir);
  }
});

test("quick successive value edits chain on the page's own versions; a delete or a retime does not", () => {
  const film = { sourceVersions: v("f0") } as unknown as FilmDoc;
  // first value edit: strict base, the film's own versions
  const p1 = planBase(film, v("f0"), null, true);
  assert.deepEqual(p1, { base: v("f0"), chained: false });
  const c1 = nextChain(null, p1, v("w1"), true);
  assert.deepEqual(c1, { from: v("f0"), writes: [v("w1")] });
  // second, before the film was rebuilt: the film is still at f0, so the base is the page's own latest write
  const p2 = planBase(film, v("w1"), c1, true);
  assert.deepEqual(p2, { base: v("w1"), chained: true });
  const c2 = nextChain(c1, p2, v("w2"), true);
  assert.deepEqual(c2, { from: v("f0"), writes: [v("w1"), v("w2")] }, "from stays the first base");
  assert.deepEqual(planBase(film, v("w2"), c2, true).base, v("w2"), "a third chains too");
  // a delete (or any retime-derived edit) is never chained: strict base, and it ends the chain
  const pd = planBase(film, v("w2"), c2, false);
  assert.deepEqual(pd, { base: v("f0"), chained: false });
  assert.equal(nextChain(c2, pd, v("w3"), false), null);
  assert.deepEqual(planBase(film, v("w3"), null, true).base, v("f0"), "after it the next value edit is strict again");
  // an outside change reached the film: no chain, the strict base (the server will say 409 if it is behind)
  const moved = { sourceVersions: v("outside") } as unknown as FilmDoc;
  assert.deepEqual(planBase(moved, v("w2"), c2, true), { base: v("outside"), chained: false });
  // the rebuilt film already carries the page's own latest versions: that is just the strict base
  assert.deepEqual(planBase({ sourceVersions: v("w2") } as unknown as FilmDoc, v("w2"), c2, true).base, v("w2"), "the same base either way");
});

test("the chain ends when a film that is not part of it arrives, and after an undo, so an undone film is never chained onto", () => {
  const film = (n: string) => ({ sourceVersions: v(n) }) as unknown as FilmDoc;
  const c1 = nextChain(null, planBase(film("f0"), v("f0"), null, true), v("w1"), true);
  assert.deepEqual(chainAfterFilm(c1, film("w1")), c1, "the page's own write rebuilt: still the same chain");
  assert.equal(chainAfterFilm(c1, film("outside")), null, "an unknown film clears it");
  assert.equal(chainAfterFilm(c1, {} as FilmDoc), null, "a film that names no versions clears it");
  // undo: the page clears the chain, so an edit on the film that is back at f0 is strict (the bytes, hence the versions, are f0 again)
  assert.deepEqual(planBase(film("f0"), v("f0"), null, true), { base: v("f0"), chained: false });
  assert.equal(chainAfterFilm(null, film("f0")), null);
});

test("three quick value edits: a film built from the middle write still chains on the latest", () => {
  const film = (n: string) => ({ sourceVersions: v(n) }) as unknown as FilmDoc;
  let chain = nextChain(null, planBase(film("f0"), v("f0"), null, true), v("w1"), true);
  const p2 = planBase(film("f0"), v("w1"), chain, true);
  chain = nextChain(chain, p2, v("w2"), true);
  const p3 = planBase(film("w1"), v("w2"), chain, true);
  assert.deepEqual(p3, { base: v("w2"), chained: true }, "the film at w1 is one of the page's own writes");
  assert.equal(chainAfterFilm(chain, film("w1")) !== null, true);
  assert.deepEqual(planBase(film("elsewhere"), v("w2"), chain, true).chained, false);
});

test("sameFilm: only the same film (apart from sourceVersions and a check) may take another's versions", () => {
  const a = { track: { n: 1 }, sourceVersions: v("a"), timeline: { rows: [{ segments: [{ label: "x" }] }] } };
  const b = { track: { n: 1 }, sourceVersions: v("b"), timeline: { rows: [{ segments: [{ label: "x", check: "portal 0: ..." }] }] } };
  assert.equal(sameFilm(a as unknown as FilmDoc, b as unknown as FilmDoc), true);
  const shifted = { ...b, timeline: { rows: [{ segments: [{ label: "y" }] }] } };
  assert.equal(sameFilm(a as unknown as FilmDoc, shifted as unknown as FilmDoc), false, "an entry moved: wait for the film swap");
});

test("an authored fog color can be dragged as linear RGB and written as a single edit", TEST_TIMEOUT, async () => {
  const { isLiveValue } = await import("../src/page/liveValues.ts");
  const seg = { ref: { list: "EFFECTS", index: 0 } } as Segment;
  const film = { values: { effects: [{ kind: "fog", color: [0.1, 0.2, 0.3] }] } } as unknown as FilmDoc;
  const field = fieldsFor(seg, film, []).find(f => f.label === "color");
  assert.ok(field?.live);
  assert.equal(field.kind, "color");
  const color = [0, 0.5, 1];
  assert.ok(isLiveValue(color));
  assert.ok(isLiveValue(0));
  for (const value of [null, false, "1", [0, 1], [0, 1, NaN], [1, 1, 2]]) assert.ok(!isLiveValue(value));
  assert.deepEqual(fieldOps(seg, field, color, film), [{ op: "set", ref: seg.ref, path: ["color"], value: color }]);
});

test("fog RGB is available from the resolved track when plain entry values omit arrays", TEST_TIMEOUT, () => {
  const seg = { ref: { list: "EFFECTS", index: 0 } } as Segment;
  const color = [0.2, 0.4, 0.5];
  const film = { values: { effects: [{ kind: "fog" }] }, track: { fx: { items: [{ kind: "fog", color }] } } } as unknown as FilmDoc;
  assert.deepEqual(byPath(fieldsFor(seg, film, []), "color")?.value, color);
});

test("the inspector offers every fog number live, written or not, with its range", TEST_TIMEOUT, async () => {
  const { WEATHER_FIELDS } = await import("../../core/src/weatherFields.ts");
  const { setItemValue } = await import("../src/page/liveValues.ts");
  const seg = { ref: { list: "EFFECTS", index: 0 } } as Segment;
  const item = { kind: "fog", grow: 4, clearS: 4, amount: 1, reach: 60, low: 0.5, top: 1.8, drift: 0.25, halo: 0.3 };
  const film = { values: { effects: [{ kind: "fog", at: 1, reach: 20 }] }, track: { fx: { items: [item] } } } as unknown as FilmDoc;
  const fields = fieldsFor(seg, film, []);
  assert.deepEqual(fields.map(f => f.label), ["amount", "reach", "low", "top", "drift", "halo", "grow", "clearS"]);
  for (const field of fields) {
    const key = field.label as "amount";
    assert.equal(field.kind, "number");
    assert.ok(field.live, key);
    assert.equal(field.value, key === ("reach" as string) ? 20 : item[key], key);
    assert.equal(field.min, WEATHER_FIELDS[key].min);
    assert.equal(field.max, Number.isFinite(WEATHER_FIELDS[key].max) ? WEATHER_FIELDS[key].max : undefined);
    assert.ok(setItemValue({ ...item } as never, key, field.min!), key);
    assert.deepEqual(fieldOps(seg, field, 1, film), [{ op: "set", ref: seg.ref, path: [key], value: 1 }]);
  }
  // A draft has no resolved item yet, so it lists what its cue says.
  const draft = { draftId: 3 } as Segment;
  const requests = [{ kind: "draft", id: "d3", cue: { kind: "fog", at: 1, reach: 20 }, item: { group: "Effects", id: "fog" } }];
  assert.deepEqual(fieldsFor(draft, film, [], requests as never).map(f => [f.label, f.value]), [["reach", 20]]);
});

/** The page's inspector on a few stand-in elements: `type` changes a field as a person would, by its label. */
async function openInspector(t: TestContext, o: Partial<InspectorOptions> = {}) {
  type Fake = { value: string; textContent: string; children: Fake[]; heard: Map<string, () => void> };
  const element = () => {
    const el = { value: "", textContent: "", children: [] as Fake[], heard: new Map<string, () => void>(), dataset: {}, classList: { add() {} },
      append(...nodes: Fake[]) { el.children.push(...nodes); }, setAttribute() {},
      addEventListener(name: string, fn: () => void) { el.heard.set(name, fn); } };
    return el;
  };
  const texts: string[] = [];
  Object.defineProperty(globalThis, "document", { configurable: true,
    value: { createElement: element, createTextNode: (text: string) => { texts.push(text); return text; } } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const { createInspector } = await import("../src/page/inspectorView.ts");
  const saved: [string, unknown][] = [], live: [string, unknown][] = [];
  const host = element();
  const inspector = createInspector(host as never, { onDelete() {}, onSendToAgent() {},
    onChange: (_seg, field, value) => { saved.push([field.label, value]); },
    onLive: (_seg, field, value) => { live.push([field.label, value]); }, ...o });
  const input = (label: string) => host.children[1].children.filter(wrap => wrap.children[0].textContent === label).at(-1)!.children.at(-1)!;
  return { inspector, saved, live, texts, input,
    async type(label: string, value: string) {
      const el = input(label);
      el.value = value;
      for (const name of ["input", "change"]) el.heard.get(name)?.();
      await new Promise(resolve => setImmediate(resolve));
    } };
}

const fogBlock = { label: "fog", t0: 1, t1: 1, ref: { list: "EFFECTS", index: 0 } } as Segment;
const fogFilm = (values: object) => ({ values: { effects: [{ kind: "fog", at: 1, ...values }] }, track: { fx: { items: [
  { kind: "fog", grow: 4, clearS: 4, amount: 1, reach: 60, low: 0.5, top: 1.8, drift: 0.25, halo: 0.3, ...values }] } } } as unknown as FilmDoc);

test("a number typed past its range moves the picture and is saved at the end of the range", TEST_TIMEOUT, async t => {
  const { inspector, type, saved, live, input } = await openInspector(t);
  inspector.show(fogBlock, fogFilm({}), [], []);
  await type("amount", "7");
  assert.deepEqual([saved, live], [[["amount", 2]], [["amount", 2]]]);
  assert.equal(input("amount").value, "2");
});

test("the inspector refuses to leave a fog with neither fog nor mist, and puts the value back", TEST_TIMEOUT, async t => {
  const { inspector, type, saved, live, texts, input } = await openInspector(t);
  inspector.show(fogBlock, fogFilm({ low: 0 }), [], []);
  await type("amount", "0");
  assert.deepEqual(saved, []);
  assert.deepEqual(live.at(-1), ["amount", 1]);
  assert.equal(input("amount").value, "1");
  assert.match(texts.at(-1)!, /Keep some fog or some mist, or delete the block/);
  // The film on the page still says 0.5 for low until it is built again.
  inspector.show(fogBlock, fogFilm({}), [], []);
  await type("low", "0");
  await type("amount", "0");
  assert.deepEqual(saved, [["low", 0]]);
  await type("low", "0.2");
  await type("amount", "0");
  assert.deepEqual(saved.slice(1), [["low", 0.2], ["amount", 0]]);
});

test("a change that was not saved does not count when the next one is checked", TEST_TIMEOUT, async t => {
  const tried: [string, unknown][] = [];
  const { inspector, type } = await openInspector(t, { onChange: async (_seg, field, value) => { tried.push([field.label, value]); return false; } });
  inspector.show(fogBlock, fogFilm({ amount: 0 }), [], []);
  await type("amount", "1");
  await type("low", "0");
  assert.deepEqual(tried, [["amount", 1]]);
});

test("a number outside its field's range is held to it", TEST_TIMEOUT, async () => {
  const { inRange } = await import("../src/page/inspectorView.ts");
  assert.deepEqual([-1, 0.4, 7].map(v => inRange({ min: 0, max: 2 }, v)), [0, 0.4, 2]);
  assert.equal(inRange({ min: 0.05 }, 900), 900);
  assert.equal(inRange({}, -5), -5);
});
