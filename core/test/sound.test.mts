/** Sounds for effects: which effect is heard, when, and in which place. The mix is tested in tools/tests/test_effectsound.py. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { DIRECTOR_FIXTURE, RADIX_FIXTURE, REVIEW_DIR, directorFixture, removeTempProject } from "../../review/test/helpers.mts";
import type { SoundCue } from "../src/sound.ts";
import type { SoundFilm } from "../src/soundState.ts";
import { FX_NEVER, type FxItem } from "../src/track.ts";

const root = join(import.meta.dirname, "../..");
const timeout = { timeout: 5000 };
// soundState.ts reads a film, and core has none: the director project's copy is core's, byte for byte (last test).
const home = await directorFixture();
after(() => removeTempProject(home));
const { resolveSounds } = (await import(pathToFileURL(join(home, "src/soundState.ts")).href)) as typeof import("../src/soundState.ts");

const p = [0, 0, 0];
const item = {
  dissolve: { kind: "dissolve", place: 0, t0: 1, tBack: FX_NEVER, anchor: p, speed: 4, reach: 10, minY: 0, edge: 0.7 },
  scan: { kind: "scan", place: 0, t0: 1, from: p, dir: p, speed: 12, reach: 150, depth: 4, low: p, high: p },
  unroll: { kind: "unroll", place: 0, t0: 1, from: p, dir: p, speed: 100, lead: 1, zone: 4, twist: 3, reach: 20 },
  ripple: { kind: "ripple", place: 0, t0: 1, anchor: p, speed: 3, amp: 0.2, wave: 2, life: 3.4 },
  night: { kind: "night", place: 0, t0: 1, fall: 2.5, tDawn: FX_NEVER, rise: 3, pick: null, stars: null, sky: null },
  snow: { kind: "snow", place: 0, t0: 1, grow: 4, tMelt: FX_NEVER, melt: 2, fog: 0, flakes: 1, box: p, ground: 0 },
  pattern: { kind: "pattern", place: 0, t0: 1, tBack: FX_NEVER, ramp: 2, mode: 1, center: p, settings: {} },
  morph: { kind: "morph", place: 0, to: 1, via: 0, t0: 4, dur: 3, mask: 0, style: 0, center: p, radius: 9, softness: 1 },
} as unknown as { [K in FxItem["kind"]]: Extract<FxItem, { kind: K }> };

const film = (items: FxItem[], more: Partial<SoundFilm> = {}): SoundFilm => ({
  fps: 30, frames: 600, items, labels: items.map((_, i) => `EFFECTS[${i}]`), authored: items.length,
  anchorTime: ([end, stop]: readonly [string, number], o: number) => (stop > 3 ? NaN : stop * 5 + (end === "dep" ? 2 : 0) + o),
  placeIndex: (at: number | string) => {
    const k = typeof at === "number" ? at : ["hall", "annex"].indexOf(at);
    if (k < 0 || k > 1) throw new Error(`unknown place ${at}`);
    return k;
  },
  ...more,
});
const all: SoundCue[] = [{ on: "effects" }];
const one = (it: FxItem, cues = all, more: Partial<SoundFilm> = {}) => resolveSounds(cues, film([it], more));

test("each kind has its own sound, as long as the effect takes, within its limits", timeout, () => {
  const rows: [FxItem, [string, string, number, number | null][]][] = [
    [item.dissolve, [["dissolve#0:start", "sweep", 1, 3.5]]],
    [{ ...item.dissolve, tBack: 9 }, [["dissolve#0:start", "sweep", 1, 3.5], ["dissolve#0:back", "arrive", 9, 11.5]]],
    [item.scan, [["scan#0:start", "sweep", 1, 5]]], // 12.5 s across, held to 4
    [item.unroll, [["unroll#0:start", "sweep", 1, 1.6]]], // 0.2 s, held to 0.6
    [item.ripple, [["ripple#0:start", "wave", 1, 4.4]]],
    [item.night, [["night#0:start", "fall", 1, 3.5]]],
    [{ ...item.night, tDawn: 10 }, [["night#0:start", "fall", 1, 3.5], ["night#0:back", "arrive", 10, 13]]],
    [item.snow, [["snow#0:start", "hush", 1, null]]],
    [{ ...item.snow, tMelt: 10 }, [["snow#0:start", "hush", 1, 12]]],
    [item.pattern, [["pattern#0:start", "arrive", 1, 3]]],
    [{ ...item.pattern, tBack: 9 }, [["pattern#0:start", "arrive", 1, 3], ["pattern#0:back", "arrive", 9, 11]]],
    [item.morph, [["morph#0:start", "arrive", 4, 7]]],
  ];
  for (const [it, want] of rows) {
    const { doc, notes } = one(it);
    assert.deepEqual(doc.cues.map(c => [c.key, c.sound, c.t0, c.t1]), want, it.kind);
    assert.deepEqual(notes, [], it.kind);
    for (const c of doc.cues) assert.equal("stays" in c, false);
  }
  const [melts] = one({ ...item.snow, tMelt: 10 }).doc.cues;
  assert.deepEqual([melts.steady, melts.rise, melts.fall], [true, 4, 2]);
  const [stays] = one(item.snow).doc.cues;
  assert.deepEqual([stays.rise, stays.fall], [4, 0]);
  assert.deepEqual(resolveSounds(all, film([item.snow])).doc, {
    format: "splat-walkthrough-sound", version: 1, fps: 30, frames: 600,
    cues: [{ key: "snow#0:start", from: "EFFECTS[0]", sound: "hush", steady: true, t0: 1, t1: null, rise: 4, fall: 0, gain: 0 }],
  });
});

test("a kind this engine has no sound for is a note, not an error", timeout, () => {
  const fog: FxItem = { kind: "fog", place: 0, t0: 1, grow: 1, tClear: FX_NEVER, clearS: 1, amount: 1, reach: 60,
    low: 0.5, top: 1.8, drift: 0, halo: 0.3, ground: 0, u: [1, 0] };
  for (const cues of [all, [{ on: "fog" }] satisfies SoundCue[]]) {
    const result = one(fog, cues);
    assert.deepEqual(result.doc.cues, []);
    assert.match(result.notes.join(), /EFFECTS\[0\] \(fog\).*no sound/);
  }
  const { doc, notes } = one({ kind: "later", place: 0, t0: 1 } as unknown as FxItem);
  assert.deepEqual(doc.cues, []);
  assert.match(notes.join(), /EFFECTS\[0\] \(later\).*no sound/);
});

test("a kind's rule beats effects, the later rule wins, and nth picks one", timeout, () => {
  const items = [item.ripple, item.snow, { ...item.ripple, t0: 6 }];
  const said = (cues: SoundCue[]) => resolveSounds(cues, film(items)).doc.cues.map(c => [c.key, c.sound, c.t0, c.gain]);
  assert.deepEqual(said([{ on: "ripple", gain: -3 }, { on: "effects", gain: 2 }]),
    [["ripple#0:start", "wave", 1, -3], ["snow#0:start", "hush", 1, 2], ["ripple#1:start", "wave", 6, -3]]);
  assert.deepEqual(said([{ on: "effects" }, { on: "ripple", nth: 1, sound: "none" }]),
    [["ripple#0:start", "wave", 1, 0], ["snow#0:start", "hush", 1, 0]]);
  assert.deepEqual(said([{ on: "ripple", nth: 1, gain: 1 }, { on: "ripple", sound: "arrive", offset: -0.5 }]),
    [["ripple#0:start", "arrive", 0.5, 0], ["ripple#1:start", "arrive", 5.5, 0]]);
  assert.deepEqual(said([{ on: "effects", gain: 1 }, { on: "effects", gain: 4 }]).map(c => c[3]), [4, 4, 4]);
  // a graphic's companion effect is not the film's to hear
  assert.equal(resolveSounds(all, film(items, { authored: 2 })).doc.cues.length, 2);
  const none = resolveSounds([{ on: "night" }, { on: "ripple", nth: 2 }, { on: "effects" }], film(items));
  assert.equal(none.doc.cues.length, 3);
  assert.match(none.notes.join("\n"), /SOUNDS\[0\].*night.*\n.*SOUNDS\[1\].*ripple/);
});

test("a steady sound on an effect that passes once ends with it", timeout, () => {
  const [c] = one(item.ripple, [{ on: "ripple", sound: "wind" }]).doc.cues;
  assert.deepEqual([c.steady, c.t0, c.t1], [true, 1, 4.4]);
  assert.ok(c.rise! > 0 && c.fall! > 0 && c.rise! + c.fall! <= 3.4);
  const night = one({ ...item.night, tDawn: 10 }, [{ on: "night", sound: "wind" }]).doc.cues;
  assert.deepEqual(night.map(n => [n.key, n.t0, n.t1, n.rise, n.fall]), [["night#0:start", 1, 13, 2.5, 3]]);
});

test("a steady sound lasts as long as a long effect, past the limits of a passing one", timeout, () => {
  const wind = (it: Exclude<FxItem, { kind: "formation" }>) => one(it, [{ on: it.kind, sound: "wind" }]).doc.cues.map(c => [c.t0, c.t1, c.rise, c.fall]);
  assert.deepEqual(wind({ ...item.ripple, life: 12 }), [[1, 13, 4, 4]]);
  assert.deepEqual(wind(item.scan), [[1, 13.5, 4.1667, 4.1667]]);
  assert.deepEqual(wind({ ...item.unroll, speed: 2 }), [[1, 11, 3.3333, 3.3333]]);
  assert.deepEqual(wind({ ...item.morph, dur: 9 }), [[4, 13, 3, 3]]);
  assert.deepEqual(wind({ ...item.night, fall: 8, tDawn: 10, rise: 9 }), [[1, 19, 8, 9]]);
  assert.deepEqual(wind({ ...item.dissolve, speed: 1, tBack: 9 }), [[1, 19, 10, 10]]);
  assert.deepEqual(wind({ ...item.pattern, ramp: 8, tBack: 10 }), [[1, 18, 8, 8]]);
  // the same effects' passing sounds keep their limits, and a very slow effect still gives a file the mixers take
  assert.deepEqual(one({ ...item.ripple, life: 12 }).doc.cues.map(c => c.t1), [7]);
  assert.deepEqual(one({ ...item.night, fall: 8 }).doc.cues.map(c => c.t1), [7]);
  assert.ok((wind({ ...item.scan, speed: 0.01, reach: 1e6 })[0][1] as number) < 1e5);
});

test("free cues play at a moment of the walk", timeout, () => {
  const { doc } = resolveSounds([{ at: { a: ["arr", 1], o: 0.5 }, sound: "wind", lasts: 6, gain: -2 }, { at: 3, sound: "arrive" },
    { at: 4, sound: "hush" }], film([]));
  assert.deepEqual(doc.cues.map(c => [c.key, c.from, c.sound, c.steady, c.t0, c.t1, c.gain]), [
    ["at#0", "SOUNDS[0]", "wind", true, 5.5, 11.5, -2], ["at#1", "SOUNDS[1]", "arrive", false, 3, 5, 0], ["at#2", "SOUNDS[2]", "hush", true, 4, null, 0]]);
});

test("what cannot be seen arriving is not heard arriving", timeout, () => {
  const held = one({ ...item.night, t0: -5, fall: 2.5 });
  assert.deepEqual(held.doc.cues, []);
  assert.match(held.notes.join(), /EFFECTS\[0\].*before the film/);
  assert.deepEqual(one({ ...item.snow, t0: -8 }).doc.cues.map(c => [c.t0, c.t1]), [[-8, null]]);
  assert.match(one({ ...item.snow, t0: -8, tMelt: -4 }).notes.join(), /before the film/);
  for (const it of [{ ...item.ripple, t0: 20 }, { ...item.snow, t0: 25 }]) {
    const late = one(it);
    assert.deepEqual(late.doc.cues, []);
    assert.match(late.notes.join(), /after the walk/);
  }
  // an offset does not make the arrival of an effect that was already on heard
  assert.deepEqual(one({ ...item.night, t0: -3 }, [{ on: "night", offset: 5 }]).doc.cues, []);
  // still seen going, so still heard going
  assert.deepEqual(one({ ...item.night, t0: -5, tDawn: 6 }).doc.cues.map(c => c.key), ["night#0:back"]);
});

test("a sound moved to just before the film is cut at its start, not dropped", timeout, () => {
  const early = (t0: number, offset: number, more: Partial<SoundFilm> = {}) =>
    one({ ...item.night, t0, fall: 4 }, [{ on: "night", offset }], more);
  assert.deepEqual(early(0.2, -0.5).doc.cues.map(c => [c.t0, c.t1]), [[-0.3, 3.7]]);
  assert.deepEqual(early(0.2, -0.5).notes, []);
  assert.deepEqual(early(0.2, -4.2).doc.cues, []); // over before the first frame
  assert.match(early(0.2, -4.2).notes.join(), /before the film/);
  assert.deepEqual(resolveSounds([{ at: -0.5, sound: "arrive" }], film([])).doc.cues.map(c => [c.t0, c.t1]), [[-0.5, 1.5]]);
  // in a film of several places the first frame's place decides
  assert.deepEqual(early(0.2, -0.5, { places: Array(600).fill(0) }).doc.cues[0].stays, [[0, null]]);
  assert.match(early(0.2, -0.5, { places: Array(600).fill(1) }).notes.join(), /another place/);
});

test("a mistake names its entry", timeout, () => {
  const bad: [unknown, RegExp][] = [
    [{ on: "thunder" }, /unknown kind "thunder".*snow/], [{ on: "snow", sound: "boom" }, /unknown sound "boom".*hush/],
    [{ on: "snow", volume: 1 }, /unknown field volume/], [{ on: "effects", nth: 1 }, /unknown field nth/],
    [{ on: "snow", nth: -1 }, /nth/], [{ on: "snow", nth: 0.5 }, /nth/], [{ on: "snow", gain: 12.1 }, /gain.*-24 to 12/],
    [{ on: "snow", gain: NaN }, /gain/], [{ on: "snow", gain: "3" }, /gain/], [{ on: "snow", offset: -6 }, /offset.*-5 to 5/],
    [{ at: 1, sound: "none" }, /unknown sound "none"/], [{ at: 1 }, /sound/], [{ at: 1, sound: "wind", lasts: 0 }, /lasts.*0.1 to 600/],
    [{ at: { a: ["arr", 9], o: 0 }, sound: "wind" }, /moment/], [{ at: "soon", sound: "wind" }, /moment/], [{ at: null, sound: "wind" }, /moment/],
    [{ at: 1, on: "snow", sound: "wind" }, /unknown field/], [{ at: 1, sound: "wind", place: "attic" }, /attic/],
    [{ gain: 1 }, /on or at/], [null, /on or at/], ["snow", /on or at/], [{ on: "constructor" }, /unknown kind/], [{ on: "snow", sound: "toString" }, /unknown sound/],
  ];
  for (const [cue, why] of bad) {
    assert.throws(() => resolveSounds([{ on: "effects" }, cue as SoundCue], film([item.snow])), (e: Error) => {
      assert.match(e.message, /^src\/blocking\.ts SOUNDS\[1\]/);
      assert.match(e.message, why);
      return true;
    }, JSON.stringify(cue));
  }
  assert.throws(() => resolveSounds({} as SoundCue[], film([])), /SOUNDS must be a list/);
  assert.throws(() => resolveSounds(Array(257).fill({ at: 1, sound: "arrive" }), film([])), /256/);
});

test("in a film of several places a sound stays in its place", timeout, () => {
  const places = [...Array(180).fill(0), ...Array(300).fill(1), ...Array(120).fill(0)]; // 0..6 s, 6..16 s, 16..20 s
  const two = (it: FxItem, cues = all) => one(it, cues, { places });
  assert.deepEqual(two(item.snow).doc.cues[0].stays, [[0, 6], [16, null]]);
  assert.deepEqual(two({ ...item.snow, place: 1 }).doc.cues[0].stays, [[6, 16]]);
  assert.deepEqual(two(item.morph).doc.cues[0].stays, [[0, null]]);
  assert.deepEqual(two({ ...item.ripple, t0: 5 }).doc.cues[0].stays, [[0, 6], [16, null]]);
  const away = two({ ...item.ripple, t0: 7 });
  assert.deepEqual(away.doc.cues, []);
  assert.match(away.notes.join(), /EFFECTS\[0\].*another place/);
  const free = two(item.snow, [{ at: 7, sound: "arrive" }, { at: 7, sound: "arrive", place: "annex" }, { at: 7, sound: "arrive", place: 0 }]);
  assert.deepEqual(free.doc.cues.map(c => c.stays), [undefined, [[6, 16]]]);
  assert.match(free.notes.join(), /SOUNDS\[2\].*another place/);
  const never = one(item.snow, all, { places: Array(600).fill(1) });
  assert.deepEqual(never.doc.cues, []);
  assert.match(never.notes.join(), /another place/);
});

async function project(t: TestContext) {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const file = join(dir, "src/blocking.ts"), full = readFileSync(file, "utf8");
  const out = (f: string) => join(dir, "tools/out", f);
  const run = (status = 0) => {
    const r = spawnSync(process.execPath, ["scripts/export-timeline.mts"], { cwd: dir, encoding: "utf8", timeout: 20000 });
    assert.equal(r.status, status, r.stderr + r.stdout);
    return r;
  };
  const sounds = (list?: string) => writeFileSync(file, list === undefined ? full : `${full}\nexport const SOUNDS = ${list};\n`);
  const walk = () => ["timeline.json", "places.json"].map(f => readFileSync(out(f), "utf8"));
  return { out, run, sounds, walk };
}

test("the export writes sound.json only for a film with cues, and the walk's files never change", { timeout: 90000 }, async t => {
  const { out, run, sounds, walk } = await project(t);
  const plain = run().stdout, before = walk();
  assert.equal(existsSync(out("sound.json")), false);
  sounds('[{ on: "effects" }, { at: 9, sound: "wind", place: 1 }]');
  const said = run().stdout;
  assert.ok(said.startsWith(plain), said);
  assert.deepEqual(walk(), before);
  const doc = JSON.parse(readFileSync(out("sound.json"), "utf8"));
  assert.deepEqual(doc.cues.map((c: { key: string }) => c.key),
    ["dissolve#0:start", "dissolve#0:back", "ripple#0:start", "pattern#0:start", "pattern#0:back", "at#0"]); // not the sign's ripple
  assert.equal(doc.frames, JSON.parse(before[0]).frames);
  const [[a, b]] = doc.cues[0].stays; // the hall, up to the crossing
  assert.ok(a === 0 && Math.abs(b - 8.28) < 0.1, `${b}`);
  assert.deepEqual(doc.cues.at(-1).stays, [[b, null]]);
  sounds("[]");
  assert.equal(run().stdout, plain);
  assert.equal(existsSync(out("sound.json")), false);
  assert.deepEqual(walk(), before);
});

test("a mistake in SOUNDS stops with the entry named, after the walk is written", { timeout: 60000 }, async t => {
  const { out, run, sounds, walk } = await project(t);
  sounds('[{ on: "snow" }]'); // matches nothing: a note, and an empty list for the mixers
  assert.match(run().stdout, /SOUNDS\[0\].*snow/);
  assert.deepEqual(JSON.parse(readFileSync(out("sound.json"), "utf8")).cues, []);
  const before = walk();
  rmSync(out("timeline.json"));
  sounds('[{ on: "effects" }, { on: "ripple", gain: 40 }]');
  assert.match(run(1).stderr, /^src\/blocking\.ts SOUNDS\[1\].*gain/m);
  assert.equal(existsSync(out("sound.json")), false);
  assert.deepEqual(walk(), before);
});

test("nothing that draws imports the sound code", { timeout: 30000 }, async t => {
  const { build } = createRequire(join(REVIEW_DIR, "package.json"))("esbuild") as typeof import("esbuild");
  for (const [adapter, entry] of Object.entries({ remotion: "src/index.ts", hyperframes: "src/hf/app.ts", playcanvas: "src/pc/app.ts" })) {
    const dir = mkdtempSync(join(tmpdir(), "sound-bundle-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const part of ["core", "adapters/" + adapter]) for (const name of ["src", "package.json"]) {
      if (existsSync(join(root, part, name))) cpSync(join(root, part, name), join(dir, name), { recursive: true });
    }
    mkdirSync(join(dir, "src/generated"), { recursive: true });
    for (const name of ["scene.json", "generated"]) cpSync(join(RADIX_FIXTURE, "src", name), join(dir, "src", name), { recursive: true });
    const { metafile } = await build({ entryPoints: [join(dir, entry)], bundle: true, write: false, outdir: join(dir, "o"), metafile: true,
      format: "esm", jsx: "automatic", packages: "external", loader: { ".woff2": "dataurl" }, logLevel: "silent" });
    const inputs = Object.keys(metafile.inputs);
    assert.ok(inputs.some(f => /blocking\.ts$/.test(f)), adapter);
    assert.deepEqual(inputs.filter(f => /sound(State)?\.ts$/.test(f)), [], adapter);
  }
  const review = join(REVIEW_DIR, "src");
  for (const f of readdirSync(review, { recursive: true, encoding: "utf8" })) {
    if (/\.m?tsx?$/.test(f)) assert.doesNotMatch(readFileSync(join(review, f), "utf8"), /soundState/, f);
  }
});

test("sound files in director-room match core byte for byte", timeout, () => {
  for (const f of ["src/sound.ts", "src/soundState.ts", "scripts/export-timeline.mts",
    "tools/effectsound.py", "tools/mixbed.py", "tools/mixvo.py", "TOOLS.md"]) {
    const source = readFileSync(join(root, "core", f));
    assert.ok(existsSync(join(DIRECTOR_FIXTURE, f)) && source.equals(readFileSync(join(DIRECTOR_FIXTURE, f))), `Sync director-room/${f} from core/${f}`);
  }
});
