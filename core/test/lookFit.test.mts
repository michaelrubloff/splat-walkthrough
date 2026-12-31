import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_WHEN, fitLook, type WalkFacts } from "../src/lookFit.ts";
import { fxNightSky } from "../src/fxMath.ts";
import type { Look, LookEffect, LookOptions } from "../src/look.ts";
import { PATTERN_RAMP } from "../src/morphlab/defaults.ts";
import type { Background, FxCue } from "../src/room.ts";

const walk: WalkFacts = {
  duration: 10, far: 204, places: [{ name: "a", sky: false, lensOut: 4 }, { name: "b", sky: true, skyNear: 50, lensOut: 6 }],
  lens: t => ({ x: t, y: 2, z: 3 }), gaze: () => ({ x: 0, y: 0, z: 1 }), focusAt: () => 5,
  route: { x: 3, z: 1 }, direction: { x: 1, z: 0 }, placeAt: t => t < 5 ? 0 : 1, floorIn: () => 0.25,
  atPlace: (i, u, v, y) => i ? { x: 8 - v, y: y + 1, z: 2 + u } : { x: u, y, z: v },
  anchorTime: (a, o) => a[1] * 2 + o,
};
const look = (...effects: LookEffect[]): Look => ({ format: "splat-walkthrough-look", version: 1, id: "test", name: "Test", view: 5, effects });
const pattern: LookEffect = { kind: "pattern", mode: "girihDecagon", from: "ahead", settings: { radiusMeters: 10 } };
const snow: LookEffect = { kind: "snow", grow: 2 };

test("held reports identify the opening place and explain how to include other places", { timeout: 1000 }, () => {
  const room = { ...walk, placeAt: () => 1 };
  const first = fitLook(look(snow), { when: "held" }, room);
  assert.match(first.report.join(" "), /Hold.*b only.*"places": "all"/);
  assert.doesNotMatch(first.report.join(" "), /whole film/);
  const all = fitLook(look(snow), { when: "held", places: "all" }, room);
  assert.match(all.report.join(" "), /Hold.*all places/);
});
const colors: [number[], number[]] = [[0, 0, 0], [1, 1, 1]];
const night: LookEffect = { kind: "night", fall: 2, stars: { count: 50 }, sky: { day: colors, night: colors }, pick: { reach: 2 } };
const scan: LookEffect = { kind: "scan", from: "floor", dir: "gaze", speed: 3, depth: 2, start: 1 };

test("median focus at 10 Hz scales only present lengths and respects both sets of bounds", { timeout: 1000 }, () => {
  for (const [view, scale] of [[0.1, 0.25], [1.25, 0.25], [10, 2], [20, 4], [30, 4]]) {
    let samples = 0;
    const room: WalkFacts = { ...walk, focusAt: (t: number) => { samples++; return t < 4 ? 100 : view; } };
    const cues: FxCue[] = fitLook(look(scan, { ...pattern, settings: { radiusMeters: 10, frequency: 2, influenceRadius: 0.1, displacementMeters: 3 } }),
      { when: "held" }, room).cues;
    const a: FxCue = cues[0], b: FxCue = cues[1];
    assert.equal(samples, 100);
    assert.ok(a.kind === "scan" && b.kind === "pattern");
    assert.equal(a.speed, 3 * scale);
    assert.equal("reach" in a, false);
    assert.deepEqual(b.settings, { radiusMeters: 10 * scale, frequency: 2, influenceRadius: Math.max(0.1, 0.1 * scale),
      displacementMeters: Math.min(4.5, 3 * scale) });
  }
});

test("place and named points use the opening pose and the inverse of atPlace", { timeout: 1000 }, () => {
  const fitted = fitLook(look(scan, pattern), { when: { at: 6 } }, walk);
  assert.deepEqual(fitted.cues, [
    { kind: "scan", at: 7, from: [6, 2, -0.75], place: 1, dir: [1, 0], speed: 3, depth: 2 },
    { ...pattern, at: 6, from: [6, 2, 1], place: 1 },
  ]);
  const all = fitLook(look(pattern), { places: "all", when: { at: 6 } }, walk);
  assert.deepEqual(all.cues.map(c => c.place), [0, 1]);
  const [floor, ahead] = fitLook(look(scan, pattern), { subject: [1, 2, 3], when: "held" }, walk).cues;
  assert.ok(floor.kind === "scan" && ahead.kind === "pattern");
  assert.deepEqual([floor.from, ahead.from], [[1, 2, 3], [1, 2, 3]]);
});

test("a vertical gaze uses the route, and a raw direction wins", { timeout: 1000 }, () => {
  const fit = fitLook(look({ ...scan, from: "lens" }, { ...scan, from: "route" }),
    { when: "held", set: { "effects.1.dir": [0.123456, 1] } }, { ...walk, gaze: () => ({ x: 0, y: -1, z: 0 }) });
  const [a, b] = fit.cues;
  assert.ok(a.kind === "scan" && b.kind === "scan");
  assert.deepEqual([a.from, a.dir, b.from, b.dir], [[0, 3, 2], [1, 0], [3, 1, 2], [0.123456, 1]]);
  assert.match(fit.report.join(" "), /route/);
});

test("dome and far plane constrain stars, a sky file hides the backdrop, and picks need a seed", { timeout: 1000 }, () => {
  const fit = fitLook(look(night), { when: "held", places: "all" }, walk);
  const [a, b] = fit.cues;
  assert.ok(a.kind === "night" && b.kind === "night");
  assert.equal(a.stars?.radius, 200);
  assert.ok(a.sky && !b.sky && b.stars && b.stars.radius < 44 && b.stars.radius >= 43);
  assert.ok(!a.pick && fit.unset.some(s => s.includes("pick")));
  const close = fitLook(look(night), { when: "held" }, { ...walk, places: [{ ...walk.places[1], skyNear: 16 }] });
  assert.ok(close.cues[0].kind === "night" && !close.cues[0].stars);
  assert.match(close.report.join(" "), /stars.*10/);
});

test("raw set wins over holding, scaling and sky rules and cannot target a missing field", { timeout: 1000 }, () => {
  const set = { "effects.0.at": { a: ["dep", 0], o: 0.123456 }, "effects.0.dawn": 8, "effects.0.pick.at": [1, 2, 3],
    "effects.0.pick.rgb": [1, 0, 0], "effects.0.stars.radius": 25, "effects.1.settings.radiusMeters": 9.123456,
    "effects.1.ramp": 3, "effects.1.place": 1 };
  const l = look(night, pattern);
  const result = fitLook(l, { when: "held", set }, { ...walk, focusAt: () => 10 });
  const [a, b] = result.cues;
  assert.ok(a.kind === "night" && b.kind === "pattern");
  assert.deepEqual([a.at, a.dawn, a.pick?.reach, a.stars?.radius], [set["effects.0.at"], 8, 4, 25]);
  assert.deepEqual([b.settings?.radiusMeters, b.at, b.place], [9.123456, -6, 1]);
  assert.deepEqual(l, look(night, pattern));
  for (const key of ["effects.0.grow", "effects.2.at"]) {
    assert.throws(() => fitLook(l, { set: { [key]: 1 } }, walk), new RegExp("test.*" + key));
  }
});

test("held steady cues, single passes, explicit moments, stop ties, shares and the default are deterministic", { timeout: 1000 }, () => {
  const l = look(night, snow, pattern, scan);
  const held = fitLook(l, { when: "held" }, walk);
  assert.deepEqual(held.cues.map(c => c.at), [-4, -4, -2 * PATTERN_RAMP, 0]);
  assert.match(held.report.join(" "), /passes once/);
  assert.deepEqual(fitLook(l, {}, walk), fitLook(l, { when: DEFAULT_WHEN }, walk));
  const fit = { when: { at: { moment: "beat" }, until: { share: 0.9 } }, moments: { beat: 1 } };
  const result = fitLook(l, fit, walk, { moments: { beat: 3 } });
  assert.deepEqual(result, fitLook(l, fit, walk, { moments: { beat: 3 } }));
  assert.deepEqual(result.cues.map(c => c.at), [3, 3, 3, 4]);
  const [n, s, p] = result.cues;
  assert.ok(n.kind === "night" && s.kind === "snow" && p.kind === "pattern");
  assert.deepEqual([n.dawn, s.melt, p.back], [9, 9, 9]);
  assert.equal(fitLook(l, fit, walk, { when: { at: 1.23456 } }).cues[0].at, 1.23456);
  assert.equal(fitLook(l, fit, walk, { when: { at: { share: 1 / 3 } } }).cues[0].at, 3.333);
  assert.deepEqual(fitLook(l, { when: { at: { a: ["arr", 1], o: 1 } } }, walk).cues[3].at, { a: ["arr", 1], o: 2 });
  assert.throws(() => fitLook(l, { when: fit.when }, walk), /test.*beat.*--moment/);
});

test("a partial raw sky cannot silently resolve a missing color to black", { timeout: 1000 }, () => {
  const l = look({ kind: "night", fall: 2 });
  assert.throws(() => fitLook(l, { set: { "effects.0.sky.day": colors } }, walk), /test.*effects\[0\].*sky.night/);
});

test("stars stay in front of a dome that is known and are left out when nobody knows where it is", { timeout: 1000 }, () => {
  const place = walk.places[1];
  const stars = (skyNear?: number) => {
    const fit = fitLook(look(night), { when: "held" }, { ...walk, far: 9000, places: [{ ...place, skyNear }] });
    return { cue: fit.cues[0] as Extract<FxCue, { kind: "night" }>, report: fit.report.join("\n") };
  };
  const known = stars(786);
  assert.ok(known.cue.stars!.radius < 780 && known.cue.stars!.radius > 770);
  assert.match(known.report, new RegExp(`star radius to ${known.cue.stars!.radius} m.*dome.*786 m`, "i"));
  const unknown = stars();
  assert.equal(unknown.cue.stars, undefined);
  assert.match(unknown.report, /Leave out stars.*skyNear/);
  const byHand = fitLook(look(night), { set: { "effects.0.stars.radius": 700 } }, { ...walk, places: [{ ...place, skyNear: undefined }] });
  assert.ok(byHand.cues[0].kind === "night" && byHand.cues[0].stars?.radius === 700);
});

test("a night sky fades from the film's own backdrop, so it cannot show before its start", { timeout: 1000 }, () => {
  const dark = [[0, 0, 0.1], [0, 0, 0.2]] as [number[], number[]];
  const l = look({ kind: "night", fall: 2, sky: { day: colors, night: dark } });
  const sky = (background: Background | null, set?: Record<string, unknown>, when: LookOptions["when"] = { at: 5 }) =>
    (fitLook(l, { set }, { ...walk, placeAt: () => 0, background }, { when }).cues[0] as Extract<FxCue, { kind: "night" }>).sky;
  const own = { sky: { top: [0.9, 0.4, 0.5], low: [1, 0.7, 0.7] } } satisfies Background;
  assert.deepEqual(sky(own), { day: [[0.9, 0.4, 0.5], [1, 0.7, 0.7]], night: dark });
  assert.deepEqual(sky({ color: [1, 0, 0] })!.day, [[1, 0, 0], [1, 0, 0]]);
  assert.deepEqual(sky(null)!.day, [[0, 0, 0], [0, 0, 0]]);
  assert.deepEqual(sky(own, { "effects.0.sky.day": colors })!.day, colors);
  const film = fxNightSky({ t0: 5, fall: 2, tDawn: 1e9, rise: 1, sky: sky(own) as never }, 4.99)!;
  assert.deepEqual(film, own.sky);
  assert.match(fitLook(l, {}, { ...walk, placeAt: () => 0, background: own }, { when: { at: 5 } }).report.join("\n"), /film's own backdrop/);
  assert.deepEqual(l.effects[0], { kind: "night", fall: 2, sky: { day: colors, night: dark } });
});

test("a flat background stays flat below the horizon until night falls, and only then takes the sky's ground", { timeout: 1000 }, () => {
  const l = look({ kind: "night", fall: 2, sky: { day: colors, night: colors } });
  const sky = (background: Background | null, set?: Record<string, unknown>) =>
    (fitLook(l, { set }, { ...walk, placeAt: () => 0, background }, { when: { at: 5 } }).cues[0] as Extract<FxCue, { kind: "night" }>).sky!;
  const flat = sky({ color: [0.301, 0.5, 1] });
  // The renderer clears to whole steps of 255, so the backdrop has to be the same steps.
  assert.deepEqual(flat.day, [[77 / 255, 128 / 255, 1], [77 / 255, 128 / 255, 1]]);
  assert.equal(flat.dayFlat, true);
  const at = (t: number, s = flat) => fxNightSky({ t0: 5, fall: 2, tDawn: 1e9, rise: 1, sky: s as never }, t)!;
  assert.equal(at(0).ground, 1);
  assert.equal(at(5).ground, 1);
  assert.ok(at(6).ground! < 1 && at(6).ground! > 0.8);
  assert.ok(!("ground" in at(7)), "settled: the ordinary sky");
  for (const other of [sky({ sky: { top: [0, 0, 1], low: [1, 1, 1] } }), sky(null), sky({ color: [1, 0, 0] }, { "effects.0.sky.day": colors })]) {
    assert.ok(!("dayFlat" in other));
    assert.ok(!("ground" in at(0, other)));
  }
});

test("a point ahead that would be under the ground moves to where the lens sees the ground, and says so", { timeout: 1000 }, () => {
  const down = { x: 0, y: -0.6, z: 0.8 };
  const at = (change: Partial<WalkFacts>, effect: LookEffect = pattern, fit = {}) => {
    const result = fitLook(look(effect), { when: "held", ...fit }, { ...walk, gaze: () => down, ...change });
    return { from: (result.cues[0] as { from: number[] }).from, report: result.report.join("\n") };
  };
  // The lens is 2 m up and looks 5 m along the gaze: 1 m under a floor at 0, 1.25 m under one at 0.25.
  const buried = at({});
  assert.deepEqual(buried.from, [0, 5.333, 0.25]);
  assert.match(buried.report, /1\.25 m below the floor.*moved/i);
  const guessed = at({ floorIn: (_p, _x, _z, missing) => { missing?.(); return 0; } });
  assert.equal(guessed.from[2], 0);
  assert.match(guessed.report, /no floor map/i);
  const above = at({ focusAt: () => 2 });
  assert.deepEqual(above.from, [0, 4.6, 0.8]);
  assert.doesNotMatch(above.report, /below the floor/);
  // A floor above the lens cannot be right, so nothing is moved on its word.
  const wrong = at({ floorIn: () => 3 });
  assert.equal(wrong.from[2], -1);
  assert.match(wrong.report, /below the floor.*check/i);
  const subject = at({}, pattern, { subject: [1, 1, -2] });
  assert.deepEqual(subject.from, [1, 1, -2]);
  assert.match(subject.report, /subject.*2\.25 m below the floor/);
});

test("a point ahead stays within the walk's reach when the lens focuses far off at the start", { timeout: 1000 }, () => {
  const far = { ...walk, focusAt: (t: number) => t === 0 ? 300 : 5 };
  for (const from of ["ahead", "floor"] as const) {
    const result = fitLook(look({ ...pattern, from } as LookEffect), { when: "held" }, far);
    assert.equal((result.cues[0] as { from: number[] }).from[1], 23, "4 times the 5 m view, from z = 3");
    assert.match(result.report.join("\n"), /300 m away.*20 m/);
  }
  const lens = fitLook(look({ ...pattern, from: "lens" } as LookEffect), { when: "held" }, far);
  assert.doesNotMatch(lens.report.join("\n"), /300 m away/);
});
