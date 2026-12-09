import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFilm } from "../src/film.mts";
import type { FilmDoc, Segment } from "../src/film-types.ts";
import { libraryForFilm } from "../src/library.mts";
import { fieldsFor, fieldOps, fixWakeOps, deleteOps, describeChange, runEdits, KNOWN_THEMES, type Field, type Versions } from "../src/page/inspectorView.ts";
import { ApiV1Error } from "../src/page/apiV1.ts";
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
    assert.deepEqual(labels(fieldsFor(segments(film, "leans")[0], film, library)).length > 0, false, "a lean is retimed, not set");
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

test("runEdits: each op is sent against the versions the last answer gave", async () => {
  const bases: string[] = [];
  const out = await runEdits([setOp(1), setOp(2)], v("a"), async (_op, base) => {
    bases.push(base["src/blocking.ts"]);
    return { versions: v(bases.length === 1 ? "b" : "c"), step: { id: bases.length } };
  });
  assert.deepEqual(bases, ["a", "b"]);
  assert.deepEqual(out, { kind: "done", versions: v("c"), step: 2, notes: [] });
});

test("runEdits: a 409 says to reload; a 422 says it was refused and how many ops landed", async () => {
  const conflict = await runEdits([setOp(1)], v("a"), async () => { throw new ApiV1Error(409, "src/blocking.ts changed; reload the page and try again."); });
  assert.equal(conflict.kind, "conflict");
  let n = 0;
  const refused = await runEdits([setOp(1), setOp(2)], v("a"), async () => {
    if (n++ === 1) throw new ApiV1Error(422, "Cannot locate this property. Send it to the agent instead.");
    return { versions: v("b"), step: null };
  });
  assert.deepEqual(refused, { kind: "refused", message: "Cannot locate this property. Send it to the agent instead.", done: 1 });
  const failed = await runEdits([setOp(1)], v("a"), async () => { throw new Error("offline"); });
  assert.deepEqual(failed, { kind: "failed", message: "offline" });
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
