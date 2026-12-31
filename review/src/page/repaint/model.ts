/** Local Review layers. One 3D selection, several depth-composited views.
 * Opaque RGB planes avoid browser alpha premultiplication on decode. */
import { colorTransform, type Finish } from "../../../../core/src/repaint.ts";
export type View = { title: string; width: number; height: number; bands?: 5; png: string };
export type Subject = { id: string; name: string; place: string; words: string[]; mask: string; views: View[] };
export type Study = { format: "splat-repaint"; version: 1; objects: Subject[] };
export type Paint = Finish & { edge: number };
export const initial: Paint = { color: "#1386ca", strength: 90, brightness: 0, highlights: 80, edge: 100 };
export const maxBytes = 64 * 1024 * 1024;
export type Mode = "original" | "selection" | "paint" | "check";
export type Layer = {
  original: Uint8ClampedArray;
  // Only pixels with some visible membership need work when moving a slider.
  members: Uint32Array;
  selected: Uint8ClampedArray;
  bands?: Uint8ClampedArray[];
  specks: Uint8Array;
  width: number;
  height: number;
};

function valid(ok: unknown, why: string): asserts ok {
  if (!ok) throw Error(why);
}
const label = (s: unknown) => typeof s === "string" && s.trim().length > 0 && s.length <= 160 && !/[\u0000-\u001f]/.test(s);
const keys = (x: unknown, names: string) => x && typeof x === "object" && Object.keys(x).sort().join() === names;

export function study(data: unknown): Study {
  const d = data as Study;
  valid(keys(d, "format,objects,version") && d.format === "splat-repaint" && d.version === 1 &&
    Array.isArray(d.objects) && d.objects.length >= 1 && d.objects.length <= 12, "Choose a version 1 .repaint study.");
  const seen = new Set<string>();
  let count = 0;
  for (const obj of d.objects) {
    valid(keys(obj, "id,mask,name,place,views,words") && label(obj.id) && /^[a-z0-9-]+$/.test(obj.id) && !seen.has(obj.id)
      && label(obj.name) && label(obj.place) && typeof obj.mask === "string" && /^[0-9a-f]{64}$/.test(obj.mask)
      && Array.isArray(obj.words) && obj.words.length <= 50 && obj.words.every(label)
      && Array.isArray(obj.views) && obj.views.length > 0, "Check the study objects and their mask identities.");
    seen.add(obj.id);
    for (const v of obj.views) {
      valid(++count <= 32 && (keys(v, "height,png,title,width") || (keys(v,"bands,height,png,title,width") && v.bands===5)) && label(v.title) &&
        Number.isInteger(v.width) && v.width >= 1 && v.width <= 1280 &&
        Number.isInteger(v.height) && v.height >= 1 && v.height <= 960 &&
        typeof v.png === "string" && v.png.length >= 60 && v.png.length <= 16 * 1024 * 1024 &&
        v.png.length % 4 === 0 && !/[^a-z0-9+/=]/i.test(v.png), "Invalid study image.");
      const bytes = Uint8Array.from(atob(v.png.slice(0, 44)), c => c.charCodeAt(0));
      const header = new DataView(bytes.buffer);
      valid(header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a &&
        header.getUint32(8) === 13 && header.getUint32(12) === 0x49484452 &&
        header.getUint32(16) === 3*v.width && header.getUint32(20) === v.height*(1+(v.bands??0)) &&
        header.getUint16(24) === 0x0802, "Expected a three-panel RGB PNG.");
    }
  }
  return d;
}

export function preset(subject: Subject, paint: Paint) {
  return { format: "splat-repaint-look", version: 1, id: subject.id, mask: subject.mask, paint };
}

export function restore(d: Study, data: unknown): { index: number; paint: Paint } {
  const item = data as ReturnType<typeof preset>;
  valid(keys(item, "format,id,mask,paint,version") && item.format === "splat-repaint-look" && item.version === 1,
    "Choose a version 1 repaint look.");
  const index = d.objects.findIndex(o => o.id === item.id && o.mask === item.mask);
  valid(index >= 0, "The saved selection differs from this study.");
  const p = item.paint;
  valid(keys(p, "brightness,color,edge,highlights,strength") && typeof p.color === "string" && /^#[a-f0-9]{6}$/i.test(p.color)
    && [p.strength,p.highlights,p.edge].every(v => Number.isInteger(v) && v >= 0 && v <= 100)
    && Number.isInteger(p.brightness) && Math.abs(p.brightness) <= 50, "Check the look color and settings.");
  return { index, paint: { ...p } };
}

const terms = (s: string) => s.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
export function matches(d: Study, query: string): number[] {
  const wanted = terms(query);
  if (!wanted.length) return [];
  const exact: number[] = [], partial: number[] = [];
  d.objects.forEach((o, i) => {
    const names = [o.id, o.name, ...o.words];
    if (names.some(name => terms(name).join(" ") === wanted.join(" "))) exact.push(i);
    const all = new Set(terms([...names, o.place].join(" ")));
    if (wanted.every(w => all.has(w))) partial.push(i);
  });
  return exact.length ? exact : partial;
}

export function layers(data: Uint8ClampedArray, width: number, height: number, count = 0): Layer {
  const pixels = width * height;
  valid((count===0 || count===5) && data.length === pixels*12*(1+count), "The decoded layer dimensions changed.");
  const original = new Uint8ClampedArray(pixels*4);
  const selected = new Uint8ClampedArray(pixels*4);
  const bands = Array.from({ length: count }, () => new Uint8ClampedArray(pixels*4));
  const members: number[] = [];
  for (let y=0; y<height; y++) {
    const row = y*width*12;
    original.set(data.subarray(row, row + 4*width), y*width*4);
    for (let x=0; x<width; x++) {
      const pixel = y*width + x, i = pixel*4, j = row + 4*(width+x);
      const weight = data[j+width*4];
      if (weight === 0) continue;
      valid(data[j] <= weight && data[j+1] <= weight && data[j+2] <= weight &&
        data[j] <= original[i] && data[j+1] <= original[i+1] && data[j+2] <= original[i+2],
        "The color layer exceeds its visible contribution.");
      selected[i] = data[j]; selected[i+1] = data[j+1]; selected[i+2] = data[j+2];
      selected[i+3] = weight;
      if (count) {
        const sum = [0,0,0,0];
        for (const [k,tone] of bands.entries()) {
          const offset = (k+1)*pixels*12 + j;
          const a = data[offset+4*width];
          tone[i+3] = a; sum[3] += a;
          for (let c=0;c<3;c++) {
            const value = data[offset+c];
            valid(value<=a, "A tone exceeds its coverage.");
            tone[i+c] = value; sum[c] += value;
          }
        }
        valid(sum.every((value,k)=>Math.abs(value-selected[i+k])<=3), "Tone contributions differ from this mask.");
      }
      members.push(pixel);
    }
  }
  valid(members.length > 0, "This angle has no visible selection.");
  return { original, selected, ...(count && { bands }), members: Uint32Array.from(members), width, height,
    specks: detached(selected,members,width,height) };
}

/** Flag tiny disconnected islands of paint only when the object has a large continuous face.
 * Do this once per loaded angle. Leave the 3D mask, hit test and Original display untouched. */
function detached(layer: Uint8ClampedArray, members: number[], width: number, height: number) {
  const flags = new Uint8Array(width*height);
  const limit = Math.floor(width*height*32/750000);
  if (!limit || members.length < limit*100) return flags;
  const queue = new Uint32Array(members.length);
  let largest=0;
  for (const n of members) {
    if (layer[n*4+3] < 31 || flags[n]) continue;
    queue[0]=n; flags[n]=1;
    let count=1;
    for (let k=0; k<count; k++) {
      const next=queue[k], x=next%width, y=Math.floor(next/width);
      for (let j=Math.max(y-1,0); j<=Math.min(y+1,height-1); j++)
        for (let i=Math.max(x-1,0); i<=Math.min(x+1,width-1); i++) {
          const pos=j*width+i;
          if (!flags[pos] && layer[pos*4+3]>=31) { flags[pos]=1; queue[count++]=pos; }
        }
    }
    largest=Math.max(largest,count);
    if (count<=limit) for (let i=0;i<count;i++) flags[queue[i]]=2;
  }
  if (largest < 100*limit) flags.fill(0);
  return flags;
}

export function hit(v: Layer, x: number, y: number) {
  return x >= 0 && x < 1 && y >= 0 && y < 1 &&
    v.selected[(Math.floor(y*v.height)*v.width + Math.floor(x*v.width))*4 + 3] >= 128;
}

const unit = (v: number) => Math.max(0, Math.min(1, v));
const smooth = (t: number) => t*t*(3 - 2*t);

/** Replace only the selected layer's chroma. Constrain saturation before compositing
 * so a bright glint does not lose luma to per-channel clipping. */
export function render(v: Layer, p: Paint, mode: Mode): Uint8ClampedArray {
  const image = v.original.slice();
  if (mode === "original") return image;
  const s = v.selected;
  const transform = colorTransform(p);
  for (const pix of v.members) {
    const i = pix*4, a = s[i+3], w = a/255;
    if (mode === "selection") {
      image[i] += w*(13-image[i]); image[i+1] += w*(224-image[i+1]); image[i+2] += w*(206-image[i+2]);
      continue;
    }
    // Full-strength paint by majority coverage keeps the support while reducing fringe tint.
    const clean = v.specks[pix]===2 ? 0 : smooth(unit((w-.12)/.38));
    const edge = 1 - p.edge/100*(1-clean);
    if (v.bands) {
      let r=0, g=0, b=0;
      for (const tone of v.bands) if (tone[i+3]) {
        const delta = transform(tone[i],tone[i+1],tone[i+2],tone[i+3],edge);
        r+=delta[0]; g+=delta[1]; b+=delta[2];
      }
      image[i]+=r; image[i+1]+=g; image[i+2]+=b;
    } else {
      const [dr,dg,db] = transform(s[i],s[i+1],s[i+2],a,edge);
      image[i] += dr; image[i+1] += dg; image[i+2] += db;
    }
  }
  return image;
}
