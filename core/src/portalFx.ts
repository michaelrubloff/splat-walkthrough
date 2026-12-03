/**
 * What an open portal looks like: a spark ring made of real splats, the near place's own splats peeling into the
 * opening, the ring's light on what is near it, and a glow. The numbers are a film's look (src/track.ts PortalLook;
 * src/blocking.ts PORTAL_LOOK overrides them): a starting point to tune per film, not a house style.
 *
 * The per-splat equations and bloom constants live once in src/portalMath.ts (shared with the PlayCanvas adapter);
 * this file keeps Spark's wrapper (SplatMesh, dyno bindings, half-float render targets).
 *
 * No simulation: every splat's state is a closed-form function of the film's clock, the portal's clock (ignite, open,
 * close) and the lens position, because frames render out of order ([pure-time]). One portal has its turn at a time
 * (src/portalState.ts turnAt), so there is one set of uniforms, and update() rewrites ALL of them every frame: which
 * portal, where it is, its clock. Nothing is left over from another frame.
 *
 *   sparks     one procedural SplatMesh in the portal's frame (x right, y up, z toward its `from` side): ring points,
 *              sparks with trail points, a faint haze. Drawn with the place the lens is in, so they pass in front of
 *              and behind real things and take depth of field like everything else.
 *   place fx   a world-space shader block on each capture: light from the ring on its splats and, on the `from`
 *              place while the lens is in it, the peel: a splat whose ray from the lens crosses the disc is pulled
 *              onto the disc when the opening edge reaches it (scaled by the distance ratio, so it looks unchanged),
 *              rushes to the rim, heats up and burns away, flies off as a spark, or turns with the ring for a moment.
 *   bloom      splats blend "over", so embers add no light by themselves. Ember colors are written above 1.0 and a
 *              bright pass on the (half-float) reference render picks only those, so nothing else in the picture
 *              blooms: not the sky, not a lamp, not white type ([glow-key]).
 */
import * as THREE from "three";
import { SplatMesh, dyno } from "@sparkjsdev/spark";
import {
  PORTAL_BLOOM_ADD_FRAG,
  PORTAL_BLOOM_BLUR_FRAG,
  PORTAL_GLOW,
  portalBloomBrightFrag,
  portalCommonGlsl,
  portalPlaceGlsl,
  portalRingCount,
  portalRingGlsl,
} from "./portalMath.ts";
import type { FilmDef, FilmState, PortalLook } from "./track.ts";

type U = Record<string, unknown>;
const sparkBlock = (u: U, COMMON: string, RING: string) =>
  dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
    const d = new dyno.Dyno({
      inTypes: { gsplat: dyno.Gsplat, t: "float", clk: "vec4", rm: "float", sgn: "float", gain: "float", gnd: "float" },
      outTypes: { gsplat: dyno.Gsplat },
      globals: () => [COMMON, RING],
      statements: ({ inputs, outputs }) =>
        dyno.unindentLines(/* glsl */ `
        ${outputs.gsplat} = ${inputs.gsplat};
        {
          vec3 p; vec3 sc; vec4 rgba;
          portalRingSplat(${inputs.gsplat}.index, ${inputs.t}, ${inputs.clk}, ${inputs.rm}, ${inputs.sgn}, ${inputs.gain}, ${inputs.gnd}, p, sc, rgba);
          ${outputs.gsplat}.center = p;
          ${outputs.gsplat}.scales = sc;
          ${outputs.gsplat}.rgba = rgba;
        }
      `),
    });
    return {
      gsplat: d.apply({
        gsplat,
        t: u.t as never,
        clk: u.clk as never,
        rm: u.rm as never,
        sgn: u.sgn as never,
        gain: u.gain as never,
        gnd: u.gnd as never,
      }).gsplat,
    };
  });

const placeBlock = (u: U, COMMON: string, PLACE: string) =>
  dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
    const d = new dyno.Dyno({
      inTypes: {
        gsplat: dyno.Gsplat,
        t: "float",
        clk: "vec4",
        rm: "float",
        gain: "float",
        cam: "vec3",
        c: "vec3",
        n: "vec3",
        ex: "vec3",
        ey: "vec3",
        tear: "float",
        light: "float",
      },
      outTypes: { gsplat: dyno.Gsplat },
      globals: () => [COMMON, PLACE],
      statements: ({ inputs, outputs }) =>
        dyno.unindentLines(/* glsl */ `
        ${outputs.gsplat} = ${inputs.gsplat};
        {
          vec3 pos = ${inputs.gsplat}.center;
          vec3 scl = ${inputs.gsplat}.scales;
          vec4 rgba = ${inputs.gsplat}.rgba;
          portalPlaceSplat(${inputs.gsplat}.index, ${inputs.t}, ${inputs.clk}, ${inputs.rm}, ${inputs.gain}, ${inputs.cam}, ${inputs.c}, ${inputs.n}, ${inputs.ex}, ${inputs.ey}, ${inputs.tear}, ${inputs.light}, pos, scl, rgba);
          ${outputs.gsplat}.center = pos;
          ${outputs.gsplat}.scales = scl;
          ${outputs.gsplat}.rgba = rgba;
        }
      `),
    });
    return {
      gsplat: d.apply({
        gsplat,
        t: u.t as never,
        clk: u.clk as never,
        rm: u.rm as never,
        gain: u.gain as never,
        cam: u.cam as never,
        c: u.c as never,
        n: u.n as never,
        ex: u.ex as never,
        ey: u.ey as never,
        tear: u.tear as never,
        light: u.light as never,
      }).gsplat,
    };
  });

export type PortalFx = {
  sparks: SplatMesh;
  /** Give a place's capture the ring's light and the peel. Call once per capture mesh, before the first frame. */
  install: (mesh: SplatMesh, place: number) => void;
  /** Set this frame's state: every uniform, from the frame's own film state and lens position. */
  update: (fs: FilmState, lens: THREE.Vector3) => void;
};

export const createPortalFx = (look: PortalLook, portals: FilmDef["portals"]): PortalFx => {
  const COMMON = portalCommonGlsl(look);
  const RING = portalRingGlsl(look);
  const PLACE = portalPlaceGlsl(look);
  const uT = dyno.dynoFloat(0);
  const uClk = dyno.dynoVec4(new THREE.Vector4(0, 1, 0, 1));
  const uRm = dyno.dynoFloat(1);
  const uSgn = dyno.dynoFloat(1);
  const uGain = dyno.dynoFloat(look.emberGain);
  const uGnd = dyno.dynoFloat(0);
  const uCam = dyno.dynoVec3(new THREE.Vector3());
  const uC = dyno.dynoVec3(new THREE.Vector3());
  const uN = dyno.dynoVec3(new THREE.Vector3(0, 0, 1));
  const uEx = dyno.dynoVec3(new THREE.Vector3(1, 0, 0));
  const uEy = dyno.dynoVec3(new THREE.Vector3(0, 1, 0));
  const uLight = dyno.dynoFloat(look.light);
  // each portal's frame: where its disc is, and its axes in the world
  const frames = portals.map((p) => {
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    new THREE.Matrix4().fromArray(p.matrix).decompose(pos, quat, new THREE.Vector3());
    const axis = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(quat);
    return { pos, quat, n: axis(0, 0, 1), ex: axis(1, 0, 0), ey: axis(0, 1, 0) };
  });

  const sparks = new SplatMesh({
    constructSplats: (splats) => {
      const c = new THREE.Vector3();
      const s = new THREE.Vector3().setScalar(0.01);
      const q = new THREE.Quaternion();
      const col = new THREE.Color(1, 1, 1);
      for (let i = 0; i < portalRingCount(look); i++) splats.pushSplat(c, s, q, 1, col);
    },
  });
  sparks.objectModifier = sparkBlock({ t: uT, clk: uClk, rm: uRm, sgn: uSgn, gain: uGain, gnd: uGnd }, COMMON, RING);
  sparks.updateGenerator();

  const meshes: { mesh: SplatMesh; place: number; tear: { value: number } }[] = [];
  const install = (mesh: SplatMesh, place: number) => {
    const uTear = dyno.dynoFloat(0);
    mesh.worldModifier = placeBlock(
      { t: uT, clk: uClk, rm: uRm, gain: uGain, cam: uCam, c: uC, n: uN, ex: uEx, ey: uEy, tear: uTear, light: uLight },
      COMMON,
      PLACE,
    );
    mesh.updateGenerator();
    meshes.push({ mesh, place, tear: uTear });
  };
  const update = (fs: FilmState, lens: THREE.Vector3) => {
    const p = portals[fs.portal];
    const f = frames[fs.portal];
    uT.value = fs.t;
    uClk.value.set(p.clock.ignite, p.clock.openS, p.clock.close, p.clock.closeS);
    uRm.value = p.radius;
    uGnd.value = p.ground;
    uSgn.value = fs.place === p.from ? 1 : -1; // the sparks sit on the lens's side of the disc
    uCam.value.copy(lens);
    uC.value.copy(f.pos);
    uN.value.copy(f.n);
    uEx.value.copy(f.ex);
    uEy.value.copy(f.ey);
    sparks.position.copy(f.pos);
    sparks.quaternion.copy(f.quat);
    sparks.updateMatrixWorld(true);
    for (const m of meshes) {
      // the peel runs on the portal's `from` place, and only while the lens is in it
      m.tear.value = look.peel && m.place === p.from && fs.place === p.from ? 1 : 0;
      m.mesh.updateVersion();
    }
    sparks.updateVersion();
  };
  return { sparks, install, update };
};

/** Glow for values above 1.0 in a half-float target: bright pass at quarter size, three blurs, added back in place. */
export const createBloom = (renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, key: number = PORTAL_GLOW.defaultKey) => {
  const w = Math.max(PORTAL_GLOW.minTargetSize, Math.round(target.width / PORTAL_GLOW.downsample));
  const h = Math.max(PORTAL_GLOW.minTargetSize, Math.round(target.height / PORTAL_GLOW.downsample));
  const small = () =>
    new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
  const rtA = small();
  const rtB = small();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const vs = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
  const pass = (fs: string, uniforms: Record<string, THREE.IUniform>, add = false) => {
    const mat = new THREE.ShaderMaterial({
      vertexShader: vs,
      fragmentShader: fs,
      uniforms,
      depthTest: false,
      depthWrite: false,
      transparent: add,
      blending: add ? THREE.AdditiveBlending : THREE.NoBlending,
    });
    const sc = new THREE.Scene();
    sc.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
    return { sc, mat };
  };
  // the key: only what is written above `key` (just over white), and never more than 1.5 over it (a ring seen
  // edge-on stacks every spark on one line of sight)
  const bright = pass(portalBloomBrightFrag(key), {
    tex: { value: target.texture },
    px: { value: new THREE.Vector2(1 / target.width, 1 / target.height) },
  });
  const blur = pass(PORTAL_BLOOM_BLUR_FRAG, { tex: { value: null }, dir: { value: new THREE.Vector2() } });
  const add = pass(PORTAL_BLOOM_ADD_FRAG, { glow: { value: rtA.texture }, k: { value: 0.5 } }, true);
  // px per blur tap, in the reference render's own pixels (short side so upright and widescreen match at every size)
  const unit = Math.min(target.width, target.height) / PORTAL_GLOW.unitDivisor;
  return (strength: number) => {
    const prevTarget = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setRenderTarget(rtA);
    renderer.render(bright.sc, cam);
    for (const spread of PORTAL_GLOW.spreads) {
      blur.mat.uniforms.tex.value = rtA.texture;
      blur.mat.uniforms.dir.value.set((spread * unit) / w, 0);
      renderer.setRenderTarget(rtB);
      renderer.render(blur.sc, cam);
      blur.mat.uniforms.tex.value = rtB.texture;
      blur.mat.uniforms.dir.value.set(0, (spread * unit) / h);
      renderer.setRenderTarget(rtA);
      renderer.render(blur.sc, cam);
    }
    add.mat.uniforms.k.value = strength;
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    renderer.render(add.sc, cam);
    renderer.autoClear = prevAuto;
    renderer.setRenderTarget(prevTarget);
  };
};
