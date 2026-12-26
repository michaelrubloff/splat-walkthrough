import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// HyperFrames' page during a render ([hf-timers]): once the page has reported ready, a timer fires only when the next
// seek moves the film's time on. On WebGL2 Radix polls the GPU with setTimeout before it can sort, so a frame that
// waited on such a timer would wait for a seek that is waiting for the frame. This runs the real src/hf/app.ts; the
// stand-in renderFrame waits for one short timer, as the poll does.
const real = { setTimeout, clearTimeout, setInterval, clearInterval };

function filmClock() {
  let rendering = false, now = 0;
  let queue: { due: number; fire: () => void }[] = [];
  const page = globalThis as unknown as Record<string, unknown>;
  page.setTimeout = (fire: () => void, ms = 0) => {
    if (!rendering) return real.setTimeout(fire, ms);
    queue.push({ due: now + ms, fire });
    return 1e9 + queue.length;
  };
  page.__HF_VIRTUAL_TIME__ = {
    originalSetTimeout: real.setTimeout, originalClearTimeout: real.clearTimeout,
    originalSetInterval: real.setInterval, originalClearInterval: real.clearInterval,
  };
  return {
    startRendering() { rendering = true; },
    seek(ms: number) {
      const due = queue.filter(timer => timer.due <= ms);
      queue = queue.filter(timer => timer.due > ms);
      now = ms;
      for (const timer of due) timer.fire();
    },
  };
}

const stubs: Record<string, string> = {
  "../motion.ts": "",
  "../phone.ts": `
    export const getEngine = async () => ({ gpu: { backend: "webgl2", adapter: "test" } });
    export const renderFrame = async (e, inp) => {
      await new Promise(resolve => setTimeout(resolve, 1));
      globalThis.drawnFrames.push(inp.frame);
    };`,
  "../gfxItems.ts": "export const GFX = { items: [] };",
  "../gfxDesign.ts": "export const needsFit = () => false, withoutFormations = cfg => cfg;",
  "../gfx.ts": "export const buildGfx = undefined;",
  "../gfxResolve.ts": "export const filmCamFromMotion = undefined, resolveGfx = undefined;",
  "splat-track": "export default { fps: 30, frameCount: 3, frames: [{ frame: 0 }, { frame: 1 }, { frame: 2 }] };",
};

test("HyperFrames: a frame that polls the GPU with a timer finishes without waiting for the next seek", { timeout: 10_000 }, async t => {
  const clock = filmClock();
  const drawnFrames: number[] = [];
  const target = new EventTarget();
  const page = globalThis as unknown as Record<string, unknown> & { __hf: { buildReady: { splat: Promise<unknown> } } };
  Object.assign(globalThis, {
    window: globalThis, drawnFrames, document: { getElementById: () => ({}) },
    addEventListener: target.addEventListener.bind(target),
    __SPLAT__: { width: 16, height: 9, mode: "final", ply: "scene.ply" },
  });
  t.after(() => Object.assign(globalThis, real));
  t.mock.method(console, "log", () => {});
  const hooks = registerHooks({
    resolve: (name, context, next) => name in stubs && context.parentURL?.endsWith("/hf/app.ts")
      ? { url: `stub:${name}`, format: "module", shortCircuit: true } : next(name, context),
    load: (url, context, next) => url.startsWith("stub:")
      ? { source: stubs[url.slice(5)], format: "module", shortCircuit: true } : next(url, context),
  });
  try {
    await import("../../adapters/hyperframes/src/hf/app.ts");
  } finally {
    hooks.deregister();
  }
  await page.__hf.buildReady.splat;
  drawnFrames.length = 0; // the page draws frame 0 once before it reports ready

  clock.startRendering();
  for (const frame of [0, 1, 2]) {
    clock.seek(frame * 1000 / 30);
    let drawn: Promise<unknown> | undefined;
    target.dispatchEvent(new CustomEvent("hf-seek", {
      detail: { time: frame / 30, waitUntil: (p: Promise<unknown>) => { drawn = p; } },
    }));
    const outcome = await Promise.race([
      drawn!.then(() => "drawn"), new Promise(resolve => real.setTimeout(resolve, 500, "stalled")),
    ]);
    assert.equal(outcome, "drawn", `frame ${frame}`);
  }
  assert.deepEqual(drawnFrames, [0, 1, 2]);
});
