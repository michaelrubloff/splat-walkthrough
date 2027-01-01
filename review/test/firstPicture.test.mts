import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { createSwitches } from "../src/page/switches.ts";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import type { FilmDoc } from "../src/film-types.ts";
import type { View, ViewOptions } from "../src/page/view.ts";
import { createScanCache, wantsBaseFirst } from "../src/page/scanCache.ts";
import { exactStatus } from "../src/page/sharpen.ts";
import { starter } from "./exampleRoute.mts";
import { filmForLaunch, floorNotice } from "../src/page/earlyTimeline.ts";
import { pageFunctions } from "./pageFunctions.mts";

const bounded = { timeout: 20_000 };
const noop = () => {};
const silent = new Proxy({}, { get: () => noop });
const turn = () => new Promise<void>(resolve => setTimeout(resolve, 10));

// The project's engine. Its canvas "shows" base or full, by whether the stage was done when the frame was drawn.
const phone = `
  export const ENGINE_KIND = "radix", reviewOptics = {}, GFX = { items: [] };
  export const needsFit = () => globalThis.rig.fit, buildGfx = null, resolveGfx = null;
  export const createEngine = options => globalThis.rig.engine(options);
  export const renderFrame = async engine => {
    const fog = engine.fx && (engine.air ??= globalThis.rig.air) + " fog " + engine.fx.items[0].amount + " ";
    engine.renderer.domElement.shown = (fog ?? "") + (engine.stage.done ? "full" : "base");
  };
  export const checkAllocation = null, useLiveLight = () => false;
  export const createRadixResize = () => ({ draw: (_, film, light, run) => run(), dispose() {} });
`;

function rig(t: TestContext, fit = false) {
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (!specifier.startsWith("@project/") && specifier !== "./radixResize.ts") return next(specifier, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(phone) };
  } });
  let finish = noop, left = 3;
  const stage = { loaded: new Promise<void>(resolve => { finish = resolve; }), get done() { return left === 0; },
    step: () => --left === 0, incomplete: () => left > 0 };
  const canvas = () => ({ style: {}, width: 640, height: 360, shown: "nothing", remove() {},
    getContext() { return { drawImage: (image: { src: string }) => { this.shown = image.src.split(",")[1]; } }; },
    toDataURL(type: string) { return `data:${type};base64,${this.shown}`; } });
  const asked: { baseFirst?: boolean; fx?: object }[] = [];
  const globals = {
    rig: { fit, air: "old", engine: (options: { fx?: object }) => {
      asked.push(options);
      return { fx: options.fx, effects: options.fx && { weather: () => ({}) }, gpu: { backend: "webgpu", adapter: "stand-in" }, stage, renderer: { domElement: canvas() } };
    } },
    window: { location: { search: "" }, setTimeout },
    document: { createElement: canvas },
    Image: class { src = ""; async decode() {} },
  };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  const views: View[] = [];
  const close = async () => {
    for (const view of views.splice(0)) await view.dispose();
    hooks.deregister();
    for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name);
  };
  t.after(close);
  const open = async (fx?: object) => {
    const { createView } = await import("../src/page/view.ts");
    const film = { background: null, track: { shape: "16:9", camera: { hFov: 60 }, fps: 30, frames: [{ frame: 0 }], fx } } as unknown as FilmDoc;
    const view = await createView({} as never, film, [640, 360], () => false, { baseFirst: true });
    views.push(view);
    return view;
  };
  return { open, asked, close, engine: globals.rig, finish: () => finish(), setAir: (air: string) => { globals.rig.air = air; } };
}

test("a failed view creation detaches both graphics listeners", bounded, async t => {
  const r = rig(t);
  const canvas = new EventTarget();
  Object.defineProperty(canvas, "style", { get() {
    assert.equal(getEventListeners(canvas, "contextlost").length, 1);
    throw Error("creation failed");
  } });
  t.mock.method(r.engine, "engine", () => ({ renderer: { domElement: canvas, getContext: () => ({}) } }));
  const { createView } = await import("../src/page/view.ts");
  await assert.rejects(createView({} as never, {track:{}} as FilmDoc, [640,360], () => false, {onLoss: noop}), /creation failed/);
  for (const event of ["webglcontextlost", "contextlost"]) assert.equal(getEventListeners(canvas, event).length, 0);
});

const readers: Record<string, (view: View) => Promise<unknown>> = {
  canvasPng: view => view.canvasPng(), canvasJpeg: view => view.canvasJpeg(), canvasThumbJpeg: view => view.canvasThumbJpeg(),
  complete: async view => {
    await view.complete!();
    return view.canvas.toDataURL();
  },
  bench: async view => {
    await view.bench([0], "final");
    return view.canvas.toDataURL();
  },
};
for (const [name, read] of Object.entries(readers)) {
  test(`the view's ${name} asked for at the first picture answers only with the full one`, bounded, async t => {
    const r = rig(t);
    const view = await r.open();
    await view.drawExact(0, "final");
    assert.match(view.canvas.toDataURL(), /,base$/);
    assert.equal(view.sharpening, true);
    let answered = false;
    const result = read(view).finally(() => { answered = true; });
    const sharpened = view.sharpen!();
    await turn();
    assert.equal(answered, false);
    r.finish();
    assert.match(String(await result), /,full$/);
    await sharpened;
    assert.equal(view.sharpening, false);
  });
}

test("the view never asks for base color first when graphics are fitted to the scan", bounded, async t => {
  for (const fit of [false, true]) {
    const r = rig(t, fit);
    await r.open();
    assert.equal(r.asked[0].baseFirst, fit ? undefined : true);
    await r.close();
  }
});

test("fog keeps its live value and its new air map through sharpening, and a new map never passes base color off as exact", bounded, async t => {
  const r = rig(t);
  const view = await r.open({ items: [{ kind: "fog", at: 0, amount: 1 }] });
  const shown = () => view.canvas.toDataURL().split(",")[1];
  await view.drawExact(0, "final");
  assert.equal(shown(), "old fog 1 base");
  view.setLiveValue(0, "amount", 0.5);
  r.setAir("new");
  await view.refreshAir!();
  assert.equal(shown(), "new fog 0.5 base");
  assert.equal(view.sharpening, true);
  r.finish();
  await view.sharpen!();
  assert.equal(view.sharpening, true); // The picture on screen still lacks SH.
  await view.complete!();
  assert.equal(shown(), "new fog 0.5 full");
  assert.equal(view.sharpening, false);
  r.setAir("newer");
  await view.refreshAir!();
  assert.equal(shown(), "newer fog 0.5 full");
  assert.equal(view.sharpening, false);
});

test("a still and a note wait for the full picture before they move the playhead", bounded, async () => {
  const film = { starterScene: false, timeline: { fps: 30 }, track: { frames: Array(90) } };
  const log: string[] = [];
  const answer = (name: string, value?: unknown) => async (...args: unknown[]) => {
    log.push([name, ...args].join(" "));
    await turn();
    log.push(name + " done");
    return value;
  };
  const jpeg = "data:image/jpeg;base64,AAAA";
  const view = { complete: answer("complete"), canvasJpeg: answer("jpeg", jpeg), canvasThumbJpeg: answer("thumb", jpeg) };
  const { answerStillEvent, saveNoteAtFrame } = pageFunctions(["answerStillEvent", "saveNoteAtFrame"], {
    film, view, state: { ready: true, frame: 5, playing: false }, fatalError: null, pendingExact: null, switches: null, notes: [],
    seekTo: answer("seek"), ensureExactFrame: answer("exact"), requireReady: () => ({ film, view }), playheadTime: () => 1,
    answerStill: async (id: string, body: object) => { log.push(id + " " + Object.keys(body)); },
    noteAt: (_: unknown, frame: number) => ({ frame }), cloneBackground: noop, createNote: async () => ({ id: 1 }), syncNotes: noop,
  });
  await answerStillEvent({ type: "still", id: "s1", t: 2 });
  assert.deepEqual(log.splice(0), ["complete", "complete done", "seek 60", "seek done", "jpeg", "jpeg done", "s1 jpeg,t", "seek 5", "seek done"]);
  film.starterScene = true;
  await answerStillEvent({ type: "still", id: "s2", t: null });
  assert.equal(log.splice(0).at(-1), "s2 jpeg,t,provisional");
  await saveNoteAtFrame(5, "text", null);
  assert.deepEqual(log, ["complete", "complete done", "exact 5", "exact done", "thumb 320", "thumb done"]);
});

const untouched = { ...starter, calibrated: false, timeline: { rows: [] } } as unknown as FilmDoc;
const unmarked = { ...untouched, starterScene: false };
const [start, end] = untouched.route.waypoints;
const authored = { ...untouched, route: { ...untouched.route, waypoints: [start, { ...end, u: 3 }] } };

test("provisional notes and spot picking depend on the launch and scene, even after walk edits", bounded, async () => {
  const point = { u: 1, v: 2, y: 0 };
  for (const source of [authored, untouched, unmarked]) for (const search of ["?timeline=1", "", "?timeline=0"]) {
    const starterScene = source !== unmarked && search === "?timeline=1";
    const film = filmForLaunch(source, search);
    const view = { pick: () => point, canvasThumbJpeg: async () => "data:image/jpeg;base64,AAAA" };
    const { pickSpotAt, saveNoteAtFrame, formatTitleLine } = pageFunctions(["pickSpotAt", "saveNoteAtFrame", "formatTitleLine"], {
      pickingSpot: false, syncSwitches: noop,
      state: { frame: 5 }, notes: [], requireReady: () => ({ film, view }), ensureExactFrame: noop,
      noteAt: () => ({ frame: 5 }), cloneBackground: noop, syncNotes: noop, createNote: (note: object) => note,
    });
    if (starterScene) await assert.rejects(pickSpotAt(5, 10, 20), /Calibrate/);
    else assert.equal(await pickSpotAt(5, 10, 20), point);
    const glide = filmForLaunch({ ...source, move: "glide", glide: { speed: 1, height: 2, ease: 1 } }, search);
    assert.equal(/1\.00 m\/s at 2\.00 m/.test(String(formatTitleLine(glide))), !starterScene);
    const note = await saveNoteAtFrame(5, "Here", point) as { provisional?: boolean; point: unknown };
    assert.equal(note.provisional, starterScene ? true : undefined);
    assert.equal(note.point, starterScene ? null : point);
  }
});

test("the badge says sharpening while the light 4K picture plays from base color", bounded, async () => {
  const view = { enginePath: "radix", liveLight: true, sharpening: true };
  const state = { playing: true, ready: true, frame: 0, exact: "live" };
  const badge = { hidden: false, textContent: "", title: "", dataset: { status: "" } };
  const picking: boolean[] = [];
  const context = {
    syncDirectionPick: (ready: boolean) => picking.push(ready),
    view, state, exactStatus, softwareRenderer: false, getFpsLive: () => 30, film: null, fatalError: null, drawingExact: false, transportButtons: [],
    floorLine: { hidden: true, textContent: "" }, floorNotice, mountedPose: null, deviceStopped:false,
    elExact: badge, btnPlay: null, btnLoopClear: null, switches: null,
    ...Object.fromEntries(["elName", "elMove", "elRes", "elTime", "elFrame", "elFps", "elSorts", "elLoop"].map(name => [name, null])),
    ...Object.fromEntries(["timeline", "notesView", "agentBar", "bgView", "renderView", "dropView"].map(name => [name, silent])),
    ...Object.fromEntries(["syncSwitches", "projectMarker", "updateSoundUi", "currentSize"].map(name => [name, noop])),
  };
  const { updateHud } = pageFunctions(["resolvedExactStatus", "exactLabel", "SHARPENING_TITLE", "updateHud"], context);
  const shown = () => {
    updateHud();
    return badge.dataset.status;
  };
  assert.equal(shown(), "sharpening");
  assert.match(badge.title, /not the final picture/);
  view.sharpening = false;
  assert.equal(shown(), "live");
  assert.equal(badge.title, "");
  view.liveLight = false;
  assert.equal(shown(), "exact");
  state.ready = false;
  updateHud();
  assert.deepEqual(picking, [true, true, true, false]);
  state.ready=true;
  Object.assign(context,{film:filmForLaunch(untouched, "")});
  assert.equal(shown(), "exact");
  assert.equal(badge.hidden, false);
  assert.equal(context.floorLine.hidden, true);
  Object.assign(context,{film:filmForLaunch(unmarked, "?timeline=1")});
  assert.equal(shown(), "exact");
  assert.equal(badge.hidden, false);
  assert.equal(context.floorLine.hidden, true);
  Object.assign(context,{film:filmForLaunch(authored, "?timeline=1")});
  assert.equal(shown(),"provisional");
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent,"");
  assert.equal(context.floorLine.hidden, false);
  assert.match(context.floorLine.textContent, /upright/);
  Object.assign(context, {film: filmForLaunch({...untouched, track: { film: { places: [
    { files: ["scene.ply", "scene_sky.ply"] },
  ] } }} as FilmDoc, "?timeline=1")});
  assert.equal(shown(), "provisional");
  assert.equal(badge.hidden, true);
  assert.equal(context.floorLine.hidden, false);
  Object.assign(context, {mountedPose: {floor: 0}});
  assert.equal(shown(), "provisional");
  assert.match(context.floorLine.textContent, /Provisional view/);
  for (const calibrated of [false, true]) {
    Object.assign(context, {film: {calibrated, starterScene: false}, mountedPose: null});
    assert.equal(shown(), "exact");
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, "exact");
    assert.equal(context.floorLine.hidden, true);
  }
  Object.assign(context,{deviceStopped:true,film:null});
  assert.equal(shown(),"lost");
  assert.equal(badge.textContent,"");
});

// The page's own mount, with a stand-in view: `outcome` is how reading the rest of the saved copy ends.
function mountRig(t: TestContext, outcome: () => Promise<void>, measuring?: { holdRest: boolean }) {
  const name = "scene.ply", stamp = "8-100", formatKey = "key";
  const film = { track: { frames: [{}] }, background: null, supports: {}, scanCache: { [name]: { stamp, formatKey, bytes: 9 } } };
  const views: { options: ViewOptions; view: Partial<View> }[] = [], sent: string[] = [];
  const project = { __esModule: true, openScanCache: noop, loadScanCache: noop,
    encodeScanCache: (_: unknown, of: object) => ({ manifest: { ...of, bytes: 9 }, parts: [] }) };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    sent.push(url);
    return Response.json({ id: "abc" });
  });
  const context: Record<string, unknown> = {
    previewPose:noop, estimate:null, deviceStopped:false, graphicsStopped, isGraphicsLoss,
    require: () => project, film, elStage: {}, window: { location: { search: "" } }, createScanCache, wantsBaseFirst, measuring,
    scanCacheKey: formatKey, scanCache: undefined, savedCopyBroken: false, view: null, scanWorkers: undefined, switches: null, timing: undefined,
    state: { ready: false, frame: 0, playing: false, background: null }, library: { active: false }, reloading: false, renderVersion: 0,
    softwareRenderer: false, elSoftwareNotice: null, swapWaitingForDraw: false, currentDrawPromise: null,
    bgView: silent, scanQueue: { run: (fn: () => unknown) => fn() }, console: { warn: noop }, performance,
    currentSize: () => [640, 360], currentMode: () => "final", lookMode: "final", canDrawSky: noop, isSoftwareRenderer: () => false,
    renderEngineNotices: noop, renderFlagsStrip: noop, cloneBackground: (bg: unknown) => bg, resolvedExactStatus: (raw: string) => raw,
    updateHud: noop, scheduleRaf: noop, drainPendingExact: noop, redrawCurrentFrame: t.mock.fn(async () => {}),
    showError: (error: unknown) => { throw error; },
    createView: async (_: unknown, __: unknown, ___: unknown, ____: unknown, options: ViewOptions) => {
      const cached = options.scanCache?.url(name);
      if (!cached) options.scanCache?.save(name, stamp, {} as never); // What the engine does after it decodes the scan itself.
      const view = { sharpening: !!cached, sharpen: t.mock.fn(outcome), drawExact: async () => "exact", setBackground: async () => {},
        enginePath: "radix", notices: [], canvas: {}, idle: async () => {}, dispose: async () => {} };
      views.push({ options, view: view as unknown as Partial<View> });
      return view;
    },
    remountPreview: (next: unknown) => page.mountScanView(next, null, false),
  };
  const page = pageFunctions(["reportFirstFrame", "mountScanView", "mountAtCurrentSize", "finishScan", "remountWithoutCopy"], context);
  return { context, views, sent, name, formatKey, mount: () => page.mountScanView(film, null, false) };
}

test("a lost 4K device falls back to a working 1080p view and only the current view can stop it", bounded, async t => {
  const { context, views, mount } = mountRig(t, async () => {}, {holdRest:true});
  const controls = createSwitches("radix", context.film as FilmDoc, {
    startSize:"4K", storage:null, view:()=>null, remount:async()=>{}, unavailable:()=>false,
    save:async()=>assert.fail(), saved:noop, changed:noop,
  })!;
  const create = context.createView as (...args: unknown[]) => Promise<View>;
  const notices: string[] = [];
  const elStage = {hidden:false}, elError = {hidden:true, textContent:"", classList:silent};
  Object.assign(context, { switches:controls, elStage, elError, elWatchError:{}, watchError:null, console:silent,
    cancelRaf:noop, stopAudio:noop, failPendingExact:noop,
    renderEngineNotices:(lines:string[])=>notices.push(...lines),
    createView:async (...args: unknown[])=>{
      const next = await create(...args);
      if (controls.size === "4K") next.drawExact = async () => { views[0].options.onLoss!(); return "exact"; };
      return next;
    },
  });
  const page = pageFunctions(["oneLineError", "showError", "clearError"], context);
  Object.assign(context, page);
  await mount();
  assert.equal(views.length, 2);
  assert.equal(controls.size, "1080p");
  assert.equal(context.view, views[1].view);
  assert.deepEqual(notices, ["The window could not draw at 4K. It opened at 1080p."]);
  views[0].options.onLoss!();
  assert.equal((context.state as any).ready, true);
  assert.equal(elStage.hidden, false);
  assert.equal(context.deviceStopped, false);
  views[1].options.onLoss!();
  assert.equal(elStage.hidden, true);
  assert.equal(elError.textContent, graphicsStopped);
  await mount();
  assert.equal(context.deviceStopped, false);
  assert.equal(elStage.hidden, false);
  assert.equal(elError.hidden, true);
  assert.equal((context.state as any).ready, true);
});

test("opening a saved scan finishes it behind the first picture and draws again", bounded, async t => {
  const r = mountRig(t, async () => {});
  await r.mount();
  await turn();
  assert.equal(r.views.length, 1);
  assert.equal(r.views[0].options.baseFirst, true);
  assert.equal((r.views[0].view.sharpen as unknown as { mock: { callCount(): number } }).mock.callCount(), 1);
  assert.equal((r.context.redrawCurrentFrame as { mock: { callCount(): number } }).mock.callCount(), 1);
  assert.deepEqual(r.sent, []);
  const held = mountRig(t, () => assert.fail("finished a held scan"), { holdRest: true });
  await held.mount();
  await turn();
  assert.equal(held.views.length, 1);
});

test("a saved copy that cannot be read to the end is replaced, not read again", bounded, async t => {
  const r = mountRig(t, async () => { throw Error("short response"); });
  await r.mount();
  for (let i = 0; i < 200 && r.sent.length < 2; i++) await turn();
  assert.equal(r.views.length, 2);
  const { scanCache } = r.views[1].options;
  assert.equal(scanCache?.url(r.name), undefined);
  assert.equal(scanCache?.formatKey, r.formatKey);
  assert.deepEqual(r.sent, ["/api/scan-cache/scene.ply/begin", "/api/scan-cache/scene.ply/abc/commit"]);
  // Any later mount of this page leaves the copy alone too, so a failing disk cannot make it loop.
  await r.mount();
  await turn();
  assert.equal(r.views.length, 3);
  assert.equal(r.views[2].options.scanCache?.url(r.name), undefined);
});

import { projectPoint } from "../src/page/noteData.ts";
import { graphicsStopped, isGraphicsLoss } from "../src/page/graphicsLoss.ts";

test("pending landmark projects onto the picture only at the picked frame", bounded, () => {
  const elSpotMarker={hidden:true, style:{left:"", top:""}};
  const state={frame:0};
  const context = { landmark:undefined, marker:null, switches:null, state, projectPoint, elSpotMarker, currentSize:()=>[640,360],
    film:{track:{frames:[{pos:[0,0,0],quat:[0,0,0,1]}],camera:{hFov:90}}} };
  const { markLandmark, projectMarker } = pageFunctions(["placeMarker","markLandmark","projectMarker"],context);
  markLandmark({world:[1,0,-2]});
  assert.equal(elSpotMarker.hidden,false);
  assert.equal(elSpotMarker.style.left,"75%");
  assert.equal(elSpotMarker.style.top,"50%");
  state.frame=1;
  projectMarker();
  assert.equal(elSpotMarker.hidden,true);
  state.frame=0;
  projectMarker();
  assert.equal(elSpotMarker.hidden,false);
  markLandmark(null);
  assert.equal(elSpotMarker.hidden,true);
});

test("an old note marker stays hidden on the provisional view", bounded, () => {
  const elSpotMarker = {hidden:true, style:{}};
  const film = {track:{frames:[{pos:[0,0,0],quat:[0,0,0,1]}],camera:{hFov:90}}};
  const context = { landmark:null, marker:{frame:0,point:{world:[1,0,-2]}}, switches:{film}, state:{frame:0},
    projectPoint, elSpotMarker, currentSize:()=>[640,360], film:filmForLaunch(unmarked, "?timeline=1") };
  const { projectMarker } = pageFunctions(["placeMarker","projectMarker"], context);
  projectMarker();
  assert.equal(elSpotMarker.hidden, false);
  context.film = filmForLaunch(untouched, "?timeline=1");
  projectMarker();
  assert.equal(elSpotMarker.hidden, true);
});

test("graphics loss replaces the stage and masks later engine errors", bounded, () => {
  const elStage={hidden:false},elError={hidden:true,textContent:"",classList:{add:noop}};
  const context={deviceStopped:false,graphicsStopped,isGraphicsLoss,elStage,elError,elWatchError:{},state:{},
    console:silent,stopAudio:noop,cancelRaf:noop,failPendingExact:noop,updateHud:noop};
  const {showError,clearError}=pageFunctions(["showError","oneLineError","clearError"],context);
  showError(Error("A valid external Instance reference no longer exists."));
  assert.equal(elStage.hidden,true);
  assert.equal(elError.textContent,graphicsStopped);
  clearError();
  showError(Error("backend reference error"));
  assert.equal(elError.textContent,graphicsStopped);
  assert.equal(elError.hidden,false);
});
