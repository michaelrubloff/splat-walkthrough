import { test } from "node:test";
import assert from "node:assert/strict";
import { shownFilm, shownIndex, switchLook, latestLook } from "../src/page/lookPreview.ts";
import { applyItemValues, filmChangeFor } from "../src/page/liveValues.ts";
import { createResizeQueue } from "../src/page/resizeQueue.ts";
import type { FilmDoc } from "../src/film-types.ts";

const opts = { timeout: 3000 };
const pattern = (radius: number) => ({ kind: "pattern", settings: { radius } });
const film = { fxKey: "film", sceneKey: "s", viewKey: "v", background: null,
  values: { effects: [{ look: "old" }, {}] }, track: { fx: { items: [pattern(10), pattern(20)] } },
  looks: [{ id: "blue", fxKey: "look", background: { color: [0, 0, 1] }, fx: { items: [pattern(20), pattern(30)] } }],
} as unknown as FilmDoc;

test("events and refused edits restore shown uniforms, drags skip removed entries, edits swap", opts, () => {
  assert.equal(shownFilm(film, null), film);
  const shown = shownFilm(film, "blue");
  const target = structuredClone(shown.track.fx!.items);
  for (const incoming of [structuredClone(film), film]) {
    Object.assign(target[1], pattern(99));
    applyItemValues(target, shownFilm(incoming, "blue").track.fx!.items);
    assert.deepEqual(target[1], pattern(30));
  }
  assert.equal(shownIndex(film, "blue", 0), undefined);
  assert.equal(shownIndex(film, "blue", 1), 0);
  assert.equal(shownIndex(film, null, 1), 1);
  const edit = structuredClone(film);
  edit.looks![0].fxKey = "edited";
  const next = shownFilm(edit, "blue");
  assert.equal(filmChangeFor({ ...shown, bundleHash: "b" }, { ...next, bundleHash: "b" },
    { swap: true, resize: true, remount: true, hasGraphics: false }), "swap");
  assert.equal(film.background, null);
  assert.equal(film.fxKey, "film");
});

test("only the last queued look executes", opts, async () => {
  const seen: (string | null)[] = [];
  const run = latestLook(createResizeQueue(), async id => { seen.push(id); });
  await Promise.all([run("first"), run(null), run("last")]);
  assert.deepEqual(seen, ["last"]);
});

test("swap precedes background, morph remounts, rollback reloads only on double failure", opts, async () => {
  const calls: string[] = [];
  let fail = 0;
  const apply = (morph = false) => switchLook("blue", {
    select: id => { calls.push(id ?? "film"); return morph; },
    swap: async () => { calls.push("swap"); },
    background: async () => { calls.push("background"); if (fail-- > 0) throw Error("bad"); },
    remount: async () => { calls.push("mount"); },
    reload: () => { calls.push("reload"); },
  });
  await apply();
  await apply(true);
  assert.deepEqual(calls.splice(0), ["blue", "swap", "background", "blue", "mount"]);
  fail = 1;
  await assert.rejects(apply(), /bad/);
  assert.deepEqual(calls.splice(0), ["blue", "swap", "background", "film", "swap", "background"]);
  fail = 2;
  await assert.rejects(apply(), /bad/);
  assert.equal(calls.at(-1), "reload");
});

test("agent still captions name the preview and keep ordinary captions unchanged", opts, async () => {
  const { stillCaption } = await import("../mcp/tools.mts");
  assert.equal(stillCaption("Still", { t: 1 }), "Still at 1 s.");
  assert.equal(stillCaption("Still", { t: 1, look: "blue-night" }), "Still at 1 s. Previewing look blue-night.");
  assert.match(stillCaption("Still", { t: 1, look: "none" }), /without its look/);
});

test("page event, refused write, drag and saved session read the correct side of a preview", { timeout: 10000 }, async () => {
  const { default: ts } = await import("typescript");
  const { runInNewContext } = await import("node:vm");
  const { readFileSync } = await import("node:fs");
  const { createSwitches } = await import("../src/page/switches.ts");
  const live = await import("../src/page/liveValues.ts");
  const source = readFileSync(new URL("../src/page/main.ts", import.meta.url), "utf8");
  const file = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest);
  const names = ["drawableBackground", "applyFilmEvent", "changeFor", "liveField", "changeField", "saveSessionAndReload"];
  const code = file.statements.filter(s => ts.isVariableStatement(s) &&
    s.declarationList.declarations.some(d => names.includes(d.name.getText(file)))).map(s => s.getText(file)).join("\n");
  const js = ts.transpileModule(code + "\nObject.assign(api, {" + names.join(",") + "});", {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const incoming = structuredClone(film);
  incoming.track.frames = [];
  incoming.supports = { background: true };
  incoming.looks![0].fxWindows = [[1, 2]];
  const s = createSwitches("radix", film, { storage: null, startSize: "1080p", view: () => null,
    unavailable: () => false, save: async () => film, saved() {}, changed() {}, remount: async () => {} })!;
  s.setLook("blue");
  const state = { ...film, bundleHash: "b", ready: true, playing: false };
  const copies: unknown[] = [], indices: number[] = [], decisions: unknown[] = [];
  let saved: Record<string, unknown> = {};
  const api: Record<string, (...args: unknown[]) => unknown> = {};
  const noop = () => {};
  const player = { state: () => ({}), setFrames() { throw Error("end of engine update"); } };
  runInNewContext(js, { ...live, shownIndex, api, film, state, switches: s, currentFilmEvent: () => true,
    fetchFilm: () => incoming, player, view: { canSwapFx: true, setFilm: noop, swapFx: noop,
      applyValues: (items: unknown) => copies.push(items), setLiveValue: (i: number) => indices.push(i) },
    timing: { decision: (_: unknown, action: unknown, windows: unknown) => decisions.push([action, windows]) },
    fatalError: null, reloading: false, ownChain: null, chainAfterFilm: noop, library: { refresh: noop },
    drawInFlight: false, currentDrawPromise: null, pendingOwnSave: null, drainPendingExact: noop,
    bgView: { setSupportsBackground: noop }, canDrawSky: noop, literalOf: JSON.stringify, sameBackground: () => true,
    describeChange: noop, fieldOps: noop, writeFilm: () => false, redrawCurrentFrame: async () => {}, showError: noop,
    timeline: { info: () => ({}) }, scanCache: null, muted: false, lookMode: "final", hasKeeper: false,
    SESSION_KEY: "key", cloneBackground: structuredClone, window: { location: { reload: noop },
      sessionStorage: { setItem: (_: string, text: string) => { saved = JSON.parse(text); } } },
  }, { timeout: 2000 });
  for (const index of [0, 1]) api.liveField({ ref: { list: "EFFECTS", index } }, { path: ["radius"] }, 3);
  assert.deepEqual(indices, [0]);
  await api.changeField({}, {}, 2);
  for (const key of ["look", "changed"]) {
    incoming.looks![0].fxKey = key;
    await assert.rejects(api.applyFilmEvent(state) as Promise<void>, /end of engine update/);
    incoming.looks = structuredClone(incoming.looks);
  }
  assert.deepEqual(copies, Array(3).fill(film.looks![0].fx!.items));
  api.saveSessionAndReload();
  assert.equal(saved.look, "final");
  assert.equal(saved.background, null);
  assert.deepEqual(decisions, [["none", [[1, 2]]], ["swap", [[1, 2]]]]);
});

async function pageFunctions(names: string[], context: Record<string, unknown>) {
  const { default: ts } = await import("typescript");
  const { runInNewContext } = await import("node:vm");
  const { readFileSync } = await import("node:fs");
  const file = ts.createSourceFile("main.ts", readFileSync(new URL("../src/page/main.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest);
  const code = file.statements.filter(s => ts.isVariableStatement(s) &&
    s.declarationList.declarations.some(d => names.includes(d.name.getText(file)))).map(s => s.getText(file)).join("\n");
  const js = ts.transpileModule(code + "\nObject.assign(api, {" + names.join(",") + "});", {
    compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const api: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  runInNewContext(js, { api, ...context }, { timeout: 2000 });
  return api;
}

test("the page refuses an unknown or broken look before it touches the picture, and never asks for a sky it cannot draw",
  { timeout: 10000 }, async () => {
  const { createSwitches } = await import("../src/page/switches.ts");
  const sky = { sky: { top: [0, 0, 1], low: [1, 1, 1] } };
  const doc = structuredClone(film);
  doc.supports = { background: true, sky: false };
  doc.looks!.push({ id: "dusk", fxKey: "dusk", fx: doc.looks![0].fx, background: sky } as never,
    { id: "broken", problem: "Look broken: unknown field" } as never);
  const switches = createSwitches("radix", doc, { storage: null, startSize: "1080p", view: () => null,
    unavailable: () => false, save: async () => doc, saved() {}, changed() {}, remount: async () => {} })!;
  const calls: unknown[] = [];
  const noop = () => {};
  const context = { film: doc, switches, state: { ready: true, background: sky }, initPromise: Promise.resolve(),
    latestLook, switchLook, shownFilm, scanQueue: createResizeQueue(), scanReleasing: false, reloading: false,
    switchingLook: false, swapWaitingForDraw: false, currentDrawPromise: null, renderVersion: 0,
    view: { swapFx: async () => { calls.push("swap"); }, setBackground: async (bg: unknown) => { calls.push(bg); } },
    syncSwitches: noop, drainPendingExact: noop, redrawCurrentFrame: async () => {}, saveSessionAndReload: () => calls.push("reload") };
  const { tryLook } = await pageFunctions(["canDrawSky", "drawableBackground", "tryLook"], context);
  await tryLook("blue");
  assert.deepEqual(calls.splice(0), ["swap", { color: [0, 0, 1] }]);
  await assert.rejects(tryLook("nope"), /Unknown look/);
  await assert.rejects(tryLook("broken"), /unknown field/);
  assert.deepEqual(calls, []);
  assert.equal(switches.look, "blue");
  await tryLook("dusk");
  await tryLook(null);
  assert.deepEqual(calls, ["swap", null, "swap", null]);
  assert.equal(context.state.background, sky);
});

test("a background chosen during a preview is kept for the film and not drawn over the look", { timeout: 10000 }, async () => {
  const drawn: unknown[] = [], shown: unknown[] = [];
  const switches = { look: "blue" as string | null };
  const state: { background: unknown } = { background: null };
  const { applyBackground } = await pageFunctions(["applyBackground"], { switches, state, renderVersion: 0,
    requireReady: () => ({ view: { setBackground: async (bg: unknown) => { drawn.push(bg); } } }),
    parseBackground: (bg: unknown) => bg, cloneBackground: structuredClone,
    bgView: { setBackground: (bg: unknown) => shown.push(bg), setStatus() {} }, redrawCurrentFrame: async () => {} });
  const red = { color: [1, 0, 0] }, green = { color: [0, 1, 0] };
  await applyBackground(red, "choose");
  assert.deepEqual([drawn, state.background, shown], [[], red, [red]]);
  switches.look = null;
  await applyBackground(green, "choose");
  assert.deepEqual([drawn, state.background], [[green], green]);
});
