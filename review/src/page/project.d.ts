declare module "@project/plyStream.ts" {
  export const encodeScanCache: typeof import("../../../core/src/plyStream.ts").encodeScanCache | undefined;
  export const loadScanCache: typeof import("../../../core/src/plyStream.ts").loadScanCache | undefined;
  export const openScanCache: typeof import("../../../core/src/plyStream.ts").openScanCache | undefined;
  export const loadPlyStream: typeof import("../../../core/src/plyStream.ts").loadPlyStream | undefined;
  export const loadPlyParallel: typeof import("../../../core/src/plyStream.ts").loadPlyParallel | undefined;
}

declare module "@project/phone.ts" {
  import type * as THREE from "three";
  import type { WebGPURenderer } from "three/webgpu";
  import type { Background } from "../film-types.ts";
  import type {
    FilmDef,
    FrameInputs,
    FxDef,
    GpuInfo,
    PhoneCam,
    SceneFrame,
  } from "../../../core/src/track.ts";

  export const ENGINE_KIND: "radix" | undefined;
  export type Mode = "final" | "meter";

  export type EngineDebug = {
    backend?: "webgl2";
    maxSh?: number;
    clear?: number;
    noDof?: boolean;
    minAlpha?: number;
    noGlow?: boolean;
    noFx?: boolean;
    sortTries?: number;
    sortBits?: 24 | 32;
    backend?: "webgl2";
    profile?: boolean;
  };

  export type EngineOptions = {
    width: number;
    height: number;
    host: HTMLElement;
    plyUrl: string;
    scanWorkers?: { url: string; count: number };
    scanCache?: import("../../../core/src/phone.ts").EngineOptions["scanCache"];
    scene: SceneFrame;
    cam: PhoneCam;
    debug?: EngineDebug;
    background?: Background;
    film?: FilmDef;
    fx?: FxDef;
    repaint?: import("../../../core/src/repaint.ts").Repaint;
    fit?: boolean;
    hasGraphics?: boolean;
    fileUrl?: (file: string) => string;
    beforeSortUpdate?: (spark: unknown) => void;
    onWebGl?: (info: { renderer: string; software: boolean }) => void;
    onGpu?: (info: GpuInfo) => void;
    baseFirst?: boolean;
    onMark?: import("../../../core/src/phone.ts").EngineOptions["onMark"];
  };

  export type SparkEngine = {
    renderer: THREE.WebGLRenderer;
    glRenderer: string;
    softwareGpu: boolean;
    spark: {
      update: (o: { scene: THREE.Scene; camera: THREE.Camera }) => Promise<unknown>;
      sorting?: boolean;
      sortDirty?: boolean;
      dispose?: () => void;
    };
    scene: THREE.Scene;
    refCam: THREE.PerspectiveCamera;
    rtRef?: THREE.WebGLRenderTarget;
    rtA?: THREE.WebGLRenderTarget;
    passA?: { scene: THREE.Scene; mat: THREE.ShaderMaterial };
    passB?: { scene: THREE.Scene; mat: THREE.ShaderMaterial };
    cam: PhoneCam;
    clear: number;
    noDof: boolean;
    sortTries?: number;
    beforeSortUpdate?: (spark: unknown) => void;
    sortGaveUp: number;
    layers?: unknown[][];
    film?: FilmDef;
    portals?: { dispose?: () => void; behindRenderer?: { dispose?: () => void } };
    skyQuad?: (cam: THREE.PerspectiveCamera, sky: { top: THREE.Color; low: THREE.Color }) => void;
    bgSky?: { top: THREE.Color; low: THREE.Color };
  };

  export type RadixSkyQuad = ((
    cam: THREE.Camera,
    sky: { top: THREE.Color; low: THREE.Color },
  ) => void) & {
    dispose?: () => void;
  };

  export type RadixEngine = import("../../../core/src/phone.ts").Engine;
  export const reviewOptics: {
    makeDof: (band: number, focal: number, cap: number, eightBit: boolean) => RadixEngine["dof"];
    refTargetSize: typeof import("../../../core/src/track.ts").refTargetSize;
    maxSplatRadius: typeof import("../../../core/src/shape.ts").maxSplatRadius;
    createSensorPass: typeof import("../../../core/src/camera-sim.tsl.ts").createSensorPass;
    createIspPass: typeof import("../../../core/src/camera-sim.tsl.ts").createIspPass;
    createBloom: typeof import("../../../core/src/glow.tsl.ts").createBloom;
    createFitLayer?: typeof import("../../../core/src/fitLayer.ts").createFitLayer;
  } | undefined;

  export type Engine = SparkEngine | RadixEngine;

  export const createEngine: ((o: EngineOptions) => Promise<Engine>) | undefined;
  export const getEngine: (o: EngineOptions) => Promise<Engine>;
  export const renderFrame: (
    e: Engine,
    inp: FrameInputs,
    mode: Mode,
    pupilOverride?: number,
  ) => Promise<void>;
  export const drawPlace:
    | ((e: RadixEngine, camera: THREE.Camera, place?: number) => Promise<void>)
    | undefined;
  export const pickCapture:
    | ((
        e: RadixEngine,
        origin: THREE.Vector3,
        dir: THREE.Vector3,
        place?: number,
      ) => { point: THREE.Vector3; distance: number } | null)
    | undefined;
  export const disposeEngine: ((e: RadixEngine) => void) | undefined;
}

declare module "@project/gfxItems.ts" {
  export const GFX: import("../../../core/src/gfxPlan.ts").GfxConfig;
}

declare module "@project/gfx.ts" {
  import type { Engine } from "@project/phone.ts";

  export type Gfx = {
    update: (t: number) => void;
    setVisible: (v: boolean) => void;
    objects: unknown[];
  };

  export const buildGfx: (e: Engine, cfg: { items: unknown[] }) => Promise<Gfx>;
}

declare module "@project/gfxResolve.ts" {
  export type FilmCam = {
    fps: number;
    frames: number;
    frameSize: [number, number];
    hFov: number;
    pose(f: number): { pos: [number, number, number]; quat: [number, number, number, number] };
  };

  export const resolveGfx: <T extends { items: unknown[] }>(cfg: T, cam: FilmCam) => T;
}

declare module "@project/gfxDesign.ts" {
  export const needsFit: typeof import("../../../core/src/gfxDesign.ts").needsFit;
}

declare module "@project/fxlib.ts" {
  import type * as THREE from "three";

  export const createSkyQuad:
    | ((
        renderer: THREE.WebGLRenderer,
      ) => (cam: THREE.PerspectiveCamera, sky: { top: THREE.Color; low: THREE.Color }) => void)
    | undefined;
}

declare module "@project/glow.tsl.ts" {
  import type * as THREE from "three";
  import type { WebGPURenderer } from "three/webgpu";

  export const createSkyQuad:
    | ((
        renderer: WebGPURenderer,
      ) => ((cam: THREE.Camera, sky: { top: THREE.Color; low: THREE.Color }) => void) & {
        dispose: () => void;
      })
    | undefined;
}

declare module "@project/compare.ts" {
  export type VersionDef = import("../../../core/src/compare.ts").VersionDef;
  export type Cut = import("../../../core/src/compare.ts").Cut;
  export type Comparison = import("../../../core/src/compareDraw.ts").Comparison;
  export type ComparisonModule = typeof import("../../../core/src/compareDraw.ts");
}

declare module "@project/compareDraw.ts" {
  export const createComparison: typeof import("../../../core/src/compareDraw.ts").createComparison;
}
