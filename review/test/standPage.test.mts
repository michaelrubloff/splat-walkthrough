import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { eventually, SLOW } from "./helpers.mts";

/** The page's own wiring, with stand-ins for the document and the view. What it draws needs a graphics card. */
test("the page asks before it loads, draws, changes looks and size, and stops when the device is lost", SLOW, async t => {
  const calls: string[] = [];
  const frames = Array.from({ length: 30 }, (_, frame) => ({ frame }));
  const film = { format: "splat-walkthrough-stand", version: 1, move: "walk", background: null, supports: { background: true, sky: true }, fxKey: "film",
    durationS: 1, track: { fps: 30, frames }, looks: [{ id: "snow", name: "<i>Snow</i>", note: "Cold.", fxKey: "snow", background: null }] };
  const pack = { format: "splat-walkthrough-pack", version: 1, title: "Street", credit: "Someone", license: "CC BY-NC",
    scan: { file: "scene.ply", splats: 10 }, files: { "scan/scene.ply": { bytes: 2e6 }, "film.json": { bytes: 1e6 } } };

  type Fake = { [key: string]: unknown; textContent: string; hidden: boolean; value: string; children: Fake[]; on: Record<string, (e?: unknown) => void> };
  const make = (): Fake => {
    const on: Fake["on"] = {};
    const self: Fake = { textContent: "", hidden: false, value: "", children: [], on, style: { setProperty() {} },
      addEventListener: (name: string, f: () => void) => { on[name] = f; }, replaceChildren: (...c: Fake[]) => { self.children = c; } };
    return self;
  };
  const html = readFileSync(resolve(import.meta.dirname, "../src/page/stand/index.html"), "utf8");
  const elements = Object.fromEntries([...html.matchAll(/ id="(\w+)"/g)].map(m => [m[1], make()]));
  const canvas = { ...make(), getContext: () => null };
  const windowOn: Record<string, (e: unknown) => void> = {};
  class Select {}
  class Button {}
  const globals: Record<string, unknown> = {
    document: { title: "", getElementById: (id: string) => elements[id] ?? null, createElement: make },
    location: { search: "?look=snow&t=0.5", reload: () => calls.push("reload") },
    history: { replaceState: (_: unknown, __: string, url: string) => { calls.push("url " + url); } },
    localStorage: { getItem: () => null, setItem: (k: string, v: string) => { calls.push(`${k}=${v}`); } },
    addEventListener: (name: string, f: (e: unknown) => void) => { windowOn[name] = f; },
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    HTMLSelectElement: Select, HTMLButtonElement: Button,
    fetch: async (url: string) => ({ ok: true, json: async () => url === "pack.json" ? pack : film }),
    standView: {
      backend: "webgl2", canvas,
      drawExact: async (f: number) => { calls.push("draw " + f); }, drawLiveTick: async (f: number) => { calls.push("live " + f); },
      swapFx: async (doc: { fxKey: string }) => { calls.push("look " + doc.fxKey); }, setBackground: async () => {},
      resize: async (size: number[]) => { calls.push("size " + size); }, dispose: async () => {},
    },
    standOptions: undefined,
  };
  const before = new Map(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const stub = "export const createView = async (host, film, size, playing, options) => { globalThis.standOptions = { size, options }; return globalThis.standView; };";
  const hooks = registerHooks({ resolve: (specifier, context, next) => specifier === "../view.ts"
    ? { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stub) } : next(specifier, context) });
  t.after(() => {
    hooks.deregister();
    for (const [key, was] of before) was ? Object.defineProperty(globalThis, key, was) : Reflect.deleteProperty(globalThis, key);
  });

  await import("../src/page/stand/main.ts");
  await eventually("the Load button", () => !!elements.load.on.click);
  assert.match(elements.message.textContent, /downloads 3 MB/);
  assert.match(elements.credit.textContent, /Someone.*CC BY-NC/);
  assert.equal((globalThis as Record<string, unknown>).standOptions, undefined, "nothing loads before the click");
  elements.load.on.click();
  await eventually("the initial look", () => calls.includes("look snow") && calls.filter(c => c === "draw 15").length === 2);
  const { size, options } = (globalThis as unknown as { standOptions: { size: number[]; options: { scanFile: string; scanWorkers: { url: string } } } }).standOptions;
  assert.deepEqual(size, [1280, 720]);
  assert.ok(!("baseFirst" in options), "a pack waits for the full picture");
  assert.equal(options.scanFile, "scene.ply");
  assert.equal(options.scanWorkers.url, "scan-worker.js");
  assert.equal(elements.cover.hidden, true);
  assert.equal(elements.controls.hidden, false);
  assert.match(elements.notice.textContent, /no WebGPU/);
  assert.deepEqual(calls.filter(c => !c.startsWith("url")), ["draw 15", "look snow", "draw 15"]);
  assert.equal(calls.findLast(c => c.startsWith("url")), "url ?look=snow&t=0.5");
  assert.deepEqual(elements.looks.children.map(b => [b.textContent, b.ariaPressed]), [["As scanned", "false"], ["<i>Snow</i>", "true"]]);
  assert.equal(elements.note.textContent, "Cold.");

  const key = (name: string) => windowOn.keydown({ key: name, target: null, preventDefault() {} });
  calls.length = 0;
  key("ArrowRight");
  key("l");
  await eventually("the film after switching back", () => calls.at(-1) === "draw 16" && calls.includes("look film"));
  assert.deepEqual(calls.filter(c => !c.startsWith("url")), ["draw 16", "look film", "draw 16"]);
  elements.size.value = "1080p";
  (elements.size.onchange as () => void)();
  await eventually("the saved size", () => calls.includes("stand.size=1080p"));
  assert.ok(calls.includes("size 1920,1080") && calls.includes("stand.size=1080p"));
  key(" ");
  assert.equal(elements.play.textContent, "Pause");
  canvas.on.webglcontextlost();
  assert.match(elements.notice.textContent, /stopped drawing/);
  assert.equal(elements.play.textContent, "Play");
  calls.length = 0;
  key(" ");
  key("ArrowLeft");
  key("l");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [], "a lost device draws nothing more");
  windowOn.pageshow({ persisted: false });
  assert.deepEqual(calls, []);
  windowOn.pageshow({ persisted: true });
  assert.deepEqual(calls, ["reload"], "Back brings the page without its view, so it opens again");
});
