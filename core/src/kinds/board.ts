/**
 * Boards that flip, built as their makers build them. Three designs, all drawn with fitted materials (the scan's light
 * falls on them and glints off the turning discs and flaps), none of them lit from within, so none lights the scan:
 *
 *   flipDot    yellow on black, 0.03 m dots on pins in a black case, each in its own cup, the two sides of every disc
 *              painted: the message arrives in a wave from left to right, a dot turning over in 0.08 s
 *   splitFlap  a departure board: one module per character, a spindle at its middle, the upper flap, the lower flap and
 *              the flap that falls between them, stepping through the alphabet at 0.06 s a flap from blank
 *   discWall   a large two-color flip-disc wall (the film's accent on black), 0.06 m discs, text or a shape
 *
 * A wall board stands on a rail mount that carries its housing at least 0.08 m off the wall (ruling R9); a hung one
 * hangs on rods from the structure above, or leans up to two degrees off true when the theme is neglected. Every dot
 * and disc is one instance of one InstancedMesh, turned each frame from the pure state in boardPlan.ts; a stuck one
 * (12 % when the theme has dead bulbs) never turns.
 */
import * as THREE from "three/webgpu";
import { float, floor, instancedDynamicBufferAttribute, mod, normalGeometry, texture, uv, vec2, vec3 } from "three/tsl";
import { designOf } from "../gfxDesign.ts";
import { canvasTex, css, faceGroup, font } from "../gfxFace.ts";
import { rng } from "../gfxLook.ts";
import type { FitMaterialFactory } from "../fitLight.ts";
import type { Built, Ctx } from "../gfx.ts";
import { world, type BoardItem, type RGB } from "../gfxPlan.ts";
import { deadMask } from "../gfxTreat.ts";
import { treatmentsFor } from "../themes.ts";
import {
  BOARD_DIMS, boardCell, boardCheck, boardGrid, boardLayout, boardScale, boardSpan, FLAP_ALPHABET, FLAP_CAP, FLAP_HEIGHT, flapPose, type BoardDesign, type BoardState,
} from "./boardPlan.ts";
import "./designs.ts";

type Fitted = Ctx & { fitted: FitMaterialFactory };
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const Q = new THREE.Quaternion();
const ONE = V(1, 1, 1);
const rgb = (c: RGB) => vec3(c[0], c[1], c[2]);
const brightest = (c: RGB): RGB => { const top = Math.max(...c, 1e-6); return c.map(v => v / top); };

/** One matrix: position, rotation about an axis and a scale. */
const place = (p: THREE.Vector3, scale = ONE, quaternion = Q) => new THREE.Matrix4().compose(p, quaternion, scale);

/** Instances of one part placed by matrices, in one draw. `dynamic` when the matrices change from frame to frame. */
function instances(geometry: THREE.BufferGeometry, material: THREE.Material, parts: THREE.Matrix4[], dynamic = false) {
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, parts.length));
  parts.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.count = parts.length;
  mesh.visible = parts.length > 0;
  mesh.instanceMatrix.needsUpdate = true;
  if (dynamic) mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  return mesh;
}
const unitBox = () => new THREE.BoxGeometry(1, 1, 1);
const unitRod = () => new THREE.CylinderGeometry(1, 1, 1, 10); // along y

type Materials = { case: THREE.Material; plate: THREE.Material; trim: THREE.Material; steel: THREE.Material };
/** The pieces every design stands on: the case, its front frame, and where the discs or flaps go. */
type Body = { group: THREE.Group; step: (t: number) => void; capM: number };

// ------------------------------------------------------------------------------------------------ the housing
/** The four bars of the front frame, from the back of the housing (z = 0) to its front. */
function frameBars(W: number, H: number, margin: number, depth: number) {
  return [
    place(V(0, H / 2 - margin / 2, depth / 2), V(W, margin, depth)), place(V(0, -H / 2 + margin / 2, depth / 2), V(W, margin, depth)),
    place(V(W / 2 - margin / 2, 0, depth / 2), V(margin, H - 2 * margin, depth)), place(V(-W / 2 + margin / 2, 0, depth / 2), V(margin, H - 2 * margin, depth)),
  ];
}

/** A dot board's body: the case, the frame, a cup round every dot and a disc on each, turned from the state. */
function dotBody(x: Fitted, it: BoardItem, design: "flipDot" | "discWall", m: Materials, stuck: boolean[] | undefined): Body {
  const { cols, rows } = boardGrid(it);
  const { w: W, h: H } = boardSpan(it, 1); // drawn at the design's size: makeBoard scales the whole body
  const dim = BOARD_DIMS[design];
  const group = new THREE.Group();
  const plateZ = dim.housing - 0.02; // the black plate the dots sit on; the frame stands 0.02 m proud of it
  // the plate fills the frame's opening and runs 2 mm under its bars, so no two faces lie in one plane
  const slab = new THREE.Mesh(new THREE.BoxGeometry(W - 2 * dim.margin + 0.004, H - 2 * dim.margin + 0.004, plateZ), m.plate);
  slab.position.z = plateZ / 2;
  group.add(slab, instances(unitBox(), m.trim, frameBars(W, H, dim.margin, dim.housing)));

  const flip = design === "flipDot";
  const ink = flip ? { on: [0.96, 0.8, 0.03] as RGB, off: [0.014, 0.014, 0.016] as RGB } : { on: brightest(x.c.accent), off: [0.02, 0.02, 0.022] as RGB };
  const isOn = normalGeometry.z.lessThan(-0.5).select(float(1), float(0)); // the back of the disc is its lit side
  const paint = x.fitted({ color: ink.off, roughness: flip ? 0.42 : 0.34, metalness: 0, elementMask: true,
    albedoNode: rgb(ink.off).add(rgb(ink.on).sub(rgb(ink.off)).mul(isOn)) });
  const radius = dim.d / 2, thick = flip ? 0.0016 : 0.0022, zDisc = plateZ + (flip ? 0.0065 : 0.0075);
  const geometry = new THREE.CylinderGeometry(radius, radius, thick, 28).rotateX(Math.PI / 2); // axis along z; +z is the dark side
  const cup = new THREE.CylinderGeometry(radius * 1.12, radius * 1.12, flip ? 0.008 : 0.01, 22, 1, true).rotateX(Math.PI / 2);
  const cx = (c: number) => (c - cols / 2 + 0.5) * dim.px, cy = (r: number) => (rows / 2 - r - 0.5) * dim.py;
  const spots: THREE.Vector3[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) spots.push(V(cx(c), cy(r), zDisc));
  const cupMaterial = x.fitted({ color: [0.01, 0.01, 0.011], roughness: 0.8, metalness: 0, elementMask: true });
  cupMaterial.side = THREE.DoubleSide;
  group.add(instances(cup, cupMaterial, spots.map(p => place(V(p.x, p.y, plateZ + (flip ? 0.004 : 0.005))))));
  const discs = instances(geometry, paint, spots.map(p => place(p)), true);
  discs.name = "discs";
  group.add(discs);

  // a vertical pin for the small dots, a horizontal one for the big discs
  const axis = flip ? V(0, 1, 0) : V(1, 0, 0);
  const turn = new THREE.Quaternion();
  const last = new Float32Array(spots.length).fill(NaN);
  const state: BoardState = { seed: x.seed, stuck };
  const matrices = discs.instanceMatrix.array as Float32Array;
  const m4 = new THREE.Matrix4();
  return {
    group, capM: boardLayout(it).glyphRows * dim.py,
    step: t => {
      let changed = false;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const i = r * cols + c, v = boardCell(it, c, r, t, state);
        if (v === last[i]) continue;
        last[i] = v;
        turn.setFromAxisAngle(axis, Math.PI * v);
        m4.compose(spots[i], turn, ONE).toArray(matrices, i * 16);
        changed = true;
      }
      if (changed) discs.instanceMatrix.needsUpdate = true;
    },
  };
}

// ------------------------------------------------------------------------------------------------ split flap
const ATLAS = { columns: 8, rows: 6, cell: [80, 120] as const };
const FLAP_INK: RGB = [0.95, 0.77, 0.14]; // the print on the flaps: the amber of a station board
const FLAP_FACE: RGB = [0.028, 0.028, 0.031];
const FLAP_THICK = 0.0012;

/** The flaps' characters on one canvas, a cell each, the glyph in amber on the black flap. */
function flapAtlas(x: Fitted) {
  const [cw, ch] = ATLAS.cell;
  const { canvas, ctx, tex } = canvasTex(ATLAS.columns * cw, ATLAS.rows * ch, x.e.renderer);
  ctx.fillStyle = css(FLAP_FACE);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = css(FLAP_INK);
  // Capitals as tall as a flap's print goes (FLAP_CAP of the flap), narrowed to sit in the cell as flap letters do.
  ctx.font = font(x.head, 100);
  const ascent = ctx.measureText("H").actualBoundingBoxAscent || 70;
  const size = 100 * (ch * (FLAP_CAP / FLAP_HEIGHT)) / ascent;
  ctx.font = font(x.head, size);
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  [...FLAP_ALPHABET].forEach((c, i) => {
    if (c === " ") return;
    const left = (i % ATLAS.columns) * cw, top = Math.floor(i / ATLAS.columns) * ch;
    const squeeze = Math.min(0.82, (cw * 0.84) / Math.max(1, ctx.measureText(c).width));
    ctx.save();
    ctx.translate(left + cw / 2, top + ch / 2 + (ch * FLAP_CAP / FLAP_HEIGHT) / 2);
    ctx.scale(squeeze, 1);
    ctx.fillText(c, 0, 0);
    ctx.restore();
  });
  tex.needsUpdate = true;
  return tex;
}

/** A flap with a printed front and back, hinged at its lower edge: the front shows the top half of a character, the back the bottom half of another, set so it reads upright once it has fallen. */
function flapGeometry(w: number, hh: number) {
  const g = new THREE.BufferGeometry();
  const t = FLAP_THICK / 2;
  const xs = [-w / 2, w / 2, w / 2, -w / 2], ys = [0, 0, hh, hh];
  g.setAttribute("position", new THREE.Float32BufferAttribute([...xs.flatMap((px, i) => [px, ys[i], t]), ...xs.flatMap((px, i) => [px, ys[i], -t])], 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute([...Array(4).fill([0, 0, 1]).flat(), ...Array(4).fill([0, 0, -1]).flat()], 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 0, 0, 0], 2));
  g.setIndex([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6]);
  return g;
}

function flapBody(x: Fitted, it: BoardItem, m: Materials, stuck: boolean[] | undefined): Body {
  const { cols, rows } = boardGrid(it);
  const { w: W, h: H } = boardSpan(it, 1); // drawn at the design's size: makeBoard scales the whole body
  const dim = BOARD_DIMS.splitFlap;
  const hh = FLAP_HEIGHT / 2, back = 0.03, zH = 0.05; // half a flap; the back plate's depth; the hinge's depth
  const group = new THREE.Group();
  const plate = new THREE.Mesh(new THREE.BoxGeometry(W - 2 * dim.margin + 0.004, H - 2 * dim.margin + 0.004, back), m.plate);
  plate.position.z = back / 2;
  group.add(plate, instances(unitBox(), m.trim, frameBars(W, H, dim.margin, dim.housing)));
  const cx = (c: number) => (c - cols / 2 + 0.5) * dim.px, cy = (r: number) => (rows / 2 - r - 0.5) * dim.py;
  // the rails between the rows and the thin plates between the modules, standing from the back plate to the lip
  const reach = dim.housing - back - 0.012;
  const rails: THREE.Matrix4[] = [], dividers: THREE.Matrix4[] = [];
  for (let r = 1; r < rows; r++) rails.push(place(V(0, (rows / 2 - r) * dim.py, back + reach / 2), V(W - 2 * dim.margin, 0.01, reach)));
  for (let r = 0; r < rows; r++) for (let c = 1; c < cols; c++) {
    dividers.push(place(V((c - cols / 2) * dim.px, cy(r), back + reach / 2), V(0.003, dim.py - 0.01, reach)));
  }
  // one row of flaps has no rails between rows: no empty mesh for them
  group.add(...(rails.length ? [instances(unitBox(), m.trim, rails)] : []), instances(unitBox(), m.case, dividers));
  const spots: [number, number][] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) spots.push([cx(c), cy(r)]);
  const spindles = instances(unitRod().rotateZ(Math.PI / 2), m.steel,
    spots.map(([px, py]) => place(V(px, py, zH), V(dim.d * 0.98, 0.0022, 0.0022))));
  group.add(spindles);

  // the three flaps of every module, each reading its character from the atlas by an index per instance
  const atlas = flapAtlas(x);
  const indexOf = (c: string) => FLAP_ALPHABET.indexOf(c);
  const n = spots.length;
  const attr = () => new THREE.InstancedBufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage);
  const upperIdx = attr(), lowerIdx = attr(), frontIdx = attr(), backIdx = attr();
  const sample = (index: THREE.Node<"float">, local: THREE.Node<"float">) => {
    const column = mod(index, ATLAS.columns), line = floor(index.div(ATLAS.columns));
    const u = column.add(uv().x).div(ATLAS.columns);
    const v = float(1).sub(line.add(float(1).sub(local)).div(ATLAS.rows));
    return texture(atlas, vec2(u, v)).rgb;
  };
  const flapMaterial = (index: THREE.Node<"float">, local: THREE.Node<"float">) =>
    x.fitted({ color: [1, 1, 1], roughness: 0.38, metalness: 0, albedoNode: sample(index, local), elementMask: true });
  const top = (y: THREE.Node<"float">) => y.mul(0.5).add(0.5); // the top half of a cell: v 0.5 to 1
  const bottom = (y: THREE.Node<"float">) => y.mul(0.5);
  const idx = (a: THREE.InstancedBufferAttribute) => instancedDynamicBufferAttribute(a, "float") as unknown as THREE.Node<"float">;
  const upperGeometry = new THREE.PlaneGeometry(dim.d, hh).translate(0, hh / 2, 0);
  const lowerGeometry = new THREE.PlaneGeometry(dim.d, hh).translate(0, -hh / 2, 0);
  const flapG = flapGeometry(dim.d, hh);
  const upper = instances(upperGeometry, flapMaterial(idx(upperIdx), top(uv().y)), spots.map(([px, py]) => place(V(px, py, zH - 0.002))), false);
  const lower = instances(lowerGeometry, flapMaterial(idx(lowerIdx), bottom(uv().y)), spots.map(([px, py]) => place(V(px, py, zH - 0.002))), false);
  const isBack = normalGeometry.z.lessThan(0);
  const falling = instances(flapG, flapMaterial(isBack.select(idx(backIdx), idx(frontIdx)), isBack.select(bottom(uv().y), top(uv().y))),
    spots.map(([px, py]) => place(V(px, py, zH + 0.0006), V(0, 0, 0))), true);
  Object.assign(upper.userData, { index: [upperIdx] });
  Object.assign(lower.userData, { index: [lowerIdx] });
  Object.assign(falling.userData, { index: [frontIdx, backIdx] }); // the characters each reads, per module (the tests look here)
  group.add(upper, lower, falling);

  const state: BoardState = { seed: x.seed, stuck };
  const hinge = new THREE.Quaternion();
  const m4 = new THREE.Matrix4();
  const flapMatrices = falling.instanceMatrix.array as Float32Array;
  const still = new THREE.Matrix4().makeScale(0, 0, 0);
  return {
    group, capM: FLAP_CAP,
    step: t => {
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const i = r * cols + c, pose = flapPose(it, c, r, t, state);
        upperIdx.setX(i, indexOf(pose.next));
        lowerIdx.setX(i, indexOf(pose.shown));
        frontIdx.setX(i, indexOf(pose.shown));
        backIdx.setX(i, indexOf(pose.next));
        if (pose.fall > 0) {
          hinge.setFromAxisAngle(V(1, 0, 0), Math.PI * pose.fall * pose.fall); // it falls toward the walker, quickening
          m4.compose(V(spots[i][0], spots[i][1], zH + 0.0006), hinge, ONE).toArray(flapMatrices, i * 16);
        } else still.toArray(flapMatrices, i * 16);
      }
      for (const a of [upperIdx, lowerIdx, frontIdx, backIdx]) a.needsUpdate = true;
      falling.instanceMatrix.needsUpdate = true;
    },
  };
}

// ------------------------------------------------------------------------------------------------ the mounts
/** Rails on the wall and the bolts through them: they carry the housing's back `mount` meters off the wall plane. */
function wallMount(design: BoardDesign, W: number, H: number, m: Materials) {
  const group = new THREE.Group();
  const depth = BOARD_DIMS[design].mount;
  const rails: THREE.Matrix4[] = [];
  if (design === "discWall") {
    const count = Math.max(3, Math.ceil(W / 0.8));
    for (let k = 0; k < count; k++) rails.push(place(V((-0.5 + (k + 0.5) / count) * (W - 0.2), 0, depth / 2), V(0.05, H * 0.94, depth)));
  } else for (const s of [-1, 1]) rails.push(place(V(0, s * H * 0.28, depth / 2), V(W * 0.84, 0.05, depth)));
  group.add(instances(unitBox(), m.steel, rails));
  const bolts = rails.flatMap(r => {
    const p = V(0, 0, 0).setFromMatrixPosition(r), s = V(0, 0, 0).setFromMatrixScale(r);
    const ends = s.y > s.x ? [-0.45, 0.45].map(k => V(p.x, p.y + k * s.y, depth)) : [-0.45, 0.45].map(k => V(p.x + k * s.x, p.y, depth));
    return ends.map(e => place(e, V(0.012, 0.012, 0.006), new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), Math.PI / 2)));
  });
  group.add(instances(new THREE.CylinderGeometry(1, 1, 1, 12), m.steel, bolts));
  return group;
}

/** Rods from the structure overhead to brackets on the housing's top, the housing leaning `tilt` radians about the top edge's middle. */
function hangMount(W: number, rodLength: number, tilt: number, m: Materials) {
  const group = new THREE.Group();
  const spread = Math.min(0.4 * W, W / 2 - 0.06);
  const xs = W > 2.4 ? [-spread, 0, spread] : [-spread, spread];
  const tops = xs.map(px => V(px, rodLength, 0));
  const bottoms = xs.map(px => V(px * Math.cos(tilt), px * Math.sin(tilt), 0));
  const rods = tops.map((top, i) => {
    const dir = bottoms[i].clone().sub(top), length = dir.length();
    return place(top.clone().add(bottoms[i]).multiplyScalar(0.5), V(0.007, length, 0.007), new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), dir.normalize()));
  });
  group.add(instances(unitRod(), m.steel, rods));
  const flange = new THREE.CylinderGeometry(1, 1, 1, 18);
  group.add(instances(flange, m.steel, tops.map(p => place(p.clone().add(V(0, 0.006, 0)), V(0.045, 0.012, 0.045)))));
  return { group, xs };
}

// ------------------------------------------------------------------------------------------------ build
export function makeBoard(x: Ctx, it: BoardItem): Built {
  const design = designOf(it).id as BoardDesign;
  boardCheck(it);
  if (!x.fitted) throw new Error(`graphic "${it.name}" (board) requires scan fitting`);
  const fitted = { ...x, fitted: x.fitted };
  const layout = boardLayout(it);
  const span = boardSpan(it);
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const cells = layout.cols * layout.rows;
  const stuck = x.deadBulbSeed === undefined ? undefined : deadMask(x.deadBulbSeed, cells);
  const metal = (color: RGB, roughness: number, metalness: number) => fitted.fitted({ color, roughness, metalness });
  const m: Materials = {
    case: metal([0.045, 0.047, 0.05], 0.5, 0.6), plate: metal([0.012, 0.012, 0.014], 0.86, 0), trim: metal([0.07, 0.072, 0.078], 0.34, 0.8),
    steel: metal([0.42, 0.43, 0.45], 0.4, 0.85),
  };
  const body = design === "splitFlap" ? flapBody(fitted, it, m, stuck) : dotBody(fitted, it, design, m, stuck);
  const scale = boardScale(it);
  body.group.scale.setScalar(scale); // cells and housing grow together; the mount and the rods are made at the board's size
  const root = it.mount === "wall" ? faceGroup(world(it.at.u, it.at.v, it.at.y), { u: it.at.u + it.normal.u, v: it.at.v + it.normal.v })
    : faceGroup(world(it.at.u, it.at.v, it.at.y), it.faceToward);
  if (it.mount === "wall") {
    body.group.position.z = BOARD_DIMS[design].mount;
    root.add(wallMount(design, span.w, span.h, m), body.group);
  } else {
    const random = rng(x.seed + 7);
    const lean = (0.5 + 0.5 * random()) * (random() < 0.5 ? -1 : 1) * 2 * Math.PI / 180; // up to 2 degrees off true
    const tilt = treatments.includes("neglected") ? lean : 0;
    const swing = new THREE.Group();
    swing.rotation.z = tilt;
    body.group.position.set(0, -span.h / 2, -span.depth / 2);
    swing.add(body.group);
    const { group: rods, xs } = hangMount(span.w, it.hangTo - it.at.y, tilt, m);
    // the brackets: a plate on the housing's top for each rod
    swing.add(instances(unitBox(), m.steel, xs.map(px => place(V(px, 0.006, 0), V(0.06, 0.012, 0.05)))));
    root.add(rods, swing);
  }
  x.e.scene.add(root);

  let draws = 0;
  root.traverse(o => { if (o instanceof THREE.Mesh) draws++; });
  const stuckCount = stuck?.filter(Boolean).length ?? 0;
  return {
    objects: [root],
    metrics: `board "${it.name}" ${design} ${layout.cols}x${layout.rows}, ${span.w.toFixed(2)}x${span.h.toFixed(2)} m, ${it.mount}, `
      + `${layout.shape ? `shape ${layout.shape}` : `capitals ${(body.capM * scale).toFixed(3)} m`}${scale === 1 ? "" : ` (scale ${scale})`}, ${draws} draws, ${stuckCount} dead`,
    step: s => body.step(it.t0 + s),
  };
}
