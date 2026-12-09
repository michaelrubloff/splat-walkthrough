/**
 * PlayCanvas adapter: the page that draws the walkthrough with PlayCanvas's own splat renderer.
 *
 * The camera is the shared track (tools/out/track.json), the phone's sensor and image-processing passes are the
 * shared shaders (src/camera-sim.ts, the same GLSL the three.js engines run), and the numbers that feed them are in
 * phone-values.ts. What is PlayCanvas's own is the splat renderer itself: how splats are sorted, filtered and
 * blended. This file sets that renderer up so that a frame depends on nothing but its frame number:
 *  - the CPU sort, with a new sort forced for every frame and the frame held until that sort has landed ([pc-sort]);
 *  - no level of detail, budget, foveation or dithering; colors refreshed on every move ([pc-settings]);
 *  - tone mapping off and colors left gamma-encoded, as the scan stores them ([pc-gamma]).
 * scripts/pc-render.mts drives it: it calls window.__splat.run() and receives each frame's pixels.
 */
import * as pc from "playcanvas";
import { ispFrag, sensorFrag } from "../camera-sim.ts";
import { GFX } from "../gfxItems.ts";
import { filmCamFromMotion } from "../gfxResolve.ts";
import { webGlRendererInfo, type FrameInputs, type Track } from "../track.ts";
import { buildPortal, loadCapture } from "./portal-scene.ts";
import { buildGlow, UniformPass } from "./portal-glow.ts";
import { portalScope } from "./portal-scope.ts";
import { preparePortalOrder, type PortalSortManager } from "./portal-sort.ts";
import { buildFxPasses, buildFxScene } from "./fx-scene.ts";
import { fxScope } from "./fx-scope.ts";
import { prepareFxOrder } from "./fx-sort.ts";
import { buildGfx, type Gfx } from "./gfxPc.ts";
import { apertureFor, ispValues, maxSplatRadius, referenceView, sensorValues, type Mode } from "./phone-values.ts";
import { DOF_UNIFORM, SPLAT_WHITE_UNIFORM, patchSplatShader } from "./splat-shader.ts";

// written into the page by scripts/pc-render.mts
type Config = {
  width: number;
  height: number;
  mode: Mode;
  // splat = per splat, in sort order: the shared camera's depth of field. post = PlayCanvas's own post-process depth
  // of field (CameraFrame), which blurs the finished picture by its depth. off = everything sharp.
  dof: "splat" | "post" | "off";
  // the splat radius cap: "scaled" = 512 px at 1920 wide, growing with the width (the shared rule); "stock" =
  // PlayCanvas's fixed 1024 px; or a number of pixels
  cap: "scaled" | "stock" | number;
  post?: { blurRadius?: number; rangeFactor?: number; rings?: number; ringPoints?: number }; // the post-process depth of field
  // Colors above white. A scan can hold them (a bright window trained past 1.0), and PlayCanvas's "large" format
  // keeps them. clamp = the reference render stops at white, as a display shows it and as the phone passes expect;
  // keep = they stay in the half-float reference, and the phone's passes render them brighter than white ([pc-white]).
  overWhite: "clamp" | "keep";
  // clear = color behind the splats (0xff00ff shows where the model is see-through); minAlpha = opacity cut;
  // splatWhite = clamp each splat's color at white before blending (how an 8-bit color store behaves);
  // sortRounds = how many times a frame may wait for its sort (0 makes every frame give up: a test of the checks);
  // noGfx = the film without its graphics inside the scan (src/gfxItems.ts);
  // noFx = the film without its effects (keeps a night's sky backdrop by day); noGlow = without bloom ([glow-key])
  debug?: { clear?: number; minAlpha?: number; splatWhite?: boolean; sortRounds?: number; noGfx?: boolean; noFx?: boolean; noGlow?: boolean };
  settleTicks?: number;
  allowSoftwareGpu?: boolean;
};
type State = {
  ready: boolean;
  error: string;
  info: Record<string, unknown>;
  drawn: number;
  sortTicks: number;
  sortGaveUp: number;
  run?: (order?: number[]) => Promise<void>;
};
type SplatWindow = Window & { __SPLAT__: Config; __splat: State };
const W = window as unknown as SplatWindow;
const cfg = W.__SPLAT__;
const state: State = { ready: false, error: "", info: {}, drawn: 0, sortTicks: 0, sortGaveUp: 0 };
W.__splat = state;
const log = (...a: unknown[]) => console.log("[splat]", ...a);

const fail = (msg: string): never => {
  state.error = msg;
  console.error("[splat] FATAL " + msg);
  throw new Error(msg);
};
// PlayCanvas's sort bookkeeping is not a public interface: say so plainly if a pinned field has gone ([pc-pin])
const need = <T>(v: T | undefined | null, what: string): T => {
  if (v === undefined || v === null) fail(`PlayCanvas internals changed: ${what} is missing. This adapter is checked against the playcanvas version pinned in package.json ([pc-pin])`);
  return v as T;
};

// A message channel, not a timer: nested timers are held to 4 ms each, and a frame waits several times
const channel = new MessageChannel();
const yieldToWorker = () =>
  new Promise<void>((r) => {
    channel.port1.onmessage = () => r();
    channel.port2.postMessage(0);
  });

const quadVert = /* glsl */ `
attribute vec2 vertex_position;
varying vec2 vUv;
void main() {
  vUv = vertex_position * 0.5 + 0.5;
  gl_Position = vec4(vertex_position, 0.5, 1.0);
}
`;
// The shared fragment shaders are GLSL ES 3.00 as three.js takes it: they declare their own output. PlayCanvas
// declares the output itself, so that one line is swapped for its name; nothing else in them is touched.
const forPlayCanvas = (src: string, name: string) => {
  const out = "layout(location = 0) out highp vec4 outColor;";
  if (!src.includes(out) || !src.includes("varying vec2 vUv;")) {
    fail(`src/camera-sim.ts changed: ${name} no longer declares "varying vec2 vUv" and "${out}"`);
  }
  return src.replace(out, "#define outColor pcFragColor0");
};

const start = async () => {
  const track = (await (await fetch("track.json")).json()) as Track;
  if (track.format !== "splat-walkthrough-track") fail("track.json is not a camera track (scripts/export-track.mts)");
  let bgClear = 0;
  if (track.background) {
    if ("sky" in track.background) {
      return fail("this engine draws a flat background only: BACKGROUND.sky needs the remotion or hyperframes engine");
    }
    const [r, g, b] = track.background.color;
    const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v * 255)));
    bgClear = (byte(r) << 16) | (byte(g) << 8) | byte(b);
  }
  // [pc-places] Check the supplied track, including tracks exported by another project.
  const film = track.film;
  const fx = track.fx?.items.length ? track.fx : undefined;
  fxScope(fx, film, GFX, cfg);
  portalScope(film, GFX.items.length, track.fx?.items.length ?? 0, cfg);
  const portal = film?.portals[0];
  if (film && !portal && (film.places[0].files.length > 2 || film.places[0].files[0] !== "scene.ply")) {
    fail("[pc-places] a single place must use scene.ply and at most one sky file");
  }
  const skyFile = film?.places[0].files[1] ?? null;
  const fxActive = !!(fx && !cfg.debug?.noFx);
  const dynamic = !!(portal || fxActive);
  const { width, height } = cfg;
  const cam = track.camera;
  const view = referenceView(cam, width, height);

  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 16; // nothing is shown: every frame is drawn into a texture and read back
  document.body.appendChild(canvas);

  // WebGL2, so the shared GLSL passes run as they are and render targets keep three.js's orientation ([pc-webgl2])
  const device = await pc.createGraphicsDevice(canvas, {
    deviceTypes: [pc.DEVICETYPE_WEBGL2],
    antialias: false,
    alpha: false,
    depth: true,
    stencil: false,
    powerPreference: "high-performance",
  });
  device.maxPixelRatio = 1;
  if (device.deviceType !== pc.DEVICETYPE_WEBGL2) fail(`expected a WebGL2 device, got ${device.deviceType}`);

  // [pc-gpu] a software renderer draws the same film far slower and not bit for bit
  const gl = (device as unknown as { gl: WebGL2RenderingContext }).gl;
  const { renderer: glName, software } = webGlRendererInfo(gl);
  log(`gl renderer: ${glName}`);
  if (software && (dynamic || !cfg.allowSoftwareGpu)) fail(`software WebGL (${glName}): the browser was not given the hardware GPU ([pc-gpu])`);
  if (Math.max(view.width, view.height) > device.maxTextureSize) {
    fail(`the reference render is ${view.width}x${view.height}, over this GPU's ${device.maxTextureSize} px texture limit`);
  }

  const opts = new pc.AppOptions();
  opts.graphicsDevice = device;
  opts.componentSystems = GFX.items.length
    ? [pc.CameraComponentSystem, pc.GSplatComponentSystem, pc.RenderComponentSystem]
    : [pc.CameraComponentSystem, pc.GSplatComponentSystem];
  opts.resourceHandlers = [pc.TextureHandler, pc.GSplatHandler];
  const app = new pc.AppBase(canvas);
  app.init(opts);
  app.setCanvasFillMode(pc.FILLMODE_NONE, 16, 16);
  app.setCanvasResolution(pc.RESOLUTION_FIXED, 16, 16);

  // ---- the splat renderer: every setting that could make a frame depend on the frames before it is off
  const gs = app.scene.gsplat;
  gs.renderer = pc.GSPLAT_RENDERER_RASTER_CPU_SORT; // [pc-sort] the GPU sort does not repeat
  gs.radialSorting = true; // order by distance, not depth: no popping in pans (as the other engines sort)
  gs.dataFormat = pc.GSPLATDATA_LARGE; // [pc-settings] the compact format quantizes positions and colors
  gs.colorUpdateAngle = 0; // [pc-settings] view-dependent color is refreshed on every move, not every 10 degrees
  gs.colorUpdateDistance = 0;
  gs.stochastic = false;
  gs.foveationStrength = 0;
  gs.splatBudget = 0;
  if (cfg.debug?.minAlpha !== undefined) gs.alphaClipForward = cfg.debug.minAlpha;
  const post = cfg.dof === "post";
  if (post) gs.sceneDepthWrite = true; // CameraFrame's depth of field reads the splats' depth from here
  if (dynamic) gs.enableIds = true;
  patchSplatShader(device, gs.material, { keepGamma: post, look: portal && film!.look, fx: fxActive ? fx : null });
  const cap = cfg.cap === "scaled" ? maxSplatRadius(width, height) : cfg.cap === "stock" ? 1024 : cfg.cap;
  const lens = new Float32Array([1, 0, cam.focusBand, cap]);
  device.scope.resolve(DOF_UNIFORM).setValue(lens);
  device.scope.resolve(SPLAT_WHITE_UNIFORM).setValue(cfg.debug?.splatWhite ? 1 : 0);

  // ---- the scan, capture -> world as the track gives it
  const st = track.scene;
  const addSplat = async (name: string, url: string) => {
    const a = await loadCapture(app, name, url);
    const e = new pc.Entity(name);
    e.addComponent("gsplat", { asset: a, unified: true });
    e.setLocalPosition(st.position[0], st.position[1], st.position[2]);
    e.setLocalRotation(new pc.Quat(st.quat[0], st.quat[1], st.quat[2], st.quat[3]));
    e.setLocalScale(st.scale, st.scale, st.scale);
    app.root.addChild(e);
    return a;
  };
  const portalScene = portal ? await buildPortal(app, device, film!, film!.look!) : null;
  const fxScene = fx ? await buildFxScene(app, device, track, fx, skyFile, { noFx: !!cfg.debug?.noFx }) : null;
  const asset = portalScene?.captures[0] ?? fxScene?.capture ?? await addSplat("splat", "scene.ply");
  if (portalScene) device.scope.resolve("pTan").setValue(view.refTan);
  // [pc-sky] the place's sky file, as the Spark engines draw it (src/phone.ts): a second splat set with the
  // capture's own transform, drawn by the same renderer with nothing of its own (no exposure or opacity change).
  // Unified, so it is sorted with the capture as one set, takes the same depth of field and radius cap, and every
  // frame waits for that one sort ([pc-sort]).
  const skyAsset = fxScene ? fxScene.skyAsset : skyFile ? await addSplat("sky", skyFile) : null;

  // ---- the reference render: oversized and supersampled, half-float with mipmaps (the glow reads its small mips)
  const texture = (name: string, w: number, h: number, format: number, mipmaps: boolean) =>
    new pc.Texture(device, {
      name,
      width: w,
      height: h,
      format,
      mipmaps,
      minFilter: mipmaps ? pc.FILTER_LINEAR_MIPMAP_LINEAR : pc.FILTER_LINEAR,
      magFilter: pc.FILTER_LINEAR,
      addressU: pc.ADDRESS_CLAMP_TO_EDGE,
      addressV: pc.ADDRESS_CLAMP_TO_EDGE,
    });
  const refTex = texture("reference", view.width, view.height, pc.PIXELFORMAT_RGBA16F, true);
  const rtRef = new pc.RenderTarget({ colorBuffer: refTex, depth: true, samples: 1 });
  const sensorTex = texture("sensor", width, height, pc.PIXELFORMAT_RGBA16F, false);
  const rtSensor = new pc.RenderTarget({ colorBuffer: sensorTex, depth: false, samples: 1 });
  const outTex = texture("frame", width, height, pc.PIXELFORMAT_RGBA8, false);
  const rtOut = new pc.RenderTarget({ colorBuffer: outTex, depth: false, samples: 1 });

  const clear = cfg.debug?.clear ?? bgClear;
  const refCam = new pc.Entity("reference camera");
  refCam.addComponent("camera", {
    fov: view.vFovDeg,
    horizontalFov: false,
    aspectRatioMode: pc.ASPECT_MANUAL,
    aspectRatio: view.aspect,
    nearClip: 0.1,
    farClip: film?.far ?? 200,
    clearColor: new pc.Color(((clear >> 16) & 255) / 255, ((clear >> 8) & 255) / 255, (clear & 255) / 255, 1),
    toneMapping: pc.TONEMAP_NONE, // [pc-gamma]
    gammaCorrection: pc.GAMMA_SRGB, // into a non-sRGB target this leaves splat colors gamma-encoded
    frustumCulling: false,
    priority: 0,
  });
  if (portalScene) refCam.camera!.layers = [...portalScene.placeLayers].reverse();
  refCam.camera!.renderTarget = rtRef;
  app.root.addChild(refCam);

  // PlayCanvas's post-process depth of field, for comparison with the per-splat one (the focus-pull clip)
  let cameraFrame: pc.CameraFrame | null = null;
  if (post) {
    cameraFrame = new pc.CameraFrame(app, refCam.camera!);
    cameraFrame.rendering.toneMapping = pc.TONEMAP_NONE;
    cameraFrame.rendering.renderFormats = [pc.PIXELFORMAT_RGBA16F];
    cameraFrame.dof.enabled = true;
    cameraFrame.dof.highQuality = true;
    cameraFrame.dof.nearBlur = true;
    cameraFrame.dof.blurRings = cfg.post?.rings ?? 8; // the top of PlayCanvas's "typical" ranges: its smoothest blur
    cameraFrame.dof.blurRingPoints = cfg.post?.ringPoints ?? 8;
    cameraFrame.update();
    // CameraFrame's last step encodes to sRGB unless its target is an sRGB texture. The splats were kept
    // gamma-encoded (splat-shader.ts), so that step must pass them through.
    (rtRef as unknown as { isColorBufferSrgb: () => boolean }).isColorBufferSrgb = () => true;
  }

  // ---- the phone: sensor + stabilizer, then image processing, as two passes of a second camera
  const shader = (name: string, frag: string) =>
    pc.ShaderUtils.createShader(device, {
      uniqueName: name,
      attributes: { vertex_position: pc.SEMANTIC_POSITION },
      vertexGLSL: quadVert,
      fragmentGLSL: forPlayCanvas(frag, name),
    });
  const sensorPass = new UniformPass(device);
  sensorPass.shader = shader("SplatPhoneSensor", sensorFrag);
  sensorPass.init(rtSensor);
  const ispPass = new UniformPass(device);
  ispPass.shader = shader("SplatPhoneIsp", ispFrag);
  ispPass.init(rtOut);
  // [pc-white] min(picture, 1) drawn over the reference render with a MIN blend: no second target, no shader read
  const whitePass = new pc.RenderPassShaderQuad(device);
  whitePass.shader = pc.ShaderUtils.createShader(device, {
    uniqueName: "SplatClampWhite",
    attributes: { vertex_position: pc.SEMANTIC_POSITION },
    vertexGLSL: quadVert,
    fragmentGLSL: "varying vec2 vUv; void main() { gl_FragColor = vec4(1.0); }",
  });
  whitePass.blendState = new pc.BlendState(true, pc.BLENDEQUATION_MIN, pc.BLENDMODE_ONE, pc.BLENDMODE_ONE);
  whitePass.init(rtRef);
  const phoneCam = new pc.Entity("phone passes");
  phoneCam.addComponent("camera", { priority: 1, clearColorBuffer: false, clearDepthBuffer: false });
  const glow = portal ? buildGlow(device, quadVert, rtRef, film!.look!) : null;
  const fxPasses = fx ? buildFxPasses(app, device, fx, quadVert, rtRef, { noFx: !!cfg.debug?.noFx, noGlow: !!cfg.debug?.noGlow }) : null;
  if (dynamic) phoneCam.camera!.layers = [pc.LAYERID_UI];
  phoneCam.camera!.framePasses = [...(glow?.passes ?? []), ...(fxPasses?.glowPasses ?? []), ...(cfg.overWhite === "clamp" ? [whitePass] : []), sensorPass, ispPass];
  app.root.addChild(phoneCam);

  // The graphics that stand inside the scan (src/gfxItems.ts), built once here so their fonts and textures are ready
  // before the first frame. With no items nothing is built and no frame changes ([gfx-idle]).
  let gfx: Gfx | null = null;
  if (GFX.items.length) {
    const walk = await import("../motion.ts");
    gfx = await buildGfx({ app, device }, GFX, filmCamFromMotion(walk));
    gfx.setVisible(!cfg.debug?.noGfx);
    gfx.update(track.frames[0].frame / track.fps);
  }

  // ---- the frame loop is ours: no requestAnimationFrame, every tick comes from render()
  app.start();
  cancelAnimationFrame((app as unknown as { frameRequestId: number }).frameRequestId);
  (app as unknown as { requestAnimationFrame: () => void }).requestAnimationFrame = () => {};
  app.autoRender = true;
  let simTime = 1000;
  const tick = () => {
    simTime += 1000 / track.fps;
    app.tick(simTime);
    if (dynamic) {
      const broken = device.shaders.find(shader => shader.failed);
      if (broken) fail("[pc-shader] failed to compile or link " + broken.name);
    }
  };

  // ---- [pc-sort] the sort for this exact pose, and the wait for it
  type Sorter = { jobsInFlight: number; pendingSorted: unknown };
  type Manager = PortalSortManager & {
    sortNeeded: boolean;
    cpuSorter: Sorter | null;
    lastSortCameraPos: pc.Vec3;
    lastSortCameraFwd: pc.Vec3;
    renderer: { usesGpuSort: boolean };
  };
  const managers = (): Manager[] => {
    const director = need((app.renderer as unknown as { gsplatDirector?: { camerasMap: Map<unknown, { layersMap: Map<unknown, { gsplatManager?: Manager }> }> } }).gsplatDirector, "renderer.gsplatDirector");
    const cameras = need(director.camerasMap, "gsplatDirector.camerasMap");
    const layers = cameras.get(refCam.camera!.camera)?.layersMap;
    return layers ? [...layers.values()].flatMap(layer => layer.gsplatManager ? [layer.gsplatManager] : []) : [];
  };
  const expectedManagers = portal ? 2 : 1;
  const checkManager = (m: Manager) => {
    need(m.renderer, "gsplatManager.renderer");
    if (m.renderer.usesGpuSort) fail("PlayCanvas chose its GPU sort, which does not repeat from run to run ([pc-sort])");
    need(m.cpuSorter, "gsplatManager.cpuSorter");
    need(m.lastSortCameraPos, "gsplatManager.lastSortCameraPos");
    need(m.lastSortCameraFwd, "gsplatManager.lastSortCameraFwd");
    if (typeof m.sortNeeded !== "boolean") need(null, "gsplatManager.sortNeeded");
    if (typeof m.cpuSorter!.jobsInFlight !== "number" || !("pendingSorted" in m.cpuSorter!)) need(null, "the sorter's jobsInFlight / pendingSorted");
  };
  // true when the order on the GPU was sorted for the reference camera exactly where it is now
  const sortSettled = (m: Manager) => {
    const s = m.cpuSorter!;
    return (
      !m.sortNeeded &&
      s.jobsInFlight === 0 &&
      !s.pendingSorted &&
      m.lastSortCameraPos.distance(refCam.getPosition()) === 0 &&
      m.lastSortCameraFwd.distance(refCam.forward) === 0
    );
  };

  const setCamera = (inp: FrameInputs) => {
    if (portalScene) {
      const sample = inp.film;
      if (!sample || ![0, 1].includes(sample.place) || sample.portal !== 0 ||
          ![sample.t, sample.radius, sample.planeDist].every(Number.isFinite))
        throw new Error("[pc-places] invalid portal sample at frame " + inp.frame);
      portalScene.setFrame(sample, inp.pos);
      glow!.update(sample.planeDist);
    }
    refCam.setPosition(inp.pos[0], inp.pos[1], inp.pos[2]);
    refCam.setRotation(new pc.Quat(inp.quat[0], inp.quat[1], inp.quat[2], inp.quat[3]));
    if (fxScene) fxPasses?.setSkyFrame(fxScene.setFrame(inp), refCam, view.refTan);
    if (!Number.isFinite(inp.focus) || inp.focus <= 0) fail(`frame ${inp.frame}: no valid focus distance (${inp.focus})`);
    const pupil = cfg.dof === "off" ? 0 : inp.pupilMm;
    const aperture = apertureFor(pupil, inp.focus);
    lens[0] = inp.focus;
    lens[1] = cfg.dof === "splat" ? Math.tan(aperture / 2) : 0;
    device.scope.resolve(DOF_UNIFORM).setValue(lens);
    if (cameraFrame) {
      // The same lens, as nearly as PlayCanvas's depth of field can say it. It is sharp from focus - range/2 to
      // focus + range/2, then its blur grows in a straight line with depth over another `range`, up to blurRadius
      // for everything nearer or farther. So: the sharp zone is the focus band at the focus distance, and the
      // largest blur is the disc the lens gives the far distance (radius 2 sigma, in pixels of the reference
      // render), but no more than 10: PlayCanvas's blur is made for radii of 2 to 10 and shows its sampling
      // pattern beyond. What it cannot say: a real lens blurs near things far more than far ones.
      const sigmaPx = (view.width / (2 * view.refTan[0])) * Math.tan(aperture / 2);
      cameraFrame.dof.focusDistance = inp.focus;
      cameraFrame.dof.focusRange = inp.focus * 2 * cam.focusBand * (cfg.post?.rangeFactor ?? 1);
      cameraFrame.dof.blurRadius = cfg.post?.blurRadius ?? Math.min(10, Math.max(0.5, 2 * sigmaPx * (1 - cam.focusBand)));
      cameraFrame.update();
    }
    sensorPass.values = { tRef: refTex, ...sensorValues(cam, view, width, height, inp) };
    ispPass.values = { tA: sensorTex, ...ispValues(cam, width, height, inp, cfg.mode) };
  };

  // While a frame waits for its sort, the splats are drawn into a 16 px target: a tick has to run for PlayCanvas to
  // send the sort and to take its answer, but only the last tick's picture is kept.
  const waitTex = texture("wait", 16, 16, pc.PIXELFORMAT_RGBA8, false);
  const rtWait = new pc.RenderTarget({ colorBuffer: waitTex, depth: true, samples: 1 });
  const keep = (on: boolean) => {
    refCam.camera!.renderTarget = on ? rtRef : rtWait;
    phoneCam.enabled = on;
    fxPasses?.setKeep(on, refCam);
  };
  const MAX_ROUNDS = cfg.debug?.sortRounds ?? 100;
  const draw = async (inp: FrameInputs) => {
    setCamera(inp);
    gfx?.update(inp.frame / track.fps); // the film's time alone ([pure-time])
    let ticks = 0;
    let settled = false;
    keep(false);
    const submitted = new Map<Manager, number>();
    const forceSort = (m: Manager) => {
      if (portalScene) {
        const version = preparePortalOrder(m, portalScene, inp, portal!, film!.look!);
        if (version === null) return; // A layer switch still has to reach the worker.
        submitted.set(m, version);
      } else if (fxActive && fxScene) {
        const version = prepareFxOrder(m, device, fxScene, inp, fx!);
        if (version === null) return;
        submitted.set(m, version);
      }
      m.sortNeeded = true;
    };
    managers().forEach(forceSort);
    tick();
    ticks++;
    for (let round = 0; round < MAX_ROUNDS && !settled; round++) {
      const pending = managers();
      for (let k = 0; k < 20000 && pending.some(m => m.cpuSorter!.jobsInFlight > 0 && !m.cpuSorter!.pendingSorted); k++)
        await yieldToWorker();
      if (pending.length !== expectedManagers) await yieldToWorker();
      keep(true);
      tick();
      ticks++;
      const current = managers();
      settled = current.length === expectedManagers && current.every(m =>
        sortSettled(m) && (!dynamic || (submitted.get(m) === m.world.currentVersion && m.world.currentVersion === m.world.lastWorldStateVersion)));
      if (!settled) {
        keep(false);
        for (const m of current) {
          if (dynamic && submitted.get(m) !== m.world.lastWorldStateVersion) forceSort(m);
        }
      }
    }
    // extra ticks at the same pose, for checking that the tick above already drew the new order ([pc-sort])
    for (let k = 0; k < (cfg.settleTicks ?? 0); k++) {
      keep(true);
      tick();
      ticks++;
    }
    if (!settled) {
      state.sortGaveUp++;
      console.warn(`[splat] frame ${inp.frame}: the sort did not settle`);
    }
    return { ticks, settled };
  };

  const pixels = new Uint8Array(width * height * 4);
  const read = async () => {
    await outTex.read(0, 0, width, height, { renderTarget: rtOut, data: pixels, immediate: true });
    return pixels;
  };

  // ---- warm-up: the first pose until the scan is uploaded and sorted, so nothing compiles inside frame 0
  let ready: { ready: boolean; loadingCount: number } | null = null;
  app.systems.gsplat!.on("frame:ready", (_c: unknown, _l: unknown, r: boolean, loadingCount: number) => {
    ready = { ready: r, loadingCount };
  });
  setCamera(track.frames[0]);
  keep(false);
  let warm = 0;
  for (; warm < 20000; warm++) {
    tick();
    await yieldToWorker();
    const current = managers();
    const r = ready as { ready: boolean; loadingCount: number } | null;
    if (r?.ready && r.loadingCount === 0 && current.length === expectedManagers && current.every(m => m.cpuSorter && sortSettled(m))) break;
  }
  if (managers().length !== expectedManagers) fail("[pc-sort] missing reference camera sorters");
  managers().forEach(checkManager);
  await draw(track.frames[0]);
  await read();
  state.sortGaveUp = 0;

  const resource = asset.resource as { numSplats?: number } | undefined;
  state.info = {
    engine: `playcanvas ${pc.version}`,
    device: device.deviceType,
    gl: glName,
    software,
    splats: resource?.numSplats ?? null,
    ...(portalScene ? {
      secondSplats: (portalScene.captures[1].resource as {numSplats: number}).numSplats,
      ringSplats: (portalScene.ring.resource as {numSplats: number}).numSplats,
    } : {}),
    ...(skyAsset ? { sky: skyFile, skySplats: (skyAsset.resource as { numSplats?: number } | undefined)?.numSplats ?? null } : {}),
    ...(GFX.items.length ? { gfxItems: GFX.items.length, noGfx: !!cfg.debug?.noGfx } : {}),
    ...(fx ? { fxItems: fx.items.length, noFx: !!cfg.debug?.noFx, noGlow: !!cfg.debug?.noGlow } : {}),
    width,
    height,
    reference: `${view.width}x${view.height}`,
    mode: cfg.mode,
    dof: cfg.dof,
    overWhite: cfg.overWhite,
    capPx: cap,
    sorter: "cpu",
    radial: gs.radialSorting,
    dataFormat: gs.dataFormat,
    toneMapping: refCam.camera!.toneMapping === pc.TONEMAP_NONE ? "none" : String(refCam.camera!.toneMapping),
    colorUpdateAngle: gs.colorUpdateAngle,
    minPixelSize: gs.minPixelSize,
    alphaClipForward: gs.alphaClipForward,
    antiAlias: gs.antiAlias ?? "from the file",
    frames: track.frames.length,
    fps: track.fps,
    warmTicks: warm,
  };
  log(`ready: ${JSON.stringify(state.info)}`);

  // Draw every frame of the track (in the given order, or first to last) and send each to the driver over a
  // WebSocket: a line of JSON about the frame, then its pixels as bytes (rows bottom-up, as WebGL reads them). The
  // next frame waits for the driver's answer, so frames never pile up faster than they are encoded.
  state.run = async (order?: number[]) => {
    const list = order ?? track.frames.map((_, i) => i);
    const ws = new WebSocket(`ws://${location.host}/frames`);
    ws.binaryType = "arraybuffer";
    await new Promise<void>((res, rej) => {
      ws.onopen = () => res();
      ws.onerror = () => rej(new Error("no connection to the driver (scripts/pc-render.mts)"));
    });
    let answered: (() => void) | null = null;
    ws.onmessage = () => answered?.();
    ws.onclose = () => {
      if (state.drawn < list.length) state.error ||= "the driver closed the connection";
    };
    for (const i of list) {
      const inp = track.frames[i];
      if (!inp) fail(`frame index ${i} is not in the track (${track.frames.length} frames)`);
      const t0 = performance.now();
      const { ticks, settled } = await draw(inp);
      if (dynamic && !settled) fail("[pc-sort] unsettled sort at frame " + inp.frame);
      const t1 = performance.now();
      const data = await read();
      const t2 = performance.now();
      const answer = new Promise<void>((r) => (answered = r));
      ws.send(JSON.stringify({ i, frame: inp.frame, ticks, settled, drawMs: t1 - t0, readMs: t2 - t1 }));
      ws.send(data);
      await answer;
      state.drawn++;
      state.sortTicks += ticks;
    }
    ws.send(JSON.stringify({ done: true, sortGaveUp: state.sortGaveUp }));
  };
  state.ready = true;
};

start().catch((err) => {
  if (!state.error) {
    state.error = String(err?.stack ?? err);
    console.error("[splat] FATAL " + state.error);
  }
});
