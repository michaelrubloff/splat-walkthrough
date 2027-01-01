/**
 * HyperFrames adapter: draws the walkthrough from HyperFrames' seek events.
 *
 * All the picture code is the shared phone camera (src/phone.ts); the camera comes from the shared track
 * (tools/out/track.json, bundled here by scripts/hf-build.mts). This file only joins the two to HyperFrames:
 *  - HyperFrames asks for a film time with an `hf-seek` event; time t is track frame round(t * fps);
 *  - the page reports "ready" through window.__hf.buildReady once the scan is loaded and the shaders are compiled;
 *  - each seek hands back a promise (waitUntil) that settles when the frame is on the canvas: HyperFrames' wait for a
 *    frame, as delayRender is Remotion's. What a frame loads (a screen's frame: src/kinds/screenFrames.ts) is
 *    awaited inside it, so the capture never runs ahead of the picture.
 */
import * as MOTION from "../motion.ts";
import { getEngine, renderFrame, type EngineDebug, type Mode } from "../phone.ts";
import type { Track } from "../track.ts";
import { GFX } from "../gfxItems.ts";
import { needsFit } from "../gfxDesign.ts";
import { buildGfx, type Gfx } from "../gfx.ts";
import { filmCamFromMotion, resolveGfx } from "../gfxResolve.ts";
import trackJson from "splat-track";

// written into the page by scripts/hf-build.mts
// debug.noGfx: the film without its graphics inside the scan (src/gfxItems.ts)
type Config = { width: number; height: number; mode: Mode; ply: string; scanWorkers?: number; debug?: EngineDebug & { noGfx?: boolean; profileFrame?: boolean }; allowSoftwareGpu?: boolean };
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

// [hf-timers] During a render HyperFrames' timers fire only when a seek moves the film's time on. On WebGL2 Radix
// polls the GPU with setTimeout before it can sort, so the frame would wait for a seek that is waiting for the frame.
// Nothing in this page uses a timer as its clock, so give it the real ones back.
const VT = W.__HF_VIRTUAL_TIME__;
if (VT) {
  window.setTimeout = VT.originalSetTimeout;
  window.clearTimeout = VT.originalClearTimeout;
  window.setInterval = VT.originalSetInterval;
  window.clearInterval = VT.originalClearInterval;
}

const state = { drawn: 0, backend: "", adapter: "", software: false, error: "" };
W.__splat = state;

const fail = (msg: string): never => {
  state.error = msg;
  // on the page too, so a snapshot or a preview shows why the frame is black
  const message = document.createElement("pre");
  message.style.cssText = "position:absolute;inset:0;margin:0;padding:40px;font:28px monospace;color:#fff;background:#900;white-space:pre-wrap";
  message.textContent = msg;
  document.body.appendChild(message);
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
    ...(cfg.scanWorkers && { scanWorkers: { url: "assets/scan-worker.js", count: cfg.scanWorkers } }),
    scene: track.scene,
    cam: track.camera,
    debug: cfg.debug,
    background: track.background,
    // a film of several places: the track names their files, which scripts/hf-build.mts links into assets/
    film: track.film,
    // the film's effects, resolved by the track (src/fxState.ts); each frame then carries the film's clock
    fx: track.fx,
    repaint: track.repaint,
    fit: needsFit(GFX),
    hasGraphics: GFX.items.length > 0,
    fileUrl: (file) => `assets/${file}`,
    onGpu: ({ backend, adapter, software }) => {
      Object.assign(state, { backend, adapter, software });
      log(`gpu: ${backend}, software=${software}, adapter=${adapter}`);
      if (software && !cfg.allowSoftwareGpu) {
        fail(`[hf-gpu] software GPU (${backend}, ${adapter}). Render with --browser-gpu and omit --start and --end.`);
      }
    },
  });
  // The graphics that stand inside the scan (src/gfxItems.ts; experimental), built once, here, so their fonts and
  // textures are ready before the first seek. With no items (and no debug.screenTest) nothing is built and no frame
  // changes.
  if (GFX.items.length || cfg.debug?.screenTest) {
    gfx = await buildGfx(e, resolveGfx(GFX, filmCamFromMotion(MOTION)));
    gfx.setVisible(!cfg.debug?.noGfx);
    await gfx.prepare(track.frames[0].frame / track.fps);
    gfx.update(track.frames[0].frame / track.fps);
  }
  // Finish the first draw on the GPU before HyperFrames starts capturing.
  await renderFrame(e, track.frames[0], cfg.mode);
  log(`ready: ${track.frameCount} frames, ${cfg.width}x${cfg.height}, ${cfg.mode}`);
  return e;
})();
ready.catch((err) => {
  if (!state.error) fail(String(err?.message ?? err));
});
((W.__hf ??= {}).buildReady ??= {}).splat = ready;

let chain: Promise<unknown> = ready;
let last = -1;
// HyperFrames virtualizes performance.now. The prototype clock measures actual elapsed work.
const realNow = () => Performance.prototype.now.call(performance);
let lastProfileStart: number | undefined;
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
    const started = cfg.debug?.profileFrame ? realNow() : 0;
    let prepared = started;
    if (gfx) {
      const t = track.frames[i].frame / track.fps; // the film's time alone ([pure-time])
      await gfx.prepare(t);
      if (cfg.debug?.profileFrame) prepared = realNow();
      gfx.update(t);
    }
    const drawStart = cfg.debug?.profileFrame ? realNow() : 0;
    await renderFrame(e, track.frames[i], cfg.mode);
    if (cfg.debug?.profileFrame) {
      log("profile-frame " + JSON.stringify({ frame: track.frames[i].frame, prepareMs: prepared - started,
        updateMs: drawStart - prepared, renderMs: realNow() - drawStart,
        intervalMs: lastProfileStart === undefined ? null : started - lastProfileStart }));
      lastProfileStart = started;
    }
    last = i;
    state.drawn++;
    if (state.drawn % 300 === 0 || i === track.frames.length - 1) {
      log(`drawn ${state.drawn} (walk frame ${track.frames[i].frame}), backend=${e.gpu.backend}, adapter=${e.gpu.adapter}`);
    }
  }).catch((err) => {
    // A frame that could not be drawn (a screen's frame file missing, say) stops the render: tools/hf_render.py
    // reads the FATAL line, so no frame is captured with the picture of the frame before it.
    if (!state.error) fail(`frame ${i}: ${String(err?.message ?? err)}`);
    throw err;
  });
  d.waitUntil(chain);
});
