/**
 * Designs for the `route` graphic kind:
 *   - ribbon       (default): the original flowing chevron ribbon ending in an arrow (pixel-identical)
 *   - chevronLane: separate raised beveled architectural chevrons landing in turn along the line
 *   - lightPath:   inlaid circular floor lights with cast metal bezels and optical lenses lighting sequentially
 *   - paintedLane: worn ground-hugging floor paint with dashed edges and stenciled directional markings
 *
 * Every frame is a pure function of film time via `routeState` in core/src/gfxPlan.ts.
 */
import * as THREE from "three/webgpu";
import {
  Fn,
  abs,
  attribute,
  clamp,
  dot,
  float,
  fract,
  fwidth,
  max,
  mix,
  mx_noise_float,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  texture,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { roomToWorld, worldToRoom } from "../room.ts";
import {
  checkGroundGrid,
  clamp01,
  paintGroundAt,
  ROUTE_MARKING_LIFT,
  routeChevronPositions,
  routeDefaults,
  routeDotPositions,
  routeGround,
  routePlinth,
  routeState,
  routeUV,
  world,
  type RGB,
  type PaintGround,
  type RouteItem,
  type V3,
} from "../gfxPlan.ts";
import { designOf } from "../gfxDesign.ts";
import { groundDiffuseLight, type FitMaterialFactory } from "../fitLight.ts";
import { deadMask } from "../gfxTreat.ts";
import { rng } from "../gfxLook.ts";
import { treatmentsFor } from "../themes.ts";
import type { PlaceSheet } from "../place.ts";
import type { Built, Ctx } from "../gfx.ts";

export { ROUTE_DESIGNS } from "./designs.ts";

// ---- shared route geometry and place-character helpers ----

const WARM_MATERIALS = new Set(["marble", "limestone", "brass", "bronze", "copper", "wood", "oak", "brick", "sandstone", "travertine"]);
const HISTORIC_ERAS = new Set(["1900s", "1910s", "1920s", "1930s", "1940s", "historic", "vintage", "beaux-arts", "art deco"]);

const isWarmPlace = (place: PlaceSheet | undefined): boolean => {
  if (!place) return false;
  if (place.era && HISTORIC_ERAS.has(place.era.toLowerCase())) return true;
  if (place.materials?.some((m) => WARM_MATERIALS.has(m.toLowerCase()))) return true;
  if (place.measured && place.measured.kelvin < 4500) return true;
  return false;
};

const tintRgb = (rgb: RGB, scale: readonly [number, number, number]): [number, number, number] => [
  Math.min(1, Math.max(0, rgb[0] * scale[0])),
  Math.min(1, Math.max(0, rgb[1] * scale[1])),
  Math.min(1, Math.max(0, rgb[2] * scale[2])),
];

const routeAxes = (it: RouteItem) => {
  const [fx, fz] = roomToWorld(it.from.u, it.from.v);
  const [tx, tz] = roomToWorld(it.to.u, it.to.v);
  const along = new THREE.Vector3(tx - fx, 0, tz - fz);
  if (along.lengthSq() > 1e-12) along.normalize();
  else along.set(1, 0, 0);
  const side = new THREE.Vector3(-along.z, 0, along.x);
  return { along, side };
};

/** Right-handed ground-following frame at distance `s` along the route: +Y = ground normal, +Z = forward along slope. */
const sampleFrame = (it: RouteItem, s: number, len: number, along: THREE.Vector3, side: THREE.Vector3) => {
  const eps = Math.min(0.25, Math.max(0.05, (it.ground ? it.ground.step : it.step) * 0.5));
  const sA = Math.max(0, s - eps);
  const sB = Math.min(len, s + eps);
  const y = routeGround(it, s);
  // Surveyed geometry starts level. Each vertex receives its own height at its installed XZ below.
  const slope = !it.ground && sB > sA ? (routeGround(it, sB) - routeGround(it, sA)) / (sB - sA) : 0;
  const fwd = new THREE.Vector3(along.x, slope, along.z).normalize();
  const up = new THREE.Vector3().crossVectors(side, fwd).normalize();
  if (up.y < 0) up.negate();
  const xAxis = new THREE.Vector3().crossVectors(up, fwd).normalize();
  const basis = new THREE.Matrix4().makeBasis(xAxis, up, fwd);
  const quat = new THREE.Quaternion().setFromRotationMatrix(basis);
  const pos = new THREE.Vector3(...world(...routeUV(it, s), y));
  return { pos, y, quat, fwd, up, xAxis };
};

/** Drape level geometry using its installed XZ, preserving the thickness of hardware above its mounting plane. */
function conformToRoad(g: THREE.BufferGeometry, ground: PaintGround, baseY: number, matrix?: THREE.Matrix4, start = 0) {
  const pos = g.getAttribute("position");
  const light = g.getAttribute("routeLight") ?? new THREE.Float32BufferAttribute(new Float32Array(3 * pos.count), 3);
  const point = new THREE.Vector3();
  for (let i = start; i < pos.count; ++i) {
    point.fromBufferAttribute(pos, i);
    if (matrix) point.applyMatrix4(matrix); // surveyed hardware has only yaw and translation at rest
    const sample = paintGroundAt(ground, ...worldToRoom(point.x, point.z));
    pos.setY(i, pos.getY(i) + sample.y - baseY);
    light.setXYZ(i, sample.light[0], sample.light[1], sample.light[2]);
  }
  g.setAttribute("routeLight", light);
  pos.needsUpdate = light.needsUpdate = true;
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
}

function stripIndices(rows: number, columns: number, downward: boolean) {
  const indices: number[] = [];
  for (let row = 0; row + 1 < rows; ++row) for (let col = 0; col + 1 < columns; ++col) {
    const a = row * columns + col, b = a + columns;
    if (downward) indices.push(a, b, a + 1, a + 1, b, b + 1);
    else indices.push(a, a + 1, b, a + 1, b + 1, b);
  }
  return indices;
}

/** Merge indexed or non-indexed BufferGeometries with matching attribute layouts into one geometry. */
const mergeBuffers = (geos: THREE.BufferGeometry[], extraAttrs: string[] = []): THREE.BufferGeometry => {
  const names = ["position", "normal", ...extraAttrs];
  const itemSizes = new Map<string, number>();
  let totalVerts = 0;
  const idxOut: number[] = [];
  for (const g of geos) {
    const pos = g.getAttribute("position");
    const n = pos.count;
    for (const name of names) {
      const a = g.getAttribute(name);
      if (!itemSizes.has(name)) itemSizes.set(name, a.itemSize);
    }
    const idx = g.getIndex();
    if (idx) {
      for (let i = 0; i < idx.count; i++) idxOut.push(idx.getX(i) + totalVerts);
    } else {
      for (let i = 0; i < n; i++) idxOut.push(i + totalVerts);
    }
    totalVerts += n;
  }
  const out = new THREE.BufferGeometry();
  for (const name of names) {
    const size = itemSizes.get(name)!;
    const arr = new Float32Array(totalVerts * size);
    let offset = 0;
    for (const g of geos) {
      const a = g.getAttribute(name);
      for (let i = 0; i < a.count; i++) {
        for (let c = 0; c < size; c++) arr[(offset + i) * size + c] = a.array[i * size + c];
      }
      offset += a.count;
    }
    out.setAttribute(name, new THREE.Float32BufferAttribute(arr, size));
  }
  out.setIndex(idxOut);
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
};

// ------------------------------------------------------------------------------------------------------ ribbon
export const createRouteMaterial = (o: { every: number; base: RGB; light: RGB; edge: RGB }, fitted?: FitMaterialFactory) => {
  const v3 = (rgb: RGB) => new THREE.Vector3(rgb[0], rgb[1], rgb[2]);
  const uniforms = {
    uArrow: uniform(0),
    uFlow: uniform(0),
    uEvery: uniform(o.every),
    cBase: uniform(v3(o.base)),
    cLight: uniform(v3(o.light)), // the chevrons: the accent lifted toward white
    cEdge: uniform(v3(o.edge)),
  };
  const offs = attribute("offs", "vec3");
  const arrowF = attribute("arrowF", "float");
  const sAlong = attribute("sAlong", "float");
  const across = attribute("across", "float");
  // ribbonVert: displace along offs by mix(1, uArrow, arrowF) and forward vS, vX, vArrow
  const vS = varying(sAlong, "vS");
  const vX = varying(across, "vX");
  const vArrow = varying(arrowF, "vArrow");
  // ribbonFrag: flowing chevrons and borders on the ribbon, borders alone on the arrowhead
  const ribbonColor = Fn(() => {
    const ax = abs(vX).toConst();
    const fe = fwidth(ax).mul(1.2).add(1e-4).toConst();
    // chevrons pointing the way (toward larger s), running along with the flow
    const ph = fract(vS.sub(uniforms.uFlow).add(ax.mul(0.42)).div(uniforms.uEvery));
    const fp = fwidth(vS).div(uniforms.uEvery).mul(1.2).add(1e-4).toConst();
    const band = smoothstep(0, fp, ph).mul(smoothstep(0.34, fp.add(0.34), ph).oneMinus());
    const body = mix(uniforms.cBase, uniforms.cLight, band.mul(smoothstep(0.74, fe.add(0.74), ax).oneMinus()));
    const ribbon = mix(body, uniforms.cEdge, smoothstep(0.86, fe.add(0.86), ax));
    const arrow = mix(uniforms.cBase, uniforms.cEdge, smoothstep(0.8, fe.add(0.8), ax));
    return vec4(vArrow.lessThan(0.5).select(ribbon, arrow), 1);
  })();
  const material = fitted ? fitted({ color: [1, 1, 1], albedoNode: ribbonColor.rgb, roughness: 0.9, metalness: 0 })
    : new THREE.NodeMaterial();
  if (!fitted) material.fragmentNode = ribbonColor;
  material.side = THREE.DoubleSide;
  material.toneMapped = false;
  material.fog = false;
  material.positionNode = positionLocal.add(offs.mul(mix(1, uniforms.uArrow, arrowF)));
  return { material, uniforms };
};

const makeRibbon = (x: Ctx, it: RouteItem): Built => {
  const R = routeDefaults(it);
  const ground = x.fitted ? it.ground : undefined;
  const step = Math.min(0.1, ground?.step ?? 0.1);
  const columns = ground ? 1 + Math.max(1, Math.ceil(Math.max(R.width, R.arrowW) / step)) : 2;
  // across the line, in the world
  const [fx, fz] = roomToWorld(it.from.u, it.from.v);
  const [tx, tz] = roomToWorld(it.to.u, it.to.v);
  const along = new THREE.Vector3(tx - fx, 0, tz - fz).normalize();
  const side = new THREE.Vector3(-along.z, 0, along.x);
  const pos: number[] = [];
  const offs: number[] = [];
  const arrowF: number[] = [];
  const sAlong: number[] = [];
  const across: number[] = [];
  const sections: number[] = []; // s of each section, in order
  const section = (s: number, half: number, isArrow: boolean) => {
    const baseY = ground ? 0 : routeGround(it, s, { fitted: !!x.fitted });
    const p = world(...routeUV(it, s), baseY + (x.fitted ? ROUTE_MARKING_LIFT : R.lift));
    for (let col = 0; col < columns; ++col) {
      const k = 2 * col / (columns - 1) - 1;
      pos.push(...p);
      offs.push(side.x * half * k, 0, side.z * half * k);
      arrowF.push(isArrow ? 1 : 0);
      sAlong.push(s);
      across.push(k);
    }
    sections.push(s);
  };
  for (let s = R.s0; s < R.s1 - 1e-6; s += step) section(s, R.width / 2, false);
  section(R.s1, R.width / 2, false);
  const arrowStart = sections.length * columns;
  const n = Math.max(1, ground ? Math.ceil(R.arrowLen / step) : Math.round(R.arrowLen / step));
  for (let i = 0; i <= n; i++) section(R.s1 + (R.arrowLen * i) / n, (R.arrowW / 2) * (1 - i / n) + 1e-3, true);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("offs", new THREE.Float32BufferAttribute(offs, 3));
  g.setAttribute("arrowF", new THREE.Float32BufferAttribute(arrowF, 1));
  g.setAttribute("sAlong", new THREE.Float32BufferAttribute(sAlong, 1));
  g.setAttribute("across", new THREE.Float32BufferAttribute(across, 1));
  g.setIndex(stripIndices(sections.length, columns, true));
  if (x.fitted) {
    // The ribbon winds downward. Its visible top gets the opposite normal on back faces.
    const normals = new Float32Array(pos.length);
    for (let i = 1; i < normals.length; i += 3) normals[i] = -1;
    g.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  }
  const { material: mat, uniforms } = createRouteMaterial({
    every: R.chevronEvery,
    base: x.c.accent,
    light: x.c.accent.map((v) => v + (1 - v) * 0.62), // the chevrons: the accent lifted toward white
    edge: x.c.ink,
  }, x.fitted);
  const positions = g.getAttribute("position");
  let lastArrow = 1;
  function drapeRibbon(start: number, arrow: number) {
    for (let v = start; v < positions.count; v++) {
      const i = 3 * v, scale = arrowF[v] ? arrow : 1;
      positions.setXYZ(v, pos[i] + offs[i] * scale, pos[i + 1], pos[i + 2] + offs[i + 2] * scale);
    }
    conformToRoad(g, ground!, 0, undefined, start);
  }
  if (ground) {
    mat.positionNode = null; // Positions include the actual animated width when sampling height and light.
    drapeRibbon(0, lastArrow);
  }
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  const fitPoint = x.e.fit ? new THREE.Vector3() : undefined;
  x.e.scene.add(mesh);
  return {
    objects: [mesh],
    metrics: `route "${it.name}" ${R.len.toFixed(1)} m, ribbon ${R.width} m wide from ${R.s0} m, arrowhead ${R.arrowLen.toFixed(1)} m`,
    step: (s) => {
      const st = routeState(s, it);
      // sections up to the head (0.1 m steps: the last one moves no further than its own place)
      let k = 0;
      while (k + 1 < sections.length && sections[k + 1] <= st.head + 1e-6) k++;
      mesh.visible = s > 0 && k >= 1;
      g.setDrawRange(0, k * (columns - 1) * 6);
      if (ground && st.arrow !== lastArrow) {
        drapeRibbon(arrowStart, st.arrow);
        lastArrow = st.arrow;
      }
      // The fit search needs the drawn length and shader-displaced width of this ribbon.
      if (fitPoint && mesh.visible) {
        const bounds = g.boundingBox ??= new THREE.Box3();
        bounds.makeEmpty();
        for (let v = 0; v < columns * (k + 1); v++) {
          const i = v * 3, scale = arrowF[v] ? st.arrow : 1;
          if (ground) fitPoint.fromBufferAttribute(positions, v);
          else fitPoint.set(pos[i] + offs[i] * scale, pos[i + 1], pos[i + 2] + offs[i + 2] * scale);
          bounds.expandByPoint(fitPoint);
        }
      }
      uniforms.uArrow.value = st.arrow;
      uniforms.uFlow.value = st.flow;
    },
  };
};

// ------------------------------------------------------------------------------------------------- chevronLane

/** Extruded chevron pointing along +Z with +Y upward and real 45-degree chamfered bevels. */
const buildChevronGeo = (width: number, sweep: number, band: number, depth: number, bevel: number) => {
  const hw = width * 0.5;
  const zTip = (sweep + band) * 0.5;
  const zOuterWing = zTip - sweep;
  const zInnerWing = zOuterWing - band;
  const zCrotch = zTip - band;
  // In 2D shape space y = -z so rotateX(-PI/2) maps (x, y, z) -> (x, z, -y) with +Z forward and +Y upward.
  const shape = new THREE.Shape();
  shape.moveTo(0, -zTip);
  shape.lineTo(hw, -zOuterWing);
  shape.lineTo(hw, -zInnerWing);
  shape.lineTo(0, -zCrotch);
  shape.lineTo(-hw, -zInnerWing);
  shape.lineTo(-hw, -zOuterWing);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, bevel, 0); // bottom of lower bevel sits at y = 0
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  return geo;
};

const makeChevronLane = (x: Ctx, it: RouteItem): Built => {
  const R = routeDefaults(it);
  const { spacing, positions } = routeChevronPositions(it);
  const { along, side } = routeAxes(it);
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const warm = isWarmPlace(x.cfg.place);
  const pristine = treatments.includes("pristine");
  const rand = rng(x.seed + 101);

  const w = R.chevronWidth;
  const sweep = w * 0.34;
  const band = w * 0.22;

  // Three physical architectural layers: grounded plinth, beveled metal chassis, raised accent inlay + anchor bolts.
  const plinth = routePlinth(w);
  const plinthGeo = buildChevronGeo(plinth.width, plinth.sweep, plinth.band, 0.012, 0.004);
  const frameGeo = buildChevronGeo(w, sweep, band, 0.022, 0.013);
  const inlayGeo = buildChevronGeo(w * 0.78, sweep * 0.78, band * 0.5, 0.008, 0.005);
  const boltGeo = new THREE.CylinderGeometry(0.013, 0.015, 0.01, 6);
  boltGeo.computeBoundingBox();

  const plinthColor = warm ? tintRgb(x.c.dark, [1.25, 1.05, 0.85]) : tintRgb(x.c.dark, [1.0, 1.04, 1.1]);
  const chassisColor = warm ? tintRgb(x.c.steel, [1.22, 1.04, 0.82]) : tintRgb(x.c.steel, [0.95, 1.0, 1.08]);
  const accentColor = x.c.accent;
  const accentLift = accentColor.map((v) => Math.min(1, v + (1 - v) * 0.45));

  const uFlow = uniform(0);
  const originWorld = world(...routeUV(it, R.s0), routeGround(it, R.s0));
  const originVec = vec3(originWorld[0], originWorld[1], originWorld[2]);
  const alongVec = vec3(along.x, 0, along.z);
  const wavePeriod = Math.max(1.2, spacing * 3);
  const seedOff = vec3(rand() * 48, rand() * 48, rand() * 48);

  const plinthMat = x.fitted
    ? x.fitted({ color: plinthColor, roughness: 0.68, metalness: 0.45 })
    : x.basic(plinthColor);

  const chassisAlbedo = Fn(() => {
    const brush = mx_noise_float(positionWorld.mul(6.5).add(seedOff)).mul(0.08).add(0.96);
    return vec3(chassisColor[0], chassisColor[1], chassisColor[2]).mul(brush);
  })();
  const frameMat = x.fitted
    ? x.fitted({ color: [1, 1, 1], albedoNode: chassisAlbedo, roughness: 0.4, metalness: 0.7 })
    : x.basic(chassisColor);

  const inlayAlbedo = Fn(() => {
    const wearN = mx_noise_float(positionWorld.mul(3.2).add(seedOff.add(11.3))).mul(0.1).add(0.95);
    return vec3(accentColor[0], accentColor[1], accentColor[2]).mul(wearN);
  })();
  const inlayEmission = Fn(() => {
    const proj = dot(positionWorld.sub(originVec), alongVec);
    const wave = sin(proj.sub(uFlow).div(wavePeriod).mul(Math.PI * 2).add(Math.PI / 2)).mul(0.5).add(0.5).pow(4);
    return vec3(accentLift[0], accentLift[1], accentLift[2]).mul(wave).mul(0.42);
  })();
  const inlayMat = x.fitted
    ? x.fitted({ color: [1, 1, 1], albedoNode: inlayAlbedo, emissionNode: inlayEmission, roughness: 0.52, metalness: 0.14 })
    : x.basic(accentColor);

  const root = new THREE.Group();
  const zTip = (sweep + band) * 0.5;
  const zMidWing = zTip - sweep - band * 0.5;
  const boltSpots: [number, number][] = [
    [0, zTip + 0.008],
    [-w * 0.5 - 0.008, zMidWing],
    [w * 0.5 + 0.008, zMidWing],
  ];

  const surveyedGeometry: THREE.BufferGeometry[] = [];
  const pieces = positions.map((at) => {
    const frame = sampleFrame(it, at, R.len, along, side);
    const g = new THREE.Group();
    g.position.copy(frame.pos);
    g.quaternion.copy(frame.quat);
    // Tiny hand-installed yaw jitter when not pristine so consecutive chevrons feel physically anchored.
    if (!pristine) {
      const jitter = (rand() - 0.5) * 0.014;
      g.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), jitter));
    }

    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.position.y = -0.004;
    const body = new THREE.Mesh(frameGeo, frameMat);
    body.position.y = 0.011;
    const inlay = new THREE.Mesh(inlayGeo, inlayMat);
    inlay.position.y = 0.056;
    g.add(plinth, body, inlay);

    for (const [bx, bz] of boltSpots) {
      const bolt = new THREE.Mesh(boltGeo, frameMat);
      bolt.position.set(bx, 0.014, bz);
      g.add(bolt);
    }

    if (it.ground) {
      g.updateMatrixWorld(true);
      for (const mesh of g.children as THREE.Mesh[]) {
        mesh.geometry = mesh.geometry.clone(); // each installed piece covers different survey cells
        surveyedGeometry.push(mesh.geometry);
        conformToRoad(mesh.geometry, it.ground, frame.y, mesh.matrixWorld);
      }
    }
    root.add(g);
    return { g, pos: frame.pos.clone(), up: frame.up.clone() };
  });

  x.e.scene.add(root);
  return {
    objects: [root],
    metrics: `route "${it.name}" ${R.len.toFixed(1)} m, chevronLane ${pieces.length} raised chevrons (${w.toFixed(2)} m wide)`,
    dispose: it.ground ? () => {
      root.removeFromParent();
      for (const geometry of surveyedGeometry) geometry.dispose();
      surveyedGeometry.length = 0;
    } : undefined,
    step: (s) => {
      const st = routeState(s, it);
      uFlow.value = st.flow;
      const chevrons = st.chevrons ?? [];
      for (let k = 0; k < pieces.length; k++) {
        const land = chevrons[k]?.land ?? 0;
        const p = pieces[k];
        p.g.visible = land > 0;
        if (land > 0) {
          p.g.position.copy(p.pos).addScaledVector(p.up, (1 - land) * 0.24);
          const xz = 0.72 + 0.28 * land;
          const sy = 0.25 + 0.75 * land;
          p.g.scale.set(xz, sy, xz);
        }
      }
    },
  };
};

// --------------------------------------------------------------------------------------------------- lightPath

/** Lathe housing collar with floor skirt, 45-degree chamfered bevel, flat mounting flange, and recessed lens well. */
const buildLightHousingProto = (outerR: number, innerR: number) => {
  const pts = [
    new THREE.Vector2(outerR, -0.004),
    new THREE.Vector2(outerR, 0.003),
    new THREE.Vector2(outerR * 0.85, 0.018),
    new THREE.Vector2(innerR + 0.004, 0.018),
    new THREE.Vector2(innerR, 0.014),
    new THREE.Vector2(innerR, 0.009),
    new THREE.Vector2(0.001, 0.009),
  ];
  const geo = new THREE.LatheGeometry(pts, 24);
  geo.computeVertexNormals();
  return geo;
};

/** Gently domed frosted optical glass lens with normalized radial coordinate `lensR` (0 center, 1 rim). */
const buildLightLensProto = (innerR: number) => {
  const rings = 6;
  const pts: THREE.Vector2[] = [];
  // Order from outer rim up to the crown so LatheGeometry front faces and normals point upward (+Y).
  for (let i = rings; i >= 0; i--) {
    const f = i / rings;
    const r = Math.max(0.001, innerR * 0.99 * f);
    const y = 0.011 + 0.014 * Math.cos(f * Math.PI * 0.5);
    pts.push(new THREE.Vector2(r, y));
  }
  const geo = new THREE.LatheGeometry(pts, 24);
  geo.computeVertexNormals();
  const pos = geo.getAttribute("position");
  const radial = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    radial[i] = clamp01(Math.hypot(pos.getX(i), pos.getZ(i)) / innerR);
  }
  geo.setAttribute("lensR", new THREE.Float32BufferAttribute(radial, 1));
  return geo;
};

const makeLightPath = (x: Ctx, it: RouteItem): Built => {
  const R = routeDefaults(it);
  const { dot: spacing, positions } = routeDotPositions(it);
  const { along, side } = routeAxes(it);
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const warm = isWarmPlace(x.cfg.place);
  const pristine = treatments.includes("pristine");
  const rand = rng(x.seed + 211);
  const count = positions.length;

  const outerR = R.lightRadius;
  const innerR = outerR * 0.65;
  const housingProto = buildLightHousingProto(outerR, innerR);
  const lensProto = buildLightLensProto(innerR);
  const screwProto = new THREE.CylinderGeometry(outerR * 0.06, outerR * 0.06, 0.005, 6);

  const housingParts: THREE.BufferGeometry[] = [];
  const lensParts: THREE.BufferGeometry[] = [];
  const lampPositions: V3[] = [];
  const mat4 = new THREE.Matrix4();
  const rotY = new THREE.Matrix4();
  const screwMat = new THREE.Matrix4();
  const screwR = (outerR * 0.85 + innerR) * 0.5;

  for (let k = 0; k < count; k++) {
    const frame = sampleFrame(it, positions[k], R.len, along, side);
    lampPositions.push([frame.pos.x, frame.pos.y + 0.03, frame.pos.z]);
    const spin = rand() * Math.PI * 2;
    mat4.compose(frame.pos, frame.quat, new THREE.Vector3(1, 1, 1));
    rotY.makeRotationY(spin);
    mat4.multiply(rotY);

    const hPart = housingProto.clone();
    hPart.applyMatrix4(mat4);
    if (it.ground) conformToRoad(hPart, it.ground, frame.y);
    housingParts.push(hPart);

    // 4 countersunk bezel mounting screws
    for (let s = 0; s < 4; s++) {
      const a = (s * Math.PI) / 2 + Math.PI / 4;
      screwMat.makeTranslation(Math.cos(a) * screwR, 0.0175, Math.sin(a) * screwR);
      const sPart = screwProto.clone();
      sPart.applyMatrix4(screwMat);
      sPart.applyMatrix4(mat4);
      if (it.ground) conformToRoad(sPart, it.ground, frame.y);
      housingParts.push(sPart);
    }

    const lPart = lensProto.clone();
    lPart.applyMatrix4(mat4);
    if (it.ground) conformToRoad(lPart, it.ground, frame.y);
    const lIdx = new Float32Array(lPart.getAttribute("position").count).fill(k);
    lPart.setAttribute("lightIdx", new THREE.Float32BufferAttribute(lIdx, 1));
    lensParts.push(lPart);
  }

  const lighting = it.ground ? ["routeLight"] : [];
  const housingGeo = mergeBuffers(housingParts, lighting);
  const lensGeo = mergeBuffers(lensParts, ["lensR", "lightIdx", ...lighting]);
  housingProto.dispose();
  lensProto.dispose();
  screwProto.dispose();
  for (const g of housingParts) g.dispose();
  for (const g of lensParts) g.dispose();

  // Seeded per-lamp output and dead-bulb mask (deadBulbs kills ~12% via deadMask; normal runs keep subtle variation).
  const dead = x.deadBulbSeed !== undefined ? deadMask(x.deadBulbSeed, count) : Array<boolean>(count).fill(false);
  const weakIndex = !pristine && count >= 8 && x.deadBulbSeed === undefined ? Math.floor(rand() * count) : -1;
  const gains = Array.from({ length: count }, (_, k) =>
    k === weakIndex ? 0.45 : pristine ? 0.96 + rand() * 0.04 : 0.84 + rand() * 0.16,
  );
  const stateData = new Uint8Array(count * 4);
  for (let k = 0; k < count; k++) {
    stateData[k * 4] = 0; // lit (updated per frame in step)
    stateData[k * 4 + 1] = Math.round(gains[k] * 255); // per-lamp brightness variation
    stateData[k * 4 + 2] = dead[k] ? 0 : 255; // alive flag
    stateData[k * 4 + 3] = Math.round((0.35 + rand() * 0.3) * 255); // subtle color temperature drift
  }
  const stateTex = new THREE.DataTexture(stateData, count, 1, THREE.RGBAFormat);
  stateTex.colorSpace = THREE.NoColorSpace;
  stateTex.flipY = false;
  stateTex.magFilter = THREE.NearestFilter;
  stateTex.minFilter = THREE.NearestFilter;
  stateTex.generateMipmaps = false;
  stateTex.needsUpdate = true;

  const bezelColor = warm ? tintRgb(x.c.steel, [1.55, 1.24, 0.78]) : tintRgb(x.c.steel, [1.02, 1.06, 1.14]);
  const housingMat = x.fitted
    ? x.fitted({ color: bezelColor, roughness: 0.34, metalness: 0.78 })
    : x.basic(bezelColor);

  const lampColor: RGB = x.c.accent;
  const hotCore: RGB = lampColor.map((v, i) => Math.min(1, v + (1 - v) * (warm ? [0.78, 0.72, 0.56][i] : 0.72)));
  const darkGlass: RGB = [0.06 + lampColor[0] * 0.05, 0.065 + lampColor[1] * 0.05, 0.075 + lampColor[2] * 0.05];

  const vRad = varying(attribute("lensR", "float"), "vLensR");
  const vIdx = varying(attribute("lightIdx", "float"), "vLightIdx");
  const stateNode = texture(stateTex);
  stateNode.updateMatrix = false;

  const lensAlbedo = Fn(() => {
    const u = vIdx.add(0.5).div(count);
    const st = stateNode.sample(vec2(u, 0.5));
    const power = st.r.mul(st.g).mul(st.b);
    const offColor = vec3(darkGlass[0], darkGlass[1], darkGlass[2]);
    const litSurface = vec3(lampColor[0], lampColor[1], lampColor[2]).mul(0.35);
    return mix(offColor, litSurface, power);
  })();

  const lensEmission = Fn(() => {
    const u = vIdx.add(0.5).div(count);
    const st = stateNode.sample(vec2(u, 0.5));
    const power = st.r.mul(st.g).mul(st.b);
    const core = smoothstep(0.12, 0.92, vRad).oneMinus();
    const fresnelRing = sin(vRad.mul(18.0)).mul(0.055).add(0.945);
    const tempShift = st.a.sub(0.5).mul(0.14);
    const shifted = clamp(
      vec3(lampColor[0], lampColor[1], lampColor[2]).add(vec3(tempShift, tempShift.mul(0.35), tempShift.negate())),
      0,
      1,
    );
    const glow = mix(shifted, vec3(hotCore[0], hotCore[1], hotCore[2]), core.mul(0.64)).mul(fresnelRing);
    return glow.mul(power).mul(1.55);
  })();

  const lensMat = x.fitted
    ? x.fitted({
      color: [1, 1, 1],
      albedoNode: lensAlbedo,
      emissionNode: lensEmission,
      elementMask: true,
      roughness: 0.22,
      metalness: 0.08,
    })
    : (() => {
      const m = new THREE.NodeMaterial();
      m.fragmentNode = vec4(lensAlbedo.add(lensEmission), 1);
      m.toneMapped = false;
      m.fog = false;
      return m;
    })();
  lensMat.addEventListener("dispose", () => stateTex.dispose());

  const root = new THREE.Group();
  const housingMesh = new THREE.Mesh(housingGeo, housingMat);
  const lensMesh = new THREE.Mesh(lensGeo, lensMat);
  root.add(housingMesh, lensMesh);
  x.e.scene.add(root);

  // Task 6 (PieceLight): attach floor-spill lights here using `lampPositions` (count world points) and `lampColor`,
  // driving each light's intensity from `dead[k] ? 0 : (dots[k]?.lit ?? 0) * gains[k]` inside `step(s)` below.
  void lampPositions;

  return {
    objects: [root],
    metrics: `route "${it.name}" ${R.len.toFixed(1)} m, lightPath ${count} floor lights every ${spacing.toFixed(2)} m`,
    step: (s) => {
      const st = routeState(s, it);
      const dots = st.dots ?? [];
      for (let k = 0; k < count; k++) {
        stateData[k * 4] = Math.round(clamp01(dots[k]?.lit ?? 0) * 255);
      }
      stateTex.needsUpdate = true;
    },
  };
};

// ------------------------------------------------------------------------------------------------- paintedLane

const makePaintedLane = (x: Ctx, it: RouteItem): Built => {
  const R = routeDefaults(it);
  const laneW = R.lane;
  const span = Math.max(0.01, R.len - R.s0);
  const step = Math.min(0.1, it.ground?.step ?? 0.1);
  const columns = it.ground ? 1 + Math.max(1, Math.ceil(laneW / step)) : 2;
  const { along, side } = routeAxes(it);
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const pristine = treatments.includes("pristine");
  const rand = rng(x.seed + 307);

  const pos: number[] = [];
  const norm: number[] = [];
  const sAlong: number[] = [];
  const across: number[] = [];
  const sections: number[] = [];

  const pushSection = (s: number) => {
    const frame = sampleFrame(it, s, R.len, along, side);
    const half = laneW * 0.5;
    const p = [frame.pos.x, (it.ground ? 0 : frame.pos.y) + ROUTE_MARKING_LIFT, frame.pos.z];
    for (let col = 0; col < columns; ++col) {
      const k = 2 * col / (columns - 1) - 1;
      pos.push(p[0] + side.x * half * k, p[1], p[2] + side.z * half * k);
      norm.push(frame.up.x, frame.up.y, frame.up.z);
      sAlong.push(s - R.s0);
      across.push(k);
    }
    sections.push(s);
  };

  for (let s = R.s0; s < R.len - 1e-6; s += step) pushSection(s);
  pushSection(R.len);

  // Upward-facing triangle winding so +Y normals face the camera without back-face inversion.
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(norm, 3));
  g.setAttribute("sAlong", new THREE.Float32BufferAttribute(sAlong, 1));
  g.setAttribute("across", new THREE.Float32BufferAttribute(across, 1));
  g.setIndex(stripIndices(sections.length, columns, false));
  if (it.ground) conformToRoad(g, it.ground, 0);
  else {
    g.computeBoundingBox();
    g.computeBoundingSphere();
  }

  const uHead = uniform(0);
  const uArrow = uniform(0);
  const laneLen = float(span);
  const arrowZone = float(Math.min(Math.max(1.2, laneW * 1.45), span * 0.42));
  const wearAmt = float(pristine ? 0.14 : 0.42);
  const seedA = float(rand() * 90);
  const seedB = float(rand() * 90 + 31.7);
  const seedC = float(rand() * 90 + 67.3);

  const cLane = vec3(x.c.accent[0], x.c.accent[1], x.c.accent[2]);
  const cStripe = vec3(x.c.ink[0], x.c.ink[1], x.c.ink[2]);

  const vS = varying(attribute("sAlong", "float"), "vPaintS");
  const vX = varying(attribute("across", "float"), "vPaintX");

  // Multi-scale seeded paint wear (broad pedestrian tracks, chipped stencil edges, aggregate pores).
  const paintField = (part: "color" | "alpha") => Fn(() => {
    const ax = abs(vX).toConst();
    const fe = fwidth(ax).mul(1.3).add(0.008).toConst();
    const fs = fwidth(vS).mul(1.3).add(0.015).toConst();

    const coarse = mx_noise_float(vec3(vS.mul(0.42), vX.mul(1.4), seedA)).mul(0.5).add(0.5);
    const chip = mx_noise_float(vec3(vS.mul(2.9), vX.mul(3.6), seedB));
    const pore = mx_noise_float(vec3(vS.mul(10.5), vX.mul(10.5), seedC)).mul(0.5).add(0.5);

    const axRough = ax.add(chip.mul(0.018));

    // Dashed outer border lines along both lane edges
    const dashPeriod = float(1.15);
    const dashPhase = fract(vS.add(chip.mul(0.025)).div(dashPeriod));
    const df = fs.div(dashPeriod).add(0.005);
    const dashOn = smoothstep(0.0, df, dashPhase).mul(smoothstep(0.58, df.add(0.58), dashPhase).oneMinus());
    const edgeBand = smoothstep(0.79, fe.add(0.79), axRough).mul(smoothstep(0.95, fe.add(0.95), axRough).oneMinus());
    const dashedEdge = dashOn.mul(edgeBand);

    // Subtle worn paint wash inside the lane (thinner along the foot-traffic tracks around |x| = 0.32)
    const trackWear = smoothstep(0.0, 0.28, abs(ax.sub(0.32))).oneMinus().mul(0.35);
    const bodyMask = smoothstep(0.72, fe.add(0.72), axRough).oneMinus();

    // Stenciled directional ticks along the lane before the end arrow
    const beforeArrow = smoothstep(laneLen.sub(arrowZone).sub(0.3), laneLen.sub(arrowZone), vS).oneMinus();
    const tickPeriod = float(2.5);
    const tickPhase = fract(vS.add(ax.mul(0.42)).div(tickPeriod));
    const tf = fs.div(tickPeriod).add(0.005);
    const tickBand = smoothstep(0.08, tf.add(0.08), tickPhase).mul(smoothstep(0.19, tf.add(0.19), tickPhase).oneMinus());
    const stencilChev = tickBand.mul(smoothstep(0.48, fe.add(0.48), axRough).oneMinus()).mul(beforeArrow);

    // Stenciled directional floor arrow at the far end of the lane
    const aLocal = vS.sub(laneLen.sub(arrowZone)).div(max(arrowZone, 0.1));
    const inHead = smoothstep(0.34, 0.38, aLocal).mul(smoothstep(0.94, 0.98, aLocal).oneMinus());
    const headHalf = clamp(float(1).sub(aLocal.sub(0.36).div(0.6)), 0, 1).mul(0.64);
    const arrowHead = inHead.mul(smoothstep(headHalf, headHalf.add(fe), axRough).oneMinus());
    const inShaft = smoothstep(0.04, 0.08, aLocal).mul(smoothstep(0.36, 0.4, aLocal).oneMinus());
    const arrowShaft = inShaft.mul(smoothstep(0.18, fe.add(0.18), axRough).oneMinus());
    const endArrow = max(arrowHead, arrowShaft).mul(clamp(uArrow, 0, 1));

    const marking = clamp(max(dashedEdge, max(stencilChev.mul(0.85), endArrow)), 0, 1);

    // Aggregate pores and broad scuff wear let the real floor breathe through the paint
    const wearFactor = clamp(float(1).sub(coarse.mul(wearAmt)).sub(pore.mul(0.18)), 0.25, 1);
    const bodyAlpha = bodyMask.mul(float(0.52).sub(trackWear)).mul(wearFactor);
    const markAlpha = marking.mul(0.9).mul(clamp(float(1).sub(coarse.mul(wearAmt.mul(0.6))).sub(pore.mul(0.16)), 0.35, 1));

    // Smooth draw-on front along the lane
    const front = smoothstep(uHead.sub(0.18), uHead, vS).oneMinus();
    const alpha = clamp(max(bodyAlpha, markAlpha).mul(front), 0, 1);

    const agedTint = float(0.9).add(coarse.mul(0.16));
    const color = mix(cLane, cStripe, smoothstep(0.15, 0.55, marking)).mul(agedTint);

    if (part === "color") return vec4(color, 1);
    return vec4(color, alpha);
  })();

  let mat: THREE.NodeMaterial;
  if (x.fitted) {
    const fitted = x.fitted({
      color: [1, 1, 1],
      albedoNode: paintField("color").rgb,
      roughness: 0.88,
      metalness: 0,
      seeThrough: true,
    });
    fitted.opacityNode = paintField("alpha").a;
    fitted.side = THREE.DoubleSide;
    mat = fitted;
  } else {
    mat = new THREE.NodeMaterial();
    mat.fragmentNode = paintField("alpha");
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = THREE.DoubleSide;
    mat.toneMapped = false;
    mat.fog = false;
  }

  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  x.e.scene.add(mesh);

  return {
    objects: [mesh],
    metrics: `route "${it.name}" ${R.len.toFixed(1)} m, paintedLane ${laneW.toFixed(2)} m wide`,
    step: (s) => {
      const st = routeState(s, it);
      mesh.visible = s > 0 && st.head > R.s0 + 1e-4;
      uHead.value = Math.max(0, st.head - R.s0);
      uArrow.value = st.arrow;
    },
  };
};

// --------------------------------------------------------------------------------------------------- dispatch

export const makeRoute = (x: Ctx, it: RouteItem): Built => {
  const design = designOf(it);
  if (it.ground) checkGroundGrid(it.ground, `route "${it.name}"`);
  if (it.ground && x.fitted) {
    const fit = x.fitted, light = groundDiffuseLight(varying(attribute("routeLight", "vec3"), "vRoadLight"));
    x = { ...x, fitted: options => {
      const { color } = options;
      const pigment = options.albedoNode ?? vec3(color[0], color[1], color[2]);
      return fit({ ...options, prelit: true, albedoNode: pigment.mul(light) });
    } };
  }
  switch (design.id) {
    case "ribbon":
      return makeRibbon(x, it);
    case "chevronLane":
      return makeChevronLane(x, it);
    case "lightPath":
      return makeLightPath(x, it);
    case "paintedLane":
      return makePaintedLane(x, it);
    default:
      throw new Error(`graphic "${it.name}": unsupported route design "${design.id}"`);
  }
};
