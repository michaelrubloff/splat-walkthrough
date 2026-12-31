import * as THREE from "three/webgpu";
import { Discard, If, max, uniform, vec3, vec4 } from "three/tsl";
import {
  createRenderer, GpuArrays, loadSplats, SplatCollection, SplatGenerator, SplatProjection, SplatRenderer, Splats,
  type AnySplatObject, type ArrayData, type CovSplatNode, type SplatView,
} from "@sparkjsdev/radix";
import { loadAir, type AirMap } from "./air.ts";
import { ensureWeather, weatherProblem, WEATHER_METHOD, type WeatherPass } from "./weather.tsl.ts";
import { createIspPass, createSensorPass } from "./camera-sim.tsl.ts";
import { cocNode, createFitLayer, fitPieceDepth, type FitLayer } from "./fitLayer.ts";
import { apertureFor, dofRadius } from "./dof.ts";
import { loadPlyParallel, loadPlyStream, loadScanCache, openScanCache, PlyWorkerPool, PlyWorkerStartError, type StagedScan } from "./plyStream.ts";
import { createScanStage, uploadBase, type ScanStage, type StagePart } from "./scanStage.ts";
import { pickIndexedCapture } from "./capturePick.ts";
import { createBloom, createSkyQuad, type Sky } from "./glow.tsl.ts";
import { createFormations, type Formations } from "./formationDraw.ts";
import { createFx, withSpill, type Fx, type FxModeSet } from "./fxlib.ts";
import type { PieceLightState } from "./fitShade.ts";
import type { PaintSeat } from "./kinds/paintSeat.ts";
import type { P3, UV, V3 } from "./gfxPlan.ts";
import { createPortalFx, portalPasses, type PortalPass } from "./portalFx.ts";
import { portalGlowStrength, portalRadius } from "./portalMath.ts";
import type { Background } from "./room.ts";
import { grainScaleFor, maxSplatRadius } from "./shape.ts";
import {
  backendPlan, fileKind, fxWindow, gpuInfo, refTargetSize, rendererContext,
  type FilmDef, type FilmState, type FrameInputs, type FxDef, type GpuInfo, type PhoneCam, type SceneFrame,
} from "./track.ts";

export { backendPlan, refTargetSize };
export const ENGINE_KIND = "radix";
export type Mode = "final" | "meter";
export type EngineDebug = {
  /** Diagnostic light on a named fitted label. Its face emits color and lights the scan within radius meters. */
  pieceLight?: { name: string; color: V3; radius: number; power: number };
  /**
   * Calibration check: a matte fitted plate of albedo 0.85, 0.4 m square, centered at `at` and facing the room
   * direction `normal` (flat on its back, facing up, without one). It needs a film with a fitted piece.
   */
  whitePlate?: { at: P3; normal?: UV };
  /**
   * Playback check of a screen's frames (public/screens/<name>/, tools/screenframes.py): a plain quad showing clip
   * frame frameIndex(t, tOn, ...) from film time tOn. With `at` it stands in the scan, centered there and facing the
   * room direction `normal`, `w` meters wide (1.6); without, it rides `dist` meters (0.35) in front of the lens, `w`
   * wide (0.3), so every frame of a walk sees it whole.
   */
  screenTest?: { name: string; tOn: number; w?: number; at?: P3; normal?: UV; dist?: number };
  /** The graphics without the light they throw on the scan (their piece lights), to compare a frame with it. */
  noSpill?: boolean;
  unlitPiece?: string | true; // keep this piece in the still with its lamps off; true switches off all lamps
  profileGfx?: boolean; // opt-in per-piece CPU construction and animation timings
  backend?: "webgl2";
  maxSh?: number; clear?: number; noDof?: boolean; minAlpha?: number;
  noGlow?: boolean; noFx?: boolean; sortBits?: 24 | 32;
  profile?: boolean; // Radix's GpuProfiler as renderer.inspector, with timestamps where the browser gives them
};
export type ScanTables = Map<string, { name: string; stamp: string; data: ArrayData }>;
export type EngineOptions = {
  width: number; height: number; host: HTMLElement; plyUrl: string; scene: SceneFrame; cam: PhoneCam;
  debug?: EngineDebug; background?: Background; film?: FilmDef; fx?: FxDef;
  fileUrl?: (file: string) => string;
  repaint?: import("./repaint.ts").Repaint;
  preloaded?: Map<string, { name?: string; stamp: string; data: ArrayData }>;
  scanWorkers?: { url: string; count: number };
  scanCache?: {
    url: (name: string) => string | undefined;
    formatKey?: string;
    result?: (name: string, hit: boolean) => void;
    save?: (name: string, stamp: string, data: ArrayData) => void;
  };
  stamps?: Record<string, string>;
  fxModes?: FxModeSet;
  fit?: boolean;
  hasGraphics?: boolean;
  onGpu?: (info: GpuInfo) => void;
  /**
   * Return once a saved scan's base color is up, and leave its view-dependent color to engine.stage. Only on WebGPU and
   * without fitted graphics, whose light is baked from the scan. Whoever asks must finish the stage: a render never does.
   */
  baseFirst?: boolean;
  onMark?: (name: "base-read" | "base-uploaded" | "rest-read") => void;
};
type LayerEntry = { place: number; visible: boolean; object: AnySplatObject };
type StoredEntry = LayerEntry & {
  file: number; data: ArrayData; arrays: GpuArrays; matrix: THREE.Matrix4; leaves?: Uint32Array;
  source?: { url: string; name: string; stamp: string; painted?: boolean };
  captured?: AnySplatObject; // Original reader even when the film swaps in an active modifier.
};
export type PlaceObject =
  | (StoredEntry & { kind: "capture" })
  | (StoredEntry & { kind: "sky" })
  | (StoredEntry & { kind: "added"; snowWeight?: { current: number; at(t: number): number } })
  | (LayerEntry & { kind: "effect" });

// Depth of field with a sharp zone, per splat in view space. It reproduces what the Spark engine did in its
// splat shader: the on-screen footprint is widened by a Gaussian of sigma
//   focalPx * tan(aperture / 2) * max(0, |d - f| / d - focusBand)   (pixels)
// and the opacity is lowered by sqrt(det(S) / det(S + blur)), with S the splat's projected 2D covariance.
// That blur takes the place of the 0.3 px^2 anti-aliasing blur where it is larger, and is capped at the splat
// size cap. Radix adds its own 0.3 afterwards with the same opacity rule, so only the excess over 0.3 is added
// here: the two opacity factors then multiply to exactly the single factor Spark applied.
// The blur goes on xx and yy only. With the projection's Jacobian J = [[1, 0, x/d], [0, 1, y/d]] / d, that adds
// the same amount to both diagonal terms of J S J^T and nothing else, which is an isotropic blur on screen.
//
// Before that, with eightBit set, each splat's final color and opacity are clamped to 0..1 and rounded to 8 bits.
// The Spark engine stored every generated splat that way (its packed encoding) after effects and view-dependent
// color, so highlights over white were clipped per channel and a portal's embers never went over white. Films
// approved on Spark have that look. A film that asks for float splats (film.extSplats) keeps the full range, as
// it did on Spark, and only there can a color written above the glow's key bloom.
const AA_BLUR = 0.3;
export const dofBlurCpu = (depth: number, focus: number, apertureTan: number, focalPx: number, focusBand: number) =>
  depth > 0 ? dofRadius(depth, focus, 2 * Math.atan(apertureTan), focusBand) / depth * focalPx : 0;

const makeDof = (band: number, focalPx: number, radiusCapPx: number, eightBit: boolean) => {
  const focus = uniform(1);
  const apertureTan = uniform(0);
  const focusBand = uniform(band);
  const covModifier = (s: CovSplatNode) => {
    const out = s.toVar();
    if (eightBit) {
      out.get("rgb").assign(s.get("rgb").clamp(0, 1).mul(255).round().div(255));
      out.get("opacity").assign(s.get("opacity").clamp(0, 1).mul(255).round().div(255));
    }
    const center = s.get("center");
    const depth = center.z.negate();
    If(depth.greaterThan(0).and(apertureTan.greaterThan(0)), () => {
      const radiusPx = cocNode(depth, focus, apertureTan, focalPx, focusBand);
      const extraPx = radiusPx.mul(radiusPx).min(radiusCapPx * radiusCapPx).sub(AA_BLUR);
      If(extraPx.greaterThan(0), () => {
        const pxToView = depth.div(focalPx);
        const extra = extraPx.mul(pxToView).mul(pxToView);
        const diagonal = s.get("xxyyzz");
        const off = s.get("xyxzyz");
        const jx = center.x.div(depth);
        const jy = center.y.div(depth);
        const a = diagonal.x.add(jx.mul(off.y).mul(2)).add(jx.mul(jx).mul(diagonal.z));
        const d = diagonal.y.add(jy.mul(off.z).mul(2)).add(jy.mul(jy).mul(diagonal.z));
        const b = off.x.add(jx.mul(off.z)).add(jy.mul(off.y)).add(jx.mul(jy).mul(diagonal.z));
        const det = a.mul(d).sub(b.mul(b));
        const widenedDet = a.add(extra).mul(d.add(extra)).sub(b.mul(b));
        const ratio = widenedDet.greaterThan(0).select(max(det, 0).div(widenedDet), 0);
        out.get("opacity").assign(out.get("opacity").mul(ratio.sqrt()));
        // (the struct getters are typed loosely, so the scalar needs a cast to build the vec3)
        out.get("xxyyzz").assign(diagonal.add(vec3(extra as never, extra as never, 0)));
      });
    });
    return out;
  };
  return { focus, apertureTan, band, focalPx, radiusCapPx, covModifier };
};

export type Engine = {
  renderer: THREE.WebGPURenderer; gpu: GpuInfo; scene: THREE.Scene; refCam: THREE.PerspectiveCamera;
  rtRef: THREE.RenderTarget; rtA: THREE.RenderTarget; cam: PhoneCam; clear: number; noDof: boolean;
  layers: PlaceObject[][]; film?: FilmDef; splats: SplatRenderer;
  probeTargets?: Set<THREE.CubeRenderTarget>;
  fit?: FitLayer;
  hasGraphics?: boolean;
  fitKeyLight?: V3 | null;
  fitDaylight?: number;
  pieceLights?: PieceLightState;
  paintSeat?: PaintSeat;
  /** What the graphics made of splats are drawn from. It outlives a swap of the effects. */
  formations?: Formations;
  disposeGfxPieces?: () => void;
  debugUnlitPiece?: EngineDebug["unlitPiece"];
  debugPieceLight?: EngineDebug["pieceLight"];
  debugNoSpill?: boolean;
  debugWhitePlate?: EngineDebug["whitePlate"];
  debugScreenTest?: EngineDebug["screenTest"];
  debugProfileGfx?: boolean;
  /** Where the page serves a file of public/ (EngineOptions.fileUrl): a screen's frames, a place's capture. */
  fileUrl?: (file: string) => string;
  passA: ReturnType<typeof createSensorPass>; passB: ReturnType<typeof createIspPass>;
  dof: ReturnType<typeof makeDof>; bgSky?: Sky; skyDay?: Sky; skyQuad?: ReturnType<typeof createSkyQuad>;
  portals?: { fx: ReturnType<typeof createPortalFx>; near: SplatView; far: SplatView; drop: ReturnType<typeof makeDof>["covModifier"] };
  air?: AirMap;
  weather?: WeatherPass; weatherProblem?: string;
  effects?: Fx; glow?: ReturnType<typeof createBloom>; effectsGlow: number;
  glowKey?: number; fxModes?: FxModeSet; bindLights?: (fx: Fx) => void;
  debugNoFx?: boolean; debugNoGlow?: boolean; debugClear?: number;
  /** Present while and after a scan opened from its base color. Pictures lack view-dependent color until it is done. */
  stage?: ScanStage;
  pending?: Promise<void>; disposed?: boolean; release: () => void;
};

// WebGPU retains the canvas image when its presented texture expires. WebGL2 needs
// its drawing buffer preserved from the first getContext call on that canvas.
async function phoneRenderer({ backend, profile }: EngineDebug = {}) {
  const timed = profile && { profile };
  const fallback = () => {
    const canvas = document.createElement("canvas");
    if (!canvas.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false, alpha: true })) {
      throw new Error("WebGL2 context creation failed");
    }
    return createRenderer({ canvas, backend: "webgpu-gl", directCanvas: true, antialias: false, ...timed });
  };
  if (backend === "webgl2" || !("gpu" in navigator) || !navigator.gpu) return fallback();
  const renderer = await createRenderer({ directCanvas: true, antialias: false, ...timed });
  if ("getParameter" in rendererContext(renderer)) {
    // Device creation failed and three selected WebGL2 on its original canvas.
    await renderer.dispose();
    return fallback();
  }
  return renderer;
}

// The sensor decodes the blended half-float reference. Radix's fragment.color
// runs before its target-dependent decode, so supply the whole fragment stage.
// Keep EWA's Gaussian coverage, alpha cap and minAlpha discard.
const ewa = SplatProjection.get("ewa").fragment;
const phoneProjection = SplatProjection.define("splat-walkthrough-phone", {
  extends: "ewa",
  fragment(ctx) {
    const alpha = ewa.alpha({ ...ctx, distanceSquared: ewa.distanceSquared(ctx) }).min(1).toVar();
    If(alpha.lessThan(ctx.params.minAlpha), () => { Discard(); });
    return SplatProjection.weighted(ctx.varyings.rgb, alpha);
  },
});

const fitName = "splat-walkthrough-phone-fit";
export const enginePlan = (o: EngineOptions, backend: GpuInfo["backend"]) =>
  o.fit && backend === "webgpu" ? { projection: fitName, colorTargets: 3 } : { projection: phoneProjection.name, colorTargets: 1 };

export function fitProjection() {
  if (SplatProjection.names().includes(fitName)) return SplatProjection.get(fitName);
  const vertex = SplatProjection.get("ewa").vertex;
  return SplatProjection.define(fitName, {
    extends: "ewa",
    varyings: { viewDepth: "float" },
    vertex: { placeCorner(ctx) {
      vertex.placeCorner(ctx);
      ctx.out.get("viewDepth").assign(vertex.center(ctx).z.negate());
    } },
    fragment(ctx) {
      const alpha = ewa.alpha({ ...ctx, distanceSquared: ewa.distanceSquared(ctx) }).min(1).toVar();
      If(alpha.lessThan(ctx.params.minAlpha), () => { Discard(); });
      const z = ctx.varyings.viewDepth;
      const piece = fitPieceDepth().toVar();
      const behind = piece.greaterThan(0).and(z.greaterThanEqual(piece));
      const color = SplatProjection.weighted(ctx.varyings.rgb, alpha);
      return {
        output: behind.select(vec4(0), color),
        behind: behind.select(color, vec4(0)),
        // Radix reserves "depth" for hardware depth, so weighted scan depth is named "splatDepth".
        splatDepth: SplatProjection.weighted(z, alpha),
      };
    },
  });
}

function captureMatrix(scene: SceneFrame) {
  const pose = new THREE.Object3D();
  pose.scale.setScalar(scene.scale);
  pose.rotation.set(scene.rot[0] + (scene.flipX ? Math.PI : 0), scene.rot[1], scene.rot[2], "XYZ");
  pose.position.y = -scene.floor;
  pose.updateMatrix();
  return pose.matrix;
}

function leafIndices(data: ArrayData) {
  const tree = Splats.findLodTree(data);
  if (!tree) return undefined;
  const nodes = tree.channels.node.data;
  const leaves = new Uint32Array(data.count);
  let count = 0;
  for (let i = 0; i < data.count; i++) {
    if (nodes[2 * i] === 0) leaves[count++] = i;
  }
  return leaves.subarray(0, count);
}

async function loadScan(url: string, workers?: PlyWorkerPool, signal?: AbortSignal) {
  const scan = new URL(url, document.baseURI);
  if (/\.ply$/i.test(scan.pathname)) {
    try {
      if (workers) {
        try {
          // Resolve relative scans against the page, even when the worker script lives elsewhere.
          return await loadPlyParallel(scan.href, { workers, signal });
        } catch (error) {
          if (!(error instanceof PlyWorkerStartError || (error instanceof Error && error.message.startsWith("plyStream: no ranges")))) throw error;
        }
      }
      return await loadPlyStream(url, { signal });
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith("plyStream: unsupported"))) throw error;
    }
  }
  return loadSplats(url);
}

type LoadedScan = { data: ArrayData; rest?: StagedScan["rest"]; source: NonNullable<StoredEntry["source"]> };
async function loadScans(places: { files: string[] }[], o: EngineOptions, baseFirst: boolean, controller: AbortController) {
  const repaint = o.repaint;
  if (repaint && !/\.ply$/i.test(places[repaint.place]?.files[0] ?? ""))
    throw Error("Missing inventoried PLY place for repaint.");
  const workers = o.scanWorkers && typeof Worker !== "undefined" ? new PlyWorkerPool(o.scanWorkers) : undefined;
  try {
    return await Promise.all(places.map((def, place) => Promise.all(def.files.map(async (name, file): Promise<LoadedScan> => {
      const url = place === 0 && file === 0 ? o.plyUrl : (o.fileUrl?.(name) ?? name);
      const table = o.preloaded?.get(url);
      const source = { url, name, stamp: table?.stamp ?? o.stamps?.[name] ?? "" };
      // Never apply source rows to an opaque cache, reduced copy or a different layout.
      if (repaint && repaint.place === place && file === 0) {
        const data = await loadPlyStream(url, { signal: controller.signal, repaint });
        return { data, source: { ...source, painted: true } };
      }
      if (table) return { data: table.data, source };
      const cache = /\.ply$/i.test(name) ? o.scanCache : undefined;
      const cached = cache?.url(name);
      if (cached) {
        try {
          const options = { signal: controller.signal, stamp: o.stamps?.[name], formatKey: cache?.formatKey };
          const scan: StagedScan = baseFirst ? await openScanCache(cached, options) : { data: await loadScanCache(cached, options) };
          cache?.result?.(name, true);
          return { ...scan, source };
        } catch {
          controller.signal.throwIfAborted();
        }
      }
      cache?.result?.(name, false);
      const data = await loadScan(url, workers, controller.signal).catch(error => {
        if (fileKind(def, file) === "added") throw new Error(`Cannot read added file public/${name}: ${error}`);
        throw error;
      });
      if (cache?.save) {
        try {
          void Promise.resolve(cache.save(name, source.stamp, data)).catch(() => {});
        } catch { /* A failed save must not prevent opening the scan. */ }
      }
      return { data, source };
    }))));
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    workers?.terminate();
  }
}

/** Take before disposal empties the layers. Only CPU tables and their provenance escape. */
export function takeTables(e: Engine): ScanTables {
  const tables: ScanTables = new Map();
  for (const entry of e.layers.flat()) {
    // A table still being filled would be kept as if it were whole.
    if (entry.kind === "effect" || !entry.source || entry.source.painted || e.stage?.incomplete(entry.data)) continue;
    const { url, name, stamp } = entry.source;
    tables.set(url, { name, stamp, data: entry.data });
  }
  return tables;
}

function glowingRing(film?: FilmDef) {
  return film?.portals.length && film.look && film.look.glow > 0 ? film.look : undefined;
}

// The meter skips color effects and procedural draws. Installed snow is geometry,
// so keep its arrival and thaw on the film clock, with the usual daytime backdrop.
function meterEffects(fx?: FxDef): FxDef | undefined {
  const items = fx?.items.filter(it => it.kind === "builtSnow");
  return fx && items?.length ? { ...fx, items } : undefined;
}

function daySky(fx?: FxDef): Sky | undefined {
  for (const effect of fx?.items ?? []) {
    if (effect.kind === "night" && effect.sky) {
      const [top, low] = effect.sky.day;
      return { top: new THREE.Color().fromArray(top), low: new THREE.Color().fromArray(low), ...(effect.sky.dayFlat && { ground: 1 }) };
    }
  }
}

/** The engine owns the current bloom. A resize detaches the old one until its trial draw succeeds. */
export function syncEffectsGlow(e: Engine) {
  const ring = glowingRing(e.film);
  const fx = e.effects;
  e.effectsGlow = !ring && fx?.glows && !e.debugNoGlow ? Math.max(0, fx.glow) : 0;
  const needed = !e.debugNoGlow && (ring || e.effectsGlow > 0);
  const key = ring?.glowKey ?? fx?.glowKey;
  if (needed && e.glow && e.glowKey === key) return;
  const old = e.glow;
  e.glow = needed ? createBloom(e.renderer, e.fit?.reference ?? e.rtRef, key) : undefined;
  e.glowKey = needed ? key : undefined;
  old?.dispose();
}

/** Why this engine cannot draw the fog in `fx`, naming the entry. */
export function weatherIssue(e: Engine, fx: FxDef | undefined) {
  const why = weatherProblem(e);
  return why && `EFFECTS[${fx?.items.findIndex(it => it.kind === "fog")}] ${why}`;
}

function checkWeather(e: Engine, fx: FxDef | undefined) {
  if (e.effects?.weather) e.weatherProblem = weatherIssue(e, fx);
}

const hasFormation = (fx?: FxDef) => !!fx?.items.some(it => it.kind === "formation");

/** Call in the view queue after e.pending settles, never during a draw. */
export function replaceEffects(e: Engine, fx: FxDef | undefined, modes = e.fxModes) {
  if (fx?.items.some(it => it.kind === "snow" && it.shelter)) throw new Error("Roof-aware snow needs a fresh air map. Remount the scene.");
  if (fx?.items.some(it => it.kind === "morph")) throw new Error("replaceEffects cannot take a morph; remount");
  if (e.effects) {
    e.effects.uninstall(e.layers);
    // In Radix's CPU sort mode an applied order also holds its collection live.
    // Drop it before changing collections. drawSplats sorts again before rendering.
    if (e.portals) {
      for (const view of [e.portals.near, e.portals.far]) {
        view.dropOrders();
        view.collection = SplatCollection.EMPTY;
      }
    } else e.splats?.view?.dropOrders();
    if (e.splats) e.splats.collection = SplatCollection.EMPTY;
    e.effects.dispose();
  }
  if (hasFormation(fx)) e.formations ??= createFormations(e.renderer);
  const active = e.debugNoFx ? meterEffects(fx) : fx;
  e.effects = active?.items.length ? createFx(active, glowingRing(e.film)?.glowKey ?? active.glowKey, modes, e.formations) : undefined;
  const effects = e.effects;
  checkWeather(e, fx);
  if (!effects?.weather && (e.weather || e.weatherProblem)) {
    e.weather?.dispose();
    e.weather = undefined;
    e.air = undefined;
    e.weatherProblem = undefined;
  }
  if (effects) {
    effects.install(e.layers);
    e.bindLights?.(effects);
  }
  syncEffectsGlow(e);
  e.skyDay = e.debugNoFx && e.debugClear === undefined ? daySky(fx) : undefined;
  if (!e.skyQuad) {
    const hasSky = effects && fx?.items.some(it => {
      const [start, end] = fxWindow(it);
      return effects.sky((start + end) / 2);
    });
    if (e.skyDay || hasSky) e.skyQuad = createSkyQuad(e.renderer);
  }
}

export const createEngine = async (o: EngineOptions): Promise<Engine> => {
  const { cam, debug, film, width, height } = o;
  const renderer = await phoneRenderer(debug);
  const cleanup: (() => void)[] = [];
  const own = <T extends { dispose(): void }>(resource: T) => {
    cleanup.push(() => resource.dispose());
    return resource;
  };
  const release = () => {
    while (cleanup.length) cleanup.pop()!();
  };
  try {
    const gpu = gpuInfo(renderer);
    const plan = enginePlan(o, gpu.backend);
    if (plan.projection === fitName) fitProjection();
    o.onGpu?.(gpu);
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    const canvas = renderer.domElement;
    canvas.style.width = canvas.style.height = "100%";
    o.host.appendChild(canvas);
    cleanup.push(() => canvas.remove());

    const { refW, refH, refTan, outTan } = refTargetSize(cam, width, height);
    const rtRef = own(new THREE.RenderTarget(refW, refH, {
      count: plan.colorTargets,
      type: THREE.HalfFloatType, colorSpace: THREE.NoColorSpace, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: plan.colorTargets === 1,
    }));
    const rtA = own(new THREE.RenderTarget(width, height, {
      type: THREE.HalfFloatType, colorSpace: THREE.NoColorSpace, depthBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    }));
    const refCam = new THREE.PerspectiveCamera(2 * Math.atan(refTan[1]) * (180 / Math.PI),
      refTan[0] / refTan[1], 0.1, film?.far ?? 200);
    const layers: PlaceObject[][] = [];
    const places = film?.places ?? [{ files: ["scene.ply"], matrix: captureMatrix(o.scene).elements }];
    const reading = new AbortController();
    const scans = await loadScans(places, o, !!o.baseFirst && gpu.backend === "webgpu" && !o.fit, reading);
    const staged: StagePart[] = [];
    if (scans.flat().some(scan => scan.rest)) cleanup.push(() => reading.abort());
    o.onMark?.("base-read");
    for (const [place, def] of places.entries()) {
      const matrix = new THREE.Matrix4().fromArray(def.matrix);
      const layer: PlaceObject[] = [];
      for (const [file, { data, source, rest }] of scans[place].entries()) {
        const arrays = own(rest ? uploadBase(renderer, data, rest.bundle) : GpuArrays.fromData(renderer, data));
        if (rest) staged.push({ data, arrays, ...rest });
        const leaves = leafIndices(data);
        let object: AnySplatObject;
        if (leaves) {
          const indices = own(SplatGenerator.indices(renderer, leaves));
          const generator = SplatGenerator.forArrays(arrays, { remap: "indices" });
          object = { generator, data: { splats: arrays, indices }, count: leaves.length, matrixWorld: matrix };
        } else {
          object = SplatCollection.arrays(arrays, { matrixWorld: matrix });
        }
        const kind = fileKind(def, file);
        const visible = true;
        layer.push({ place, file, kind, visible, data, arrays, matrix, object, leaves, captured: object, source });
      }
      layers.push(layer);
    }
    if (o.onMark && gpu.backend === "webgpu") {
      void Promise.resolve(finishFrame({ renderer })).then(() => o.onMark!("base-uploaded"), () => {});
    }
    const ringGlow = glowingRing(film);
    const formations = hasFormation(o.fx) ? own(createFormations(renderer)) : undefined;
    const fxDef = debug?.noFx ? meterEffects(o.fx) : o.fx;
    const shelter = fxDef?.items.some(it => it.kind === "snow" && it.shelter);
    const air = shelter ? await loadAir(o.fileUrl, 0) : undefined;
    if (air && (!air.stamp.bytes || places.length !== 1))
      throw Error("Roof-aware snow needs a one-place map. Run tools/airmap.py.");
    const effects = fxDef?.items.length ? createFx(fxDef, ringGlow?.glowKey ?? fxDef.glowKey, o.fxModes, formations, air) : undefined;
    effects?.install(layers);
    const scene = new THREE.Scene();
    const dof = makeDof(cam.focusBand, refW / (2 * refTan[0]), maxSplatRadius(width, height), !film?.extSplats);
    const fit = plan.projection === fitName ? own(createFitLayer({ rtRef, refCam, dof })) : undefined;
    const reference = fit?.reference ?? rtRef;
    const splats = own(new SplatRenderer({
      renderer, collection: new SplatCollection((layers[0] ?? []).filter(o => o.visible).map(o => o.object)),
      method: plan.projection, sortBits: debug?.sortBits ?? 32, autoSort: false,
      params: debug?.minAlpha === undefined ? {} : { minAlpha: debug.minAlpha },
      objectParams: {
        blurAmount: 0.3, maxPixelRadius: maxSplatRadius(width, height), focalDistance: 0, apertureTan: 0,
        ...(debug?.maxSh === undefined ? {} : { maxShDegree: debug.maxSh }),
      },
      covModifier: dof.covModifier, modifierSpace: "view",
    }));
    scene.add(splats);
    let portals: Engine["portals"];
    if (film?.portals.length) {
      const fx = createPortalFx(film);
      const keep = fx.clip("keepThrough");
      const drop = fx.clip("dropThrough");
      const far = splats.viewFor("portal-far", {
        collection: SplatCollection.EMPTY, covModifier: s => dof.covModifier(keep(s)),
      });
      const near = splats.viewFor("portal-near", { collection: SplatCollection.EMPTY });
      portals = { fx, near, far, drop: s => dof.covModifier(drop(s)) };
      splats.view = near;
    } else if (backendPlan(gpu) === "exact-wait") {
      splats.view = splats.viewFor("phone");
    }

    let skyDay: Sky | undefined;
    let bgSky: Sky | undefined;
    let bgClear = 0;
    if (debug?.clear === undefined) {
      if (debug?.noFx) skyDay = daySky(o.fx);
      if (o.background && "sky" in o.background) {
        const { top, low } = o.background.sky;
        bgSky = { top: new THREE.Color(...top), low: new THREE.Color(...low) };
      } else if (o.background && "color" in o.background) {
        const [r, g, b] = o.background.color.map(v => Math.min(255, Math.max(0, Math.round(v * 255))));
        bgClear = (r << 16) | (g << 8) | b;
      }
    }
    const passA = createSensorPass(cam, width, height, reference.texture, refTan, outTan);
    own(passA.quad.material);
    // Restrict the highlight correction to Doorway drafts. Keep earlier films on their existing path.
    const passB = createIspPass(cam, width, height, rtA.texture, !!film?.aperture);
    own(passB.quad.material);
    const skyQuad = skyDay || bgSky || effects?.sky(0) ? createSkyQuad(renderer) : undefined;
    const engine: Engine = {
      renderer, gpu, scene, refCam, rtRef, rtA, cam, clear: debug?.clear ?? bgClear, noDof: debug?.noDof ?? false,
      layers, film, splats, passA, passB, dof, skyDay, bgSky, skyQuad, portals, effects, effectsGlow: 0, fit, release, formations,
      fxModes: o.fxModes, debugNoFx: debug?.noFx, debugNoGlow: debug?.noGlow, debugClear: debug?.clear,
      debugUnlitPiece: debug?.unlitPiece, debugPieceLight: debug?.pieceLight, debugWhitePlate: debug?.whitePlate, debugScreenTest: debug?.screenTest,
      debugProfileGfx: debug?.profileGfx,
      debugNoSpill: debug?.noSpill, fileUrl: o.fileUrl,
    };
    if (air) engine.air = air;
    if (o.hasGraphics) engine.hasGraphics = true;
    checkWeather(engine, o.fx);
    syncEffectsGlow(engine);
    if (staged.length) {
      // The degree is a uniform and at 0 the shader skips the SH textures, so switching it back compiles nothing.
      const { objectParams } = splats;
      const { maxShDegree } = objectParams;
      objectParams.maxShDegree = 0;
      engine.stage = createScanStage(staged, () => { objectParams.maxShDegree = maxShDegree; });
      if (o.onMark) void engine.stage.loaded.then(() => o.onMark!("rest-read"), () => {});
    }
    return engine;
  } catch (error) {
    release();
    await renderer.dispose();
    throw error;
  }
};

let enginePromise: Promise<Engine> | undefined;
let cached: Engine | undefined;
export const getEngine = (o: EngineOptions) => enginePromise ??= createEngine(o).then(
  e => {
    // Remotion and HyperFrames use the cached engine. A window instead
    // creates its own engine and can show the problem alongside the film.
    if (e.weatherProblem) {
      enginePromise = undefined;
      disposeEngine(e);
      throw Error(e.weatherProblem);
    }
    return cached = e;
  },
  error => { enginePromise = undefined; throw error; },
);

export const finishFrame = (e: Pick<Engine, "renderer">) => {
  const context = rendererContext(e.renderer);
  if ("getConfiguration" in context) return context.getConfiguration().device.queue.onSubmittedWorkDone();
  context.finish();
};

// Spark's portal fragment shader reconstructed each pixel's ray and depth from interpolated NDC.
// It intersected forward rays facing the disc with its plane, included the circumference, and
// compared fragment depth to hit depth with a small bias on either side. Its vertex shader
// supplied NDC. Radix tests the segment to the final splat center, so a footprint crossing
// the rim is kept or dropped as a whole. A near-side foreground splat can cover the opening.
async function drawSplats(e: Engine, camera: THREE.Camera, place: number, sky = e.skyDay ?? e.bgSky, fs?: FilmState, fit?: Pick<FitLayer, "prepare">,
  rawCapture = false, coverage = false): Promise<PieceLightState | undefined> {
  const portals = e.portals;
  const passes: PortalPass[] = portals && fs ? portalPasses(e.film!, fs) : [{ place, cut: "none" }];
  camera.updateWorldMatrix(true, false);
  if (portals && fs) portals.fx.update(fs, camera);
  const renderer = e.renderer;
  const previous = renderer.autoClear;
  const previousMrt = fit ? renderer.getMRT() : null;
  const seat = fit && e.paintSeat;
  const seated = (entry: PlaceObject, selected: AnySplatObject) =>
    seat?.enabled && entry.kind === "capture" ? seat.objectFor(entry.place, selected) : selected;
  try {
    renderer.autoClear = false;
    let spilled: PieceLightState | undefined; // the piece lights a pass lit the scan's captures with
    if (fit) fit.prepare(e);
    else {
      // A coverage draw leaves the target transparent black where the scan is not, without the film's background.
      const clear = new THREE.Color().setHex(coverage ? 0 : e.clear, THREE.LinearSRGBColorSpace);
      renderer.setClearColor(clear, coverage ? 0 : 1);
      renderer.clear();
      if (sky && !coverage) e.skyQuad?.(camera, sky);
    }
    for (const pass of passes) {
      const layer = e.layers[pass.place];
      if (!layer) throw new Error(`no capture for place ${pass.place}`);
      let objects: AnySplatObject[];
      const effect = e.debugNoFx ? undefined : fs?.morph, fx = e.effects;
      if (rawCapture) {
        // Surveys and fixed lighting probes use the original capture and its sky.
        objects = layer.flatMap(entry => entry.kind === "capture" || entry.kind === "sky" ? [entry.captured ?? entry.object] : []);
      } else if (pass.blendPlace !== undefined && effect !== undefined && fx) {
        const target = e.layers[pass.blendPlace];
        if (!target) throw new Error(`no capture for morph target place ${pass.blendPlace}`);
        objects = layer.concat(target).filter(o => o.visible).map(o => fx.trackReader(seated(o, fx.morphObject(effect, o))));
      } else {
        const lights = fit && !e.debugNoSpill && e.pieceLights;
        if (lights && lights.slots.length && layer.some(o => o.visible && o.kind === "capture")) spilled = lights;
        objects = layer.filter(o => o.visible).map(o => {
          // Portal and paint-seat readers use WeakMaps keyed by source object and generator,
          // spill by source object. A new Fx supplies new identities, so no cache flush is
          // needed. Retire the final wrapped generator with the Fx that owns its source.
          const source = seated(o, portals && fs ? portals.fx.objectFor(o) : o.object);
          const drawn = withSpill(source, o.kind, lights);
          return fx && (o.kind === "effect" || o.object !== o.captured) ? fx.trackReader(drawn) : drawn;
        });
      }
      const ring = fs && portals?.fx.ring;
      if (pass.cut !== "keepThrough" && ring) objects.push(ring);

      let view = e.splats.view;
      if (portals) {
        view = pass.cut === "keepThrough" ? portals.far : portals.near;
        if (view === portals.near) view.covModifier = pass.cut === "dropThrough" ? portals.drop : e.dof.covModifier;
        e.splats.view = view;
      }
      const current = (view?.collection ?? e.splats.collection).objects;
      if (objects.length !== current.length || objects.some((obj, i) => obj !== current[i].object)) {
        const collection = new SplatCollection(objects);
        if (view?.collection) view.collection = collection;
        else e.splats.collection = collection;
      }
      if (backendPlan(e.gpu) === "exact-wait") {
        view!.apply(await view!.sort(camera));
      }
      // A render-pass clear honors the transparent clear color on all three MRT attachments.
      if (fit) renderer.autoClear = pass === passes[0];
      renderer.render(e.scene, camera);
    }
    return spilled;
  } finally {
    if (fit) renderer.setMRT(previousMrt);
    renderer.autoClear = previous;
  }
}

// A place draw and a phone frame share uniforms and targets, including while a
// fallback sort is on the worker. Finish one request before starting another.
export function drawInOrder(e: Engine, draw: () => Promise<void>): Promise<void> {
  if (e.disposed) return Promise.reject(new Error("the phone renderer is disposed"));
  const next = e.pending ? e.pending.then(draw, draw) : draw();
  e.pending = next;
  const done = () => { if (e.pending === next) e.pending = undefined; };
  void next.then(done, done);
  return next;
}

export const drawPlace = (e: Engine, camera: THREE.Camera, place = 0,
  probe?: { target: THREE.CubeRenderTarget; face: number; coverage?: boolean }) => {
  const r = e.renderer;
  const target = probe?.target ?? r.getRenderTarget();
  const face = probe?.face ?? r.getActiveCubeFace();
  const mip = probe ? 0 : r.getActiveMipmapLevel();
  return drawInOrder(e, async () => {
    const prevTarget = r.getRenderTarget(), prevFace = r.getActiveCubeFace(), prevMip = r.getActiveMipmapLevel();
    const aperture = e.dof.apertureTan.value;
    const mrt = probe && r.getMRT();
    const state = probe && { camera: camera.layers.mask, splats: e.splats.layers.mask,
      clear: r.getClearColor(new THREE.Color()), alpha: r.getClearAlpha() };
    try {
      if (probe) {
        // The probe camera sees only the splat renderer. Existing pieces can keep animating.
        const probeLayer = 4;
        camera.layers.set(probeLayer);
        e.splats.layers.enable(probeLayer);
        r.setMRT(null);
      }
      r.setRenderTarget(target, face, mip);
      e.dof.apertureTan.value = 0;
      // The survey draws straight to the caller's target with the original raw-color projection.
      if (e.fit) e.splats.method = phoneProjection.name;
      const rawCapture = !!probe || e.layers[place]?.some(entry => entry.kind === "added");
      await drawSplats(e, camera, place, undefined, undefined, undefined, rawCapture, !!probe?.coverage);
      await finishFrame(e);
    } finally {
      if (e.fit) e.splats.method = fitName;
      if (state) {
        camera.layers.mask = state.camera;
        e.splats.layers.mask = state.splats;
        r.setClearColor(state.clear, state.alpha);
        e.dof.apertureTan.value = aperture;
        r.setMRT(mrt ?? null);
        r.setRenderTarget(prevTarget, prevFace, prevMip);
      }
    }
  });
};

// Warm the active places with the same portal lighting and projection as a frame.
// A time alone doesn't give the walk's lens pose, so use the current reference camera.
function warmPortalState(e: Engine, place: number, t: number): FilmState | undefined {
  if (!e.portals) return;
  const portals = e.film!.portals;
  let portal = portals.findIndex(p => !p.morphOnly);
  if (portal < 0) return;
  for (const [i, p] of portals.entries()) if (!p.morphOnly && t >= p.clock.ignite - 0.5) portal = i;
  const p = portals[portal];
  const pose = new THREE.Matrix4().fromArray(p.matrix);
  const planeDist = e.refCam.position.clone().sub(new THREE.Vector3().setFromMatrixPosition(pose))
    .dot(new THREE.Vector3().setFromMatrixColumn(pose, 2));
  return { t, place, portal, planeDist, radius: portalRadius(t, p.clock, p.radius) };
}

async function drawScene(e: Engine, t: number, place: number, sky?: Sky, fs?: FilmState, warm = false) {
  const current = e.effects?.weather?.(t);
  if (current && !e.weatherProblem) {
    e.air ??= await loadAir(e.fileUrl, current.ground ?? 0);
    const weather = ensureWeather(e);
    const previous = e.splats.method;
    try {
      e.splats.method = WEATHER_METHOD;
      await drawSplats(e, e.refCam, place, sky, fs, weather);
    } finally {
      e.splats.method = previous;
    }
    weather.pass(current, sky);
    return;
  }
  const spilled = await drawSplats(e, e.refCam, place, sky, fs, e.fit);
  if (!warm) e.fit?.composite(e, sky, spilled);
}

export async function warmEffects(e: Engine, times: number[]) {
  for (const t of times) await drawInOrder(e, async () => {
    if (!e.effects) return;
    const r = e.renderer;
    const target = r.getRenderTarget(), face = r.getActiveCubeFace(), mip = r.getActiveMipmapLevel();
    const mrt = r.getMRT(), autoClear = r.autoClear;
    const clear = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha();
    try {
      e.effects.update(t, e.refCam.position);
      const sky = e.effects.sky(t) ?? e.skyDay ?? e.bgSky;
      // The sensor only reads after renderFrame resets the clock and redraws rtRef.
      // Use the real attachments (including fit's three-way MRT), never the canvas.
      r.setMRT(null);
      const active = e.layers.flatMap((layer, i) => layer.some(o =>
        o.visible && (o.kind === "effect" || o.object !== o.captured)) ? [i] : []);
      for (const place of active.length ? active : [0]) {
        r.setRenderTarget(e.rtRef);
        await drawScene(e, t, place, sky, warmPortalState(e, place, t), true);
      }
      await finishFrame(e);
    } finally {
      r.setMRT(mrt);
      r.setRenderTarget(target, face, mip);
      r.setClearColor(clear, alpha);
      r.autoClear = autoClear;
    }
  });
}

// The caller owns the draw queue and the final GPU wait.
export async function renderFrameTo(e: Engine, inp: FrameInputs, mode: Mode, target: THREE.RenderTarget | null, pupilOverride?: number) {
  if (!Number.isFinite(inp.focus) || inp.focus <= 0) throw new Error(`frame ${inp.frame}: no valid focus distance (${inp.focus})`);
  e.refCam.position.fromArray(inp.pos);
  e.refCam.quaternion.fromArray(inp.quat);
  e.dof.focus.value = inp.focus;
  const angle = apertureFor(pupilOverride ?? (e.noDof ? 0 : inp.pupilMm), inp.focus);
  e.dof.apertureTan.value = Math.tan(angle / 2);
  e.renderer.setRenderTarget(e.rtRef);
  let sky = e.skyDay ?? e.bgSky;
  if (e.effects) {
    const t = inp.t ?? inp.film?.t;
    if (t === undefined) throw new Error(`frame ${inp.frame}: no clock for a film with effects (export the track again)`);
    e.effects.update(t, e.refCam.position);
    sky = e.effects.sky(t) ?? e.skyDay ?? e.bgSky;
  }
  const fs = inp.film;
  if (e.portals && !fs) throw new Error(`frame ${inp.frame}: no film state for a film with portals (export the track again)`);
  await drawScene(e, inp.t ?? fs?.t ?? 0, fs?.place ?? 0, sky, fs);
  if (e.glow) {
    const ringGlow = fs && e.film && (!e.film.portals[fs.portal]?.morphOnly || e.effects?.glows);
    const strength = ringGlow && e.portals && e.film?.look && e.effectsGlow === 0
      ? portalGlowStrength(e.film.look.glow, fs.planeDist) : e.effectsGlow;
    e.glow(strength);
  }

  e.passA.table.forEach((q, i) => q.fromArray(inp.qTab, 4 * i));
  e.passA.uniforms.seed.value = (inp.frame % 997) + 0.37;
  e.renderer.setRenderTarget(e.rtA);
  e.passA.quad.render(e.renderer);
  const u = e.passB.uniforms;
  const final = mode === "final";
  u.gain.value = final ? 2 ** inp.ev : 1;
  if (final) u.wb.value.fromArray(inp.wb);
  else u.wb.value.setScalar(1);
  u.sharpen.value = final ? e.cam.sharpen : 0;
  u.noiseAmt.value = final ? e.cam.noise * grainScaleFor(e.rtA.width, e.rtA.height) : 0;
  u.seed.value = (inp.frame % 1009) + 0.11;
  e.renderer.setRenderTarget(target);
  e.passB.quad.render(e.renderer);
}

export const renderFrame = (e: Engine, inp: FrameInputs, mode: Mode, pupilOverride?: number) => drawInOrder(e, async () => {
  await renderFrameTo(e, inp, mode, null, pupilOverride);
  await finishFrame(e);
});

export const pickCapture = (e: Engine, origin: THREE.Vector3, dir: THREE.Vector3, place = 0) => {
  const capture = e.layers[place]?.find(o => o.kind === "capture");
  return capture ? pickIndexedCapture(capture, origin, dir) : null;
};

export const disposeEngine = (e: Engine) => {
  if (e.disposed) return;
  e.disposed = true;
  if (e === cached) {
    cached = undefined;
    enginePromise = undefined;
  }
  const dispose = () => {
    e.disposeGfxPieces?.();
    e.disposeGfxPieces = undefined;
    e.paintSeat?.dispose();
    e.formations?.dispose();
    for (const target of e.probeTargets ?? []) target.dispose();
    e.probeTargets?.clear();
    e.skyQuad?.dispose();
    e.glow?.dispose();
    e.weather?.dispose();
    e.splats.collection = SplatCollection.EMPTY;
    e.layers.length = 0;
    e.release();
    e.effects?.dispose();
    void e.renderer.dispose();
  };
  if (e.pending) void e.pending.then(dispose, dispose);
  else dispose();
};
