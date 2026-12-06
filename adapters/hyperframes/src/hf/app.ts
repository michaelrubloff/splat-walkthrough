/**
 * HyperFrames adapter: draws the walkthrough from HyperFrames' seek events.
 *
 * All the picture code is the shared phone camera (src/phone.ts); the camera comes from the shared track
 * (tools/out/track.json, bundled here by scripts/hf-build.mts). This file only joins the two to HyperFrames:
 *  - HyperFrames asks for a film time with an `hf-seek` event; time t is track frame round(t * fps);
 *  - the page reports "ready" through window.__hf.buildReady once the scan is loaded and the shaders are compiled;
 *  - each seek hands back a promise (waitUntil) that settles when the frame is on the canvas.
 */
import type { SparkRenderer } from "@sparkjsdev/spark";
import { getEngine, renderFrame, type EngineDebug, type Mode } from "../phone.ts";
import type { Track } from "../track.ts";
import { GFX } from "../gfxItems.ts";
import { buildGfx, type Gfx } from "../gfx.ts";
import trackJson from "splat-track";

// written into the page by scripts/hf-build.mts
// debug.noGfx: the film without its graphics inside the scan (src/gfxItems.ts)
type Config = { width: number; height: number; mode: Mode; ply: string; debug?: EngineDebug & { noGfx?: boolean }; allowSoftwareGpu?: boolean };
type HfWindow = Window & {
  __SPLAT__: Config;
  __HF_VIRTUAL_TIME__?: {
    originalSetTimeout: typeof setTimeout;
    originalClearTimeout: typeof clearTimeout;
    originalSetInterval: typeof setInterval;
    originalClearInterval: typeof clearInterval;
  };
  __hf?: { buildReady?: Record<string, Promise<unknown>> };
  __splat?: unknown;
};
const W = window as unknown as HfWindow;
const cfg = W.__SPLAT__;
const track = trackJson as unknown as Track;
const log = (...a: unknown[]) => console.log("[splat]", ...a);

// [hf-timers] During a render HyperFrames replaces the page's timers with ones that only fire when film time moves
// on. Spark's sort reads the splat depths back from the GPU and three.js polls for that result with setTimeout, so
// a frame that waits for the sort would wait for a seek that is itself waiting for the frame: the render hangs.
// Nothing in this page uses a timer as its clock, so give it the real ones back.
const VT = W.__HF_VIRTUAL_TIME__;
if (VT) {
  window.setTimeout = VT.originalSetTimeout;
  window.clearTimeout = VT.originalClearTimeout;
  window.setInterval = VT.originalSetInterval;
  window.clearInterval = VT.originalClearInterval;
}
// performance.now() is film time during a render, and frames are not drawn in order. Spark puts off a sort that
// seems to come before the last one (by a timer for the difference), so clear its record before every update.
const beforeSortUpdate = (spark: SparkRenderer) => {
  spark.lastSortTime = 0;
};

const state = { drawn: 0, sortRetries: 0, sortGaveUp: 0, gl: "", software: false, error: "" };
W.__splat = state;

const fail = (msg: string): never => {
  state.error = msg;
  // on the page too, so a snapshot or a preview shows why the frame is black
  document.body.insertAdjacentHTML("beforeend", `<pre style="position:absolute;inset:0;margin:0;padding:40px;font:28px monospace;color:#fff;background:#900;white-space:pre-wrap">${msg}</pre>`);
  console.error("[splat] FATAL " + msg);
  throw new Error(msg);
};

let gfx: Gfx | null = null;
const ready = (async () => {
  const e = await getEngine({
    width: cfg.width,
    height: cfg.height,
    host: document.getElementById("stage")!,
    plyUrl: cfg.ply,
    scene: track.scene,
    cam: track.camera,
    debug: cfg.debug,
    background: track.background,
    // a film of several places: the track names their files, which scripts/hf-build.mts links into assets/
    film: track.film,
    // the film's effects, resolved by the track (src/fxState.ts); each frame then carries the film's clock
    fx: track.fx,
    fileUrl: (file) => `assets/${file}`,
    beforeSortUpdate,
  });
  // [hf-gpu] A software renderer (SwiftShader) draws the same film hundreds of times slower and not bit for bit.
  const gl = e.renderer.getContext();
  state.gl = e.glRenderer;
  state.software = e.softwareGpu;
  log(`gl renderer: ${state.gl}`);
  if (state.software && !cfg.allowSoftwareGpu) {
    fail(`software WebGL (${state.gl}): render with --browser-gpu, and without --start/--end ([hf-gpu])`);
  }
  // The graphics that stand inside the scan (src/gfxItems.ts; experimental), built once, here, so their fonts and
  // textures are ready before the first seek. With no items nothing is built and no frame changes.
  if (GFX.items.length) {
    gfx = await buildGfx(e, GFX);
    gfx.setVisible(!cfg.debug?.noGfx);
    gfx.update(track.frames[0].frame / track.fps);
  }
  // draw the first frame once and read a pixel back, so shader compiles happen here and not inside the first capture
  await renderFrame(e, track.frames[0], cfg.mode);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  log(`ready: ${track.frameCount} frames, ${cfg.width}x${cfg.height}, ${cfg.mode}`);
  return e;
})();
ready.catch((err) => {
  if (!state.error) fail(String(err?.message ?? err));
});
((W.__hf ??= {}).buildReady ??= {}).splat = ready;

let chain: Promise<unknown> = ready;
let last = -1;
window.addEventListener("hf-seek", (ev) => {
  const d = (ev as CustomEvent<{ time: number; waitUntil: (p: Promise<unknown>) => void }>).detail;
  const x = d.time * track.fps;
  const i = Math.round(x);
  chain = chain.then(async () => {
    const e = await ready;
    // A seek that is not on a frame of the track means the engine and the track disagree about the frame rate
    // or the length: stop, rather than draw a frame that is nearly right.
    if (Math.abs(x - i) > 1e-3 || i < 0 || i >= track.frames.length) {
      // HyperFrames may seek to the very end (t = duration) when it measures the film: draw nothing for it
      if (i === track.frames.length && Math.abs(x - i) <= 1e-3) return;
      fail(`seek to ${d.time} s is not a frame of the track (${track.frames.length} frames at ${track.fps} fps)`);
    }
    if (i === last) return;
    const gaveUp = e.sortGaveUp;
    gfx?.update(track.frames[i].frame / track.fps); // the film's time alone ([pure-time])
    await renderFrame(e, track.frames[i], cfg.mode);
    last = i;
    state.drawn++;
    state.sortGaveUp = e.sortGaveUp;
    if (e.sortGaveUp > gaveUp) {
      // an effect moves splats every frame: a sort that never settled draws them in the last frame's order
      if (e.effects) fail(`frame ${track.frames[i].frame}: a splat sort did not settle in a film with effects (render with fewer workers)`);
      console.warn(`[splat] frame ${track.frames[i].frame}: the sort did not settle`);
    }
    if (state.drawn % 300 === 0 || i === track.frames.length - 1) {
      log(`drawn ${state.drawn} (walk frame ${track.frames[i].frame}), sorts that did not settle: ${e.sortGaveUp}`);
    }
  });
  d.waitUntil(chain);
});
