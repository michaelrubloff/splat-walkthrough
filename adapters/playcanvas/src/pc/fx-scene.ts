import * as pc from "playcanvas";
import {
  FX_NIGHT,
  FX_SKY_QUAD_FLAT_FRAG,
  FX_SKY_QUAD_FRAG,
  fxDefGlows,
  fxHasProceduralSplats,
  fxMovesCapture,
  fxSkyAt,
  type FxItemOf,
} from "../fxMath.ts";
import {
  PORTAL_BLOOM_ADD_FRAG,
  PORTAL_BLOOM_BLUR_FRAG,
  PORTAL_GLOW,
  portalBloomBrightFrag,
} from "../portalMath.ts";
import type { FrameInputs, FxDef, Track } from "../track.ts";
import { UniformPass } from "./portal-glow.ts";
import { loadCapture } from "./portal-scene.ts";
import { fxProcUniformName, refuseWeather } from "./fx-shader.ts";

export type FxProcCloud = {
  itemIndex: number;
  item: FxItemOf<"snow"> | FxItemOf<"night">;
  uniformName: string;
  asset: pc.Asset;
  entity: pc.Entity;
  seedCenters: Float32Array;
  seedAabb: pc.BoundingBox;
};

export type FxPasses = {
  glowPasses: pc.RenderPass[];
  hasSkyBackdrop: boolean;
  setSkyFrame: (t: number | undefined, refCam: pc.Entity, refTan: [number, number]) => void;
  setKeep: (on: boolean, refCam: pc.Entity) => void;
};

export type FxScene = {
  /** True when effects are running (false under debug.noFx). */
  readonly active: boolean;
  capture: pc.Asset;
  captureEntity: pc.Entity;
  skyAsset: pc.Asset | null;
  worldCenters: Float32Array | null;
  maxScales: Float32Array | null;
  clouds: FxProcCloud[];
  setFrame: (inp: FrameInputs) => number | undefined;
};

type GsplatDataLike = {
  numSplats: number;
  activated?: boolean;
  getProp: (name: string) => Float32Array | null;
};

function buildFxGlow(
  device: pc.GraphicsDevice,
  quadVert: string,
  rtRef: pc.RenderTarget,
  glowStrength: number,
  glowKey: number,
): pc.RenderPass[] {
  const refTex = rtRef.colorBuffer;
  const w = Math.max(PORTAL_GLOW.minTargetSize, Math.round(refTex.width / PORTAL_GLOW.downsample));
  const h = Math.max(PORTAL_GLOW.minTargetSize, Math.round(refTex.height / PORTAL_GLOW.downsample));
  const small = (name: string) =>
    new pc.RenderTarget({
      colorBuffer: new pc.Texture(device, {
        name,
        width: w,
        height: h,
        format: pc.PIXELFORMAT_RGBA16F,
        mipmaps: false,
        minFilter: pc.FILTER_LINEAR,
        magFilter: pc.FILTER_LINEAR,
        addressU: pc.ADDRESS_CLAMP_TO_EDGE,
        addressV: pc.ADDRESS_CLAMP_TO_EDGE,
      }),
      depth: false,
    });
  const a = small("fx glow A");
  const b = small("fx glow B");
  const quad = (name: string, frag: string, target: pc.RenderTarget, values: Record<string, unknown>) => {
    const pass = new UniformPass(device);
    pass.shader = pc.ShaderUtils.createShader(device, {
      uniqueName: name,
      attributes: { vertex_position: pc.SEMANTIC_POSITION },
      vertexGLSL: quadVert,
      fragmentGLSL: frag,
    });
    pass.init(target);
    pass.values = values;
    return pass;
  };
  const bright = quad("fxBright", portalBloomBrightFrag(glowKey), a, {
    tex: refTex,
    px: [1 / refTex.width, 1 / refTex.height],
  });
  const passes: pc.RenderPass[] = [bright];
  for (const spread of PORTAL_GLOW.spreads) {
    const step = (spread * Math.min(refTex.width, refTex.height)) / PORTAL_GLOW.unitDivisor;
    passes.push(
      quad("fxBlurH", PORTAL_BLOOM_BLUR_FRAG, b, { tex: a.colorBuffer, dir: [step / w, 0] }),
      quad("fxBlurV", PORTAL_BLOOM_BLUR_FRAG, a, { tex: b.colorBuffer, dir: [0, step / h] }),
    );
  }
  const add = quad("fxAddGlow", PORTAL_BLOOM_ADD_FRAG, rtRef, { glow: a.colorBuffer, k: glowStrength });
  add.blendState = pc.BlendState.ADDBLEND;
  passes.push(add);
  return passes;
}

/**
 * Load capture (preserving PLY vertex order when effects run), optional sky file, and procedural splat sets
 * (snow flakes and night stars). Caches world centers and world max scales once at load (PLAN.md 3.2).
 */
export async function buildFxScene(
  app: pc.AppBase,
  device: pc.GraphicsDevice,
  track: Track,
  fx: FxDef,
  skyFile: string | null,
  opts: { noFx: boolean },
): Promise<FxScene> {
  if (!opts.noFx) refuseWeather(fx);
  const active = !opts.noFx;
  const st = track.scene;
  const uniform = (name: string, value: unknown) => device.scope.resolve(name).setValue(value);

  const addSplat = async (name: string, url: string, keepOrder: boolean) => {
    const asset = await loadCapture(app, name, url, keepOrder);
    const entity = new pc.Entity(name);
    entity.addComponent("gsplat", { asset, unified: true });
    entity.setLocalPosition(st.position[0], st.position[1], st.position[2]);
    entity.setLocalRotation(new pc.Quat(st.quat[0], st.quat[1], st.quat[2], st.quat[3]));
    entity.setLocalScale(st.scale, st.scale, st.scale);
    app.root.addChild(entity);
    return { asset, entity };
  };

  // Preserve PLY vertex order when effects are active so splat indices match Spark and CPU evaluation.
  const cap = await addSplat("splat", "scene.ply", active);
  const sky = skyFile ? await addSplat("sky", skyFile, false) : null;

  let worldCenters: Float32Array | null = null;
  let maxScales: Float32Array | null = null;
  const clouds: FxProcCloud[] = [];

  if (active) {
    uniform("fxCapId", cap.entity.gsplat!.id);
    uniform("fxSkyId", sky ? sky.entity.gsplat!.id : -1);
    uniform("fxCapOffset", 0);

    const capRes = cap.asset.resource as {
      centers: Float32Array;
      aabb: pc.BoundingBox;
      gsplatData?: GsplatDataLike;
    };
    const model = cap.entity.getWorldTransform();
    const md = model.data;

    if (fx.items.some((it) => fxMovesCapture(it.kind))) {
      const local = capRes.centers;
      const n = local.length / 3;
      worldCenters = new Float32Array(local.length);
      for (let i = 0, j = 0; i < n; i++, j += 3) {
        const x = local[j];
        const y = local[j + 1];
        const z = local[j + 2];
        worldCenters[j] = Math.fround(md[0] * x + md[4] * y + md[8] * z + md[12]);
        worldCenters[j + 1] = Math.fround(md[1] * x + md[5] * y + md[9] * z + md[13]);
        worldCenters[j + 2] = Math.fround(md[2] * x + md[6] * y + md[10] * z + md[14]);
      }
    }

    if (fx.items.some((it) => it.kind === "unroll")) {
      const gd = capRes.gsplatData;
      const s0 = gd?.getProp("scale_0");
      const s1 = gd?.getProp("scale_1");
      const s2 = gd?.getProp("scale_2");
      if (gd && s0 && s1 && s2) {
        const n = gd.numSplats;
        const activated = !!gd.activated;
        maxScales = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const m = Math.max(s0[i], s1[i], s2[i]);
          maxScales[i] = Math.fround((activated ? m : Math.exp(m)) * st.scale);
        }
      }
    }

    // Seed procedural splats at the capture's world center so idle/skipped splats never expand sorter bounds.
    const seedCenter = model.transformPoint(capRes.aabb.center.clone());
    const seed: [number, number, number] = [seedCenter.x, seedCenter.y, seedCenter.z];

    fx.items.forEach((it, itemIndex) => {
      if (!fxHasProceduralSplats(it)) return;
      const procItem = it as FxItemOf<"snow"> | FxItemOf<"night">;
      const count = procItem.kind === "snow" ? procItem.flakes : procItem.stars!.count;
      const slot = clouds.length;
      const uniformName = fxProcUniformName(slot);
      const props = "x y z rot_0 rot_1 rot_2 rot_3 scale_0 scale_1 scale_2 f_dc_0 f_dc_1 f_dc_2 opacity"
        .split(" ")
        .map((name) => {
          const storage = new Float32Array(count);
          if (name === "rot_0") storage.fill(1);
          else if (name.startsWith("scale_")) storage.fill(-4.6);
          else if (name === "x") storage.fill(seed[0]);
          else if (name === "y") storage.fill(seed[1]);
          else if (name === "z") storage.fill(seed[2]);
          return { name, type: "float", byteSize: 4, storage };
        });
      const asset = new pc.Asset(`fx_proc_${slot}`, "gsplat");
      asset.resource = new pc.GSplatResource(
        device,
        new pc.GSplatData([{ name: "vertex", count, properties: props }]),
      );
      asset.loaded = true;
      app.assets.add(asset);

      const entity = new pc.Entity(`fx_proc_${slot}`);
      entity.addComponent("gsplat", { asset, unified: true });
      // Pack per-resource 0..count-1 index across RGB in base-256 (exact in RGBA16F up to 16.7M splats).
      entity.gsplat!.setWorkBufferModifier({
        glsl: `
        void modifySplatCenter(inout vec3 p){}
        void modifySplatRotationScale(vec3 a,vec3 b,inout vec4 q,inout vec3 s){}
        void modifySplatColor(vec3 p,inout vec4 c){
          c=vec4(float(splat.index%256u),float((splat.index/256u)%256u),float(splat.index/65536u),1.0);
        }
      `,
      });
      app.root.addChild(entity);
      uniform(uniformName, entity.gsplat!.id);

      const procRes = asset.resource as { centers: Float32Array; aabb: pc.BoundingBox };
      clouds.push({
        itemIndex,
        item: procItem,
        uniformName,
        asset,
        entity,
        seedCenters: procRes.centers.slice(),
        seedAabb: procRes.aabb.clone(),
      });
    });
  }

  const setFrame = (inp: FrameInputs): number | undefined => {
    const t = inp.t ?? inp.film?.t;
    if (active) {
      if (t === undefined || !Number.isFinite(t)) {
        throw new Error(`[pc-fx] frame ${inp.frame}: no clock for a film with effects (export the track again)`);
      }
      uniform("fxTime", t);
      uniform("fxLens", inp.pos);
    }
    return t;
  };

  return {
    active,
    capture: cap.asset,
    captureEntity: cap.entity,
    skyAsset: sky?.asset ?? null,
    worldCenters,
    maxScales,
    clouds,
    setFrame,
  };
}

/**
 * Create the night sky backdrop pass (FX_SKY_QUAD_FRAG, drawn behind splats on priority -1) and the effect
 * bloom passes (using shared portalMath.ts bloom GLSL). Under debug.noFx, only the daytime sky backdrop runs.
 */
export function buildFxPasses(
  app: pc.AppBase,
  device: pc.GraphicsDevice,
  fx: FxDef,
  quadVert: string,
  rtRef: pc.RenderTarget,
  opts: { noFx: boolean; noGlow: boolean },
): FxPasses {
  const active = !opts.noFx;
  const glowPasses =
    active && fxDefGlows(fx) && fx.glow > 0 && !opts.noGlow
      ? buildFxGlow(device, quadVert, rtRef, fx.glow, fx.glowKey)
      : [];

  const firstSkyNight = fx.items.find((it) => it.kind === "night" && it.sky) as FxItemOf<"night"> | undefined;
  let skyCam: pc.Entity | null = null;
  let skyPass: UniformPass | null = null;
  const flatDay = !!firstSkyNight?.sky?.dayFlat; // the day stands in for a flat color: the ground is a uniform
  const skyDay: { top: [number, number, number]; low: [number, number, number]; ground?: number } | null = firstSkyNight?.sky
    ? {
        top: [firstSkyNight.sky.day[0][0], firstSkyNight.sky.day[0][1], firstSkyNight.sky.day[0][2]],
        low: [firstSkyNight.sky.day[1][0], firstSkyNight.sky.day[1][1], firstSkyNight.sky.day[1][2]],
        ground: 1,
      }
    : null;

  if (firstSkyNight) {
    skyPass = new UniformPass(device);
    skyPass.shader = pc.ShaderUtils.createShader(device, {
      uniqueName: flatDay ? "FxSkyQuadFlat" : "FxSkyQuad",
      attributes: { vertex_position: pc.SEMANTIC_POSITION },
      vertexGLSL: quadVert,
      fragmentGLSL: flatDay ? FX_SKY_QUAD_FLAT_FRAG : FX_SKY_QUAD_FRAG,
    });
    skyPass.depthState = pc.DepthState.NODEPTH;
    skyPass.init(rtRef);
    skyCam = new pc.Entity("fx sky");
    skyCam.addComponent("camera", {
      priority: -1,
      clearColorBuffer: false,
      clearDepthBuffer: false,
      layers: [pc.LAYERID_UI],
    });
    skyCam.camera!.framePasses = [skyPass];
    app.root.addChild(skyCam);
  }

  let skyReady = false;
  const setSkyFrame = (t: number | undefined, refCam: pc.Entity, refTan: [number, number]) => {
    if (!skyPass) return;
    const skyNow = active && t !== undefined ? fxSkyAt(fx, t) : skyDay;
    skyReady = !!skyNow;
    if (skyNow) {
      const fw = refCam.forward;
      const rt = refCam.right;
      const up = refCam.up;
      skyPass.values = {
        top: skyNow.top,
        low: skyNow.low,
        ...(flatDay && { ground: skyNow.ground ?? FX_NIGHT.skyGroundScale }),
        fw: [fw.x, fw.y, fw.z],
        rt: [rt.x, rt.y, rt.z],
        up: [up.x, up.y, up.z],
        tanv: refTan,
      };
    }
  };

  const setKeep = (on: boolean, refCam: pc.Entity) => {
    const drawSky = on && skyReady && !!skyCam;
    if (skyCam) skyCam.enabled = drawSky;
    refCam.camera!.clearColorBuffer = !drawSky;
  };

  return {
    glowPasses,
    hasSkyBackdrop: !!firstSkyNight,
    setSkyFrame,
    setKeep,
  };
}
