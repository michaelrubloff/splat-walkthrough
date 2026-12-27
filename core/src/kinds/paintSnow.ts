import { Splats } from "@sparkjsdev/radix/core";
import { Vector3, type BufferGeometry, type Mesh } from "three/webgpu";
import type { PlaceObject } from "../phone.ts";
import { paintBurialWeight, snowBins } from "../snowDepth.ts";

type Snow = Extract<PlaceObject, { kind: "added" }>;
type Sample = { x: number; y: number; z: number; rise: number; opacity: number };

// snowbuild's 5 cm grid starts on whole world meters. Both the jittered
// coarse splats and the finer track samples stay in their owning cells.
function burialWeights(geometry: BufferGeometry, snow: Snow, bins: number[]) {
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!;
  const cell = (m: number) => Math.floor(m * 20);
  const x0 = cell(min.x), x1 = cell(max.x), z0 = cell(min.z), z1 = cell(max.z);
  const key = (x: number, z: number) => (cell(z) - z0) * (x1 - x0 + 1) + cell(x) - x0;
  const cells = new Map<number, Sample[]>();
  const { bundle } = Splats.get(snow.data);
  const splat = Splats.makeExtSplat();
  const p = new Vector3();
  let row = 0;
  for (const [mm, count] of bins.entries()) {
    const end = row + count;
    for (; row < end; row++) {
      Splats.loadCenter(bundle, row, p);
      p.applyMatrix4(snow.matrix);
      if (cell(p.x) < x0 || cell(p.x) > x1 || cell(p.z) < z0 || cell(p.z) > z1) continue;
      const k = key(p.x, p.z), list = cells.get(k) ?? [];
      const { opacity } = Splats.load(bundle, row, splat);
      list.push({ x: p.x, y: p.y, z: p.z, rise: mm / 1000, opacity });
      cells.set(k, list);
    }
  }
  if (!cells.size) return;
  const pos = geometry.getAttribute("position"), index = geometry.index!;
  const weights = new Float32Array(index.count / 3).fill(Infinity);
  const corner = new Vector3();
  for (let i = 0; i < index.count; i += 3) {
    p.setScalar(0);
    for (let j = i; j < i + 3; j++) p.add(corner.fromBufferAttribute(pos, index.getX(j)));
    p.divideScalar(3);
    const samples = cells.get(key(p.x, p.z));
    if (!samples) continue; // Includes --dry and indoor holes, even in the middle of a glyph.
    let nearest = Infinity;
    for (const s of samples) {
      const threshold = paintBurialWeight(s.y - p.y, s.rise, s.opacity, (i / 3 * .618033989) % 1);
      if (threshold === undefined) continue;
      const distance = (s.x - p.x) ** 2 + (s.z - p.z) ** 2;
      if (distance >= nearest) continue;
      nearest = distance;
      weights[i / 3] = threshold;
    }
  }
  return weights;
}

/** Omit buried triangles from both solid depth and the contact-shadow moments.
 * Read the actual draw weight after FX update, including backward seeks and cue swaps. */
export function coverPaint(mesh: Mesh, layer?: PlaceObject[]) {
  const snow = layer?.find((o): o is Snow => o.kind === "added" && o.source?.name === "snow.ply");
  if (!snow) return;
  const bins = snowBins(snow.data.meta.comments, snow.data.count);
  if (!bins) return;
  const geometry = mesh.geometry, index = geometry.index!;
  const weights = burialWeights(geometry, snow, bins);
  if (!weights?.length) return;
  const original = index.array.slice();
  let last = -1, shown = original.length;
  mesh.onBeforeRender = () => {
    const weight = snow.visible ? (snow.snowWeight?.current ?? 1) : 0;
    if (weight === last) return;
    last = weight;
    let count = 0;
    for (let i = 0; i < weights.length; i++) {
      if (weight > weights[i]) continue;
      for (let j = 0; j < 3; j++) index.array[count++] = original[3 * i + j];
    }
    geometry.setDrawRange(0, count);
    // Visibility is monotone in weight. Equal counts mean the same triangles.
    if (count !== shown) index.needsUpdate = true;
    shown = count;
  };
  // Lights use frame time, before FX sets visibility and the draw weight at mid-readout.
  return (t: number) => {
    const weight = snow.snowWeight?.at(t) ?? (snow.visible ? 1 : 0);
    if (weight === last) return shown / original.length;
    let visible = 0;
    for (const threshold of weights) if (weight <= threshold) visible++;
    return visible / weights.length;
  };
}
