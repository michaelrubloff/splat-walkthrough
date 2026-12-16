import { test } from "node:test";
import assert from "node:assert/strict";
import type { FilmDoc } from "../src/film-types.ts";
import { noteAt, rayOf, roomOf, SPOT_WARNING, spotFeedback } from "../src/page/noteData.ts";

const makeFilm = (overrides?: Partial<FilmDoc>): FilmDoc => {
  const identityQ: [number, number, number, number] = [0, 0, 0, 1];
  const makeFrame = (frame: number, pos: [number, number, number], quat = identityQ) => ({
    frame,
    pos,
    quat,
    focus: 3,
    pupilMm: 0,
    qTab: Array.from({ length: 16 * 4 }, (_, i) => (i % 4 === 3 ? 1 : 0)),
    ev: 0,
    wb: [1, 1, 1] as [number, number, number],
  });

  const base: FilmDoc = {
    format: "splat-walkthrough-film",
    version: 1,
    conventions: "test",
    project: { name: "test-film", engine: "hyperframes" },
    track: {
      format: "splat-walkthrough-track",
      version: 1,
      source: "test",
      conventions: "test",
      fps: 30,
      frameCount: 3,
      shape: "16:9",
      size: [640, 360],
      checksum: 0,
      focusSource: "center autofocus",
      camera: {
        hFov: 90,
        readout: 0.012,
        exposure: 1 / 110,
        rsCorrection: 0.6,
        k1: 0.035,
        ca: 0.0011,
        bloom: 0.22,
        sharpen: 0.55,
        shading: 0.16,
        noise: 0,
        supersample: 1.3,
        overscanDeg: 7,
        focusBand: 0.2,
      },
      qTab: { count: 16, t0: -0.006, t1: 0.018 },
      scene: {
        scale: 1,
        flipX: false,
        rot: [0, 0, 0],
        floor: 0,
        position: [0, 0, 0],
        quat: [0, 0, 0, 1],
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      },
      frames: [
        makeFrame(0, [1, 1.6, 2]),
        makeFrame(1, [4, 1.6, 6]),
        makeFrame(2, [4, 1.6, 6], [0, Math.SQRT1_2, 0, Math.SQRT1_2]),
      ],
    },
    move: "walk",
    background: null,
    supports: { background: false },
    room: { C: [1, 2], A: [0, 1], N: [-1, 0] },
    perFrame: [
      { speed: 0, u: 0, v: 0, yawDeg: 0, pitchDeg: 0, place: 0 },
      { speed: 0, u: 4, v: -3, yawDeg: 12, pitchDeg: -4, place: 0 },
      { speed: 1.25, u: 4, v: -3, yawDeg: 90, pitchDeg: 0, place: 1 },
    ],
    route: { curve: "catmull-rom-centripetal", waypoints: [] },
    subjects: [],
    steps: [],
    timeline: {
      fps: 30,
      frames: 3,
      durationS: 3 / 30,
      rows: [
        { id: "walk", label: "Walk", kind: "segments", segments: [{ t0: 0, t1: 1, label: "stop 0" }] },
        { id: "looks", label: "Looks", kind: "segments", segments: [{ t0: 0, t1: 1, label: "door" }] },
        { id: "effects", label: "Effects", kind: "segments", segments: [{ t0: 0, t1: 1, label: "snow" }] },
        { id: "speed", label: "Speed", kind: "graph", values: [0, 0, 1.25], unit: "m/s" },
      ],
    },
    stale: { focus: null, exposure: null, sound: null },
    sound: null,
    engineKey: "abc",
    compileKey: "abc",
    viewKey: "test-view",
    sceneKey: "test-scene",
    fxKey: "test-fx",
    walkKey: "test-walk",
    scanStamps: {},
    drafts: [],
  };

  return { ...base, ...overrides };
};

const film = makeFilm();

test("roomOf inverts the room frame", () => {
  assert.deepEqual(roomOf(film.room, 1, 3), { u: 1, v: 0 });
});

test("noteAt records the lens, the look and what is active", () => {
  assert.deepEqual(noteAt(film, 1), {
    t: 1 / 30,
    frame: 1,
    where: { u: 4, v: -3, y: 1.6, place: 0, world: [4, 1.6, 6] },
    looking: { yawDeg: film.perFrame[1].yawDeg, pitchDeg: film.perFrame[1].pitchDeg, target: "door" },
    active: { walk: "stop 0", effects: ["snow"], graphics: [], speed: 0 },
  });
});

test("rayOf: the middle of the picture looks down -Z; the right edge is 45 degrees off at 90 degrees across", () => {
  const mid = rayOf(film, 1, 320, 180, [640, 360]);
  assert.deepEqual(mid.origin, [4, 1.6, 6]);
  assert.deepEqual(
    mid.dir.map((x) => +x.toFixed(6)),
    [0, 0, -1],
  );
  const edge = rayOf(film, 1, 640, 180, [640, 360]);
  assert.equal(+(edge.dir[0] / -edge.dir[2]).toFixed(6), 1);
});

test("roomOf handles origin and non-axis-aligned room frames without -0", () => {
  assert.deepEqual(roomOf(film.room, 1, 2), { u: 0, v: 0 });
  const diag = { C: [2, -1] as [number, number], A: [2, 0] as [number, number], N: [0, 4] as [number, number] };
  assert.deepEqual(roomOf(diag, 5, 7), { u: 1.5, v: 2 });
  const degenerate = { C: [0, 0] as [number, number], A: [1, 1] as [number, number], N: [2, 2] as [number, number] };
  assert.deepEqual(roomOf(degenerate, 3, 4), { u: 0, v: 0 });
});

test("noteAt handles missing segments, multiple effects and graphics, and frame clamping", () => {
  const rich = makeFilm({
    timeline: {
      fps: 30,
      frames: 3,
      durationS: 3 / 30,
      rows: [
        {
          id: "walk",
          label: "Walk",
          kind: "segments",
          segments: [
            { t0: 0, t1: 0.05, label: "stop 0" },
            { t0: 0.05, t1: 0.1, label: "walk 1.25 m/s" },
          ],
        },
        {
          id: "looks",
          label: "Looks",
          kind: "segments",
          segments: [{ t0: 0, t1: 0.02, label: "sign" }],
        },
        {
          id: "effects",
          label: "Effects",
          kind: "segments",
          segments: [
            { t0: 0, t1: 0.1, label: "snow" },
            { t0: 0.04, t1: 0.1, label: "night" },
          ],
        },
        {
          id: "graphics",
          label: "Graphics",
          kind: "segments",
          segments: [{ t0: 0.05, t1: 0.1, label: "ticker" }],
        },
      ],
    },
  });

  const n2 = noteAt(rich, 99);
  assert.equal(n2.frame, 2);
  assert.equal(n2.t, 2 / 30);
  assert.equal(n2.where.place, 1);
  assert.equal(n2.looking.target, null);
  assert.deepEqual(n2.active, {
    walk: "walk 1.25 m/s",
    effects: ["snow", "night"],
    graphics: ["ticker"],
    speed: 1.25,
  });
});

test("rayOf respects vertical pixels and camera quaternion rotation", () => {
  const top = rayOf(film, 1, 320, 0, [640, 360]);
  assert.equal(+(top.dir[1] / -top.dir[2]).toFixed(6), +(360 / 640).toFixed(6));

  const bottom = rayOf(film, 1, 320, 360, [640, 360]);
  assert.equal(+(bottom.dir[1] / -bottom.dir[2]).toFixed(6), +(-360 / 640).toFixed(6));

  // Frame 2 is rotated +90 deg around +Y, so camera -Z points along world -X.
  const turned = rayOf(film, 2, 320, 180, [640, 360]);
  assert.deepEqual(
    turned.dir.map((x) => +x.toFixed(6) + 0),
    [-1, 0, 0],
  );
  const len = Math.hypot(turned.dir[0], turned.dir[1], turned.dir[2]);
  assert.equal(+len.toFixed(6), 1);
});

test("spotFeedback formats distance and height and warns on deep or far-behind spots", () => {
  // film frames all have lens y = 1.6 and focus = 3
  assert.deepEqual(spotFeedback(film, 1, { y: 0.69, dist: 2.0 }), {
    summary: "spot: 2.0 m from the lens, y 0.69",
    warning: null,
  });

  // Below lowest lens height (1.6) minus 2.5 => y < -0.9
  assert.deepEqual(spotFeedback(film, 1, { y: -0.91, dist: 2.0 }), {
    summary: "spot: 2.0 m from the lens, y -0.91",
    warning: SPOT_WARNING,
  });
  assert.equal(spotFeedback(film, 1, { y: -0.89, dist: 2.0 }).warning, null);

  // Over 4x focus distance (4 * 3 = 12)
  assert.deepEqual(spotFeedback(film, 1, { y: 0.5, dist: 12.1 }), {
    summary: "spot: 12.1 m from the lens, y 0.50",
    warning: SPOT_WARNING,
  });
  assert.equal(spotFeedback(film, 1, { y: 0.5, dist: 12.0 }).warning, null);
});
