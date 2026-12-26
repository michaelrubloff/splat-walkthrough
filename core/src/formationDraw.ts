/**
 * Draws the graphics made of splats (src/formation.ts): copies of the scan's own splats, read through an index list, each
 * moved from its place in the scan to its point of the figure and back. While they are away the scan is drawn without
 * them (withoutSplats), unless the graphic says `keep`. The points are in a texture that src/gfx.ts fills
 * once the film's font has loaded. The engine keeps this, so a live swap of the film's effects keeps points and splats.
 */
import { DataTexture, FloatType, Matrix4, RedFormat, RGBAFormat, UnsignedByteType, Vector3, type WebGPURenderer } from "three/webgpu";
import { GpuSplats, SplatGenerator, TSL, type AnySplatGenerator, type AnySplatObject, type TslNode } from "@sparkjsdev/radix";
import { Splats } from "@sparkjsdev/radix/core";
import { FLIGHT, figureKey, formState, pickSplats, pointsFromMask, pointTable } from "./formation.ts";
import type { Figure } from "./gfxPlan.ts";
import type { PlaceObject } from "./phone.ts";
import { fxWindow, type FxItem } from "./track.ts";

const { float, ivec2, mat4, mix, textureLoad, uint, uniform, vec3, vec4 } = TSL;
type FormationItem = Extract<FxItem, { kind: "formation" }>;
type Capture = Extract<PlaceObject, { kind: "capture" }>;
export type Mask = { mask: Uint8Array; w: number; h: number };
export type Raster = (figure: Figure, w: number, h: number) => Mask;

const FAINT = 0.3; // a splat with less opacity than this would not be seen in a letter

/** src/formation.ts progress is this shader's twin. */
export function progressNode(out: TslNode, back: TslNode, turn: TslNode): TslNode {
  const leg = (k: TslNode, after: TslNode) => {
    const x = k.sub(after.mul(1 - FLIGHT)).div(FLIGHT).clamp(0, 1);
    return x.mul(x).mul(float(3).sub(x.mul(2)));
  };
  return leg(out, turn).mul(leg(back, turn.oneMinus()).oneMinus());
}

/** The stored indexes of the splats a formation is made of (pickSplats), chosen where they rest in the scan. */
export function sourceSplats(it: FormationItem, { data, leaves, matrix }: Pick<Capture, "data" | "leaves" | "matrix">): Uint32Array {
  const { bundle } = Splats.get(data);
  const decode = Splats.decoder(bundle), row = Splats.makeExtSplat(), p = new Vector3();
  const center = new Vector3().fromArray(it.source.center).applyMatrix4(new Matrix4().copy(matrix).invert());
  const radius2 = (it.source.radius / matrix.getMaxScaleOnAxis()) ** 2;
  const inSource = (i: number) => {
    Splats.loadCenter(bundle, i, p);
    return p.distanceToSquared(center) <= radius2 && decode(i, row).opacity >= FAINT;
  };
  try {
    return pickSplats(leaves?.length ?? data.count, inSource, it.count, it.seed, leaves);
  } catch (error) {
    throw new Error(`graphic "${it.name}": ${(error as Error).message}`);
  }
}

const TABLE_WIDTH = 4096;
/** One byte for each of a scan's `count` stored splats, 255 for the listed ones: made from the list that flies, so the
 * splats that leave the scan and the ones drawn in the figure are the same by construction. */
export function splatTable(count: number, list: Uint32Array): DataTexture {
  const height = Math.max(1, Math.ceil(count / TABLE_WIDTH)), data = new Uint8Array(TABLE_WIDTH * height);
  for (const i of list) data[i] = 255;
  const texture = new DataTexture(data, TABLE_WIDTH, height, RedFormat, UnsignedByteType);
  texture.needsUpdate = true;
  return texture;
}

/** The scan without the splats of the tables. Read in the form the scan is read in, so what stays is what it was. */
export function withoutSplats(source: AnySplatObject, tables: DataTexture[]): AnySplatObject {
  const read = source.generator;
  const drop = <T extends { get(field: "index" | "opacity"): TslNode }>(splat: T): T => {
    const stored = uint(splat.get("index")).toVar();
    const at = ivec2(stored.mod(TABLE_WIDTH), stored.div(TABLE_WIDTH));
    const away = tables.map(table => textureLoad(table, at, 0).r).reduce((a, b) => a.max(b));
    splat.get("opacity").assign(away.greaterThan(0.5).select(float(0), splat.get("opacity")));
    return splat;
  };
  return { ...source, generator: read.generateCovSplat
    ? { bind: read.bind, generateCovSplat: (i: TslNode, context = SplatGenerator.context) => drop(GpuSplats.covSplatOf(read, i, context).toVar()) }
    : { bind: read.bind, generateSplat: (i: TslNode, context = SplatGenerator.context) => drop(GpuSplats.splatOf(read, i, context).toVar()) },
  } as AnySplatObject;
}

export type Formations = ReturnType<typeof createFormations>;
export function createFormations(renderer: WebGPURenderer) {
  type Points = { it: FormationItem; texture: DataTexture; data: Float32Array; width: number; filled: boolean };
  type Source = { indices: ReturnType<typeof SplatGenerator.indices>; list: Uint32Array; table?: DataTexture };
  const points = new Map<string, Points>(), sources = new Map<string, Source>();
  let raster: Raster | undefined;

  function fillOne(slot: Points) {
    const { it } = slot;
    try {
      const { mask, w, h } = raster!(it.figure, it.w, it.h);
      slot.data.set(pointTable(it.design, pointsFromMask(mask, w, h, it.count, it.seed), it.seed));
    } catch (error) {
      throw new Error(`graphic "${it.name}": ${(error as Error).message}`);
    }
    slot.texture.needsUpdate = slot.filled = true;
  }
  function pointsFor(it: FormationItem): Points {
    const key = JSON.stringify([it.name, figureKey(it.figure), it.w, it.h, it.count, it.design, it.seed]);
    let slot = points.get(key);
    if (!slot) {
      const width = Math.ceil(Math.sqrt(it.count)), height = Math.ceil(it.count / width);
      const data = new Float32Array(4 * width * height);
      slot = { it, data, width, filled: false, texture: new DataTexture(data, width, height, RGBAFormat, FloatType) };
      points.set(key, slot);
      if (raster) fillOne(slot);
    }
    return slot;
  }
  function splatsFor(it: FormationItem, capture: Capture) {
    const key = JSON.stringify([it.place, it.source, it.count, it.seed]);
    let source = sources.get(key);
    if (!source) {
      const list = sourceSplats(it, capture);
      sources.set(key, source = { list, indices: SplatGenerator.indices(renderer, list) });
    }
    return source;
  }

  return {
    /** False while the film's graphics are switched off. */
    visible: true,
    /** Draw every figure and place its points: src/gfx.ts, once the fonts and the logos are loaded. */
    fill(draw: Raster) {
      raster = draw;
      for (const slot of points.values()) fillOne(slot);
    },
    /**
     * The splats to draw for a formation, `reader` giving each at rest, the update that says whether to draw them, and
     * the table of the ones the scan gives up meanwhile (none when it keeps them).
     */
    draw(it: FormationItem, capture: Capture, reader: AnySplatGenerator): { object: AnySplatObject; update(t: number): boolean; taken?: DataTexture } {
      const slot = pointsFor(it), { width, texture } = slot;
      const out = uniform(0), back = uniform(0);
      const world = mat4(capture.matrix), local = mat4(capture.matrix.clone().invert());
      const middle = vec3(...it.center), right = vec3(...it.right);
      // Splats from a wall are far wider than a letter's stroke: in the figure none is wider than the points are apart.
      const widest = Math.sqrt(it.w * it.h / it.count) / capture.matrix.getMaxScaleOnAxis();
      const generator = {
        bind: reader.bind,
        generateSplat(i: TslNode, context = SplatGenerator.context) {
          const splat = GpuSplats.splatOf(reader, i, context).toVar();
          const slotIndex = uint(i);
          const point = textureLoad(texture, ivec2(slotIndex.mod(width), slotIndex.div(width)), 0).toVar();
          const k = progressNode(out, back, point.z).toVar();
          const from = world.mul(vec4(splat.get("center"), 1)).xyz;
          const to = middle.add(right.mul(point.x.mul(it.w))).add(vec3(0, point.y.mul(it.h), 0));
          splat.get("center").addAssign(local.mul(vec4(to.sub(from).mul(k), 0)).xyz);
          const scales = splat.get("scales");
          splat.get("scales").assign(mix(scales, scales.min(widest), k));
          return splat;
        },
      };
      const [start, end] = fxWindow(it), source = splatsFor(it, capture);
      const taken = it.keep ? undefined : source.table ??= splatTable(capture.data.count, source.list);
      return {
        object: { generator, data: { splats: capture.arrays, indices: source.indices }, count: it.count, matrixWorld: capture.matrix } as AnySplatObject,
        taken,
        update: t => {
          const state = formState(it.design, t - it.t0, it.until - it.t0);
          out.value = state.out;
          back.value = state.back;
          return this.visible && slot.filled && t > start && t < end;
        },
      };
    },
    dispose() {
      for (const { texture } of points.values()) texture.dispose();
      for (const { indices, table } of sources.values()) { indices.dispose(); table?.dispose(); }
      points.clear();
      sources.clear();
    },
  };
}
