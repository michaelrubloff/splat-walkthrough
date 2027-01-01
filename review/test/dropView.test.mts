import { test } from "node:test";
import assert from "node:assert/strict";
import type { FilmDoc } from "../src/film-types.ts";
import type { Note } from "../src/notesFormat.ts";
import type { Request } from "../src/requests.mts";
import {
  applyPointToCue,
  draftFromAtLine,
  draftFromDrop,
  draftMenuAction,
  draftPreviews,
  draftTagText,
  finalizeDraftPoint,
  markerDraftsForDisplay,
  needsPoint,
  stopsFromFilm,
  type DropLibraryEntry,
  type StopSpan,
} from "../src/page/dropView.ts";

const lens: Note["where"] = { u: 1.5, v: -0.5, y: 1.6, place: 0, world: [1.5, 1.6, -0.5] };
const active: Note["active"] = { walk: "stop 0", effects: [], graphics: [], speed: 0 };
const stops: StopSpan[] = [
  { arr: 0, dep: 2 },
  { arr: 8, dep: 10 },
];

const dissolveEntry: DropLibraryEntry = {
  group: "Effects",
  id: "dissolve",
  name: "Dissolve",
  example: '// Add to EFFECTS in src/blocking.ts.\n{ kind: "dissolve", at: 2, from: [2, 0, 3], speed: 4, reach: 12, back: 7 },',
  settings: [{ name: "from" }, { name: "speed" }, { name: "reach" }, { name: "back" }],
};

const snowEntry: DropLibraryEntry = {
  group: "Effects",
  id: "snow",
  name: "Snow",
  example: '// Add to EFFECTS in src/blocking.ts.\n{ kind: "snow", at: 1, grow: 4 },',
  settings: [{ name: "grow" }, { name: "melt" }],
};

const signEntry: DropLibraryEntry = {
  group: "Graphics",
  id: "sign",
  name: "Hanging sign",
  example:
    'export const signGraphic = {\n  kind: "sign", name: "Hanging sign", t0: 2,\n  faceToward: { u: 0, v: 4 }, at: { u: 0, v: 0, y: 2.6 },\n  w: 2, h: 0.6, text: "Exit", hangTo: 3.2,\n} satisfies import("./gfxPlan.ts").GfxItem;',
  settings: [{ name: "at" }, { name: "hangTo" }],
};

const paintEntry: DropLibraryEntry = {
  group: "Graphics",
  id: "paint",
  name: "Street paint",
  example:
    'import crossingGround from "./generated/paint_crossing.json" with { type: "json" };\nexport const paintGraphic = {\n  kind: "paint", name: "Crossing", t0: 1, at: { u: 0, v: 0 },\n  along: { u: 1, v: 0 }, ground: crossingGround, lines: ["LOOK"], glyphs: ["left"],\n} satisfies import("./gfxPlan.ts").GfxItem;',
  settings: [{ name: "at" }, { name: "ground" }],
};

test("draftFromDrop ties an effect to dep 0 at +0.3 s, not at +0.7 s", { timeout: 10_000 }, () => {
  const tied = draftFromDrop(dissolveEntry, 2.3, 69, stops, lens, active);
  assert.deepEqual(tied.item, { group: "Effects", id: "dissolve", name: "Dissolve" });
  assert.deepEqual(tied.anchor, { a: ["dep", 0], o: 0.3 });
  assert.equal(tied.t, 2.3);
  assert.equal(tied.frame, 69);
  assert.equal(tied.point, null);
  assert.equal(tied.text, "");
  assert.deepEqual(tied.where, lens);
  assert.deepEqual(tied.active, active);
  assert.equal(typeof tied.key, "string");
  assert.ok((tied.key?.length ?? 0) > 0 && (tied.key?.length ?? 0) <= 100);
  assert.deepEqual(tied.cue?.at, { a: ["dep", 0], o: 0.3 });
  assert.equal(tied.cue?.kind, "dissolve");
  assert.equal(tied.cue?.speed, 4);
  assert.equal(tied.cue?.reach, 12);
  assert.equal(tied.cue?.back, 7.3);

  const untied = draftFromDrop(dissolveEntry, 2.7, 81, stops, lens, active);
  assert.equal(untied.anchor, null);
  assert.equal(untied.cue?.at, 2.7);
  assert.equal(untied.cue?.back, 7.7);
  assert.notEqual(tied.key, untied.key);
});

test("draftFromDrop ties to nearest arrival or departure within 0.5 s inclusive", { timeout: 10_000 }, () => {
  const beforeArr = draftFromDrop(snowEntry, 7.6, 228, stops, lens, active);
  assert.deepEqual(beforeArr.anchor, { a: ["arr", 1], o: -0.4 });
  assert.deepEqual(beforeArr.cue?.at, { a: ["arr", 1], o: -0.4 });

  const exactEdge = draftFromDrop(snowEntry, 2.5, 75, stops, lens, active);
  assert.deepEqual(exactEdge.anchor, { a: ["dep", 0], o: 0.5 });

  const pastEdge = draftFromDrop(snowEntry, 2.51, 75, stops, lens, active);
  assert.equal(pastEdge.anchor, null);
  assert.equal(pastEdge.cue?.at, 2.51);
});

test("draftFromDrop keeps graphics on clock time with null cue even near a stop or non-literal example", { timeout: 10_000 }, () => {
  const sign = draftFromDrop(signEntry, 2.2, 66, stops, lens, active);
  assert.deepEqual(sign.item, { group: "Graphics", id: "sign", name: "Hanging sign" });
  assert.equal(sign.anchor, null);
  assert.equal(sign.cue, null);
  assert.equal(sign.t, 2.2);

  // paint's example has a non-literal `ground: crossingGround`; must not throw
  const paint = draftFromDrop(paintEntry, 2.1, 63, stops, lens, active);
  assert.deepEqual(paint.item, { group: "Graphics", id: "paint", name: "Street paint" });
  assert.equal(paint.anchor, null);
  assert.equal(paint.cue, null);
});

test("needsPoint and applyPointToCue identify point-taking items and fill cue.from", { timeout: 10_000 }, () => {
  const dissolve = draftFromDrop(dissolveEntry, 3, 90, stops, lens, active);
  const snow = draftFromDrop(snowEntry, 3, 90, stops, lens, active);
  const sign = draftFromDrop(signEntry, 3, 90, stops, lens, active);

  assert.equal(needsPoint(dissolveEntry, dissolve.cue), true);
  assert.equal(needsPoint(snowEntry, snow.cue), false);
  assert.equal(needsPoint(signEntry, sign.cue), true);

  const clicked = { u: 3.1234, v: -1.5678, y: 1.25, world: [3.1234, 1.25, -1.5678] as [number, number, number], dist: 4.2 };
  const updated = applyPointToCue(dissolve.cue, clicked);
  assert.deepEqual(updated?.from, [3.123, -1.568, 1.25]);
  assert.equal(updated?.speed, 4);

  assert.deepEqual(applyPointToCue(snow.cue, clicked), snow.cue);
  assert.equal(applyPointToCue(null, clicked), null);
});

test("draftPreviews reads film.drafts defensively and markerDraftsForDisplay tags graphics and markers", { timeout: 10_000 }, () => {
  const baseFilm = {
    timeline: {
      fps: 30,
      frames: 300,
      durationS: 10,
      rows: [
        {
          id: "walk",
          label: "Walk",
          kind: "segments",
          segments: [
            { t0: 0, t1: 2, label: "stop 0" },
            { t0: 2, t1: 8, label: "walk 1.00 m/s" },
            { t0: 8, t1: 10, label: "stop 1" },
          ],
        },
      ],
    },
  } as unknown as FilmDoc;

  assert.deepEqual(stopsFromFilm(baseFilm), [
    { arr: 0, dep: 2 },
    { arr: 8, dep: 10 },
  ]);
  assert.deepEqual(draftPreviews(baseFilm), []);
  assert.deepEqual(draftPreviews(null), []);

  const filmWithDrafts = {
    ...baseFilm,
    drafts: [
      { id: 1, preview: "playing", why: null },
      { id: 2, preview: "marker", why: "Older engine: run tools/engine_sync.py" },
    ],
  } as unknown as FilmDoc;
  assert.equal(draftPreviews(filmWithDrafts).length, 2);

  const pt = { u: 1, v: 2, y: 1.2, world: [1, 1.2, 2] as [number, number, number], dist: 3 };
  const mkReq = (over: Partial<Request>): Request => ({
    id: "d1",
    kind: "draft",
    stage: "draft",
    status: "open",
    t: 2,
    frame: 60,
    text: "",
    item: { group: "Effects", id: "dissolve", name: "Dissolve" },
    cue: { kind: "dissolve", at: 2 },
    anchor: null,
    where: lens,
    point: pt,
    active,
    reply: null,
    ...over,
  });

  const requests: Request[] = [
    mkReq({ id: "d1" }), // playing -> no marker
    mkReq({ id: "d2", item: { group: "Effects", id: "ripple", name: "Ripple" } }), // marker with why
    mkReq({ id: "d3", item: { group: "Graphics", id: "sign", name: "Hanging sign" }, cue: null }), // graphic -> waiting for the agent
    mkReq({ id: "d4", item: { group: "Effects", id: "morph", name: "Morph" } }), // morph -> waiting for the agent
    mkReq({ id: "d5", item: { group: "Graphics", id: "label", name: "Label" }, point: null }), // no point -> omitted
    mkReq({ id: "n1", kind: "note", item: null, cue: null, text: "a note" }), // note -> omitted
  ];

  const markers = markerDraftsForDisplay(requests, filmWithDrafts);
  const directions = (["draft", "submitted", "taken"] as const).map(stage =>
    mkReq({ id: "d6", stage, item: null, text: "Private words", direction: {} as Request["direction"] }));
  assert.deepEqual(markerDraftsForDisplay(directions, filmWithDrafts).map(m => [m.name, m.tag]),
    [["d6", "Draft"], ["d6", "Queued"], ["d6", "Picked up"]]);
  assert.deepEqual(
    markers.map((m) => ({ id: m.id, name: m.name, tag: m.tag })),
    [
      { id: "d2", name: "Ripple", tag: "Older engine: run tools/engine_sync.py" },
      { id: "d3", name: "Hanging sign", tag: "waiting for the agent" },
      { id: "d4", name: "Morph", tag: "waiting for the agent" },
    ],
  );
});

test("draftMenuAction maps each stage to its window action", { timeout: 10_000 }, () => {
  assert.deepEqual(draftMenuAction("draft"), { action: "delete", label: "Delete" });
  assert.deepEqual(draftMenuAction("submitted"), { action: "withdraw", label: "Withdraw" });
  assert.deepEqual(draftMenuAction("taken"), { action: "give-back", label: "Give back" });
});

test("draftFromAtLine: @dissolve from here needs a point; picked sets cue.from; cancelled removes from", { timeout: 10_000 }, () => {
  const catalog = [dissolveEntry, snowEntry, signEntry];

  // (a) "@dissolve from here" -> needs a point
  const built = draftFromAtLine("@dissolve from here", catalog, 2.3, 69, stops, lens, active);
  assert.ok(built);
  assert.equal(built.needsPoint, true);
  assert.equal(built.entry?.id, "dissolve");
  assert.deepEqual(built.draft.item, { group: "Effects", id: "dissolve", name: "Dissolve" });
  assert.equal(built.draft.text, "from here");
  assert.deepEqual(built.draft.anchor, { a: ["dep", 0], o: 0.3 });

  // (b) with a picked point -> cue.from equals the picked point
  const picked = { u: 4.25, v: -2.125, y: 1.5, world: [4.25, 1.5, -2.125] as [number, number, number], dist: 3.8 };
  const withPoint = finalizeDraftPoint(built.draft, picked);
  assert.deepEqual(withPoint.point, picked);
  assert.deepEqual(withPoint.cue?.from, [4.25, -2.125, 1.5]);
  assert.equal(withPoint.cue?.kind, "dissolve");
  assert.equal(withPoint.text, "from here");

  // (c) cancelled -> no `from` key and point null (never the example's stock [2, 0, 3])
  const cancelled = finalizeDraftPoint(built.draft, null);
  assert.equal(cancelled.point, null);
  assert.ok(cancelled.cue !== null);
  assert.equal("from" in cancelled.cue, false);
  assert.equal(cancelled.cue.from, undefined);
  assert.equal(cancelled.cue.kind, "dissolve");
  assert.deepEqual(cancelled.cue.at, { a: ["dep", 0], o: 0.3 });
  assert.equal(cancelled.text, "from here");

  // (d) "@ make it glow" -> names nothing, text kept, does not need a point
  const plain = draftFromAtLine("@ make it glow", catalog, 2.3, 69, stops, lens, active);
  assert.ok(plain);
  assert.equal(plain.needsPoint, false);
  assert.equal(plain.entry, null);
  assert.equal(plain.draft.item, null);
  assert.equal(plain.draft.cue, null);
  assert.equal(plain.draft.text, "make it glow");
  assert.equal(plain.draft.point, null);

  // Graphic "@" line also needs a point and keeps cue: null whether picked or cancelled
  const gfx = draftFromAtLine("@sign over the arch", catalog, 4, 120, stops, lens, active);
  assert.ok(gfx);
  assert.equal(gfx.needsPoint, true);
  assert.equal(gfx.draft.cue, null);
  assert.equal(gfx.draft.text, "over the arch");
  assert.equal(finalizeDraftPoint(gfx.draft, picked).cue, null);
  assert.deepEqual(finalizeDraftPoint(gfx.draft, picked).point, picked);
  assert.equal(finalizeDraftPoint(gfx.draft, null).cue, null);
  assert.equal(finalizeDraftPoint(gfx.draft, null).point, null);

  // Non-point effect ("@snow gentle") does not need a point
  const snow = draftFromAtLine("@snow gentle", catalog, 4, 120, stops, lens, active);
  assert.ok(snow);
  assert.equal(snow.needsPoint, false);
  assert.equal(snow.draft.cue?.kind, "snow");
  assert.equal(snow.draft.text, "gentle");

  // Empty / bare "@" returns null
  assert.equal(draftFromAtLine("@  ", catalog, 4, 120, stops, lens, active), null);
});

test("draftTagText turns the engine's reason codes into user text", { timeout: 10_000 }, () => {
  assert.equal(draftTagText("graphic"), "waiting for the agent");
  assert.equal(draftTagText("morph"), "morph: plays once the agent writes it");
  assert.equal(
    draftTagText("older engine: run python tools/engine_sync.py"),
    "older engine: run python tools/engine_sync.py",
  );
  assert.equal(draftTagText(null), "waiting for the agent");
  assert.equal(draftTagText(undefined), "waiting for the agent");
  assert.equal(draftTagText(""), "waiting for the agent");
  assert.equal(draftTagText("speed must be positive"), "speed must be positive");
});
