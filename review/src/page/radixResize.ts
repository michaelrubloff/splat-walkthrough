import type { RadixEngine, reviewOptics } from "@project/phone.ts";
import type { FilmDoc } from "../film-types.ts";
import type { EnginePath } from "./enginePath.ts";
import { resizeWithRollback } from "./resizeQueue.ts";

type Size = [number, number];
// Every 4K window shape has a 2160px short side.
export const useLiveLight = (engine: EnginePath, size: Size, playing: boolean): boolean =>
  engine === "radix" && playing && Math.min(...size) === 2160;

type GPUCanvas = { getConfiguration(): { device: {
  lost?: Promise<{message:string}>;
  pushErrorScope(filter: "out-of-memory" | "validation"): void;
  popErrorScope(): Promise<{ message: string } | null>;
} } | null };
type Optics = Pick<RadixEngine, "rtRef" | "rtA" | "passA" | "passB" | "cam" | "dof" | "glow" | "fit">;

const release = (resources: ({ dispose(): void } | undefined)[]): void => {
  for (const resource of resources) {
    try {
      resource?.dispose();
    } catch (error) {
      console.warn("[review] Could not release a render target or material.", error);
    }
  }
};

const deviceLoss = new WeakMap<object, string>();

// Three allocates textures on their first draw. Include that draw in the trial
// and wait for the WebGPU error scopes before releasing the previous targets.
export const checkAllocation = async (engine: RadixEngine, draw: () => Promise<void>): Promise<void> => {
  const context = engine.renderer.getContext() as unknown as GPUCanvas | WebGL2RenderingContext;
  if ("getError" in context) {
    await draw();
    if (context.isContextLost?.()) throw new Error("The graphics device was lost. Retry the draft.");
    if (context.drawingBufferWidth !== engine.rtA.width || context.drawingBufferHeight !== engine.rtA.height) {
      throw new Error("The canvas exceeds the available GPU memory.");
    }
    const error = context.getError();
    if (error !== context.NO_ERROR) throw new Error(`WebGL error ${error}.`);
    return;
  }
  const device = context.getConfiguration()?.device;
  if (!device) throw new Error("The GPU canvas is unavailable.");
  if (device.lost && !deviceLoss.has(device)) {
    deviceLoss.set(device,"");
    void device.lost.then(info=>deviceLoss.set(device,"The graphics device was lost. "+info.message));
  }
  if (deviceLoss.get(device)) throw new Error(deviceLoss.get(device));
  device.pushErrorScope("out-of-memory");
  device.pushErrorScope("validation");
  try {
    await draw();
  } finally {
    const errors = await Promise.all([device.popErrorScope(), device.popErrorScope()]);
    if (deviceLoss.get(device)) throw new Error(deviceLoss.get(device));
    const error = errors.find(Boolean);
    if (error) throw new Error(error.message);
  }
};

export const createRadixResize = (
  engine: RadixEngine,
  optics: typeof reviewOptics,
  redraw: (film: FilmDoc) => Promise<void>,
  syncEffectsGlow?: (engine: RadixEngine) => void,
) => {
  let liveLight = false;
  let disposeReplacement: (() => void) | undefined;
  const install = (parts: Optics, size: Size, fov: number, aspect: number, cap: number): void => {
    Object.assign(engine, parts);
    engine.splats.objectParams.maxPixelRadius = cap;
    engine.splats.covModifier = parts.dof.covModifier;
    if (engine.portals) {
      const { fx, near, far } = engine.portals;
      const keep = fx.clip("keepThrough");
      const drop = fx.clip("dropThrough");
      far.covModifier = s => parts.dof.covModifier(keep(s));
      near.covModifier = parts.dof.covModifier;
      engine.portals.drop = s => parts.dof.covModifier(drop(s));
    }
    engine.refCam.fov = fov;
    engine.refCam.aspect = aspect;
    engine.refCam.updateProjectionMatrix();
    engine.renderer.setSize(...size, false);
  };

  const resize = (size: Size, film: FilmDoc, previousFilm: FilmDoc, light: boolean, draw = redraw) => {
    let rollback = async () => {};
    return resizeWithRollback(size, async () => {
      if (!optics) throw new Error("This project's phone engine cannot resize its image.");
      const { rtRef, rtA, passA, passB, cam, dof, glow, fit } = engine;
      const previous = { rtRef, rtA, passA, passB, cam, dof, glow, fit };
      const oldSize: Size = [rtA.width, rtA.height];
      const oldLight = liveLight;
      const { fov, aspect } = engine.refCam;
      const oldCap = engine.splats.objectParams.maxPixelRadius;
      const camera = film.track.camera;
      const refCamera = light ? { ...camera, supersample: 1, overscanDeg: 0 } : camera;
      const { refW, refH, refTan, outTan } = optics.refTargetSize(refCamera, ...size);
      const cap = optics.maxSplatRadius(...size);
      const pending: { dispose(): void }[] = [];
      let installed = false;
      rollback = async () => {
        try {
          if (installed) {
            if (syncEffectsGlow && engine.glow !== glow) release([engine.glow]);
            install(previous, oldSize, fov, aspect, oldCap);
            liveLight = oldLight;
          }
        } finally {
          release(pending.reverse());
        }
        if (installed) await redraw(previousFilm);
      };

      await checkAllocation(engine, async () => {
        const ref = rtRef.clone();
        pending.push(ref);
        ref.setSize(refW, refH);
        const sensor = rtA.clone();
        pending.push(sensor);
        sensor.setSize(...size);
        const nextDof = optics.makeDof(camera.focusBand, refW / (2 * refTan[0]), cap, !engine.film?.extSplats);
        const nextFit = fit && optics.createFitLayer!({ rtRef: ref, refCam: engine.refCam, dof: nextDof });
        if (nextFit) pending.push(nextFit);
        const reference = nextFit?.reference ?? ref;
        const a = optics.createSensorPass(camera, ...size, reference.texture, refTan, outTan);
        pending.push(a.quad.material);
        const b = optics.createIspPass(camera, ...size, sensor.texture);
        pending.push(b.quad.material);
        // Older project engines only own the initial bloom. Keep their replacement
        // in the resize list. New engines always own the currently attached bloom.
        let bloom: RadixEngine["glow"];
        if (!syncEffectsGlow && glow) {
          const key = engine.film?.look && engine.film.portals.length && engine.film.look.glow > 0
            ? engine.film.look.glowKey : film.track.fx?.glowKey;
          bloom = optics.createBloom(engine.renderer, reference, key);
          pending.push(bloom);
        }
        installed = true;
        install({ rtRef: ref, rtA: sensor, cam: camera, passA: a, passB: b, dof: nextDof, glow: bloom, fit: nextFit },
          size, 2 * Math.atan(refTan[1]) * (180 / Math.PI), refTan[0] / refTan[1], cap);
        syncEffectsGlow?.(engine);
        liveLight = light;
        await draw(film);
      });
      disposeReplacement = () => release(pending);
      release([glow, passA.quad.material, passB.quad.material, fit, rtA, rtRef]);
    }, () => rollback());
  };
  return {
    resize,
    get liveLight() { return liveLight; },
    draw: (size: Size, film: FilmDoc, light: boolean, paint: () => Promise<void>) =>
      optics && light !== liveLight ? resize(size, film, film, light, paint) : paint(),
    dispose: () => { disposeReplacement?.(); disposeReplacement = undefined; },
  };
};
