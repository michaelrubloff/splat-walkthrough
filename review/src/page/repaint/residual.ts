import type { Layer } from "./model.ts";

export type Patch = { x: number; y: number; w: number; h: number; count: number; fringe: number };

/** Compare each visible pixel to the high-coverage object's mean R-G and B-G.
 * Flag connected patches of residual chroma inside the object and within four pixels.
 * A nearby lamp or a warm neighbor can also match. Never change the source mask. */
export function residual(v: Layer, painted: Uint8ClampedArray) {
  const {width, height, selected, original} = v;
  let r = 0, b = 0, mass = 0;
  for (const n of v.members) {
    const i = n*4;
    if (selected[i+3] < 204) continue;
    r += selected[i] - selected[i+1];
    b += selected[i+2] - selected[i+1];
    mass += selected[i+3]/255;
  }
  const size = Math.hypot(r,b);
  const patches: Patch[] = [];
  const flags = new Uint8Array(width*height);
  if (!mass || size/mass < 5) return { weak: true, patches, flags };
  r /= size; b /= size;
  const dot = (rgb: Uint8ClampedArray, i: number) =>
    r*(rgb[i]-rgb[i+1]) + b*(rgb[i+2]-rgb[i+1]);
  // Expand the silhouette in two short separable passes.
  const expanded = new Uint8Array(flags.length);
  for (let y=0; y<height; y++) {
    let last = -10;
    for (let x=0; x<width+4; x++) {
      if (x<width && selected[(y*width+x)*4+3] >= 128) last = x;
      if (x>=4 && x-last<=8) expanded[y*width+x-4] = 1;
    }
  }
  for (let x=0; x<width; x++) {
    let last = -10;
    for (let y=0; y<height+4; y++) {
      if (y<height && expanded[y*width+x]) last=y;
      if (y>=4 && y-last<=8) {
        const n=(y-4)*width+x, i=n*4;
        const before = dot(original,i);
        if (before>=10 && dot(painted,i)>=before*.5) flags[n]=selected[i+3]>=128 ? 1 : 2;
      }
    }
  }
  const queue = new Uint32Array(flags.length);
  for (let start=0; start<flags.length; start++) {
    const tag=flags[start];
    if (tag!==1 && tag!==2) continue;
    queue[0]=start; flags[start]=tag+2;
    let x0=width, y0=height, x1=0, y1=0, count=1, fringe=0;
    for (let k=0; k<count; k++) {
      const n=queue[k], x=n%width, y=Math.floor(n/width);
      x0=Math.min(x0,x); y0=Math.min(y0,y); x1=Math.max(x1,x); y1=Math.max(y1,y);
      if (selected[n*4+3]<128) fringe++;
      for (let j=Math.max(y-1,0); j<=Math.min(y+1,height-1); j++)
        for (let i=Math.max(x-1,0); i<=Math.min(x+1,width-1); i++) {
          const next=j*width+i;
          if (flags[next]===tag) { flags[next]=tag+2; queue[count++]=next; }
        }
    }
    if (count<8) {
      for (let k=0; k<count; k++) flags[queue[k]]=0;
    } else patches.push({x:x0,y:y0,w:x1-x0+1,h:y1-y0+1,count,fringe});
  }
  return { weak:false, patches:patches.sort((a,b) => Number(!!a.fringe)-Number(!!b.fringe) || b.count-a.count), flags };
}
