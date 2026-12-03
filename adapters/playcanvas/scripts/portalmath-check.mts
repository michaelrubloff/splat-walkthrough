// Run with: node scripts/portalmath-check.mts
// Runs the shared GLSL portal equations (src/portalMath.ts) on the hardware GPU in headless Chrome (WebGL2 transform
// feedback, launched the same way as scripts/pc-render.mts) and compares the moved splat centers against the TypeScript
// CPU evaluator in src/portalMath.ts across ignition, orbit, flight, ground bounce and the closing edge.
//
//   --browser <file>      a Chrome or chrome-headless-shell to use instead of puppeteer's pinned browser
//   --allow-software-gpu  allow a software WebGL renderer instead of stopping ([pc-gpu])
//   --chrome-args "<..>"  extra Chrome flags
//   --max-err <meters>    fail if any splat center differs by more than this (default 0.001 m = 1 mm)
import { resolve } from "node:path";
import puppeteer from "puppeteer";
import {
  PORTAL_FATES,
  PORTAL_MOTION,
  PORTAL_TIMING,
  createPortalFrameEval,
  portalCommonGlsl,
  portalHash,
  portalPlaceGlsl,
  portalRadius,
  portalRingCount,
  portalRingGlsl,
  type PortalPose,
  type Vec3Mut,
  type Vec3Tuple,
} from "../src/portalMath.ts";
import type { PortalLook } from "../src/track.ts";

const args = process.argv.slice(2);
const opt = (name: string, def?: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name: string) => args.includes(name);

const maxErrLimit = Number(opt("--max-err", "0.001"));
if (!(maxErrLimit > 0)) {
  console.error("portalmath-check: --max-err must be a positive number of meters");
  process.exit(1);
}

// Representative portal look and non-axis-aligned pose so every vector component (x, y, z) is exercised.
const LOOK: PortalLook = {
  ring: 11000,
  sparks: 2400,
  trail: 9,
  haze: 48,
  hazeRgb: [1.0, 0.5, 0.1],
  spin: 2.6,
  ember: [
    [1.0, 0.93, 0.7],
    [1.0, 0.42, 0.05],
    [0.5, 0.06, 0.0],
  ],
  emberGain: 3.2,
  glow: 0.45,
  glowKey: 1.05,
  light: 1.0,
  lightTint: [
    [1.18, 0.84, 0.52],
    [0.16, 0.05, 0.0],
  ],
  peel: true,
};

const yaw = 0.79;
const cy = Math.cos(yaw);
const sy = Math.sin(yaw);
const POSE: PortalPose = {
  C: [11.98, 1.5, 1.54],
  EX: [cy, 0, -sy],
  EY: [0, 1, 0],
  N: [sy, 0, cy],
  radius: 1.05,
  ground: -1.5,
  clock: { ignite: 0.5, openS: 1.2, close: 51.5, closeS: 1.0 },
};

const ringTotal = portalRingCount(LOOK);
const nRing = LOOK.ring;
const nSparkPts = LOOK.sparks * LOOK.trail;

// Deterministic sample of ring, spark (all trail positions) and haze indices (~4,048 indices total).
const ringIndices: number[] = [];
for (let k = 0; k < 1600; k++) ringIndices.push((k * 7) % nRing);
for (let s = 0; s < 800; s++) {
  const sparkId = (s * 3) % LOOK.sparks;
  for (const j of [0, 4, LOOK.trail - 1]) ringIndices.push(nRing + sparkId * LOOK.trail + j);
}
for (let g = 0; g < Math.max(1, LOOK.haze); g++) ringIndices.push(nRing + nSparkPts + g);
if (ringIndices.some((i) => i < 0 || i >= ringTotal)) throw new Error("ring sample index out of range");

// Deterministic sample of capture splats behind, around and in front of the portal, including large 32-bit indices
// and guaranteed orbit-fate indices (fate < 0.012).
type PeelSample = { index: number; pos: Vec3Tuple };
const peelSamples: PeelSample[] = [];
const makePeelPos = (k: number, total: number): Vec3Tuple => {
  // Spread across disc interior (rho < radius), outside rim (rho > radius), in front of disc and far behind (> 40 m).
  const u = (k + 0.5) / total;
  const ang = k * 2.399963229728653;
  let rho: number;
  let depth: number;
  if (k % 25 === 0) {
    rho = POSE.radius * (1.05 + 0.4 * u); // outside disc
    depth = 4.0 + 6.0 * u;
  } else if (k % 29 === 0) {
    rho = POSE.radius * 0.4;
    depth = -1.2; // in front of disc (s > 1 or dn > 0)
  } else if (k % 37 === 0) {
    rho = POSE.radius * 0.5;
    depth = 48.0; // past peelMaxBehind (40 m)
  } else {
    rho = POSE.radius * (0.04 + 0.94 * Math.sqrt(((k * 0.6180339887) % 1 + 1) % 1));
    depth = 1.5 + 14.0 * (((k * 0.3819660113) % 1 + 1) % 1);
  }
  const lx = Math.cos(ang) * rho;
  const ly = Math.sin(ang) * rho;
  // Place point along ray from nominal lens position [C + 4*N] through (lx, ly, 0) to depth behind the disc.
  const lensX = POSE.C[0] + POSE.N[0] * 4.0;
  const lensY = POSE.C[1] + POSE.N[1] * 4.0;
  const lensZ = POSE.C[2] + POSE.N[2] * 4.0;
  const discX = POSE.C[0] + POSE.EX[0] * lx + POSE.EY[0] * ly;
  const discY = POSE.C[1] + POSE.EX[1] * lx + POSE.EY[1] * ly;
  const discZ = POSE.C[2] + POSE.EX[2] * lx + POSE.EY[2] * ly;
  const scale = (4.0 + depth) / 4.0;
  return [
    Math.fround(lensX + (discX - lensX) * scale),
    Math.fround(lensY + (discY - lensY) * scale),
    Math.fround(lensZ + (discZ - lensZ) * scale),
  ];
};

// 3,600 general indices (mixing low and multi-million work-buffer indices) + 400 explicit orbit-fate indices.
for (let k = 0; k < 3600; k++) {
  const index = k < 1800 ? k * 13 + 7 : 4_500_000 + k * 997;
  peelSamples.push({ index, pos: makePeelPos(k, 3600) });
}
let scanIdx = 100;
let orbitAdded = 0;
while (orbitAdded < 400) {
  if (portalHash(scanIdx, 29) < PORTAL_FATES.orbit) {
    // Keep explicit orbit indices inside the disc so they exercise the orbit trajectory.
    const ang = orbitAdded * 2.399963;
    const rho = POSE.radius * (0.1 + 0.8 * ((orbitAdded * 0.618034) % 1));
    const lensX = POSE.C[0] + POSE.N[0] * 4.0;
    const lensY = POSE.C[1] + POSE.N[1] * 4.0;
    const lensZ = POSE.C[2] + POSE.N[2] * 4.0;
    const discX = POSE.C[0] + POSE.EX[0] * Math.cos(ang) * rho + POSE.EY[0] * Math.sin(ang) * rho;
    const discY = POSE.C[1] + POSE.EX[1] * Math.cos(ang) * rho + POSE.EY[1] * Math.sin(ang) * rho;
    const discZ = POSE.C[2] + POSE.EX[2] * Math.cos(ang) * rho + POSE.EY[2] * Math.sin(ang) * rho;
    const scale = (4.0 + 3.0 + (orbitAdded % 10)) / 4.0;
    peelSamples.push({
      index: scanIdx,
      pos: [
        Math.fround(lensX + (discX - lensX) * scale),
        Math.fround(lensY + (discY - lensY) * scale),
        Math.fround(lensZ + (discZ - lensZ) * scale),
      ],
    });
    orbitAdded++;
  }
  scanIdx++;
}

const peelIndices = peelSamples.map((s) => s.index);
const peelPosFlat: number[] = [];
for (const s of peelSamples) peelPosFlat.push(s.pos[0], s.pos[1], s.pos[2]);

type RingCase = { name: string; t: number; side: number };
const RING_CASES: RingCase[] = [
  { name: "ring-ignition", t: 0.58, side: 1 },
  { name: "ring-flight-bounce", t: 1.45, side: 1 },
  { name: "ring-open-back", t: 14.2, side: -1 },
  { name: "ring-closing-edge", t: 52.35, side: -1 },
  { name: "ring-post-close", t: 52.65, side: -1 },
];

const lensAt = (distN: number, shiftX: number, shiftY: number): Vec3Tuple => [
  Math.fround(POSE.C[0] + POSE.N[0] * distN + POSE.EX[0] * shiftX + POSE.EY[0] * shiftY),
  Math.fround(POSE.C[1] + POSE.N[1] * distN + POSE.EX[1] * shiftX + POSE.EY[1] * shiftY),
  Math.fround(POSE.C[2] + POSE.N[2] * distN + POSE.EX[2] * shiftX + POSE.EY[2] * shiftY),
];

type PeelCase = { name: string; t: number; lens: Vec3Tuple; clock: [number, number, number, number] };
const CLK_MAIN: [number, number, number, number] = [
  POSE.clock.ignite,
  POSE.clock.openS,
  POSE.clock.close,
  POSE.clock.closeS,
];
// Second portal late in the film whose peeled splats are still live as its ring closes past R = 0.02 m.
const CLK_LATE_CLOSE: [number, number, number, number] = [50.0, 1.2, 51.5, 1.0];
const PEEL_CASES: PeelCase[] = [
  { name: "peel-ignition", t: 0.77, lens: lensAt(4.0, 0.0, 0.0), clock: CLK_MAIN },
  { name: "peel-orbit-flight", t: 1.65, lens: lensAt(3.8, 0.2, -0.05), clock: CLK_MAIN },
  { name: "peel-long-after", t: 52.35, lens: lensAt(4.0, -0.15, 0.05), clock: CLK_MAIN },
  { name: "peel-closing-edge", t: 52.45, lens: lensAt(4.0, -0.15, 0.05), clock: CLK_LATE_CLOSE },
];

const commonGlsl = portalCommonGlsl(LOOK);
const ringVs = `#version 300 es
precision highp float;
precision highp int;
in int aIndex;
uniform float uT;
uniform vec4 uClk;
uniform float uRm;
uniform float uSide;
uniform float uGain;
uniform float uGnd;
uniform vec3 uC;
uniform vec3 uEX;
uniform vec3 uEY;
uniform vec3 uN;
out vec3 vCenter;
${commonGlsl}
${portalRingGlsl(LOOK)}
void main() {
  vec3 sc; vec4 rgba;
  portalRingSplatWorld(aIndex, uT, uClk, uRm, uSide, uGain, uGnd, uC, uEX, uEY, uN, vCenter, sc, rgba);
}
`;

const placeVs = `#version 300 es
precision highp float;
precision highp int;
in int aIndex;
in vec3 aPos;
uniform float uT;
uniform vec4 uClk;
uniform float uRm;
uniform float uGain;
uniform vec3 uCam;
uniform vec3 uC;
uniform vec3 uN;
uniform vec3 uEX;
uniform vec3 uEY;
uniform float uTear;
uniform float uLight;
out vec4 vCenterAlpha;
${commonGlsl}
${portalPlaceGlsl(LOOK)}
void main() {
  vec3 pos = aPos;
  vec3 scl = vec3(0.02);
  vec4 rgba = vec4(0.5, 0.4, 0.3, 1.0);
  portalPlaceSplat(aIndex, uT, uClk, uRm, uGain, uCam, uC, uN, uEX, uEY, uTear, uLight, pos, scl, rgba);
  vCenterAlpha = vec4(pos, rgba.a);
}
`;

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
      ringVs: string;
      placeVs: string;
      dummyFs: string;
      allowSoftwareGpu: boolean;
      clk: [number, number, number, number];
      rm: number;
      gain: number;
      gnd: number;
      C: Vec3Tuple;
      EX: Vec3Tuple;
      EY: Vec3Tuple;
      N: Vec3Tuple;
      ringIndices: number[];
      ringCases: RingCase[];
      peelIndices: number[];
      peelPosFlat: number[];
      peelCases: PeelCase[];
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
      const linkTf = (vsSrc: string, varying: string, label: string) => {
        const prog = gl.createProgram()!;
        gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc, label));
        gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, payload.dummyFs, "dummyFs"));
        gl.transformFeedbackVaryings(prog, [varying], gl.INTERLEAVED_ATTRIBS);
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          throw new Error(`${label} program link failed: ${gl.getProgramInfoLog(prog)}`);
        }
        return prog;
      };

      const ringProg = linkTf(payload.ringVs, "vCenter", "ringVs");
      const placeProg = linkTf(payload.placeVs, "vCenterAlpha", "placeVs");

      const runBuffer = (prog: WebGLProgram, count: number, components: number, setup: () => void): number[] => {
        const outBuf = gl.createBuffer()!;
        gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, outBuf);
        gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, count * components * 4, gl.DYNAMIC_READ);
        const tf = gl.createTransformFeedback()!;
        gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf);
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, outBuf);
        gl.useProgram(prog);
        setup();
        gl.enable(gl.RASTERIZER_DISCARD);
        gl.beginTransformFeedback(gl.POINTS);
        gl.drawArrays(gl.POINTS, 0, count);
        gl.endTransformFeedback();
        gl.disable(gl.RASTERIZER_DISCARD);
        gl.finish();
        const raw = new Float32Array(count * components);
        gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, raw);
        gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
        gl.deleteTransformFeedback(tf);
        gl.deleteBuffer(outBuf);
        return Array.from(raw);
      };

      // Ring batches
      const ringVao = gl.createVertexArray()!;
      gl.bindVertexArray(ringVao);
      const ringIdxBuf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, ringIdxBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Int32Array(payload.ringIndices), gl.STATIC_DRAW);
      const ringIdxLoc = gl.getAttribLocation(ringProg, "aIndex");
      gl.enableVertexAttribArray(ringIdxLoc);
      gl.vertexAttribIPointer(ringIdxLoc, 1, gl.INT, 0, 0);

      const ringResults: Record<string, number[]> = {};
      for (const rc of payload.ringCases) {
        ringResults[rc.name] = runBuffer(ringProg, payload.ringIndices.length, 3, () => {
          gl.bindVertexArray(ringVao);
          gl.uniform1f(gl.getUniformLocation(ringProg, "uT"), rc.t);
          gl.uniform4fv(gl.getUniformLocation(ringProg, "uClk"), payload.clk);
          gl.uniform1f(gl.getUniformLocation(ringProg, "uRm"), payload.rm);
          gl.uniform1f(gl.getUniformLocation(ringProg, "uSide"), rc.side);
          gl.uniform1f(gl.getUniformLocation(ringProg, "uGain"), payload.gain);
          gl.uniform1f(gl.getUniformLocation(ringProg, "uGnd"), payload.gnd);
          gl.uniform3f(gl.getUniformLocation(ringProg, "uC"), payload.C[0], payload.C[1], payload.C[2]);
          gl.uniform3f(gl.getUniformLocation(ringProg, "uEX"), payload.EX[0], payload.EX[1], payload.EX[2]);
          gl.uniform3f(gl.getUniformLocation(ringProg, "uEY"), payload.EY[0], payload.EY[1], payload.EY[2]);
          gl.uniform3f(gl.getUniformLocation(ringProg, "uN"), payload.N[0], payload.N[1], payload.N[2]);
        });
      }

      // Place peel batches
      const placeVao = gl.createVertexArray()!;
      gl.bindVertexArray(placeVao);
      const placeIdxBuf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, placeIdxBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Int32Array(payload.peelIndices), gl.STATIC_DRAW);
      const placeIdxLoc = gl.getAttribLocation(placeProg, "aIndex");
      gl.enableVertexAttribArray(placeIdxLoc);
      gl.vertexAttribIPointer(placeIdxLoc, 1, gl.INT, 0, 0);

      const placePosBuf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, placePosBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(payload.peelPosFlat), gl.STATIC_DRAW);
      const placePosLoc = gl.getAttribLocation(placeProg, "aPos");
      gl.enableVertexAttribArray(placePosLoc);
      gl.vertexAttribPointer(placePosLoc, 3, gl.FLOAT, false, 0, 0);

      const peelResults: Record<string, number[]> = {};
      for (const pc of payload.peelCases) {
        peelResults[pc.name] = runBuffer(placeProg, payload.peelIndices.length, 4, () => {
          gl.bindVertexArray(placeVao);
          gl.uniform1f(gl.getUniformLocation(placeProg, "uT"), pc.t);
          gl.uniform4fv(gl.getUniformLocation(placeProg, "uClk"), pc.clock);
          gl.uniform1f(gl.getUniformLocation(placeProg, "uRm"), payload.rm);
          gl.uniform1f(gl.getUniformLocation(placeProg, "uGain"), payload.gain);
          gl.uniform3f(gl.getUniformLocation(placeProg, "uCam"), pc.lens[0], pc.lens[1], pc.lens[2]);
          gl.uniform3f(gl.getUniformLocation(placeProg, "uC"), payload.C[0], payload.C[1], payload.C[2]);
          gl.uniform3f(gl.getUniformLocation(placeProg, "uN"), payload.N[0], payload.N[1], payload.N[2]);
          gl.uniform3f(gl.getUniformLocation(placeProg, "uEX"), payload.EX[0], payload.EX[1], payload.EX[2]);
          gl.uniform3f(gl.getUniformLocation(placeProg, "uEY"), payload.EY[0], payload.EY[1], payload.EY[2]);
          gl.uniform1f(gl.getUniformLocation(placeProg, "uTear"), 1.0);
          gl.uniform1f(gl.getUniformLocation(placeProg, "uLight"), 1.0);
        });
      }

      return { renderer, ringResults, peelResults };
    },
    {
      ringVs,
      placeVs,
      dummyFs,
      allowSoftwareGpu: flag("--allow-software-gpu"),
      clk: [POSE.clock.ignite, POSE.clock.openS, POSE.clock.close, POSE.clock.closeS] as [number, number, number, number],
      rm: POSE.radius,
      gain: LOOK.emberGain,
      gnd: POSE.ground,
      C: POSE.C,
      EX: POSE.EX,
      EY: POSE.EY,
      N: POSE.N,
      ringIndices,
      ringCases: RING_CASES,
      peelIndices,
      peelPosFlat,
      peelCases: PEEL_CASES,
    },
  );

  console.log(`gl renderer: ${gpuOut.renderer}`);

  let overallMax = 0;
  let overallWorst = "";
  let totalChecked = 0;
  let totalDead = 0;
  let cpuSkipped = 0;
  let skippedZeroAlpha = 0;
  let largestSkippedAlpha = 0;
  const visibleOut: Vec3Mut = [0, 0, 0];
  const cpuOut: Vec3Mut = [0, 0, 0];
  const localOut: Vec3Mut = [0, 0, 0];
  const gy = Math.fround(POSE.ground + PORTAL_MOTION.groundOffset);

  for (const rc of RING_CASES) {
    const gpu = gpuOut.ringResults[rc.name];
    const ev = createPortalFrameEval(POSE, LOOK, rc.t, [0, 0, 0], rc.side);
    let maxErr = 0;
    let worstIdx = -1;
    let worstDetail = "";
    let activeSparks = 0;
    let bouncedSparks = 0;
    for (let k = 0; k < ringIndices.length; k++) {
      const idx = ringIndices[k];
      ev.ringCenterLocal(idx, localOut);
      if (idx >= nRing && idx < nRing + nSparkPts && (localOut[0] !== 0 || localOut[1] !== 0 || localOut[2] !== 0)) {
        activeSparks++;
        // Check whether gravity pulled the spark below ground (before reflection)
        const s = Math.floor((idx - nRing) / LOOK.trail);
        const j = (idx - nRing) - s * LOOK.trail;
        const life = Math.fround(PORTAL_TIMING.sparkLifeBase + PORTAL_TIMING.sparkLifeSpan * portalHash(s, 11));
        const cyc = Math.fround(ev.t / life + portalHash(s, 12));
        const n = Math.floor(cyc);
        const ageHead = Math.fround((cyc - n) * life);
        const age = Math.fround(ageHead - j * PORTAL_TIMING.sparkTrailStep);
        const tb = Math.fround(ev.t - ageHead);
        const a0 = Math.fround(portalHash(s, 14 + n) * PORTAL_MOTION.twoPi);
        const ang = Math.fround(a0 + ev.spin * tb);
        const Rb = portalRadius(tb, POSE.clock, POSE.radius);
        const v =
          PORTAL_MOTION.sparkTangentBase +
          PORTAL_MOTION.sparkTangentSpan * portalHash(s, 15 + n) * portalHash(s, 18 + n) * PORTAL_MOTION.sparkTangentScale;
        const vr = PORTAL_MOTION.sparkRadialBase + PORTAL_MOTION.sparkRadialSpan * portalHash(s, 16 + n);
        const velY = Math.cos(ang) * v + Math.sin(ang) * vr;
        const ad = (1 - Math.exp(-PORTAL_MOTION.drag * age)) / PORTAL_MOTION.drag;
        const preBounceY = Math.sin(ang) * Rb + velY * ad - PORTAL_MOTION.gravity * age * age;
        if (preBounceY < gy) bouncedSparks++;
      }
      ev.ringCenter(idx, cpuOut);
      const gx = gpu[3 * k];
      const gyVal = gpu[3 * k + 1];
      const gz = gpu[3 * k + 2];
      const err = Math.hypot(cpuOut[0] - gx, cpuOut[1] - gyVal, cpuOut[2] - gz);
      if (err > maxErr) {
        maxErr = err;
        worstIdx = idx;
        worstDetail = `cpu=[${cpuOut[0].toFixed(5)},${cpuOut[1].toFixed(5)},${cpuOut[2].toFixed(5)}] gpu=[${gx.toFixed(5)},${gyVal.toFixed(5)},${gz.toFixed(5)}]`;
      }
      if (err > overallMax) {
        overallMax = err;
        overallWorst = `${rc.name} index=${idx}`;
      }
    }
    totalChecked += ringIndices.length;
    console.log(
      `  ${rc.name.padEnd(20)} t=${rc.t.toFixed(2)}s side=${rc.side > 0 ? "+1" : "-1"}  n=${ringIndices.length} (activeSparks=${activeSparks}, bounced=${bouncedSparks})  maxErr=${maxErr.toExponential(3)} m (idx=${worstIdx})`,
    );
    if (maxErr > 5e-5) console.log(`    worst: ${worstDetail}`);
  }

  for (const pc of PEEL_CASES) {
    const gpu = gpuOut.peelResults[pc.name];
    const poseForCase: PortalPose = {
      ...POSE,
      clock: { ignite: pc.clock[0], openS: pc.clock[1], close: pc.clock[2], closeS: pc.clock[3] },
    };
    const ev = createPortalFrameEval(poseForCase, LOOK, pc.t, pc.lens, 1);
    let maxErr = 0;
    let worstIdx = -1;
    let worstDetail = "";
    let visibleCount = 0;
    let deadCount = 0;
    let peeled = 0;
    let orbitCount = 0;
    let flierCount = 0;
    let burnCount = 0;
    for (let k = 0; k < peelSamples.length; k++) {
      const sample = peelSamples[k];
      const moved = ev.peelCenter(sample.index, sample.pos[0], sample.pos[1], sample.pos[2], cpuOut);
      if (moved) {
        peeled++;
        const fate = portalHash(sample.index, 29);
        if (fate < PORTAL_FATES.orbit) orbitCount++;
        else if (fate < PORTAL_FATES.flier) flierCount++;
        else burnCount++;
      }
      const gx = gpu[4 * k];
      const gyVal = gpu[4 * k + 1];
      const gz = gpu[4 * k + 2];
      const gAlpha = gpu[4 * k + 3];
      if (moved && !ev.peelCenter(sample.index, sample.pos[0], sample.pos[1], sample.pos[2], visibleOut, true)) {
        cpuSkipped++;
        if (gAlpha === 0) skippedZeroAlpha++;
        largestSkippedAlpha = Math.max(largestSkippedAlpha, gAlpha);
      }
      if (gAlpha <= 0) {
        // Dead peeled splats (alpha 0) keep falling for the whole portal turn and are never drawn; skip comparison.
        deadCount++;
        continue;
      }
      visibleCount++;
      const err = Math.hypot(cpuOut[0] - gx, cpuOut[1] - gyVal, cpuOut[2] - gz);
      if (err > maxErr) {
        maxErr = err;
        worstIdx = sample.index;
        worstDetail = `cpu=[${cpuOut[0].toFixed(5)},${cpuOut[1].toFixed(5)},${cpuOut[2].toFixed(5)}] gpu=[${gx.toFixed(5)},${gyVal.toFixed(5)},${gz.toFixed(5)}]`;
      }
      if (err > overallMax) {
        overallMax = err;
        overallWorst = `${pc.name} index=${sample.index}`;
      }
    }
    totalChecked += visibleCount;
    totalDead += deadCount;
    console.log(
      `  ${pc.name.padEnd(20)} t=${pc.t.toFixed(2)}s          n=${peelSamples.length} (visible=${visibleCount}, dead=${deadCount}, peeled=${peeled}: orbit=${orbitCount}, flier=${flierCount}, burn=${burnCount})  maxErr=${maxErr.toExponential(3)} m (idx=${worstIdx})`,
    );
    if (maxErr > 5e-5) console.log(`    worst: ${worstDetail}`);
  }

  console.log(
    `checked ${totalChecked} visible splat evaluations (${totalDead} dead skipped); largest CPU vs GPU center error: ${overallMax.toExponential(3)} m (${overallWorst || "none"})`,
  );
  console.log(`CPU skipped ${cpuSkipped} peeled splats; ${skippedZeroAlpha} had GPU alpha 0; largest skipped GPU alpha: ${largestSkippedAlpha}`);
  if (!(largestSkippedAlpha < 1 / 255)) {
    console.error("FAIL: CPU skipped a peeled splat with GPU alpha outside the fade tolerance (< 1/255)");
  } else if (overallMax > maxErrLimit) {
    console.error(`FAIL: error ${overallMax.toExponential(3)} m exceeds limit ${maxErrLimit} m`);
  } else {
    console.log(`PASS (limit ${maxErrLimit} m)`);
    exitCode = 0;
  }
} catch (e) {
  console.error(`portalmath-check: ${(e as Error).message}`);
} finally {
  await browser.close().catch(() => {});
}
process.exit(exitCode);
