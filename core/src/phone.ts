/**
 * The phone camera as a renderer, shared by every engine that draws with three.js and Spark: the splat scene, the
 * wait for Spark's sort, depth of field with a sharp zone, and the sensor and image-processing passes
 * (src/camera-sim.ts). It knows nothing about the video engine around it. An engine adapter gives it a host element,
 * the scan's URL and one frame's inputs (src/track.ts), and takes care of its own frame clock.
 *
 * A film of several places joined by portals (src/places.ts) is drawn here too. Everything about it arrives through
 * the options (`film`) and each frame's inputs (`inp.film`): this file reads no walk and no blocking, so an engine
 * that renders from a track draws the same film. All places sit in one scene and may overlap in the world; they are
 * kept apart as layers, by which meshes are visible when each SparkRenderer gathers its splats. With one capture and
 * no `film`, none of that code runs and the picture is what it always was.
 *
 * Effects (src/fxlib.ts) arrive the same way: `fx` in the options, and the film's clock in each frame's inputs. With
 * no `fx`, none of that code runs either.
 */
import * as THREE from "three";
import { SparkPortals, SparkRenderer, SplatMesh } from "@sparkjsdev/spark";
import { QTAB, ispFrag, quadVert, sensorFrag } from "./camera-sim.ts";
import { type Fx, createFx, createSkyQuad } from "./fxlib.ts";
import { type PortalFx, createBloom, createPortalFx } from "./portalFx.ts";
import { portalGlowStrength } from "./portalMath.ts";
import type { Background } from "./room.ts";
import { bloomLodFor, grainScaleFor, maxSplatRadius } from "./shape.ts";
import {
  tabWindow,
  webGlRendererInfo,
  type FilmDef,
  type FilmState,
  type FrameInputs,
  type FxDef,
  type PhoneCam,
  type SceneFrame,
} from "./track.ts";

// final = the delivered look; meter = no auto-exposure, sharpening or grain (previews and the exposure metering pass)
export type Mode = "final" | "meter";

// Diagnostics. maxSh 0 = view-independent color (SH DC only), to tell view-dependent effects from baked color;
// clear = color behind the splats (e.g. 0xff00ff). It replaces the film's BACKGROUND, including its sky.
// noDof = render without depth of field; minAlpha = Spark's opacity cull, for blur tests;
// noGlow = a film without its bloom (a portal's embers, an effect's light): a frame with no ring lit and every
// effect idle must come out the same with and without it;
// noFx = a film without its effects: the metering pass, scouting stills, and proofs that an idle effect changes
// nothing (a night's sky backdrop stays, as it is by day);
// sortTries = how many times waitSorted may poll for a sort (0 makes every frame give up: a test of the checks).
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
  // A film of several places, or one place with a sky file or a far plane of its own (src/portalState.ts FILM, or
  // the track's `film`). Absent for one capture and nothing more: the scan at plyUrl is then all there is.
  film?: FilmDef;
  // The film's effects (src/fxState.ts FX, or the track's `fx`). Absent for a film with none.
  fx?: FxDef;
  // where a file named in film.places[].files is served from (they are names in public/). plyUrl stays the first
  // place's capture.
  fileUrl?: (file: string) => string;
  // Called before every Spark update while waiting for the sort. For engines that change the page's clock: Spark
  // schedules its sort from performance.now() and timers, and needs both to be real ([hf-timers]).
  beforeSortUpdate?: (spark: SparkRenderer) => void;
  // Called right after the WebGL context is created (before loading the scan), so an engine can log or refuse a
  // software renderer immediately ([rm-gpu]).
  onWebGl?: (info: { renderer: string; software: boolean }) => void;
};

export type Engine = {
  renderer: THREE.WebGLRenderer;
  glRenderer: string;
  softwareGpu: boolean;
  spark: SparkRenderer;
  scene: THREE.Scene;
  refCam: THREE.PerspectiveCamera;
  rtRef: THREE.WebGLRenderTarget;
  rtA: THREE.WebGLRenderTarget;
  passA: { scene: THREE.Scene; mat: THREE.ShaderMaterial };
  passB: { scene: THREE.Scene; mat: THREE.ShaderMaterial };
  quadCam: THREE.OrthographicCamera;
  cam: PhoneCam;
  clear: number;
  noDof: boolean;
  sortTries?: number;
  beforeSortUpdate?: (spark: SparkRenderer) => void;
  sortGaveUp: number; // sorts that never settled; the frame was drawn anyway (waitSorted)
  layers: SplatMesh[][]; // each place's meshes: its capture, then its sky
  film?: FilmDef;
  portals?: SparkPortals; // only in a film with portals: its two renderers draw the two sides of the disc
  faces: { from: THREE.Object3D; to: THREE.Object3D }[]; // each portal's disc, facing its `from` side and its `to` side
  fx?: PortalFx; // the ring's look (src/portalFx.ts)
  glow?: (strength: number) => void; // the bloom on the reference render: a ring's embers, an effect's light
  effects?: Fx; // the film's effects (src/fxlib.ts)
  effectsGlow: number; // their bloom's strength; 0 when a ring's look sets the bloom, or nothing of theirs glows
  skyQuad?: (cam: THREE.PerspectiveCamera, sky: { top: THREE.Color; low: THREE.Color }) => void;
  skyDay?: { top: THREE.Color; low: THREE.Color }; // debug.noFx: the film's sky backdrop as it is by day
  bgSky?: { top: THREE.Color; low: THREE.Color }; // colors of the film's BACKGROUND.sky, from zenith to horizon
};

const outTan = (hFov: number, w: number, h: number) => {
  const tx = Math.tan((hFov / 2) * (Math.PI / 180));
  return new THREE.Vector2(tx, (tx * h) / w);
};

// A sharp zone around the focus, as in iPhone Portrait/Cinematic mode. Reviewers wanted the subject and the detail
// around it sharp together (an object and the shelf it stands on, a whole picture on a wall, a lamp and the ceiling behind it)
// with the space beyond still clearly soft ([focus-band]). A physical lens at this strength keeps only
// ±10% of the focus distance sharp. Patched into Spark's splat shader: blur starts beyond |d − f| / d = focusBand.
const patchFocusBand = (spark: SparkRenderer, focusBand: number) => {
  const from = "float focusBlur = abs((-viewCenter.z - focalDistance) / viewCenter.z);";
  const src = spark.material.vertexShader;
  if (!src.includes(from) || !src.includes("uniform float apertureAngle;")) {
    throw new Error("Spark's splat shader changed: the depth-of-field focus band patch no longer applies");
  }
  spark.material.vertexShader = src
    .replace("uniform float apertureAngle;", "uniform float apertureAngle;\nuniform float focusBand;")
    .replace(from, "float focusBlur = max(0.0, abs((-viewCenter.z - focalDistance) / viewCenter.z) - focusBand);");
  (spark.uniforms as Record<string, { value: unknown }>).focusBand = { value: focusBand };
  spark.material.needsUpdate = true;
};

export const createEngine = async (o: EngineOptions): Promise<Engine> => {
  const { width, height, cam } = o;
  const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true, alpha: false });
  const glInfo = webGlRendererInfo(renderer.getContext());
  if (o.onWebGl) {
    try {
      o.onWebGl(glInfo);
    } catch (err) {
      renderer.dispose();
      throw err;
    }
  }
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  o.host.appendChild(renderer.domElement);

  // Reference render: oversized + supersampled so the sensor/EIS warp has margin.
  const oT = outTan(cam.hFov, width, height);
  const corner = 1 + cam.k1 + cam.ca;
  const refTan = new THREE.Vector2(
    Math.tan(Math.atan(oT.x * corner) + (cam.overscanDeg * Math.PI) / 180),
    Math.tan(Math.atan(oT.y * (1 + cam.k1 * 0.4)) + (cam.overscanDeg * Math.PI) / 180),
  );
  const ppu = (width / (2 * oT.x)) * cam.supersample;
  const refW = Math.round(2 * refTan.x * ppu);
  const refH = Math.round(2 * refTan.y * ppu);
  const rtRef = new THREE.WebGLRenderTarget(refW, refH, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
  });
  const rtA = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
  });

  const film = o.film;
  const scene = new THREE.Scene();
  const sparkOptions = {
    autoUpdate: false,
    minSortIntervalMs: 0,
    enableLod: false,
    sortRadial: true, // rotation-invariant ordering: no sort "pops" during pans
    // Spark clamps each splat's on-screen radius (default 512 px). Scale the cap with the output short side
    // min(width, height) / 1080 so every resolution and shape (1920x1080, 1080x1920, 4K+) clips the same splats
    // as the approved 1080p (512 px there). A fixed 512 at 4K opened see-through holes in close-ups ([pixel-radius]).
    maxPixelRadius: maxSplatRadius(width, height),
    ...(film?.extSplats ? { accumExtSplats: true } : {}), // float32 splat centers, for a capture hundreds of meters across
    ...(o.debug?.minAlpha !== undefined ? { minAlpha: o.debug.minAlpha } : {}),
  };
  // the far plane must reach a sky dome, which can be kilometers out (film.far)
  const refCam = new THREE.PerspectiveCamera(
    2 * Math.atan(refTan.y) * (180 / Math.PI),
    refTan.x / refTan.y,
    0.1,
    film?.far ?? 200,
  );
  let spark: SparkRenderer;
  let portals: SparkPortals | undefined;
  if (film?.portals.length) {
    // Spark's SparkPortals supplies two SparkRenderers: one for the place seen through the disc ("behind"), one for
    // the place the lens is in. Its teleporting is never used: the places are unfolded into one world
    // (src/places.ts), so both ends of a portal are the same disc and the camera just passes through it.
    const camFrame = new THREE.Group();
    scene.add(camFrame);
    camFrame.add(refCam);
    portals = new SparkPortals({ renderer, scene, camera: refCam, localFrame: camFrame, sparkOptions });
    spark = portals.portalRenderer;
    // drawPlaces leans on a private method and on the disc uniforms of Spark 2.4.0 (pinned in package.json)
    const disc = (portals as unknown as { setPortalDiskUniforms?: unknown }).setPortalDiskUniforms;
    if (typeof disc !== "function" || !("diskRadius" in (spark.uniforms as object))) {
      throw new Error("Spark's SparkPortals changed: the one-sided portal draw no longer applies (the code is written for 2.4.0)");
    }
    patchFocusBand(spark, cam.focusBand); // its material draws both passes
    portals.addPortalPair({ radius: 0 });
  } else {
    spark = new SparkRenderer({ renderer, ...sparkOptions });
    patchFocusBand(spark, cam.focusBand);
    scene.add(spark);
  }
  const layers: SplatMesh[][] = [];
  if (!film) {
    const mesh = new SplatMesh({ url: o.plyUrl, lod: false });
    if (o.debug?.maxSh !== undefined) mesh.maxSh = o.debug.maxSh; // read when the generator is first built
    // capture -> world (meters, up = +Y, floor at y = 0); see src/scene.json and tools/scene.py
    // (rot levels the capture, whose floor is rarely quite level; Spark evaluates SH in object space)
    mesh.scale.setScalar(o.scene.scale);
    mesh.rotation.set(o.scene.rot[0] + (o.scene.flipX ? Math.PI : 0), o.scene.rot[1], o.scene.rot[2], "XYZ");
    mesh.position.set(0, -o.scene.floor, 0);
    scene.add(mesh);
    layers.push([mesh]);
  } else {
    const url = o.fileUrl ?? ((f: string) => f);
    film.places.forEach((pl, k) => {
      const m4 = new THREE.Matrix4().fromArray(pl.matrix); // capture -> world, the place unfolded (src/places.ts)
      layers.push(
        pl.files.map((file, j) => {
          const mesh = new SplatMesh({
            url: k === 0 && j === 0 ? o.plyUrl : url(file),
            lod: false,
            ...(film.extSplats ? { extSplats: true } : {}),
          });
          if (o.debug?.maxSh !== undefined) mesh.maxSh = o.debug.maxSh;
          m4.decompose(mesh.position, mesh.quaternion, mesh.scale);
          scene.add(mesh);
          return mesh;
        }),
      );
    });
  }
  // The disc is one-sided: the other place shows through it only from the side the lens's place is on. From behind
  // it is only a ring of sparks, and the place's own detail shows through.
  const faces: Engine["faces"] = [];
  let fx: PortalFx | undefined;
  let glow: Engine["glow"];
  if (film && portals) {
    for (const p of film.portals) {
      const from = new THREE.Object3D();
      new THREE.Matrix4().fromArray(p.matrix).decompose(from.position, from.quaternion, from.scale);
      from.updateMatrixWorld(true);
      const to = new THREE.Object3D();
      to.position.copy(from.position);
      to.lookAt(from.position.clone().sub(new THREE.Vector3(0, 0, 1).applyQuaternion(from.quaternion)));
      to.updateMatrixWorld(true);
      faces.push({ from, to });
    }
    if (film.look) {
      const made = createPortalFx(film.look, film.portals);
      scene.add(made.sparks);
      layers.forEach((meshes, k) => made.install(meshes[0], k)); // the capture; a sky takes no light
      fx = made;
      if (film.look.glow > 0 && !o.debug?.noGlow) glow = createBloom(renderer, rtRef, film.look.glowKey);
    }
  }
  // Effects go on after a ring's look, and ahead of it in each mesh's chain (src/fxlib.ts install). Their own splats
  // join the layer of the place they belong to, so they are gathered, and hidden, with it.
  let effects: Fx | undefined;
  let effectsGlow = 0;
  let skyQuad: Engine["skyQuad"];
  if (o.fx?.items.length && !o.debug?.noFx) {
    const ringGlows = !!(film?.look && film.portals.length && film.look.glow > 0);
    effects = createFx(o.fx, ringGlows ? film!.look!.glowKey : o.fx.glowKey);
    effects.install(layers);
    for (const x of effects.extras) {
      if (!layers[x.place]) throw new Error(`an effect names place ${x.place}, which this film does not have`);
      scene.add(x.mesh);
      layers[x.place].push(x.mesh);
    }
    if (!ringGlows && effects.glows && o.fx.glow > 0 && !o.debug?.noGlow) {
      glow = createBloom(renderer, rtRef, o.fx.glowKey);
      effectsGlow = o.fx.glow;
    }
    if (o.fx.items.some((it) => it.kind === "night" && it.sky)) skyQuad = createSkyQuad(renderer);
  }
  // Without its effects (the metering pass, proofs) a film keeps its sky backdrop as it is by day: it is drawn for
  // the whole film, and the phone meters that sky like any other.
  let skyDay: Engine["skyDay"];
  if (o.fx && o.debug?.noFx) {
    for (const it of o.fx.items) {
      if (it.kind !== "night" || !it.sky || skyDay) continue;
      skyQuad = createSkyQuad(renderer);
      const [top, low] = it.sky.day;
      skyDay = { top: new THREE.Color(top[0], top[1], top[2]), low: new THREE.Color(low[0], low[1], low[2]) };
    }
  }

  let bgSky: Engine["bgSky"];
  let bgClear = 0x000000;
  if (o.background && o.debug?.clear === undefined) {
    if ("sky" in o.background) {
      const { top, low } = o.background.sky;
      skyQuad ??= createSkyQuad(renderer);
      bgSky = { top: new THREE.Color(...top), low: new THREE.Color(...low) };
    } else {
      const [r, g, b] = o.background.color;
      const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v * 255)));
      bgClear = (byte(r) << 16) | (byte(g) << 8) | byte(b);
    }
  }

  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = (mat: THREE.ShaderMaterial) => {
    const s = new THREE.Scene();
    s.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
    return s;
  };
  const matA = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: quadVert,
    fragmentShader: sensorFrag,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      tRef: { value: rtRef.texture },
      refTan: { value: refTan },
      outTan: { value: oT },
      qTab: { value: Array.from({ length: QTAB }, () => new THREE.Vector4(0, 0, 0, 1)) },
      tabT0: { value: 0 },
      tabT1: { value: 1 },
      readout: { value: cam.readout },
      exposure: { value: cam.exposure },
      rsCorr: { value: cam.rsCorrection },
      k1: { value: cam.k1 },
      ca: { value: cam.ca },
      bloom: { value: cam.bloom },
      bloomLod: { value: bloomLodFor(width, height) },
      seed: { value: 0 },
    },
  });
  const matB = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: quadVert,
    fragmentShader: ispFrag,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      tA: { value: rtA.texture },
      texel: { value: new THREE.Vector2(1 / width, 1 / height) },
      gain: { value: 1 },
      wb: { value: new THREE.Vector3(1, 1, 1) },
      sharpen: { value: cam.sharpen },
      shading: { value: cam.shading },
      noiseAmt: { value: cam.noise },
      seed: { value: 0 },
      aspect: { value: new THREE.Vector2(1, height / width) },
    },
  });

  await Promise.all([...layers.flat(), ...(fx ? [fx.sparks] : [])].map((m) => m.initialized));
  return {
    renderer,
    glRenderer: glInfo.renderer,
    softwareGpu: glInfo.software,
    spark,
    scene,
    refCam,
    rtRef,
    rtA,
    passA: { scene: quad(matA), mat: matA },
    passB: { scene: quad(matB), mat: matB },
    quadCam,
    cam,
    clear: o.debug?.clear ?? bgClear,
    noDof: o.debug?.noDof ?? false,
    sortTries: o.debug?.sortTries,
    beforeSortUpdate: o.beforeSortUpdate,
    sortGaveUp: 0,
    layers,
    film,
    portals,
    faces,
    fx,
    glow,
    effects,
    effectsGlow,
    skyQuad,
    skyDay,
    bgSky,
  };
};

// One engine per page: it holds the whole scene on the GPU. Later calls return the first engine.
let enginePromise: Promise<Engine> | null = null;
export const getEngine = (o: EngineOptions) => (enginePromise ??= createEngine(o));

// Wait until a SparkRenderer has sorted the splats for this camera; a frame drawn before that shows the previous
// frame's order (popping). Returns the number of extra tries, or -1 if the sort never settled (counted in
// e.sortGaveUp). A film with portals sorts two places per frame and is given more tries.
const sortFor = async (e: Engine, spark: SparkRenderer, camera: THREE.Camera) => {
  const tries = e.sortTries ?? (e.portals || e.effects ? 200 : 60); // effects move splats every frame: each one is a fresh sort
  for (let i = 0; i < tries; i++) {
    e.beforeSortUpdate?.(spark);
    await spark.update({ scene: e.scene, camera });
    if (!spark.sorting && !spark.sortDirty) {
      const pos = camera.getWorldPosition(new THREE.Vector3());
      if (pos.distanceTo(spark.sortedCenter) < 0.0005) return i;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  e.sortGaveUp++;
  return -1;
};
// which place's meshes the next gather takes (places overlap in the world; only one is ever gathered at a time)
const show = (e: Engine, place: number) => {
  e.layers.forEach((meshes, k) => {
    for (const m of meshes) m.visible = k === place && !m.userData.fxIdle; // an idle effect's own splats stay out
  });
};
const discRadius = (e: Engine) => (e.spark.uniforms as unknown as { diskRadius: { value: number } }).diskRadius;

// Gather and sort for a plain view of one place, with no disc: every frame of a film of one place, scouting stills,
// and the frames of a portal film while no ring is open. `place` matters only in a film of several places.
export const waitSorted = async (e: Engine, camera: THREE.Camera = e.refCam, place = 0) => {
  if (e.layers.length > 1) show(e, place);
  if (e.fx) e.fx.sparks.visible = true;
  if (e.portals) discRadius(e).value = 0;
  return sortFor(e, e.spark, camera);
};

// Draw the reference view of a film with portals into the current render target: the place the lens is in and, while
// a ring is open, the other place through its disc. Everything comes from this frame's own state (fs).
// keep: something is already drawn in the target (a sky backdrop), so the first pass must not clear it.
const drawPlaces = async (e: Engine, fs: FilmState, keep = false) => {
  const portals = e.portals!;
  const film = e.film!;
  const p = film.portals[fs.portal];
  if (!p || fs.place < 0 || fs.place >= e.layers.length) {
    throw new Error(`frame state names portal ${fs.portal} / place ${fs.place}, which this film does not have`);
  }
  e.fx?.update(fs, e.refCam.getWorldPosition(new THREE.Vector3()));
  const open = fs.radius >= 0.012 && (fs.place === p.from || fs.place === p.to);
  if (!open) {
    await waitSorted(e, e.refCam, fs.place);
    e.renderer.autoClear = !keep;
    e.renderer.render(e.scene, e.refCam);
    e.renderer.autoClear = true;
    return;
  }
  const pair = portals.portalPairs[0];
  const face = fs.place === p.from ? e.faces[fs.portal].from : e.faces[fs.portal].to;
  for (const end of [pair.entryPortal, pair.exitPortal]) {
    e.faces[fs.portal].from.matrixWorld.decompose(end.position, end.quaternion, end.scale);
    end.updateMatrixWorld(true);
  }
  pair.radius = fs.radius;
  const c2 = portals.camera2; // the lens seen through the portal: the same lens, because both ends are one disc
  c2.projectionMatrix.copy(e.refCam.projectionMatrix);
  c2.projectionMatrixInverse.copy(e.refCam.projectionMatrixInverse);
  e.refCam.matrixWorld.decompose(c2.position, c2.quaternion, c2.scale);
  c2.updateMatrixWorld(true);
  show(e, fs.place === p.from ? p.to : p.from);
  if (e.fx) e.fx.sparks.visible = false;
  await sortFor(e, portals.behindRenderer, c2);
  show(e, fs.place);
  if (e.fx) e.fx.sparks.visible = true;
  await sortFor(e, e.spark, e.refCam);
  // SparkPortals.render(), but one-sided (its own is always two-sided): the far place through the disc, then the
  // near place with the disc cut out
  const setDisc = (
    portals as unknown as { setPortalDiskUniforms: (c: THREE.Camera, p: THREE.Object3D, r: number, two: boolean) => void }
  ).setPortalDiskUniforms.bind(portals);
  setDisc(c2, face, fs.radius, false);
  e.renderer.autoClear = !keep;
  portals.behindRenderer.render(e.scene, c2);
  setDisc(e.refCam, face, -fs.radius, false);
  e.renderer.autoClear = false;
  e.spark.render(e.scene, e.refCam);
  e.renderer.autoClear = true;
};

// Depth of field, done by Spark per splat: each splat's footprint is widened by a Gaussian of
// sigma = focal_px · tan(apertureAngle / 2) · |d − f| / d and its opacity lowered to match.
// A lens of entrance pupil D blurs a point at d into a disc of radius R = focal_px · D/(2f) · |d − f| / d;
// a Gaussian of sigma R/2 matches that disc's spread, so tan(apertureAngle / 2) = D / (4f).
const apertureFor = (pupilMm: number, focus: number) =>
  pupilMm > 0 ? 2 * Math.atan(pupilMm / 1000 / (4 * Math.max(0.2, focus))) : 0;

// Draw one frame to the canvas. pupilOverride (mm) replaces the track's depth of field, for test stills (0 = off).
export const renderFrame = async (e: Engine, inp: FrameInputs, mode: Mode, pupilOverride?: number) => {
  const cam = e.cam;

  // 1) reference render from the stabilized (virtual) camera
  e.refCam.position.set(inp.pos[0], inp.pos[1], inp.pos[2]);
  e.refCam.quaternion.set(inp.quat[0], inp.quat[1], inp.quat[2], inp.quat[3]);
  e.refCam.updateMatrixWorld(true);
  if (!Number.isFinite(inp.focus) || inp.focus <= 0) {
    throw new Error(`frame ${inp.frame}: no valid focus distance (${inp.focus})`);
  }
  e.spark.focalDistance = inp.focus;
  e.spark.apertureAngle = apertureFor(pupilOverride ?? (e.noDof ? 0 : inp.pupilMm), inp.focus);
  // the effects' state for this frame, from the film's clock alone (frames render out of order)
  let sky: { top: THREE.Color; low: THREE.Color } | null = e.skyDay ?? e.bgSky ?? null;
  if (e.effects) {
    const t = inp.t ?? inp.film?.t;
    if (t === undefined) throw new Error(`frame ${inp.frame}: no clock for a film with effects (export the track again)`);
    e.effects.update(t, e.refCam.position);
    sky = e.effects.sky(t) ?? e.bgSky ?? null;
  }
  if (!e.portals) {
    await waitSorted(e);
    // Keep Spark blending in sRGB space (as the splats were trained), even off-screen.
    const prevWorking = THREE.ColorManagement.workingColorSpace;
    THREE.ColorManagement.workingColorSpace = THREE.SRGBColorSpace;
    e.renderer.setRenderTarget(e.rtRef);
    e.renderer.setClearColor(e.clear, 1);
    e.renderer.clear();
    if (sky && e.skyQuad) {
      // a backdrop for a capture with no sky of its own: drawn first, and the splats over it
      e.skyQuad(e.refCam, sky);
      e.renderer.autoClear = false;
      e.renderer.render(e.scene, e.refCam);
      e.renderer.autoClear = true;
    } else {
      e.renderer.render(e.scene, e.refCam);
    }
    if (e.glow && e.effectsGlow > 0) e.glow(e.effectsGlow);
    THREE.ColorManagement.workingColorSpace = prevWorking;
  } else {
    const fs = inp.film;
    if (!fs) throw new Error(`frame ${inp.frame}: no film state for a film with portals (export the track again)`);
    // one focus distance for both passes: the far place is seen along the same rays, so focusing through the ring
    // keeps the far place sharp and the ring soft, as a lens would
    e.portals.behindRenderer.focalDistance = e.spark.focalDistance;
    e.portals.behindRenderer.apertureAngle = e.spark.apertureAngle;
    const prevWorking = THREE.ColorManagement.workingColorSpace;
    THREE.ColorManagement.workingColorSpace = THREE.SRGBColorSpace;
    e.renderer.setRenderTarget(e.rtRef);
    e.renderer.setClearColor(e.clear, 1);
    e.renderer.clear();
    if (sky && e.skyQuad) e.skyQuad(e.refCam, sky);
    await drawPlaces(e, fs, !!(sky && e.skyQuad));
    // Seen edge-on from close by, every spark of the ring stacks along the same line of sight and the glow burns
    // out the frame: ease it off as the lens nears the disc's plane ([glow-near])
    // (effectsGlow is only set when no ring's look sets the bloom. When one does, this easing dims the effects'
    // light with the embers' for the moment the lens is at the ring's plane.)
    if (e.glow && e.effectsGlow > 0) {
      e.glow(e.effectsGlow);
    } else if (e.glow && e.film?.look) {
      e.glow(portalGlowStrength(e.film.look.glow, fs.planeDist));
    }
    THREE.ColorManagement.workingColorSpace = prevWorking;
  }

  // 2) sensor + EIS: raw orientation table relative to the reference, over this frame's window
  const ua = e.passA.mat.uniforms;
  const [tabT0, tabT1] = tabWindow(cam);
  const tab = ua.qTab.value as THREE.Vector4[];
  for (let k = 0; k < QTAB; k++) tab[k].set(inp.qTab[4 * k], inp.qTab[4 * k + 1], inp.qTab[4 * k + 2], inp.qTab[4 * k + 3]);
  ua.tabT0.value = tabT0;
  ua.tabT1.value = tabT1;
  ua.seed.value = (inp.frame % 997) + 0.37;
  e.renderer.setRenderTarget(e.rtA);
  e.renderer.render(e.passA.scene, e.quadCam);

  // 3) ISP
  const ub = e.passB.mat.uniforms;
  const final = mode === "final";
  const ev = final ? inp.ev : 0;
  const wb = final ? inp.wb : [1, 1, 1];
  ub.gain.value = Math.pow(2, ev);
  (ub.wb.value as THREE.Vector3).set(wb[0], wb[1], wb[2]);
  ub.sharpen.value = final ? cam.sharpen : 0;
  // sensor grain is per pixel: scale by the short side so 4K/6K and upright frames match 1080p at the same viewing size
  ub.noiseAmt.value = final ? cam.noise * grainScaleFor(e.rtA.width, e.rtA.height) : 0;
  ub.seed.value = (inp.frame % 1009) + 0.11;
  e.renderer.setRenderTarget(null);
  e.renderer.render(e.passB.scene, e.quadCam);
  e.renderer.getContext().finish();
};
