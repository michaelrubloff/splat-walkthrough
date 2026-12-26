import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import type { FilmDoc } from "../src/film-types.ts";
import { pictureRunner } from "../src/page/compare/compareView.ts";

test("a fast drag ends at the latest cut and cannot skip a pending seek", { timeout: 10_000 }, async () => {
  const log: string[] = [];
  const runner = pictureRunner({
    async draw(f, _, cut) { log.push(f + "/" + cut.at); },
    async recut(cut) { log.push("cut/" + cut.at); },
  });
  await Promise.all([runner(0, 0), runner(1, 0.1), runner(1, 0.2), runner(1, 0.3)]);
  await Promise.all([runner(1, 0.4), runner(1, 0.5), runner(1, 0.6)]);
  assert.deepEqual(log, ["0/0", "1/0.3", "cut/0.4", "cut/0.6"]);
});

test("the injected view serializes comparison, checks allocation and never requests light at 4K", { timeout: 10000 }, async t => {
  const stub = `
    export const ENGINE_KIND = "radix", reviewOptics = {}, GFX = { items: [{}] };
    export const needsFit = () => true, buildGfx = null, resolveGfx = null;
    export const createEngine = ({ host, fit, fx }) => {
      host.push([fit, fx]);
      return { gpu: { backend: "webgpu" }, renderer: { domElement: { style: {}, remove() {} } } };
    };
    export const renderFrame = async () => {};
    export const checkAllocation = async (_, draw) => { globalThis.window.log.push("check"); await draw(); };
    export const useLiveLight = () => { throw Error("light mode requested"); };
    export const createRadixResize = () => ({
      draw: (_, __, light, draw) => { if (light) throw Error("light mode"); return draw(); },
      dispose() {}
    });
  `;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (!specifier.startsWith("@project/") && specifier !== "./radixResize.ts") return next(specifier, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stub) };
  } });
  t.after(() => hooks.deregister());
  const log: unknown[] = [];
  Object.defineProperty(globalThis, "window", { configurable: true, value: { log, location: { search: "" }, setTimeout } });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  const { createView } = await import("../src/page/view.ts");
  const doc = { background: null, track: { fps: 30, frames: [{ frame: 0 }], fx: { items: [] } } } as unknown as FilmDoc;
  const view = await createView(log as never, doc, [3840, 2160], () => true, {
    exactOnly: true, compare: { createComparison: () => ({
      draws: 0, async draw() { log.push("draw"); }, async recut() { log.push("cut"); },
      async replace(i) { log.push(i); }, dispose() { log.push("dispose"); },
    }) },
  });
  try {
    await view.drawLive(0, "final");
    const c = view.compare!;
    const cut = { kind: "swipe" as const, at: 0.5 };
    const a = { id: "film", label: "Film", background: null };
    await c.set([a, { ...a, id: "b" }]);
    await Promise.all([c.draw(0, "final", cut), c.recut(cut), c.set([a, { ...a, id: "c" }])]);
  } finally { await view.dispose(); }
  assert.deepEqual(log.filter(item => item !== "check"), [[false, undefined], "draw", "cut", 1, "dispose"]);
  assert.ok(log.indexOf("check") > 0 && log.indexOf("check") < log.indexOf("draw"));
});

test("a failed second version keeps A visible and lets the user choose another look", { timeout: 10000 }, async t => {
  const draws: string[][] = [];
  const doc = { background: null, track: { fps: 30, frames: [{ frame: 0 }] },
    looks: ["first-snow", "blue-night"].map(id => ({ id, name: id, background: null })) };
  const elements = new Map<string, Record<string, unknown>>();
  function element(id: string) {
    if (!elements.has(id)) elements.set(id, { style: { setProperty() {} }, dataset: {}, replaceChildren() {} });
    return elements.get(id)!;
  }
  let hide!: () => void;
  const env = {
    window: { location: { search: "" }, doc, draws, setTimeout, addEventListener: (_: string, fn: () => void) => { hide = fn; } },
    history: { replaceState() {} }, location: { search: "" }, document: { getElementById: element },
    cancelAnimationFrame() {}, Option: class {}, EventSource: class { close() {} },
  };
  for (const [name, value] of Object.entries(env)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else Reflect.deleteProperty(globalThis, name); });
  }
  const stub = `
    export const ENGINE_KIND = "radix", createComparison = () => {};
    export const fetchState = async () => ({}), fetchFilm = async () => window.doc, scanWorkerOptions = () => {};
    export const createView = async () => {
      let ids;
      return { dispose() {}, compare: {
        async set(defs) { ids = defs.map(d => d.id); },
        async draw() { if (ids.includes("first-snow")) throw Error("out of memory"); window.draws.push(ids); },
        async recut() {}
      }};
    };
  `;
  const hook = registerHooks({ resolve(name, context, next) {
    if (!name.startsWith("@project/") && name !== "../api.ts" && name !== "../view.ts") return next(name, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stub) };
  } });
  t.after(() => hook.deregister());
  try {
    await import("../src/page/compare/main.ts");
    await new Promise(resolve => setImmediate(resolve));
    await window.__compare.ready;
    assert.deepEqual(draws, [["film"]]);
    assert.equal(element("line").hidden, true);
    assert.equal(element("b").hidden, false);
    element("b").value = "blue-night";
    (element("b").onchange as () => void)();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(draws.at(-1), ["film", "blue-night"]);
    assert.equal(window.__compare.state().error, null);
  } finally { hide?.(); }
});

test("a newer drag inherits a queued forced draw even while a draw is in flight", { timeout: 10_000 }, async () => {
  const log: string[] = [];
  const run = pictureRunner({
    async draw(_, __, cut) { log.push("draw/" + cut.at); },
    async recut(cut) { log.push("cut/" + cut.at); },
  });
  await Promise.all([run(0, 0.1), run(0, 0.2, true), run(0, 0.3)]);
  await run(0, 0.4);
  assert.deepEqual(log, ["draw/0.1", "draw/0.3", "cut/0.4"]);
});

const flush = () => new Promise(resolve => setImmediate(resolve));
let mount = 0;
async function comparePage(t: import("node:test").TestContext, failure?: { stage: "open" | "draw" | "set"; cause: Error },
  { search = "", looks = [{ id: "snow", name: "Snow", background: null }] as object[], fx = undefined as object | undefined, engine = {} } = {}) {
  const doc = { background: null, track: { fps: 30, frames: Array.from({ length: 120 }, (_, frame) => ({ frame })), fx },
    looks };
  const nodes = new Map<string, HTMLElement>();
  function element(id: string) {
    if (!nodes.has(id)) nodes.set(id, { style: { setProperty() {} }, dataset: {}, replaceChildren() {} } as unknown as HTMLElement);
    return nodes.get(id)!;
  }
  const log: string[] = [];
  let valid = false;
  const view = { ...engine, dispose() {}, setFilm() {}, compare: {
    gpuBytes() { return null; },
    async set() {
      valid = false;
      if (failure?.stage === "set") throw failure.cause;
    },
    async draw() {
      if (failure?.stage === "draw") throw failure.cause;
      valid = true;
      log.push("draw");
    },
    async recut() {
      if (!valid) throw Error("No picture");
      log.push("cut");
    },
  } };
  const page = { search, reloads: 0, reload() { page.reloads++; } };
  let stream!: EventSource, hide: (() => void) | undefined;
  t.after(() => hide?.());
  const errors: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { errors.push(...args); });
  const env = {
    window: { doc, location: { search: "" }, setTimeout, addEventListener: (_: string, fn: () => void) => { hide = fn; },
      openView: async () => {
        if (failure?.stage === "open") throw failure.cause;
        return view;
      } },
    history: { replaceState: (_: unknown, __: string, url: string) => { page.search = url; } },
    location: page, document: { getElementById: element },
    cancelAnimationFrame() {}, Option: class {}, HTMLSelectElement: class {},
    EventSource: class { constructor() { stream = this as unknown as EventSource; } close() {} },
  };
  for (const [name, value] of Object.entries(env)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else Reflect.deleteProperty(globalThis, name); });
  }
  const stub = `
    export const ENGINE_KIND = "radix", createComparison = () => {};
    export const fetchState = async () => ({}), fetchFilm = async () => structuredClone(window.doc), scanWorkerOptions = () => {};
    export const createView = () => window.openView();
  `;
  const hook = registerHooks({ resolve(name, context, next) {
    if (!name.startsWith("@project/") && name !== "../api.ts" && name !== "../view.ts") return next(name, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stub) };
  } });
  t.after(() => hook.deregister());
  await import(new URL("../src/page/compare/main.ts?mount=" + ++mount, import.meta.url).href);
  await flush();
  const emit = (type: string) => stream.onmessage!({ data: JSON.stringify({ type }) } as MessageEvent);
  return { element, emit, errors, api: window.__compare, log, doc, page };
}

const pageOptions = { timeout: 10_000 };
test("a drag immediately after set draws the rebuilt pair before trying a recut", pageOptions, async t => {
  const { api, log } = await comparePage(t);
  await Promise.all([api.setVersions("film", "snow"), api.setCut(0.7)]);
  assert.equal(api.state().error, null);
  assert.equal(api.state().b, "snow");
  assert.equal(log[1], "draw");
  assert.equal(api.state().at, 0.7);
});

for (const [stage, reason, help] of [
  ["open", "plyStream: HTTP 404 loading scan.ply", /scan/i],
  ["draw", "Shader compilation failed", /shader/i],
  ["set", "Invalid effect", /effect|look/i],
] as const) {
  test(stage + " logs the original error and gives specific help without blaming memory", pageOptions, async t => {
    const cause = Error(reason);
    const { errors, element, api } = await comparePage(t, { stage, cause });
    const text = element("message").textContent!;
    assert.doesNotMatch(text, /memory|close the review tab/i);
    assert.match(text, help);
    assert.ok(errors.includes(cause));
    if (stage !== "open") assert.equal(api.state().b, "snow");
  });
}

test("recuts do not count as pictures in the playback rate", pageOptions, async t => {
  const { api } = await comparePage(t);
  const before = api.stats().pictures;
  await api.setCut(0.2);
  await api.setCut(0.3);
  await api.seek(1);
  assert.equal(api.stats().pictures, before + 1);
});

test("undoing a broken save clears the warning even if choices are identical", pageOptions, async t => {
  const { element, emit } = await comparePage(t);
  const message = element("message");
  const before = message.textContent;
  emit("error");
  assert.match(message.textContent!, /fix the film/i);
  emit("film");
  await flush();
  assert.equal(message.textContent, before);
});

test("the divider is a named, focusable slider", pageOptions, async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../src/page/compare/index.html", import.meta.url), "utf8");
  const line = html.match(/<[^>]*id="line"[^>]*>/)![0];
  for (const attribute of [/role="slider"/, /tabindex="0"/, /aria-label="[^"]+"/, /aria-valuenow="50"/]) {
    assert.match(line, attribute);
  }
});

test("focused slider keys update the announced percentage without seeking", pageOptions, async t => {
  const { element, api } = await comparePage(t);
  const line = element("line");
  for (const [key, value] of [["ArrowLeft", 49], ["ArrowUp", 50], ["End", 100], ["ArrowDown", 99],
    ["Home", 0], ["ArrowRight", 1], ["]", 2], ["[", 1]] as const) {
    let handled = false;
    window.onkeydown!({ key, target: line, preventDefault() { handled = true; } } as unknown as KeyboardEvent);
    await flush();
    assert.ok(handled);
    assert.equal(api.state().frame, 0);
    assert.equal(api.state().at, value / 100);
    assert.equal(line.ariaValueNow, String(value));
  }
});

const snow = { id: "snow", name: "Snow", background: null };
const broken = { ...snow, problem: 'unknown value "blizzard". Choose dissolve or scan.' };

test("a broken look shows its cause as plain text and logs it", pageOptions, async t => {
  const { element, errors, api } = await comparePage(t, undefined, { looks: [{ ...broken, name: "<b>Snow</b>" }], search: "?a=film&b=snow" });
  const text = element("message").textContent!;
  assert.ok(text.includes('"<b>Snow</b>"') && text.includes(broken.problem), text);
  assert.equal(element("message").innerHTML, undefined);
  assert.ok(errors.some(e => String(e).includes(broken.problem)));
  assert.equal(api.state().error, null);
});

test("a look that breaks or changes its problem while the page is open shows and logs the new cause", pageOptions, async t => {
  const other = { ...snow, id: "other", name: "Other" };
  const { element, errors, emit, doc, page } = await comparePage(t, undefined, { looks: [snow, other] });
  const said = (problem: string) => element("message").textContent!.includes(problem) && errors.some(e => String(e).includes(problem));
  for (const problem of ["Bad value", "Bad JSON"]) {
    doc.looks = [snow, { ...other, problem }];
    emit("film");
    await flush();
    assert.ok(said(problem), problem);
  }
  const count = errors.length;
  emit("film");
  await flush();
  assert.equal(errors.length, count, "an unchanged problem is logged once");
  doc.looks = [snow, other];
  emit("film");
  await flush();
  assert.equal(element("message").textContent, "");
  assert.equal(page.reloads, 0);
});

for (const search of ["", "?a=film&single=1&at=0.5&t=0"]) for (const change of [{}, { viewKey: "new" }]) {
  test(`the first look added to an open page starts a comparison (${search || "no address"}, ${Object.keys(change)[0] ?? "looks only"})`, pageOptions, async t => {
    const { parseAddress } = await import("../src/page/compare/compareState.ts");
    const { api, doc, emit, page } = await comparePage(t, undefined, { looks: [], search });
    assert.equal(api.state().b, null);
    Object.assign(doc, change, { looks: [snow] });
    emit("film");
    await flush();
    assert.equal(page.reloads, 1);
    assert.equal(parseAddress(doc as unknown as FilmDoc, page.search).b, "snow");
  });
}

const foggy = { items: [{ kind: "fog" }] };

test("fog that this browser cannot draw is named, only while a foggy version shows", pageOptions, async t => {
  const { element, api } = await comparePage(t, undefined, { fx: foggy, engine: { backend: "webgl2" } });
  assert.match(element("message").textContent!, /Fog needs WebGPU, so it is not drawn here/);
  await api.only("none");
  assert.doesNotMatch(element("message").textContent!, /Fog/);
});

test("comparison hides a gathered word and keeps fog available", pageOptions, async t => {
  const fx = { items: [...foggy.items, { kind: "formation" }] };
  const { element, api } = await comparePage(t, undefined, { fx, engine: { backend: "webgpu", hasGraphics: true, hasNonSplatGraphics: false } });
  assert.equal(api.state().a, "film");
  assert.match(element("message").textContent!, /Graphics are hidden/);
  assert.doesNotMatch(element("message").textContent!, /cannot be rendered/);
});

test("fog in a film with graphics says that the film cannot be rendered", pageOptions, async t => {
  const { element, api } = await comparePage(t, undefined, { fx: foggy, engine: { backend: "webgpu", hasGraphics: true } });
  const text = element("message").textContent!;
  assert.match(text, /Graphics are hidden on this page/);
  assert.match(text, /This film cannot be rendered with both fog and graphics/);
  await api.only("none");
  assert.doesNotMatch(element("message").textContent!, /cannot be rendered/);
});

test("a rebuilt air map reloads the page when a foggy version shows", pageOptions, async t => {
  const { emit, page, api } = await comparePage(t, undefined, { fx: foggy, engine: { backend: "webgpu" } });
  await api.seek(30);
  emit("air");
  assert.equal(page.reloads, 1);
  assert.match(page.search, /t=1(&|$)/, "it comes back to the same moment");
  await api.setVersions("none", "film");
  await api.only("none");
  emit("air");
  assert.equal(page.reloads, 1, "without fog the map is not in use");
});

test("a damaged air map says how to rebuild it", pageOptions, async t => {
  const cause = Error("Damaged air.json. Run tools/airmap.py. Error: air.json: invalid top");
  const { element } = await comparePage(t, { stage: "draw", cause }, { fx: foggy });
  assert.match(element("message").textContent!, /air\.json.*tools\/airmap\.py/);
});

test("one version chosen while looks exist stays alone after a film change", pageOptions, async t => {
  const { api, doc, emit, page } = await comparePage(t);
  await api.only("film");
  Object.assign(doc, { viewKey: "new" });
  emit("film");
  await flush();
  assert.equal(page.reloads, 1);
  assert.match(page.search, /single=1/);
});

test("the focused divider shows one mark, on its handle", pageOptions, async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(new URL("../src/page/compare/compare.css", import.meta.url), "utf8");
  assert.match(css, /#line \{[^}]*outline: none/);
  assert.equal(css.match(/#line:focus[^{]*\{[^}]*outline/g)?.length, 1);
});
