declare module "@project/phone.ts" {
  import type * as THREE from "three";
  import type { Background } from "../film-types.ts";
  import type {
    FilmDef,
    FrameInputs,
    FxDef,
    PhoneCam,
    SceneFrame,
  } from "../../../core/src/track.ts";

  export type Mode = "final" | "meter";

  export type EngineDebug = {
    maxSh?: number;
    clear?: number;
    noDof?: boolean;
    minAlpha?: number;
    noGlow?: boolean;
    noFx?: boolean;
    sortTries?: number;
  };

  export type EngineOptions = {
    width: number;
    height: number;
    host: HTMLElement;
    plyUrl: string;
    scene: SceneFrame;
    cam: PhoneCam;
    debug?: EngineDebug;
    background?: Background;
    film?: FilmDef;
    fx?: FxDef;
    fileUrl?: (file: string) => string;
    beforeSortUpdate?: (spark: unknown) => void;
    onWebGl?: (info: { renderer: string; software: boolean }) => void;
  };

  export type Engine = {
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

  export const createEngine: ((o: EngineOptions) => Promise<Engine>) | undefined;
  export const getEngine: (o: EngineOptions) => Promise<Engine>;
  export const renderFrame: (
    e: Engine,
    inp: FrameInputs,
    mode: Mode,
    pupilOverride?: number,
  ) => Promise<void>;
}

declare module "@project/gfxItems.ts" {
  export const GFX: { items: unknown[] };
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

declare module "@project/fxlib.ts" {
  import type * as THREE from "three";

  export const createSkyQuad:
    | ((
        renderer: THREE.WebGLRenderer,
      ) => (cam: THREE.PerspectiveCamera, sky: { top: THREE.Color; low: THREE.Color }) => void)
    | undefined;
}
