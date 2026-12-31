/** A local finish is tied to one complete PLY, including rows discarded by survey.
 * The fixed-view editor has an extra screen-space edge control, never a moving mask. */
export type Finish = { color: string; strength: number; brightness: number; highlights: number };
export type Repaint = {
  version: 1; id: string; mask: string; place: number;
  vertices: number; bytes: number; chunks: string[]; rows: number[]; binding: string; paint: Finish;
};
export const CHUNK_BYTES = 4 * 1024 * 1024;

const unit = (v: number) => Math.min(1, Math.max(0, v));
const luma = (r: number, g: number, b: number) => .2126*r + .7152*g + .0722*b;

export function colorTransform(p: Finish) {
  const [r,g,b] = [1,3,5].map(i => parseInt(p.color.slice(i,i+2), 16)/255);
  const key = luma(r,g,b), dr = r-key, dg = g-key, db = b-key;
  const peak = Math.max(dr,dg,db,1e-9), trough = Math.max(-dr,-dg,-db,1e-9);
  // Return a change in the input units. A selected layer can be premultiplied
  // (scale = visible alpha in byte units) or one linear row (scale = 1).
  return (r: number, g: number, b: number, scale = 1, edge = 1) => {
    const y = luma(r,g,b)/scale, t = unit((y-.68)/.30);
    const keep = 1 - (p.highlights/100)*(t*t*(3-2*t));
    const light = unit(y*(1 + p.brightness/100*keep));
    const chroma = Math.min(1, light/trough, (1-light)/peak);
    const mix = p.strength/100*edge*keep;
    return [mix*(scale*(light+dr*chroma)-r), mix*(scale*(light+dg*chroma)-g), mix*(scale*(light+db*chroma)-b)];
  };
}

export function checkRepaint(item: unknown): asserts item is Repaint {
  const r = item as Repaint;
  const keys = (x: unknown, fields: string) => !!x && typeof x === "object" && !Array.isArray(x) &&
    Object.keys(x).sort().join(",") === fields;
  const hex = (x: string) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
  const count = (v: number, max: number) => Number.isInteger(v) && v >= 0 && v <= max;
  if (!keys(r, "binding,bytes,chunks,id,mask,paint,place,rows,version,vertices") || r.version !== 1 ||
    typeof r.id !== "string" || !/^[a-z0-9-]{1,160}$/.test(r.id) || !hex(r.mask) || !hex(r.binding) ||
    !count(r.place, 255) || !count(r.vertices, 0xffffffff) || !count(r.bytes, Number.MAX_SAFE_INTEGER) || !r.bytes ||
    !Array.isArray(r.chunks) || r.chunks.length !== Math.ceil(r.bytes / CHUNK_BYTES) || !r.chunks.every(hex) ||
    !Array.isArray(r.rows) || !r.rows.length || r.rows.length > 100000 ||
    !r.rows.every((v,i) => count(v, r.vertices-1) && (i === 0 || v > r.rows[i-1]))) {
    throw Error("Invalid repaint source, mask or PLY row order.");
  }
  const p = r.paint;
  if (!keys(p,"brightness,color,highlights,strength") || typeof p.color !== "string" ||
    !/^#[0-9a-f]{6}$/i.test(p.color) || !count(p.strength,100) || !count(p.highlights,100) ||
    !Number.isInteger(p.brightness) || Math.abs(p.brightness) > 50) throw Error("Invalid repaint finish.");
}

/** Stable across the Python exporter, Node look reader and browser loader. */
export function rowIdentity(r: Repaint) {
  return JSON.stringify([r.version,r.id,r.mask,r.place,r.vertices,r.bytes,r.chunks,r.rows]);
}

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, n => n.toString(16).padStart(2,"0")).join("");
}

/** Verify the bytes that will be decoded, even on a stale local URL. One bounded
 * buffer at a time. A truncated, appended or replaced source never reaches the GPU. */
export function verifiedSource(source: ReadableStream<Uint8Array>, r: Repaint) {
  checkRepaint(r);
  const block = new Uint8Array(Math.min(CHUNK_BYTES, r.bytes));
  let used = 0, seen = 0, index = 0;
  const changed = () => Error("Repaint source changed. Rebuild the inventory and export the selection again.");
  return source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    async start() {
      if (await sha256(new TextEncoder().encode(rowIdentity(r)) as Uint8Array<ArrayBuffer>) !== r.binding) throw changed();
    },
    async transform(chunk, controller) {
      if (seen + chunk.length > r.bytes) throw changed();
      for (let i = 0; i < chunk.length;) {
        const take = Math.min(block.length - used, chunk.length - i);
        block.set(chunk.subarray(i, i + take), used);
        i += take; used += take; seen += take;
        if (used === block.length || seen === r.bytes) {
          const bytes = block.slice(0, used);
          if (await sha256(bytes) !== r.chunks[index++]) throw changed();
          controller.enqueue(bytes);
          used = 0;
        }
      }
    },
    flush() { if (seen !== r.bytes || index !== r.chunks.length) throw changed(); },
  }));
}
