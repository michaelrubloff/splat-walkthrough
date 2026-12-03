/**
 * Effects: a captured place turned into something else. Each is a world-space shader block on a capture's own
 * splats (Spark's dyno), and two of them add a small mesh of procedural splats (stars, snowflakes). src/phone.ts
 * installs them from the film's FxDef (src/track.ts); nothing here reads a walk or a blocking.
 *
 * The per-splat equations and sky backdrop live once in src/fxMath.ts (shared with the PlayCanvas adapter);
 * this file keeps Spark's wrapper (SplatMesh, dyno bindings, THREE.ShaderMaterial).
 *
 * The rules they all keep:
 *   - every splat's state is a closed-form function of the film's clock: frames render out of order, so nothing is
 *     simulated, and nothing is random except hashes of a splat's index ([pure-time]);
 *   - positions, radii and speeds are metres in the world (+Y up), so an effect needs only an anchor to work on any
 *     capture;
 *   - outside the seconds it is at work in (src/track.ts fxWindow) a block copies every splat through untouched, so
 *     a frame with every effect idle is the frame of the same film without effects;
 *   - a colour only glows if it is written above the glow's key (fxLit: a multiple of the key, in the light's
 *     strongest channel only, so the lit thing keeps its hue and a higher key keeps it lit); everything else an
 *     effect writes stays at or under white ([glow-key]).
 *
 * The ideas of dissolving, revealing and waving splats are in Spark's own examples (splat-shader-effects,
 * splat-reveal-effects; MIT, github.com/sparkjsdev/spark). These are written for places a camera walks through.
 */
import * as THREE from "three";
import { SplatMesh, dyno } from "@sparkjsdev/spark";
import {
  FX_ON_SKY,
  FX_SKY_QUAD_FRAG,
  fxCommonGlsl,
  fxDefGlows,
  fxDissolveGlsl,
  fxNightGlsl,
  fxRippleGlsl,
  fxScanGlsl,
  fxSkyAt,
  fxSnowGlsl,
  fxUnitColor,
  fxUnrollGlsl,
  type FxItemOf,
} from "./fxMath.ts";
import { fxWindow, type FxDef, type FxItem } from "./track.ts";

const f = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : x.toPrecision(9));
const v3 = (p: readonly number[]) => `vec3(${f(p[0])}, ${f(p[1])}, ${f(p[2])})`;

type Uni = { value: unknown };
type Unis = { t: Uni; cam: Uni };

// One block from a shared GLSL call. Outside `win` the splat goes through untouched.
const block = (u: Unis, globals: string[], win: [number, number], body: string) =>
  dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
    const d = new dyno.Dyno({
      inTypes: { gsplat: dyno.Gsplat, t: "float", cam: "vec3" },
      outTypes: { gsplat: dyno.Gsplat },
      globals: () => globals,
      statements: ({ inputs, outputs }) =>
        dyno.unindentLines(`
        ${outputs.gsplat} = ${inputs.gsplat};
        if (${inputs.t} > ${f(win[0])} && ${inputs.t} < ${f(win[1])}) {
          int i = ${inputs.gsplat}.index;
          float t = ${inputs.t};
          vec3 cam = ${inputs.cam};
          vec3 pos = ${inputs.gsplat}.center;
          vec3 scl = ${inputs.gsplat}.scales;
          vec4 rgba = ${inputs.gsplat}.rgba;
          vec4 quat = ${inputs.gsplat}.quaternion;
          ${body}
          ${outputs.gsplat}.center = pos;
          ${outputs.gsplat}.scales = scl;
          ${outputs.gsplat}.rgba = rgba;
          ${outputs.gsplat}.quaternion = quat;
        }
      `),
    });
    return { gsplat: d.apply({ gsplat, t: u.t as never, cam: u.cam as never }).gsplat };
  });

const COMMON = fxCommonGlsl();
const KIND_GLSL: Record<FxItem["kind"], string> = {
  dissolve: fxDissolveGlsl(),
  scan: fxScanGlsl(),
  night: fxNightGlsl(),
  snow: fxSnowGlsl(),
  unroll: fxUnrollGlsl(),
  ripple: fxRippleGlsl(),
};

const callFor = (it: FxItem, key: number): string => {
  switch (it.kind) {
    case "dissolve":
      return `fxDissolveSplat(i, t, ${f(it.t0)}, ${f(it.tBack)}, ${v3(it.anchor)}, ${f(it.speed)}, ${f(it.reach)}, ${f(it.minY)}, ${f(it.edge)}, ${f(key)}, pos, scl, rgba);`;
    case "scan":
      return `fxScanSplat(i, t, ${f(it.t0)}, ${v3(it.from)}, ${v3(it.dir)}, ${f(it.speed)}, ${f(it.reach)}, ${f(it.depth)}, ${v3(it.low)}, ${v3(it.high)}, ${f(key)}, pos, scl, rgba);`;
    case "night": {
      const p = it.pick;
      const unitRgb = p ? fxUnitColor(p.rgb) : [0, 0, 0];
      const unitLit = p ? fxUnitColor(p.lit) : [0, 0, 0];
      const hasNorm = !!(p && p.normal);
      return `fxNightSplat(t, ${f(it.t0)}, ${f(it.fall)}, ${f(it.tDawn)}, ${f(it.rise)}, ${p ? "true" : "false"}, ${v3(unitRgb)}, ${f(p?.tol ?? 0)}, ${f(p?.minY ?? 0)}, ${v3(p?.at ?? [0, 0, 0])}, ${hasNorm ? "true" : "false"}, ${v3(p?.normal ?? [0, 0, 0])}, ${f(p?.half ?? 0)}, ${v3(unitLit)}, ${f(p?.gain ?? 0)}, ${f(p?.reach ?? 1)}, ${f(key)}, pos, rgba);`;
    }
    case "snow":
      return `fxSnowSettleSplat(t, cam, ${f(it.t0)}, ${f(it.grow)}, ${f(it.tMelt)}, ${f(it.melt)}, ${f(it.fog)}, pos, scl, quat, rgba);`;
    case "unroll":
      return `fxUnrollSplat(i, t, ${f(it.t0)}, ${v3(it.from)}, ${v3(it.dir)}, ${f(it.speed)}, ${f(it.lead)}, ${f(it.zone)}, ${f(it.twist)}, ${f(it.reach)}, ${f(key)}, pos, scl, rgba, quat);`;
    case "ripple":
      return `fxRippleSplat(t, ${f(it.t0)}, ${v3(it.anchor)}, ${f(it.speed)}, ${f(it.amp)}, ${f(it.wave)}, ${f(it.life)}, pos, rgba);`;
  }
};

const starsCall = (it: FxItemOf<"night">, key: number): string =>
  `fxNightStarSplat(i, t, cam, ${f(it.t0)}, ${f(it.fall)}, ${f(it.tDawn)}, ${f(it.rise)}, ${f(it.stars!.radius)}, ${f(key)}, pos, scl, rgba);`;

const flakesCall = (it: FxItemOf<"snow">): string =>
  `fxSnowFlakeSplat(i, t, cam, ${f(it.t0)}, ${f(it.grow)}, ${f(it.tMelt)}, ${f(it.melt)}, ${v3(it.box)}, ${f(it.ground)}, pos, scl, rgba);`;

export type Fx = {
  /** The effects' own splats (stars, flakes), each drawn with the place it belongs to. */
  extras: { mesh: SplatMesh; place: number }[];
  /** Give each place's meshes their effects: layers[k] = place k's capture, then its sky. Once, before the first frame. */
  install: (layers: SplatMesh[][]) => void;
  /** Set this frame's state from the film's clock and the lens. */
  update: (t: number, lens: THREE.Vector3) => void;
  /** A backdrop to draw behind the splats at this time ([zenith, horizon]), if a night effect asks for one. */
  sky: (t: number) => { top: THREE.Color; low: THREE.Color } | null;
  /** True if anything here writes above the glow's key. */
  glows: boolean;
};

/** key: the glow's key in force (the film's FxDef.glowKey, or its portals' look's when they have one). */
export const createFx = (def: FxDef, key: number): Fx => {
  const uT = dyno.dynoFloat(0);
  const uCam = dyno.dynoVec3(new THREE.Vector3());
  const u: Unis = { t: uT, cam: uCam };
  const windows = def.items.map(fxWindow);
  const touched: SplatMesh[] = [];
  const extras: (Fx["extras"][number] & { win: [number, number] })[] = [];

  // an effect's own splats: made invisible, placed and lit by its block, and not drawn at all while it is idle
  const points = (count: number, globals: string[], win: [number, number], body: string, place: number) => {
    const mesh = new SplatMesh({
      constructSplats: (splats) => {
        const c = new THREE.Vector3();
        const s = new THREE.Vector3().setScalar(1e-4);
        const q = new THREE.Quaternion();
        const col = new THREE.Color(1, 1, 1);
        for (let k = 0; k < count; k++) splats.pushSplat(c, s, q, 0, col);
      },
    });
    mesh.objectModifier = block(u, globals, win, body);
    mesh.updateGenerator();
    mesh.visible = false;
    mesh.userData.fxIdle = true;
    touched.push(mesh);
    extras.push({ mesh, place, win });
  };
  def.items.forEach((it, k) => {
    if (it.kind === "night" && it.stars) {
      points(it.stars.count, [COMMON, KIND_GLSL.night], windows[k], starsCall(it, key), it.place);
    }
    if (it.kind === "snow" && it.flakes > 0) {
      points(it.flakes, [COMMON, KIND_GLSL.snow], windows[k], flakesCall(it), it.place);
    }
  });

  const install = (layers: SplatMesh[][]) => {
    layers.forEach((meshes, place) => {
      meshes.slice(0, 2).forEach((mesh, j) => {
        const active = def.items
          .map((it, k) => ({ it, win: windows[k] }))
          .filter(({ it }) => it.place === place && (j === 0 || FX_ON_SKY.includes(it.kind)));
        if (!active.length) return;
        const globals = [COMMON, ...Array.from(new Set(active.map(({ it }) => KIND_GLSL[it.kind])))];
        // One Dyno block per mesh runs all active effects in item order with a single Gsplat copy.
        const combined = dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
          const d = new dyno.Dyno({
            inTypes: { gsplat: dyno.Gsplat, t: "float", cam: "vec3" },
            outTypes: { gsplat: dyno.Gsplat },
            globals: () => globals,
            statements: ({ inputs, outputs }) =>
              dyno.unindentLines(`
              ${outputs.gsplat} = ${inputs.gsplat};
              {
                int i = ${inputs.gsplat}.index;
                float t = ${inputs.t};
                vec3 cam = ${inputs.cam};
                vec3 pos = ${inputs.gsplat}.center;
                vec3 scl = ${inputs.gsplat}.scales;
                vec4 rgba = ${inputs.gsplat}.rgba;
                vec4 quat = ${inputs.gsplat}.quaternion;
                ${active.map(({ it, win }) => `if (t > ${f(win[0])} && t < ${f(win[1])}) { ${callFor(it, key)} }`).join("\n                ")}
                ${outputs.gsplat}.center = pos;
                ${outputs.gsplat}.scales = scl;
                ${outputs.gsplat}.rgba = rgba;
                ${outputs.gsplat}.quaternion = quat;
              }
            `),
          });
          return { gsplat: d.apply({ gsplat, t: u.t as never, cam: u.cam as never }).gsplat };
        });
        // before whatever is there already (a portal's light and peel): a ring then lights the night, not the day
        mesh.worldModifiers = [combined, ...(mesh.worldModifiers ?? [])];
        mesh.updateGenerator();
        touched.push(mesh);
      });
    });
  };

  let wasAtWork = true; // the first frame always sets the splats
  const update = (t: number, lens: THREE.Vector3) => {
    uT.value = t;
    uCam.value.copy(lens);
    for (const x of extras) {
      const on = t > x.win[0] && t < x.win[1];
      x.mesh.userData.fxIdle = !on;
      x.mesh.visible = on;
    }
    // idle blocks copy the splats through whatever the clock says: nothing to regenerate between two idle frames
    const atWork = windows.some((w) => t > w[0] && t < w[1]);
    if (atWork || wasAtWork) for (const m of touched) m.updateVersion();
    wasAtWork = atWork;
  };

  const sky = (t: number) => {
    const s = fxSkyAt(def, t);
    if (!s) return null;
    return {
      top: new THREE.Color(s.top[0], s.top[1], s.top[2]),
      low: new THREE.Color(s.low[0], s.low[1], s.low[2]),
    };
  };

  return { extras, install, update, sky, glows: fxDefGlows(def) };
};

/** Draws a sky backdrop into the current render target, before the splats: zenith to horizon by the ray's height. */
export const createSkyQuad = (renderer: THREE.WebGLRenderer) => {
  const mat = new THREE.ShaderMaterial({
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: FX_SKY_QUAD_FRAG,
    uniforms: {
      top: { value: new THREE.Color() },
      low: { value: new THREE.Color() },
      fw: { value: new THREE.Vector3() },
      rt: { value: new THREE.Vector3() },
      up: { value: new THREE.Vector3() },
      tanv: { value: new THREE.Vector2() },
    },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  return (cam: THREE.PerspectiveCamera, sky: { top: THREE.Color; low: THREE.Color }) => {
    const un = mat.uniforms;
    un.top.value.copy(sky.top);
    un.low.value.copy(sky.low);
    const e = cam.matrixWorld.elements;
    un.rt.value.set(e[0], e[1], e[2]);
    un.up.value.set(e[4], e[5], e[6]);
    un.fw.value.set(-e[8], -e[9], -e[10]);
    const ty = Math.tan((cam.fov / 2) * (Math.PI / 180));
    un.tanv.value.set(ty * cam.aspect, ty);
    const prev = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(scene, quadCam);
    renderer.autoClear = prev;
  };
};
