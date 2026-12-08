import type { RadixEngine, reviewOptics } from "@project/phone.ts";
import type { FilmDoc } from "../film-types.ts";
import type { createResizeQueue } from "./resizeQueue.ts";

type Size = [number, number];
type GPUCanvas = { getConfiguration(): { device: {
  pushErrorScope(filter: "out-of-memory" | "validation"): void;
  popErrorScope(): Promise<{ message: string } | null>;
} } | null };
type Optics = Pick<RadixEngine, "rtRef" | "rtA" | "passA" | "passB" | "cam" | "dof" | "glow">;

const release = (resources: ({ dispose(): void } | undefined)[]): void => {
  for (const resource of resources) {
    try {
      resource?.dispose();
    } catch (error) {
      console.warn("[review] Could not release a render target or material.", error);
    }
  }
};

// Three allocates textures on their first draw. Include that draw in the trial
// and wait for the WebGPU error scopes before releasing the previous targets.
export const checkAllocation = async (engine: RadixEngine, draw: () => Promise<void>): Promise<void> => {
  const context = engine.renderer.getContext() as unknown as GPUCanvas | WebGL2RenderingContext;
  if ("getError" in context) {
    await draw();
    if (context.drawingBufferWidth !== engine.rtA.width || context.drawingBufferHeight !== engine.rtA.height) {
      throw new Error("The canvas exceeds the available GPU memory.");
    }
    const error = context.getError();
    if (error !== context.NO_ERROR) throw new Error(`WebGL error ${error}.`);
    return;
  }
  const device = context.getConfiguration()?.device;
  if (!device) throw new Error("The GPU canvas is unavailable.");
  device.pushErrorScope("out-of-memory");
  device.pushErrorScope("validation");
  try {
    await draw();
  } finally {
    const errors = await Promise.all([device.popErrorScope(), device.popErrorScope()]);
    const error = errors.find(Boolean);
    if (error) throw new Error(error.message);
  }
};

export const createRadixResize = (
  engine: RadixEngine,
  optics: typeof reviewOptics,
  queue: ReturnType<typeof createResizeQueue>,
  draw: (film: FilmDoc) => Promise<void>,
) => {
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

  const resize = (size: Size, film: FilmDoc, previousFilm: () => FilmDoc, commit: () => void) => {
    let rollback = async () => {};
    return queue.resize(size, async () => {
      if (!optics) throw new Error("This project's phone engine cannot resize its image.");
      const { rtRef, rtA, passA, passB, cam, dof, glow } = engine;
      const previous = { rtRef, rtA, passA, passB, cam, dof, glow };
      const oldSize: Size = [rtA.width, rtA.height];
      const { fov, aspect } = engine.refCam;
      const oldCap = engine.splats.objectParams.maxPixelRadius;
      const camera = film.track.camera;
      const { refW, refH, refTan, outTan } = optics.refTargetSize(camera, ...size);
      const cap = optics.maxSplatRadius(...size);
      const pending: { dispose(): void }[] = [];
      let installed = false;
      rollback = async () => {
        if (installed) install(previous, oldSize, fov, aspect, oldCap);
        release(pending.reverse());
        if (installed) await draw(previousFilm());
      };

      await checkAllocation(engine, async () => {
        const ref = rtRef.clone();
        pending.push(ref);
        ref.setSize(refW, refH);
        const sensor = rtA.clone();
        pending.push(sensor);
        sensor.setSize(...size);
        const a = optics.createSensorPass(camera, ...size, ref.texture, refTan, outTan);
        pending.push(a.quad.material);
        const b = optics.createIspPass(camera, ...size, sensor.texture);
        pending.push(b.quad.material);
        const key = engine.film?.look && engine.film.portals.length && engine.film.look.glow > 0
          ? engine.film.look.glowKey : film.track.fx?.glowKey;
        const bloom = glow ? optics.createBloom(engine.renderer, ref, key) : undefined;
        if (bloom) pending.push(bloom);
        const nextDof = optics.makeDof(camera.focusBand, refW / (2 * refTan[0]), cap, !engine.film?.extSplats);
        installed = true;
        install({ rtRef: ref, rtA: sensor, cam: camera, passA: a, passB: b, dof: nextDof, glow: bloom },
          size, 2 * Math.atan(refTan[1]) * (180 / Math.PI), refTan[0] / refTan[1], cap);
        await draw(film);
      });
      commit();
      disposeReplacement = () => release(pending);
      release([glow, passA.quad.material, passB.quad.material, rtA, rtRef]);
    }, () => rollback());
  };
  return { resize, dispose: () => disposeReplacement?.() };
};
