import type { FilmDef, FrameInputs, PortalClock, PortalLook, Track } from "../../../../core/src/track.ts";

export const materials = ["Fire", "Energy", "Glass", "Ripple", "Seamless"] as const;
export const shapes = ["Circle", "Rectangle", "Arch", "Custom"] as const;
export const limits = {
  brightness: [0.1, 4], glow: [0, 1], sparks: [0, 3000], opacity: [0, 1],
  width: [0.5, 1.5], height: [0.6, 1.35], corners: [1, 10],
  approach: [-24, 24], speed: [0.65, 1.5], crossing: [0.1, 3600],
  exit: [-45, 45], side: [-2, 2], forward: [-2, 2], gaze: [-30, 30],
  ignite: [0, 3600], openS: [0.1, 10], close: [0.1, 3600], closeS: [0.1, 10],
};
export type NumberKey = keyof typeof limits;
export type Settings = Record<NumberKey, number> & {
  material: typeof materials[number]; shape: typeof shapes[number]; density: "Full" | "Soft";
};
export type Preset = { version: 1; name: string; settings: Settings };
export type Source = { track: Track; film: FilmDef; crossing: number; duration: number; frame: number };
const rad = Math.PI / 180;
export function source(track: Track): Source {
  const { film, frames, fps } = track;
  const p = film?.portals[0];
  if (!film || !p || !film.look || film.places.length !== 2 || film.portals.length !== 1 ||
      p.morphOnly || p.from !== 0 || p.to !== 1 || track.fx?.items.length || frames.length < 3 ||
      frames[0].film?.place !== 0 || frames.at(-1)?.film?.place !== 1 || !frames.every(f => f.film?.portal === 0)) {
    throw Error("Open a two-place walk with one forward ring crossing and no other effects.");
  }
  const i = frames.findIndex(f => f.film!.place === 1);
  if (i < 1 || frames.slice(i).some(f => f.film!.place !== 1)) throw Error("The walk needs a single crossing.");
  const a = frames[i-1].film!, b = frames[i].film!;
  if (!(a.planeDist > 0 && b.planeDist <= 0)) throw Error("The camera must cross the plane head-on from the first place.");
  const at = a.t + (b.t-a.t)*a.planeDist/(a.planeDist-b.planeDist);
  return {track, film, crossing: at, frame: i, duration: frames.length / fps};
}

export const starters = (s: Source): [Settings, Settings] => {
  const first: Settings = {
    material:"Fire", shape:"Circle", density:"Full", brightness:3.2, glow:0.45, sparks:2400, opacity:1,
    width:1, height:1, corners:4, approach:0, speed:1, crossing: +s.crossing.toFixed(2),
    exit:0, side:0, forward:0, gaze:0, ...s.film.portals[0].clock,
  };
  return [first, {...first, density:"Soft", brightness:0.88, glow:0.16, sparks:1250, exit:13.77, gaze:4}];
};

export const appearance = ["density","brightness","glow","sparks","opacity"] as const;
export const camera = ["exit","side","forward","gaze"] as const;
export function mix(base: Settings, from: Settings, keys: readonly (keyof Settings)[]): Settings {
  return {...base,...Object.fromEntries(keys.map(k => [k,from[k]]))};
}
export function validate(d: Settings, duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) throw Error("Invalid walk duration.");
  if (!d || !materials.includes(d.material) || !shapes.includes(d.shape) ||
      (d.density !== "Full" && d.density !== "Soft")) throw Error("Unknown material, shape or density.");
  for (const key of Object.keys(limits) as NumberKey[]) {
    const [min,max] = limits[key];
    if (!Number.isFinite(d[key]) || d[key] < min || d[key] > max) throw Error("Out of range: " + key);
  }
  if (!Number.isInteger(d.sparks) || !Number.isInteger(d.corners)) throw Error("Invalid spark count or shape.");
  if (d.ignite + d.openS > d.crossing - 0.05) throw Error("Finish opening at least 0.05 s before crossing.");
  if (d.close < d.crossing + 0.05) throw Error("Start closing at least 0.05 s after crossing.");
  if (d.close + d.closeS > duration + 1e-6) throw Error("Finish closing before the end of the walk.");
}
/** Fast feedback only. Draft creation also checks the actual path, clearance, scans and sensor. */
export function renderIssue(d: Settings): string | undefined {
  if (d.material === "Glass" || d.material === "Ripple")
    return "Glass and Ripple are preview only. Autofocus cannot trace refracted splats.";
  if (d.close < d.crossing + 1) return "Keep the doorway open for one second after the crossing for a render.";
}
export function unpack(input: unknown, duration: number): Preset {
  const data = input as Preset;
  if (!data || data.version !== 1 || typeof data.name !== "string" || !data.name.trim() ||
      data.name.length > 48 || !data.settings || Object.keys(data.settings).length !== Object.keys(limits).length + 3 ||
      Object.keys(data).sort().join() !== "name,settings,version") throw Error("Choose a version 1 doorway preset.");
  validate(data.settings, duration);
  return {version:1, name:data.name.trim(), settings:{...data.settings}};
}
export function storedPresets(storage: Pick<Storage,"getItem"|"setItem">, item?: Preset) {
  const key="review.doorway.v1";
  const raw=storage.getItem(key) ?? "[]";
  const rows:unknown=JSON.parse(raw);
  if (!Array.isArray(rows)) throw Error("Browser presets are unreadable. Export JSON to keep this draft.");
  const saved:Preset[]=[];
  for (const row of rows) {
    try { saved.push(unpack(row,3600)); } catch { /* Keep unknown rows in storage. */ }
  }
  if (item) {
    if (saved.some(x=>x.name===item.name)) throw Error("That name is taken. Choose a new name to keep both versions.");
    // Preserve even unrecognized rows byte for byte.
    storage.setItem(key,"["+JSON.stringify(item)+(rows.length ? ","+raw.slice(raw.indexOf("[")+1) : "]"));
    saved.unshift(item);
  }
  return saved;
}
export function clock(d: Settings): PortalClock {
  return {ignite:d.ignite, openS:d.openS, close:d.close, closeS:d.closeS};
}
export function aperture(d: Settings) {
  const { material, shape, width, height, corners, opacity } = d;
  return { material, shape, width, height, corners, opacity };
}
const clamp = (x: number) => Math.max(0,Math.min(1,x));
const smooth = (x: number) => clamp(x)**2 * (3-2*clamp(x));
export const radius = (d: Settings, t: number, r: number) =>
  r*(1-(1-clamp((t-d.ignite)/d.openS))**3)*(1-smooth((t-d.close)/d.closeS));

/** Transform only the destination about the doorway. Offsets name the camera's landing in exit coordinates. */
export function destination(s: Source, d: Settings) {
  const p = s.film.portals[0].matrix;
  const m = s.film.places[1].matrix.slice();
  if (!d.exit && !d.side && !d.forward) return m;
  const a = -d.exit*rad, c = Math.cos(a), b = Math.sin(a);
  for (let i=0;i<16;i+=4) {
    const w = i===12 ? 1 : 0;
    const x = m[i]-w*p[12], z = m[i+2]-w*p[14];
    m[i] = c*x+b*z+w*(p[12]-p[0]*d.side+p[8]*d.forward);
    m[i+2] = c*z-b*x+w*(p[14]-p[2]*d.side+p[10]*d.forward);
  }
  return m;
}

/** Sample the saved motion on either side of a fixed crossing. The lens starts and stops at the source endpoints. */
const crossingTime = (s: Source, d: Settings) => d.crossing === +s.crossing.toFixed(2) ? s.crossing : d.crossing;
export function sourceTime(s: Source, d: Settings, t: number) {
  return s.crossing + (t-crossingTime(s,d))*d.speed;
}
export function sample(s: Source, d: Settings, i: number): FrameInputs {
  return sampleAt(s,d,i,s.track.frames[i].film!.t);
}
export function sampleAt(s: Source, d: Settings, i: number, t: number): FrameInputs {
  const {frames,fps} = s.track;
  const offset = crossingTime(s,d);
  const f = Math.min(frames.length-1,Math.max(0,(sourceTime(s,d,t) - frames[0].film!.t)*fps));
  const j = Math.floor(f), u = f-j, a = frames[j], b = frames[Math.min(frames.length-1,j+1)];
  const blend = (x: number,y: number) => x+(y-x)*u;
  const m = s.film.portals[0].matrix;
  const pos = a.pos.map((v,k) => blend(v,b.pos[k])) as FrameInputs["pos"];
  const off = pos.map((v,k)=>v-m[12+k]);
  const dot = (i:number) => off[0]*m[i]+off[1]*m[i+1]+off[2]*m[i+2];
  const dist = dot(8);
  const shift = Math.tan(d.approach*rad)*Math.max(dist,0)*smooth(dist/1.2);
  pos[0]+=shift*m[0]; pos[2]+=shift*m[2];
  const yaw = (d.approach*smooth(dist/1.2)-d.gaze*smooth((t-offset+2)/4))*rad/2;
  const sign = a.quat.reduce((sum,v,k)=>sum+v*b.quat[k],0)<0 ? -1 : 1;
  const q = a.quat.map((v,k)=>blend(v,sign*b.quat[k]));
  const norm = Math.hypot(...q), c = Math.cos(yaw)/norm, y = Math.sin(yaw)/norm;
  const quat: FrameInputs["quat"] = [c*q[0]+y*q[2],c*q[1]+y*q[3],c*q[2]-y*q[0],c*q[3]-y*q[1]];
  // Interpolating yaw and pitch together can introduce a small bank between two level
  // glide samples. Cancel only that interpolation artifact, preserving any authored roll.
  if (u>1e-10 && u<1-1e-10) {
    const roll = ([x,y,z,w]: number[]) => Math.atan2(2*(x*y+w*z),1-2*(x*x+z*z));
    if (Math.abs(roll(a.quat))<1e-10 && Math.abs(roll(b.quat))<1e-10) {
      const angle = -roll(quat)/2, c = Math.cos(angle), s = Math.sin(angle);
      const [x,y,z,w] = quat;
      quat[0]=c*x+s*y; quat[1]=c*y-s*x; quat[2]=c*z+s*w; quat[3]=c*w-s*z;
    }
  }
  const r = radius(d,t,s.film.portals[0].radius);
  const minScale = d.shape==="Circle" ? 1 : Math.min(d.width,d.height)*(d.shape==="Custom" && d.corners===1 ? Math.SQRT1_2 : 1);
  if (Math.abs(dist)<0.05 && Math.hypot(dot(0),dot(4)) > r*minScale*0.8)
    throw Error("The lens is too close to the edge. Increase the opening or adjust the timing.");
  const film = {t,place: dist>0 ? 0 : 1, portal:0, planeDist:dist, radius:r};
  if (t===frames[i].film!.t && !d.approach && !d.gaze && d.speed===1 && offset===s.crossing)
    return {...frames[i],film:{...film,planeDist:frames[i].film!.planeDist}};
  return {...a,frame:i,pos,quat,film,focus:blend(a.focus,b.focus),pupilMm:blend(a.pupilMm,b.pupilMm)};
}

export function ring(s: Source, d: Settings): PortalLook {
  const soft = d.density === "Soft";
  const cold = d.material === "Energy" || d.material === "Glass" || d.material === "Ripple";
  const bare = d.material === "Seamless";
  return {...s.film.look!, ring:soft?5000:11000, sparks:d.sparks, trail:soft?7:9, haze:soft?24:48,
    // Blue embers reach the camera's highlight limit sooner than the amber starter.
    glow:bare ? 0 : d.glow, emberGain:cold ? Math.log1p(d.brightness) : d.brightness, light:bare?0:d.opacity,
    peel:!bare && d.shape==="Circle" && d.material==="Fire" && d.opacity===1,
    ...(cold && {hazeRgb:[0.2,0.7,1], ember:[[0.87,1,1],[0.13,0.7,1],[0.17,0.09,0.6]] as PortalLook["ember"],
      lightTint:[[0.45,0.83,1.2],[0.03,0.09,0.2]] as PortalLook["lightTint"]})};
}
