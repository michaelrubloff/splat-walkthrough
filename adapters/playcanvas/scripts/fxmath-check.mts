// Run with: node scripts/fxmath-check.mts
// Runs the shared GLSL effect equations (src/fxMath.ts) on the hardware GPU in headless Chrome (WebGL2 transform
// feedback, launched the same way as scripts/pc-render.mts) and compares the moved splat centers against the TypeScript
// CPU evaluators in src/fxMath.ts across every effect kind and every phase of each, reporting visible and
// dead/invisible (GPU alpha <= 0) splats separately. Also verifies the CPU visibleOnly opacity rules: invisible splats
// keep their captured center, and no splat the CPU skips has GPU alpha >= 1/255.
//
//   --browser <file>      a Chrome or chrome-headless-shell to use instead of puppeteer's pinned browser
//   --allow-software-gpu  allow a software WebGL renderer instead of stopping ([pc-gpu])
//   --chrome-args "<..>"  extra Chrome flags
//   --max-err <meters>    fail if any visible local/radial center differs by more than this (default 0.001 m = 1 mm)
import { resolve } from "node:path";
import puppeteer from "puppeteer";
import {
  createDissolveEval,
  createFxPlaceEval,
  createNightStarEval,
  createRippleEval,
  createSnowFlakeEval,
  createUnrollEval,
  fxCommonGlsl,
  fxDissolveGlsl,
  fxNightGlsl,
  fxRippleGlsl,
  fxScanGlsl,
  fxSnowGlsl,
  fxUnitColor,
  fxUnrollGlsl,
  type FxItemOf,
  type Vec3Mut,
  type Vec3Tuple,
} from "../src/fxMath.ts";

const args = process.argv.slice(2);
const opt = (name: string, def?: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name: string) => args.includes(name);

const maxErrLimit = Number(opt("--max-err", "0.001"));
if (!(maxErrLimit > 0)) {
  console.error("fxmath-check: --max-err must be a positive number of meters");
  process.exit(1);
}

const F32_EPS = 2 ** -23;
// Dead/invisible splat (GPU alpha <= 0) position limit: max(maxErrLimit, k * |p| * 2^-23).
// Moving effect equations (unroll, dissolve, ripple, combo, snow flakes) chain ~10-20 float32 operations
// (dot, cross, sin/cos, FMA vs non-FMA, 3D norm); k = 32 (~3.8 ppm of |p|) bounds those ULPs with margin
// while keeping the floor at maxErrLimit (1 mm) for splats near the scene.
const DEAD_ERR_K = 32;
const deadLimitFor = (x: number, y: number, z: number) =>
  Math.max(maxErrLimit, DEAD_ERR_K * Math.hypot(x, y, z) * F32_EPS);

const GLOW_KEY = 1.05;
const DIAG_ANG = 0.62;
const DIAG_DIR: [number, number, number] = [Math.cos(DIAG_ANG), 0, -Math.sin(DIAG_ANG)];

// Representative non-axis-aligned item definitions covering all six effect kinds.
const DISSOLVE_IT: FxItemOf<"dissolve"> = {
  kind: "dissolve",
  place: 0,
  t0: 2.0,
  tBack: 5.5,
  anchor: [3.7, 2.4, -1.8],
  speed: 6.0,
  reach: 18.0,
  minY: 1.0,
  edge: 0.85,
};

const UNROLL_IT: FxItemOf<"unroll"> = {
  kind: "unroll",
  place: 0,
  t0: 1.0,
  from: [-2.1, 1.6, 4.3],
  dir: DIAG_DIR,
  speed: 8.0,
  lead: 1.5,
  zone: 9.0,
  twist: 3.2,
  reach: 28.0,
};

const RIPPLE_IT: FxItemOf<"ripple"> = {
  kind: "ripple",
  place: 0,
  t0: 3.0,
  anchor: [1.4, 0.0, -2.3],
  speed: 4.5,
  amp: 0.28,
  wave: 2.1,
  life: 3.0,
};

const SNOW_IT: FxItemOf<"snow"> = {
  kind: "snow",
  place: 0,
  t0: 2.0,
  grow: 2.0,
  tMelt: 7.0,
  melt: 1.8,
  fog: 0.015,
  flakes: 26000,
  box: [26, 12, 26],
  ground: -0.35,
};

const NIGHT_IT: FxItemOf<"night"> = {
  kind: "night",
  place: 0,
  t0: 2.0,
  fall: 1.6,
  tDawn: 6.5,
  rise: 1.4,
  pick: {
    rgb: [0.85, 0.35, 0.25],
    tol: 0.45,
    minY: 1.2,
    at: [-1.2, 2.5, 3.1],
    normal: DIAG_DIR,
    half: 8.0,
    lit: [1.0, 0.5, 0.15],
    gain: 3.0,
    reach: 16.0,
  },
  stars: { count: 2500, radius: 400 },
  sky: null,
};

const SCAN_IT: FxItemOf<"scan"> = {
  kind: "scan",
  place: 0,
  t0: 1.5,
  from: [-2.0, 1.5, 3.0],
  dir: DIAG_DIR,
  speed: 12.0,
  reach: 30.0,
  depth: 8.0,
  low: [0.1, 0.85, 1.0],
  high: [0.75, 0.35, 1.0],
};

// Deterministic capture splat sample (4,000 splats: low + multi-million indices, varied positions and scales).
type CaptureSample = { index: number; pos: Vec3Tuple; scl: Vec3Tuple };
const captureSamples: CaptureSample[] = [];
for (let k = 0; k < 4000; k++) {
  const index = k < 2000 ? k * 17 + 5 : 4_500_000 + k * 997;
  const u1 = ((k * 0.6180339887) % 1 + 1) % 1;
  const u2 = ((k * 0.3819660113) % 1 + 1) % 1;
  const u3 = ((k * 0.7548776662) % 1 + 1) % 1;
  let px: number;
  let py: number;
  let pz: number;
  if (k === 0) {
    // Exact ripple anchor center (r = 0, exercises r > 1e-3 guard)
    px = Math.fround(RIPPLE_IT.anchor[0]);
    py = Math.fround(2.1);
    pz = Math.fround(RIPPLE_IT.anchor[2]);
  } else if (k % 19 === 0) {
    // Below dissolve minY (y < 1.0)
    px = Math.fround(-12 + 36 * u1);
    py = Math.fround(-0.4 + 1.3 * u2);
    pz = Math.fround(-18 + 30 * u3);
  } else {
    // Broad 3D spread covering dissolve reach, unroll axis (-6..+40 m), ripple radius and scan depth
    px = Math.fround(-12 + 44 * u1);
    py = Math.fround(0.2 + 9.0 * u2);
    pz = Math.fround(-28 + 38 * u3);
  }
  // Mix normal splats and giant splats (scl >= 0.6) so unroll's big-splat cull is exercised too.
  const s = k % 17 === 0 ? Math.fround(0.75) : Math.fround(0.015 + 0.04 * u3);
  captureSamples.push({ index, pos: [px, py, pz], scl: [s, s, s] });
}

const capIndices = captureSamples.map((s) => s.index);
const capPosFlat: number[] = [];
const capSclFlat: number[] = [];
for (const s of captureSamples) {
  capPosFlat.push(s.pos[0], s.pos[1], s.pos[2]);
  capSclFlat.push(s.scl[0], s.scl[1], s.scl[2]);
}

// Deterministic procedural samples: 4,000 snowflakes across [0, 26000) and all 2,500 stars.
const flakeIndices: number[] = [];
for (let k = 0; k < 4000; k++) flakeIndices.push((k * 13 + 3) % SNOW_IT.flakes);
const starIndices: number[] = [];
for (let k = 0; k < NIGHT_IT.stars!.count; k++) starIndices.push(k);

type CaseSpec =
  | { kind: "dissolve"; name: string; t: number }
  | { kind: "unroll"; name: string; t: number }
  | { kind: "ripple"; name: string; t: number }
  | { kind: "combo"; name: string; t: number }
  | { kind: "snow-flakes"; name: string; t: number; lens: Vec3Tuple }
  | { kind: "snow-settle"; name: string; t: number; lens: Vec3Tuple }
  | { kind: "night-stars"; name: string; t: number; lens: Vec3Tuple }
  | { kind: "night-cap"; name: string; t: number }
  | { kind: "scan"; name: string; t: number };

const CASES: CaseSpec[] = [
  // Dissolve: pre, expanding, full reach, reforming back, finished
  { kind: "dissolve", name: "dissolve-pre", t: 1.5 },
  { kind: "dissolve", name: "dissolve-expanding", t: 3.2 },
  { kind: "dissolve", name: "dissolve-full", t: 5.2 },
  { kind: "dissolve", name: "dissolve-reforming", t: 6.6 },
  { kind: "dissolve", name: "dissolve-done", t: 8.4 },
  // Unroll: before t0 (active!), mid-unroll, tail fade past reach, built/done
  { kind: "unroll", name: "unroll-before-t0", t: 0.25 },
  { kind: "unroll", name: "unroll-mid", t: 2.4 },
  { kind: "unroll", name: "unroll-tail", t: 4.65 },
  { kind: "unroll", name: "unroll-done", t: 5.8 },
  // Ripple: pre, launch, mid crests, end fade, done
  { kind: "ripple", name: "ripple-pre", t: 2.5 },
  { kind: "ripple", name: "ripple-launch", t: 3.8 },
  { kind: "ripple", name: "ripple-mid", t: 5.1 },
  { kind: "ripple", name: "ripple-fading", t: 6.5 },
  { kind: "ripple", name: "ripple-done", t: 7.6 },
  // Composed capture chain: dissolve followed by ripple at overlapping time
  { kind: "combo", name: "combo-dis-ripple", t: 3.8 },
  // Snow procedural flakes: growing, peak with moved lens, melting, post-melt (all invisible)
  { kind: "snow-flakes", name: "snow-flakes-grow", t: 2.35, lens: [1.5, 1.65, 2.2] },
  { kind: "snow-flakes", name: "snow-flakes-peak", t: 5.1, lens: [-4.2, 1.72, -6.8] },
  { kind: "snow-flakes", name: "snow-flakes-melt", t: 8.1, lens: [6.4, 1.68, -11.3] },
  { kind: "snow-flakes", name: "snow-flakes-done", t: 9.2, lens: [6.4, 1.68, -11.3] },
  // Snow capture settle: verifies capture centers do not move
  { kind: "snow-settle", name: "snow-settle-grow", t: 2.35, lens: [1.5, 1.65, 2.2] },
  { kind: "snow-settle", name: "snow-settle-peak", t: 5.1, lens: [-4.2, 1.72, -6.8] },
  { kind: "snow-settle", name: "snow-settle-melt", t: 8.1, lens: [6.4, 1.68, -11.3] },
  // Night procedural stars: pre-fade (invisible), dusk, full night, dawn, post-dawn (invisible)
  { kind: "night-stars", name: "night-stars-pre", t: 2.2, lens: [0.5, 1.6, 1.0] },
  { kind: "night-stars", name: "night-stars-dusk", t: 3.1, lens: [2.8, 1.65, -3.4] },
  { kind: "night-stars", name: "night-stars-peak", t: 5.0, lens: [-5.1, 1.7, -9.2] },
  { kind: "night-stars", name: "night-stars-dawn", t: 7.0, lens: [4.3, 1.62, -14.0] },
  { kind: "night-stars", name: "night-stars-done", t: 7.6, lens: [4.3, 1.62, -14.0] },
  // Night capture (with pick + facing normal): verifies capture centers do not move
  { kind: "night-cap", name: "night-cap-dusk", t: 2.8 },
  { kind: "night-cap", name: "night-cap-peak", t: 5.0 },
  { kind: "night-cap", name: "night-cap-dawn", t: 7.2 },
  // Scan wave: launch, mid, tail — verifies capture centers do not move
  { kind: "scan", name: "scan-launch", t: 2.1 },
  { kind: "scan", name: "scan-mid", t: 3.4 },
  { kind: "scan", name: "scan-tail", t: 4.6 },
];

const commonGlsl = fxCommonGlsl();
const f = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : x.toPrecision(9));
const v3 = (p: readonly number[]) => `vec3(${f(p[0])}, ${f(p[1])}, ${f(p[2])})`;

const makeCapVs = (extraGlsl: string, body: string) => `#version 300 es
precision highp float;
precision highp int;
in int aIndex;
in vec3 aPos;
in vec3 aScl;
uniform float uT;
uniform vec3 uCam;
out vec4 vCenterAlpha;
${commonGlsl}
${extraGlsl}
void main() {
  int i = aIndex;
  float t = uT;
  vec3 cam = uCam;
  vec3 pos = aPos;
  vec3 scl = aScl;
  vec4 rgba = vec4(0.65, 0.32, 0.24, 1.0);
  vec4 quat = vec4(0.0, 0.0, 0.0, 1.0);
  ${body}
  vCenterAlpha = vec4(pos, rgba.a);
}
`;

const makeProcVs = (extraGlsl: string, body: string) => `#version 300 es
precision highp float;
precision highp int;
in int aIndex;
uniform float uT;
uniform vec3 uCam;
out vec4 vCenterAlpha;
${commonGlsl}
${extraGlsl}
void main() {
  int i = aIndex;
  float t = uT;
  vec3 cam = uCam;
  vec3 pos = vec3(0.0);
  vec3 scl = vec3(0.0001);
  vec4 rgba = vec4(1.0, 1.0, 1.0, 0.0);
  ${body}
  vCenterAlpha = vec4(pos, rgba.a);
}
`;

const disCall = `fxDissolveSplat(i, t, ${f(DISSOLVE_IT.t0)}, ${f(DISSOLVE_IT.tBack)}, ${v3(DISSOLVE_IT.anchor)}, ${f(DISSOLVE_IT.speed)}, ${f(DISSOLVE_IT.reach)}, ${f(DISSOLVE_IT.minY)}, ${f(DISSOLVE_IT.edge)}, ${f(GLOW_KEY)}, pos, scl, rgba);`;
const unrCall = `fxUnrollSplat(i, t, ${f(UNROLL_IT.t0)}, ${v3(UNROLL_IT.from)}, ${v3(UNROLL_IT.dir)}, ${f(UNROLL_IT.speed)}, ${f(UNROLL_IT.lead)}, ${f(UNROLL_IT.zone)}, ${f(UNROLL_IT.twist)}, ${f(UNROLL_IT.reach)}, ${f(GLOW_KEY)}, pos, scl, rgba, quat);`;
const ripCall = `fxRippleSplat(t, ${f(RIPPLE_IT.t0)}, ${v3(RIPPLE_IT.anchor)}, ${f(RIPPLE_IT.speed)}, ${f(RIPPLE_IT.amp)}, ${f(RIPPLE_IT.wave)}, ${f(RIPPLE_IT.life)}, pos, rgba);`;
const flkCall = `fxSnowFlakeSplat(i, t, cam, ${f(SNOW_IT.t0)}, ${f(SNOW_IT.grow)}, ${f(SNOW_IT.tMelt)}, ${f(SNOW_IT.melt)}, ${v3(SNOW_IT.box)}, ${f(SNOW_IT.ground)}, pos, scl, rgba);`;
const setCall = `fxSnowSettleSplat(t, cam, ${f(SNOW_IT.t0)}, ${f(SNOW_IT.grow)}, ${f(SNOW_IT.tMelt)}, ${f(SNOW_IT.melt)}, ${f(SNOW_IT.fog)}, pos, scl, quat, rgba);`;
const strCall = `fxNightStarSplat(i, t, cam, ${f(NIGHT_IT.t0)}, ${f(NIGHT_IT.fall)}, ${f(NIGHT_IT.tDawn)}, ${f(NIGHT_IT.rise)}, ${f(NIGHT_IT.stars!.radius)}, ${f(GLOW_KEY)}, pos, scl, rgba);`;
const np = NIGHT_IT.pick!;
const ngtCall = `fxNightSplat(t, ${f(NIGHT_IT.t0)}, ${f(NIGHT_IT.fall)}, ${f(NIGHT_IT.tDawn)}, ${f(NIGHT_IT.rise)}, true, ${v3(fxUnitColor(np.rgb))}, ${f(np.tol)}, ${f(np.minY)}, ${v3(np.at)}, true, ${v3(np.normal!)}, ${f(np.half)}, ${f(np.radius ?? 0)}, ${v3(fxUnitColor(np.lit))}, ${f(np.gain)}, ${f(np.reach)}, ${f(GLOW_KEY)}, pos, rgba);`;
const scnCall = `fxScanSplat(i, t, ${f(SCAN_IT.t0)}, ${v3(SCAN_IT.from)}, ${v3(SCAN_IT.dir)}, ${f(SCAN_IT.speed)}, ${f(SCAN_IT.reach)}, ${f(SCAN_IT.depth)}, ${v3(SCAN_IT.low)}, ${v3(SCAN_IT.high)}, ${f(GLOW_KEY)}, pos, scl, rgba);`;

const SHADERS: Record<CaseSpec["kind"], string> = {
  dissolve: makeCapVs(fxDissolveGlsl(), disCall),
  unroll: makeCapVs(fxUnrollGlsl(), unrCall),
  ripple: makeCapVs(fxRippleGlsl(), ripCall),
  combo: makeCapVs(`${fxDissolveGlsl()}\n${fxRippleGlsl()}`, `${disCall}\n${ripCall}`),
  "snow-flakes": makeProcVs(fxSnowGlsl(), flkCall),
  "snow-settle": makeCapVs(fxSnowGlsl(), setCall),
  "night-stars": makeProcVs(fxNightGlsl(), strCall),
  "night-cap": makeCapVs(fxNightGlsl(), ngtCall),
  scan: makeCapVs(fxScanGlsl(), scnCall),
};

const dummyFs = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(0.0); }
`;

// Launch headless Chrome on the hardware GPU, matching scripts/pc-render.mts ([pc-gpu]).
const browser = await puppeteer.launch({
  headless: "shell",
  ...(opt("--browser") ? { executablePath: resolve(opt("--browser")!) } : {}),
  protocolTimeout: 0,
  args: [
    "--enable-gpu",
    "--ignore-gpu-blocklist",
    "--use-gl=angle",
    ...(process.platform === "win32" ? ["--use-angle=d3d11"] : []),
    "--disable-gpu-watchdog",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--force-device-scale-factor=1",
    ...(opt("--chrome-args")?.split(" ").filter(Boolean) ?? []),
  ],
});

let exitCode = 1;
try {
  const page = await browser.newPage();
  const gpuOut = await page.evaluate(
    (payload: {
      shaders: Record<CaseSpec["kind"], string>;
      dummyFs: string;
      allowSoftwareGpu: boolean;
      capIndices: number[];
      capPosFlat: number[];
      capSclFlat: number[];
      flakeIndices: number[];
      starIndices: number[];
      cases: CaseSpec[];
    }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 4;
      canvas.height = 4;
      const gl = canvas.getContext("webgl2");
      if (!gl) throw new Error("WebGL2 context unavailable");
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      const renderer = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      const software = /swiftshader|llvmpipe|software|basic render/i.test(renderer);
      if (software && !payload.allowSoftwareGpu) {
        throw new Error(`[pc-gpu] software WebGL renderer (${renderer})`);
      }

      const compile = (type: number, src: string, label: string) => {
        const sh = gl.createShader(type)!;
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          throw new Error(`${label} shader compile failed: ${gl.getShaderInfoLog(sh)}`);
        }
        return sh;
      };
      const linkTf = (vsSrc: string, label: string) => {
        const prog = gl.createProgram()!;
        gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc, label));
        gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, payload.dummyFs, "dummyFs"));
        gl.transformFeedbackVaryings(prog, ["vCenterAlpha"], gl.INTERLEAVED_ATTRIBS);
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          throw new Error(`${label} program link failed: ${gl.getProgramInfoLog(prog)}`);
        }
        return prog;
      };

      const progs = {} as Record<CaseSpec["kind"], WebGLProgram>;
      for (const k of Object.keys(payload.shaders) as CaseSpec["kind"][]) {
        progs[k] = linkTf(payload.shaders[k], k);
      }

      const makeCapVao = (prog: WebGLProgram) => {
        const vao = gl.createVertexArray()!;
        gl.bindVertexArray(vao);
        const idxLoc = gl.getAttribLocation(prog, "aIndex");
        if (idxLoc >= 0) {
          const b = gl.createBuffer()!;
          gl.bindBuffer(gl.ARRAY_BUFFER, b);
          gl.bufferData(gl.ARRAY_BUFFER, new Int32Array(payload.capIndices), gl.STATIC_DRAW);
          gl.enableVertexAttribArray(idxLoc);
          gl.vertexAttribIPointer(idxLoc, 1, gl.INT, 0, 0);
        }
        const posLoc = gl.getAttribLocation(prog, "aPos");
        if (posLoc >= 0) {
          const b = gl.createBuffer()!;
          gl.bindBuffer(gl.ARRAY_BUFFER, b);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(payload.capPosFlat), gl.STATIC_DRAW);
          gl.enableVertexAttribArray(posLoc);
          gl.vertexAttribPointer(posLoc, 3, gl.FLOAT, false, 0, 0);
        }
        const sclLoc = gl.getAttribLocation(prog, "aScl");
        if (sclLoc >= 0) {
          const b = gl.createBuffer()!;
          gl.bindBuffer(gl.ARRAY_BUFFER, b);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(payload.capSclFlat), gl.STATIC_DRAW);
          gl.enableVertexAttribArray(sclLoc);
          gl.vertexAttribPointer(sclLoc, 3, gl.FLOAT, false, 0, 0);
        }
        return vao;
      };

      const makeIdxVao = (prog: WebGLProgram, indices: number[]) => {
        const vao = gl.createVertexArray()!;
        gl.bindVertexArray(vao);
        const idxLoc = gl.getAttribLocation(prog, "aIndex");
        const b = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, new Int32Array(indices), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(idxLoc);
        gl.vertexAttribIPointer(idxLoc, 1, gl.INT, 0, 0);
        return vao;
      };

      const vaos = {} as Record<CaseSpec["kind"], { vao: WebGLVertexArrayObject; count: number }>;
      for (const k of Object.keys(progs) as CaseSpec["kind"][]) {
        if (k === "snow-flakes") {
          vaos[k] = { vao: makeIdxVao(progs[k], payload.flakeIndices), count: payload.flakeIndices.length };
        } else if (k === "night-stars") {
          vaos[k] = { vao: makeIdxVao(progs[k], payload.starIndices), count: payload.starIndices.length };
        } else {
          vaos[k] = { vao: makeCapVao(progs[k]), count: payload.capIndices.length };
        }
      }

      const runCase = (c: CaseSpec): number[] => {
        const prog = progs[c.kind];
        const { vao, count } = vaos[c.kind];
        const outBuf = gl.createBuffer()!;
        gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, outBuf);
        gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, count * 4 * 4, gl.DYNAMIC_READ);
        const tf = gl.createTransformFeedback()!;
        gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf);
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, outBuf);
        gl.useProgram(prog);
        gl.bindVertexArray(vao);
        gl.uniform1f(gl.getUniformLocation(prog, "uT"), c.t);
        const lens = "lens" in c ? c.lens : [0, 1.6, 0];
        const camLoc = gl.getUniformLocation(prog, "uCam");
        if (camLoc) gl.uniform3f(camLoc, lens[0], lens[1], lens[2]);
        gl.enable(gl.RASTERIZER_DISCARD);
        gl.beginTransformFeedback(gl.POINTS);
        gl.drawArrays(gl.POINTS, 0, count);
        gl.endTransformFeedback();
        gl.disable(gl.RASTERIZER_DISCARD);
        gl.finish();
        const raw = new Float32Array(count * 4);
        gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, raw);
        gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
        gl.deleteTransformFeedback(tf);
        gl.deleteBuffer(outBuf);
        return Array.from(raw);
      };

      const results: Record<string, number[]> = {};
      for (const c of payload.cases) results[c.name] = runCase(c);
      return { renderer, results };
    },
    {
      shaders: SHADERS,
      dummyFs,
      allowSoftwareGpu: flag("--allow-software-gpu"),
      capIndices,
      capPosFlat,
      capSclFlat,
      flakeIndices,
      starIndices,
      cases: CASES,
    },
  );

  console.log(`gl renderer: ${gpuOut.renderer}`);

  let overallLocalMax = 0;
  let overallLocalWorst = "";
  let overallDeadLocalMax = 0;
  let overallDeadLocalWorst = "";
  let overallStarMax = 0;
  let overallStarRadMax = 0;
  let overallStarWorst = "";
  let overallDeadStarMax = 0;
  let overallDeadStarRadMax = 0;
  let overallDeadStarWorst = "";
  let totalVisible = 0;
  let totalDead = 0;
  let cpuSkipped = 0;
  let skippedZeroAlpha = 0;
  let largestSkippedAlpha = 0;
  let worstSkippedDetail = "";
  let visibleOnlyMismatch = 0;
  let anyFailed = false;
  let deadFailed = false;
  let deadFailDetail = "";
  const cpuOut: Vec3Mut = [0, 0, 0];
  const visibleOut: Vec3Mut = [0, 0, 0];

  for (const c of CASES) {
    const gpu = gpuOut.results[c.name];
    let maxErr = 0;
    let maxRadErr = 0;
    let worstIdx = -1;
    let worstDetail = "";
    let deadMaxErr = 0;
    let deadMaxRadErr = 0;
    let deadWorstIdx = -1;
    let deadWorstDetail = "";
    let visible = 0;
    let dead = 0;
    let caseSkipped = 0;
    let movedCount = 0;

    if (c.kind === "snow-flakes") {
      const ev = createSnowFlakeEval(SNOW_IT, c.t, c.lens);
      for (let k = 0; k < flakeIndices.length; k++) {
        const idx = flakeIndices[k];
        const gx = gpu[4 * k];
        const gy = gpu[4 * k + 1];
        const gz = gpu[4 * k + 2];
        const ga = gpu[4 * k + 3];
        ev.center(idx, cpuOut);
        visibleOut[0] = -999;
        visibleOut[1] = -888;
        visibleOut[2] = -777;
        const vis = ev.center(idx, visibleOut, true);
        if (!vis) {
          cpuSkipped++;
          caseSkipped++;
          if (ga === 0) skippedZeroAlpha++;
          if (ga > largestSkippedAlpha) {
            largestSkippedAlpha = ga;
            worstSkippedDetail = `${c.name} index=${idx}`;
          }
          if (visibleOut[0] !== -999 || visibleOut[1] !== -888 || visibleOut[2] !== -777) visibleOnlyMismatch++;
        } else if (visibleOut[0] !== cpuOut[0] || visibleOut[1] !== cpuOut[1] || visibleOut[2] !== cpuOut[2]) {
          visibleOnlyMismatch++;
        }
        const err = Math.hypot(cpuOut[0] - gx, cpuOut[1] - gy, cpuOut[2] - gz);
        if (ga <= 0) {
          dead++;
          if (err > deadMaxErr) {
            deadMaxErr = err;
            deadWorstIdx = idx;
            deadWorstDetail = `cpu=[${cpuOut[0].toFixed(5)},${cpuOut[1].toFixed(5)},${cpuOut[2].toFixed(5)}] gpu=[${gx.toFixed(5)},${gy.toFixed(5)},${gz.toFixed(5)}]`;
          }
          const lim = deadLimitFor(cpuOut[0], cpuOut[1], cpuOut[2]);
          if (err > lim) {
            deadFailed = true;
            if (!deadFailDetail) deadFailDetail = `${c.name} index=${idx} err=${err.toExponential(3)} m > ${lim.toExponential(3)} m`;
          }
          continue;
        }
        visible++;
        movedCount++;
        if (err > maxErr) {
          maxErr = err;
          worstIdx = idx;
          worstDetail = `cpu=[${cpuOut[0].toFixed(5)},${cpuOut[1].toFixed(5)},${cpuOut[2].toFixed(5)}] gpu=[${gx.toFixed(5)},${gy.toFixed(5)},${gz.toFixed(5)}]`;
        }
      }
    } else if (c.kind === "night-stars") {
      const ev = createNightStarEval(NIGHT_IT, c.t, c.lens);
      for (let k = 0; k < starIndices.length; k++) {
        const idx = starIndices[k];
        const gx = gpu[4 * k];
        const gy = gpu[4 * k + 1];
        const gz = gpu[4 * k + 2];
        const ga = gpu[4 * k + 3];
        ev.center(idx, cpuOut);
        visibleOut[0] = -999;
        visibleOut[1] = -888;
        visibleOut[2] = -777;
        const vis = ev.center(idx, visibleOut, true);
        if (!vis) {
          cpuSkipped++;
          caseSkipped++;
          if (ga === 0) skippedZeroAlpha++;
          if (ga > largestSkippedAlpha) {
            largestSkippedAlpha = ga;
            worstSkippedDetail = `${c.name} index=${idx}`;
          }
          if (visibleOut[0] !== -999 || visibleOut[1] !== -888 || visibleOut[2] !== -777) visibleOnlyMismatch++;
        } else if (visibleOut[0] !== cpuOut[0] || visibleOut[1] !== cpuOut[1] || visibleOut[2] !== cpuOut[2]) {
          visibleOnlyMismatch++;
        }
        const err = Math.hypot(cpuOut[0] - gx, cpuOut[1] - gy, cpuOut[2] - gz);
        const cpuR = Math.hypot(cpuOut[0] - c.lens[0], cpuOut[1] - c.lens[1], cpuOut[2] - c.lens[2]);
        const gpuR = Math.hypot(gx - c.lens[0], gy - c.lens[1], gz - c.lens[2]);
        const radErr = Math.abs(cpuR - gpuR);
        if (ga <= 0) {
          dead++;
          if (radErr > deadMaxRadErr) deadMaxRadErr = radErr;
          if (err > deadMaxErr) {
            deadMaxErr = err;
            deadWorstIdx = idx;
            deadWorstDetail = `cpu=[${cpuOut[0].toFixed(5)},${cpuOut[1].toFixed(5)},${cpuOut[2].toFixed(5)}] gpu=[${gx.toFixed(5)},${gy.toFixed(5)},${gz.toFixed(5)}]`;
          }
          const radLim = deadLimitFor(cpuOut[0], cpuOut[1], cpuOut[2]);
          const starDeadLim = Math.max(radLim, 1e-4 * NIGHT_IT.stars!.radius);
          if (err > starDeadLim || radErr > radLim) {
            deadFailed = true;
            if (!deadFailDetail) {
              deadFailDetail = `${c.name} index=${idx} err=${err.toExponential(3)} m (lim ${starDeadLim.toExponential(3)} m), radErr=${radErr.toExponential(3)} m (lim ${radLim.toExponential(3)} m)`;
            }
          }
          continue;
        }
        visible++;
        movedCount++;
        if (radErr > maxRadErr) maxRadErr = radErr;
        if (err > maxErr) {
          maxErr = err;
          worstIdx = idx;
          worstDetail = `cpu=[${cpuOut[0].toFixed(5)},${cpuOut[1].toFixed(5)},${cpuOut[2].toFixed(5)}] gpu=[${gx.toFixed(5)},${gy.toFixed(5)},${gz.toFixed(5)}]`;
        }
      }
    } else {
      const ev =
        c.kind === "dissolve"
          ? createDissolveEval(DISSOLVE_IT, c.t)
          : c.kind === "unroll"
            ? createUnrollEval(UNROLL_IT, c.t)
            : c.kind === "ripple"
              ? createRippleEval(RIPPLE_IT, c.t)
              : c.kind === "combo"
                ? {
                    active: true,
                    center: createFxPlaceEval([DISSOLVE_IT, RIPPLE_IT], 0, c.t).captureCenter,
                  }
                : null;
      for (let k = 0; k < captureSamples.length; k++) {
        const s = captureSamples[k];
        const gx = gpu[4 * k];
        const gy = gpu[4 * k + 1];
        const gz = gpu[4 * k + 2];
        const ga = gpu[4 * k + 3];
        let moved = false;
        if (ev) {
          const maxScale = Math.max(s.scl[0], s.scl[1], s.scl[2]);
          moved = ev.center(s.index, s.pos[0], s.pos[1], s.pos[2], cpuOut);
          const visMoved = ev.center(s.index, s.pos[0], s.pos[1], s.pos[2], visibleOut, true, maxScale);
          if (moved && !visMoved) {
            cpuSkipped++;
            caseSkipped++;
            if (ga === 0) skippedZeroAlpha++;
            if (ga > largestSkippedAlpha) {
              largestSkippedAlpha = ga;
              worstSkippedDetail = `${c.name} index=${s.index}`;
            }
            if (visibleOut[0] !== s.pos[0] || visibleOut[1] !== s.pos[1] || visibleOut[2] !== s.pos[2]) {
              visibleOnlyMismatch++;
            }
          } else if (visMoved !== moved) {
            visibleOnlyMismatch++;
          } else if (
            visMoved &&
            (visibleOut[0] !== cpuOut[0] || visibleOut[1] !== cpuOut[1] || visibleOut[2] !== cpuOut[2])
          ) {
            visibleOnlyMismatch++;
          }
        } else {
          cpuOut[0] = s.pos[0];
          cpuOut[1] = s.pos[1];
          cpuOut[2] = s.pos[2];
        }
        const err = Math.hypot(cpuOut[0] - gx, cpuOut[1] - gy, cpuOut[2] - gz);
        if (ga <= 0) {
          dead++;
          if (err > deadMaxErr) {
            deadMaxErr = err;
            deadWorstIdx = s.index;
            deadWorstDetail = `cpu=[${cpuOut[0].toFixed(5)},${cpuOut[1].toFixed(5)},${cpuOut[2].toFixed(5)}] gpu=[${gx.toFixed(5)},${gy.toFixed(5)},${gz.toFixed(5)}]`;
          }
          const lim = deadLimitFor(cpuOut[0], cpuOut[1], cpuOut[2]);
          if (err > lim) {
            deadFailed = true;
            if (!deadFailDetail) deadFailDetail = `${c.name} index=${s.index} err=${err.toExponential(3)} m > ${lim.toExponential(3)} m`;
          }
          continue;
        }
        if (moved) movedCount++;
        visible++;
        if (err > maxErr) {
          maxErr = err;
          worstIdx = s.index;
          worstDetail = `cpu=[${cpuOut[0].toFixed(5)},${cpuOut[1].toFixed(5)},${cpuOut[2].toFixed(5)}] gpu=[${gx.toFixed(5)},${gy.toFixed(5)},${gz.toFixed(5)}]`;
        }
      }
    }

    totalVisible += visible;
    totalDead += dead;
    if (c.kind === "night-stars") {
      // 1e-4 * radius (1e-4 rad) bounds the CPU sort center only — the GPU draws stars where it computes them.
      // 1e-4 rad is ~0.6 px at the center of an 8K frame with the 64-degree lens and ~0.9 px in the corners; the
      // measured ~6.3e-5 rad comes from the GPU's asin() approximation (while radial distance stays within ~1.6e-4 m).
      // Do not tighten this limit: a half-pixel bound in the 8K corners would fail on the GPU's own asin() error.
      const starLimit = Math.max(maxErrLimit, 1e-4 * NIGHT_IT.stars!.radius);
      if (maxErr > overallStarMax) {
        overallStarMax = maxErr;
        overallStarWorst = `${c.name} index=${worstIdx}`;
      }
      if (maxRadErr > overallStarRadMax) overallStarRadMax = maxRadErr;
      if (deadMaxErr > overallDeadStarMax) {
        overallDeadStarMax = deadMaxErr;
        overallDeadStarWorst = `${c.name} index=${deadWorstIdx}`;
      }
      if (deadMaxRadErr > overallDeadStarRadMax) overallDeadStarRadMax = deadMaxRadErr;
      if (maxErr > starLimit || maxRadErr > maxErrLimit) anyFailed = true;
      console.log(
        `  ${c.name.padEnd(20)} t=${c.t.toFixed(2)}s  visible=${String(visible).padStart(4)} maxErr=${maxErr.toExponential(3)} m radErr=${maxRadErr.toExponential(3)} m  dead=${String(dead).padStart(4)} deadErr=${deadMaxErr.toExponential(3)} m deadRad=${deadMaxRadErr.toExponential(3)} m  skipped=${String(caseSkipped).padStart(4)} moved=${String(movedCount).padStart(4)}${worstIdx >= 0 ? ` (idx=${worstIdx})` : deadWorstIdx >= 0 ? ` (deadIdx=${deadWorstIdx})` : ""}`,
      );
    } else {
      if (maxErr > overallLocalMax) {
        overallLocalMax = maxErr;
        overallLocalWorst = `${c.name} index=${worstIdx}`;
      }
      if (deadMaxErr > overallDeadLocalMax) {
        overallDeadLocalMax = deadMaxErr;
        overallDeadLocalWorst = `${c.name} index=${deadWorstIdx}`;
      }
      if (maxErr > maxErrLimit) anyFailed = true;
      console.log(
        `  ${c.name.padEnd(20)} t=${c.t.toFixed(2)}s  visible=${String(visible).padStart(4)} maxErr=${maxErr.toExponential(3)} m  dead=${String(dead).padStart(4)} deadErr=${deadMaxErr.toExponential(3)} m  skipped=${String(caseSkipped).padStart(4)} moved=${String(movedCount).padStart(4)}${worstIdx >= 0 ? ` (idx=${worstIdx})` : ""}${deadWorstIdx >= 0 ? ` (deadIdx=${deadWorstIdx})` : ""}`,
      );
    }
    if (maxErr > 5e-5 && c.kind !== "night-stars") console.log(`    worst: ${worstDetail}`);
    if (deadMaxErr > 5e-5 && c.kind !== "night-stars") console.log(`    deadWorst: ${deadWorstDetail}`);
  }

  console.log(
    `checked ${totalVisible} visible splats; largest local error: ${overallLocalMax.toExponential(3)} m (${overallLocalWorst || "none"}); ` +
      `night-stars (r=${NIGHT_IT.stars!.radius} m): ${overallStarMax.toExponential(3)} m tangential / ${overallStarRadMax.toExponential(3)} m radial (${overallStarWorst || "none"})`,
  );
  console.log(
    `checked ${totalDead} dead/invisible splats (GPU alpha <= 0); largest local error: ${overallDeadLocalMax.toExponential(3)} m (${overallDeadLocalWorst || "none"}); ` +
      `night-stars (r=${NIGHT_IT.stars!.radius} m): ${overallDeadStarMax.toExponential(3)} m tangential / ${overallDeadStarRadMax.toExponential(3)} m radial (${overallDeadStarWorst || "none"})`,
  );
  console.log(
    `CPU skipped ${cpuSkipped} effect splats; ${skippedZeroAlpha} had GPU alpha 0; largest skipped GPU alpha: ${largestSkippedAlpha}${worstSkippedDetail ? ` (${worstSkippedDetail})` : ""}`,
  );
  const starLimM = (1e-4 * NIGHT_IT.stars!.radius).toFixed(3);
  if (visibleOnlyMismatch > 0) {
    console.error(`FAIL: visibleOnly altered ${visibleOnlyMismatch} visible or captured splat center(s)`);
  } else if (!(largestSkippedAlpha < 1 / 255)) {
    console.error(
      `FAIL: CPU skipped an effect splat with GPU alpha outside the fade tolerance (< 1/255): ${largestSkippedAlpha} (${worstSkippedDetail})`,
    );
  } else if (deadFailed) {
    console.error(
      `FAIL: dead/invisible splat error exceeds limit (${deadFailDetail}; local/radial max(${maxErrLimit} m, ${DEAD_ERR_K} * |p| * 2^-23), stars CPU sort center tangential 1e-4 * r = ${starLimM} m)`,
    );
  } else if (anyFailed) {
    console.error(
      `FAIL: visible splat error exceeds limit (local/radial ${maxErrLimit} m; stars CPU sort center tangential 1e-4 * r = ${starLimM} m at r=${NIGHT_IT.stars!.radius} m)`,
    );
  } else {
    console.log(
      `PASS (visible local/radial limit ${maxErrLimit} m; dead local/radial limit max(${maxErrLimit} m, ${DEAD_ERR_K} * |p| * 2^-23); stars CPU sort center tangential limit 1e-4 * r = ${starLimM} m at r=${NIGHT_IT.stars!.radius} m, ~0.6 px center / ~0.9 px corner at 8K on 64-deg lens)`,
    );
    exitCode = 0;
  }
} catch (e) {
  console.error(`fxmath-check: ${(e as Error).message}`);
} finally {
  await browser.close().catch(() => {});
}
process.exit(exitCode);
