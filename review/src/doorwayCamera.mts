/** Build a sampled, render-only Doorway glide. The source project and camera remain read-only.
 * buildCamera is the preflight. Only focusCamera returns a measured track suitable for Final. */
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Euler, Matrix4, Quaternion, Vector3 } from "three";
import { QTAB } from "../../core/src/camera-sim.ts";
import { frameHFov, isLensMode, SHAPE_LIST, shapeSize } from "../../core/src/shape.ts";
import { PHONE, tabWindow, type FrameInputs, type SceneFrame, type Track } from "../../core/src/track.ts";
import { readout } from "./page/doorway/readout.ts";
import type { GlideSettings } from "./film-types.ts";
import { clock, destination, radius, renderIssue, ring, sample, sampleAt, source, starters, validate,
  type Settings, type Source } from "./page/doorway/model.ts";

function check(ok: unknown, why: string): asserts ok {
  if (!ok) throw Error("Doorway camera: " + why);
}
const finite = Number.isFinite;
const near = (a: number, b: number, tolerance = 1e-7) => finite(a) && finite(b) && Math.abs(a - b) <= tolerance;
const vector = (a: number[], n: number) => Array.isArray(a) && a.length === n && a.every(finite);
const equal = (a: number[], b: number[]) => vector(a, b.length) && a.every((x,i) => near(x,b[i]));
const unit = (a: number[]) => vector(a,4) && near(Math.hypot(...a),1);
const point = (a: number[]) => new Vector3().fromArray(a);
const rotation = (a: number[], i = 0) => new Quaternion().fromArray(a,i);
const twoDecimals = (x: number) => Math.round(x*100)/100;
const read = (file: string) => JSON.parse(readFileSync(file,"utf8").replace(/^\uFEFF/,""));

function transform(scene: SceneFrame) {
  const {rot,scale,flipX,floor} = scene;
  check(vector(rot,3) && finite(scale) && scale > 0 && finite(floor) && typeof flipX === "boolean", "invalid capture transform");
  const quat = new Quaternion().setFromEuler(new Euler(rot[0]+(flipX ? Math.PI : 0),rot[1],rot[2],"XYZ"));
  return new Matrix4().compose(new Vector3(0,-floor,0),quat,new Vector3().setScalar(scale));
}

function matrix(m: number[], upright = false) {
  check(vector(m,16), "missing transform");
  const a = point(m), b = point(m.slice(4)), c = point(m.slice(8));
  const scale = a.length();
  check(scale > 0 && near(b.length(),scale) && near(c.length(),scale) &&
    near(a.normalize().dot(b.normalize()),0) && a.cross(b).distanceTo(c.normalize()) < 1e-7 &&
    equal([m[3],m[7],m[11],m[15]],[0,0,0,1]) &&
    (!upright || (near(scale,1) && near(m[5],1))), "non-rigid or tilted transform");
}

function checkReadoutRoll(f: FrameInputs) {
  for (let row=0;row<QTAB;row++) {
    const raw = rotation(f.quat).multiply(rotation(f.qTab,4*row));
    check(Math.abs(new Euler().setFromQuaternion(raw,"YXZ").z) < 1e-9, "raw glide roll at "+f.frame+", row "+row);
  }
}

function validateSource(s: Source, glide: GlideSettings) {
  const {track:t,film} = s, {camera,scene,frames,qTab} = t;
  const parsed = source(t);
  check(t.format === "splat-walkthrough-track" && t.version === 1 && t.fps === 30 && t.frameCount === frames.length &&
    s.duration === parsed.duration && s.crossing === parsed.crossing && s.frame === parsed.frame && film === parsed.film &&
    !t.look && !t.background && !t.fx?.items.length && !("aperture" in film), "expected an unedited 30 fps track");
  check(glide && finite(glide.speed) && glide.speed > 0 && finite(glide.height) && glide.height > 0 &&
    finite(glide.ease) && glide.ease >= 0, "expected a glide without leans");
  check(t.shape && SHAPE_LIST.includes(t.shape) && t.size && equal(t.size,shapeSize(t.shape)) && isLensMode(t.lensMode) &&
    t.lensFov && finite(t.lensFov) && t.lensFov > 0 && t.lensFov < 180 &&
    near(camera.hFov,frameHFov(t.lensFov,...t.size,t.lensMode)) &&
    Object.entries(PHONE).every(([k,v]) => camera[k as keyof typeof PHONE] === v), "unsupported phone or output size");
  check(qTab.count === QTAB && equal([qTab.t0,qTab.t1],tabWindow(camera)), "wrong sensor timing");
  check(equal(scene.matrix,transform(scene).toArray()) && equal(scene.position,[0,-scene.floor,0]) && unit(scene.quat) &&
    equal(new Matrix4().compose(point(scene.position),rotation(scene.quat),new Vector3().setScalar(scene.scale)).toArray(),scene.matrix) &&
    equal(scene.matrix,film.places[0].matrix), "scene and capture disagree");
  check(finite(film.far) && film.far > 0 && typeof film.extSplats === "boolean", "invalid film");
  for (const p of film.places) {
    matrix(p.matrix);
    check(typeof p.name === "string" && p.name.trim() && !p.added?.length && p.files.length >= 1 &&
      p.files.length <= 2 && p.files.every(f => typeof f === "string" && /^[\w-][\w.-]*\.ply$/i.test(f)), "unsupported capture files");
  }
  const p = film.portals[0], m = p.matrix;
  matrix(m,true);
  check(finite(p.radius) && p.radius > 0 && finite(p.ground), "invalid portal");
  const look = film.look!;
  check([look.spin,look.glowKey].every(finite) && vector(look.hazeRgb,3) &&
    look.ember.length === 3 && look.lightTint.length === 2 &&
    [...look.ember,...look.lightTint].every(c => vector(c,3)), "invalid ring");
  const [original] = starters(s);
  validate(original,s.duration);
  const normal = point(m.slice(8)), center = point(m.slice(12));
  let sum = 0;
  for (const [i,f] of frames.entries()) {
    const state = f.film!, time = i/t.fps + camera.readout/2;
    check(f.frame === i && vector(f.pos,3) && unit(f.quat) && f.ev === 0 && equal(f.wb,[1,1,1]) &&
      finite(f.focus) && f.focus > 0 && finite(f.pupilMm) && f.pupilMm >= 0 &&
      vector(f.qTab,QTAB*4) && f.qTab.every((_,k) => k%4 !== 0 || unit(f.qTab.slice(k,k+4))),
      "bad frame, focus, sensor or non-neutral exposure at " + i);
    checkReadoutRoll(f);
    const dist = point(f.pos).sub(center).dot(normal);
    check(near(state.t,time) && (f.t === undefined || near(f.t,time)) && state.morph === undefined &&
      near(state.planeDist,dist) && state.place === (dist > 0 ? 0 : 1) &&
      near(state.radius,radius(original,time,p.radius)), "stale portal state at " + i);
    const pose = sampleAt(s,original,i,i/t.fps).pos;
    sum += pose[0]+pose[1]+pose[2];
  }
  check(t.focusSource.startsWith("center autofocus") && near(sum,t.checksum,0.05), "stale source autofocus or pose checksum");
}

function measure(s: Source, d: Settings, edited: Track, glide: GlideSettings) {
  const route = source(edited), {frames,fps} = edited, portal = route.film.portals[0];
  const m = portal.matrix, center = point(m.slice(12)), right = point(m), normal = point(m.slice(8));
  const at = sampleAt(s,d,route.frame,route.crossing);
  const off = point(at.pos).sub(center).length();
  const minScale = d.shape === "Circle" ? 1 : Math.min(d.width,d.height)*(d.shape === "Custom" && d.corners === 1 ? Math.SQRT1_2 : 1);
  const limit = 0.7*portal.radius*minScale;
  check(near(route.crossing,d.crossing,0.00501) && at.film!.radius >= 0.999*portal.radius && off <= limit,
    "clipped crossing or lens outside the inner 70% of the opening");
  check(d.close >= route.crossing+1, "keep the door open for one second after the measured crossing");
  const target = glide.speed*d.speed;
  const ease = glide.ease/d.speed;
  const speeds: number[] = [], departure: number[] = [];
  let length = 0;
  for (const [i,f] of frames.entries()) {
    const time = f.film!.t;
    const q = activeOrientation(f.quat);
    check(Math.abs(q.roll) < 1e-9, "a glide must not roll");
    if (i === 0 || i === frames.length-1) {
      const end = s.track.frames[i];
      const current = sampleAt(s,{...d,approach:0},i,time);
      check(point(current.pos).distanceTo(point(end.pos)) < 1e-6, "retiming clips a moving endpoint");
    }
    if (!i) continue;
    const previous = frames[i-1];
    const dist = point(f.pos).distanceTo(point(previous.pos));
    length += dist;
    const speed = dist*fps;
    check(speed <= target*1.005, "glide exceeds the 0.5% speed allowance at " + i);
    speeds.push(speed);
    // During the steady part of a glide, distance = speed * (t - departure - ease/2).
    if (speed >= target*0.995) departure.push(time-length/target-ease/2);
  }
  check(departure.length, "no steady glide at the requested speed");
  departure.sort((a,b) => a-b);
  const start = Math.max(0,departure[departure.length>>1]);
  const end = Math.min(s.duration,start+length/target+ease);
  check(Math.abs(end-start-length/target-ease) <= 2/fps, "glide length and duration disagree");
  const steady = speeds.filter((_,i) => frames[i].film!.t >= start+ease && frames[i+1].film!.t <= end-ease);
  check(steady.length && steady.every(v => v >= target*0.995), "glide falls below the 0.5% speed allowance");
  const turnOnly = new Matrix4().fromArray(destination(s,{...d,side:0,forward:0}));
  const delta = new Vector3().setFromMatrixPosition(turnOnly).sub(point(route.film.places[1].matrix.slice(12)));
  return {startDistance:frames[0].film!.planeDist,crossing:route.crossing,firstDestinationFrame:route.frame,
    opens:d.ignite+d.openS,closes:d.close+d.closeS,off,limit,radius:at.film!.radius,
    right:delta.dot(right),forward:-delta.dot(normal),routeLength:length,targetSpeed:target,
    start,end,minSteadySpeed:Math.min(...steady),maxSteadySpeed:Math.max(...steady)};
}

function activeOrientation(q: number[]) {
  const rotationQ = rotation(q);
  const v = new Vector3(0,0,-1).applyQuaternion(rotationQ);
  return {yaw:Math.atan2(v.z,v.x),pitch:Math.asin(v.y),roll:new Euler().setFromQuaternion(rotationQ,"YXZ").z};
}

export function buildCamera(s: Source, d: Settings, glide: GlideSettings): Track {
  validate(d,s.duration);
  const problem = renderIssue(d);
  if (problem) throw Error(problem);
  validateSource(s,glide);
  const film = structuredClone(s.film);
  film.places[1].matrix = destination(s,d);
  film.portals[0].clock = clock(d);
  film.look = ring(s,d);
  const sensor = readout(s);
  const frames = s.track.frames.map((_,i) => {
    const frame = structuredClone(sample(s,d,i));
    if (frame.t !== undefined) frame.t = frame.film!.t;
    const edited = sensor(d,frame);
    checkReadoutRoll(edited);
    return edited;
  });
  const checksum = twoDecimals(frames.reduce((sum,_,i) => {
    const p = sampleAt(s,d,i,i/s.track.fps).pos;
    return sum+(p[0]+p[1]+p[2]);
  },0));
  const track = {...s.track,frames,film,checksum,focusSource:"pending Doorway autofocus"};
  measure(s,d,track,glide);
  return track;
}

// Same 240 Hz rack and pupil filter as motion.ts for a glide with no subject boosts.
// The source module's AF validity test knows only the *old* poses. Fit to this draft instead.
export function rackFocus(depth: number[], fps: number) {
  check(fps === 30 && depth.length >= 2 && vector(depth,depth.length) && depth.every(x => x > 0 && x <= 30) &&
    depth.some(x => x < 29.9), "no usable autofocus samples");
  const filled = depth.map(x => x >= 29.9 ? NaN : x);
  for (let i=0;i<filled.length;) {
    if (finite(filled[i])) { i++; continue; }
    const a = i-1;
    let b = i+1;
    while (b<filled.length && !finite(filled[b])) b++;
    const left = filled[a] ?? filled[b], right = filled[b] ?? left;
    for (;i<b;i++) filled[i] = left+(right-left)*(i-a)/(b-a);
  }
  const med = filled.map((_,i) => {
    const w = filled.slice(Math.max(0,i-4),i+5).sort((a,b) => a-b);
    return w[w.length >> 1];
  });
  const sr = 240;
  const filtered = (wn: number, target: (m: number) => number) => {
    let x = target(med[0]), v = 0;
    return Array.from({length:Math.ceil(depth.length*sr/fps)+1},(_,i) => {
      const f = Math.min(med.length-1.000001,i*fps/sr), k = Math.floor(f);
      const next = target(med[k]+(med[k+1]-med[k])*(f-k));
      v += (wn*wn*(next-x)-2*wn*v)/sr;
      x += v/sr;
      return x;
    });
  };
  const focus = filtered(8,m => 1/m).map(v => 1/Math.max(v,0.001));
  const pupil = filtered(4,m => Math.min(130,Math.max(35,40*m)));
  return (t: number) => {
    const k = Math.floor(t*sr), u = t*sr-k;
    const at = (a: number[]) => a[k]*(1-u)+a[k+1]*u;
    return {focus:at(focus),pupilMm:at(pupil)};
  };
}

type Floor = {x0:number; z0:number; nx:number; nz:number; res:number; h:(number|null)[]};
function floorAt(g: Floor, position: Vector3) {
  const x = Math.floor((position.x-g.x0)/g.res), z = Math.floor((position.z-g.z0)/g.res);
  const h = x>=0 && z>=0 && x<g.nx && z<g.nz ? g.h[z*g.nx+x] : null;
  check(h !== null && finite(h), "walk leaves the measured floor");
  return h;
}

// Sample physical support along the actual edited path. Match motion.ts's 1 cm spacing
// and 75 cm smoothing radius, including the floors on either side of the opening.
function glideBase(samples: FrameInputs[], floor: (v: Vector3, k: number) => number) {
  const arc = [0];
  for (let i=1;i<samples.length;i++) {
    const a = samples[i-1].pos, b = samples[i].pos;
    arc.push(arc[i-1]+Math.hypot(a[0]-b[0],a[2]-b[2]));
  }
  const length = arc.at(-1)!;
  let j = 0;
  const sum = [0];
  for (let i=0;i<=Math.ceil(length*100);i++) {
    const s = Math.min(length,i/100);
    while (j+2<arc.length && arc[j+1]<s) j++;
    const a = samples[j], b = samples[j+1];
    const u = (s-arc[j])/(arc[j+1]-arc[j] || 1);
    const v = point(a.pos).lerp(point(b.pos),u);
    const dist = (1-u)*a.film!.planeDist+u*b.film!.planeDist;
    sum.push(sum[i]+floor(v,dist>0 ? 0 : 1));
  }
  const mean = (i: number) => {
    const a = Math.max(0,i-75), b = Math.min(sum.length-1,i+76);
    return (sum[b]-sum[a])/(b-a);
  };
  return arc.map(s => {
    const j = Math.min(sum.length-3,Math.floor(s*100));
    return mean(j)+(mean(j+1)-mean(j))*(s-j/100)/Math.min(0.01,length-j/100);
  });
}

function cameraDocs(s: Source, d: Settings, track: Track, glide: GlideSettings, draft: string) {
  const {fps,frameCount:frames,film} = track;
  const route = measure(s,d,track,glide);
  const scene = read(join(draft,"src/scene.json"));
  const floors: Floor[] = [read(join(draft,"src/generated/floor.json")), read(join(draft,"src/generated/floors.json"))[1]];
  for (const g of floors) check(g && finite(g.res) && g.res > 0 && finite(g.x0) && finite(g.z0) &&
    Number.isInteger(g.nx) && g.nx > 0 && Number.isInteger(g.nz) && g.nz > 0 &&
    Array.isArray(g.h) && g.h.length === g.nx*g.nz,"need measured floor grids for both places");
  const places = film!.places.map((p,i) => {
    const surveyed = i ? scene.places[0] : scene;
    const unfold = new Matrix4().fromArray(p.matrix).multiply(transform(surveyed).invert()).toArray();
    matrix(unfold,true);
    check(i || equal(unfold,new Matrix4().toArray()),"first place moved");
    return {name:p.name,unfold,y0:unfold[13]};
  });
  const fold = places.map(p => new Matrix4().fromArray(p.unfold).invert());
  const {from,to,radius,matrix:m,clock} = film!.portals[0], {shape,width,height,corners} = d;
  const portals = [{from,to,radius,matrix:m,center:m.slice(12,15),normal:m.slice(8,11),clock,tCross:route.crossing,
    aperture:{shape,width,height,corners}}];
  const samples = track.frames.map((_,i) => sampleAt(s,d,i,i/fps));
  const ground = (v: Vector3, k: number) => floorAt(floors[k],v.applyMatrix4(fold[k]))+places[k].y0;
  const base = glideBase(samples,ground);
  const states = samples.map(({film}) => ({
    place:film!.place,body:film!.place,portal:0,r:film!.radius,d:film!.planeDist,
  }));
  const perFrame = samples.map((f,i) => {
    const [x,y,z] = f.pos, k = states[i].body;
    const floor = ground(point(f.pos),k);
    check(near(y-base[i],glide.height,0.005),"glide height misses the surveyed route by over 5 mm at "+i);
    const speed = i ? point(f.pos).distanceTo(point(samples[i-1].pos))*fps : 0;
    const {yaw,pitch,roll} = activeOrientation(f.quat);
    const ref = track.frames[i];
    const j = -track.qTab.t0/(track.qTab.t1-track.qTab.t0)*(QTAB-1);
    const lo = Math.floor(j);
    const raw = rotation(ref.qTab,lo*4).slerp(rotation(ref.qTab,(lo+1)*4),j-lo);
    const angles = activeOrientation(rotation(ref.quat).multiply(raw).toArray());
    // All actual source and edited sensor rows passed checkReadoutRoll. Interpolate their
    // roll independently, since a yaw/pitch slerp alone can create artificial bank.
    const rowRoll = (row: number) => activeOrientation(rotation(ref.quat).multiply(rotation(ref.qTab,4*row)).toArray()).roll;
    const rawRoll = rowRoll(lo)*(1-(j-lo))+rowRoll(lo+1)*(j-lo);
    return {t:i/fps,x,y,z,yaw,pitch,virtRoll:roll,rawYaw:angles.yaw,rawPitch:angles.pitch,rawRoll,
      speed,bx:x,bz:z,floor,base:base[i],focus:f.focus,pupilMm:f.pupilMm};
  });
  const durationS = frames/fps;
  const stops = [{wp:0,arr:0,dep:route.start},{wp:1,arr:route.end,dep:durationS}];
  const timeline = {fps,frames,sr:240,durationS,routeLen:route.routeLength,steps:[],stops,taps:[],
    looks:[{t:0,dur:durationS,target:"doorway"}],move:"glide",glide:{...glide,speed:route.targetSpeed,ease:glide.ease/d.speed},
    shape:track.shape,size:track.size,hfov:track.camera.hFov,lensFov:track.lensFov,lensMode:track.lensMode,perFrame};
  return {timeline,layout:{places,portals,fps,frames,perFrame:states},route};
}

/** Validate camera settings and measured support in the trusted source project before creating any files. */
export function preflightCamera(s: Source, d: Settings, project: string, glide: GlideSettings) {
  return cameraDocs(s,d,buildCamera(s,d,glide),glide,project).route;
}

/** Count frames recovered from supported area hits separately from missing pairs that
 * still need interpolation. Keep the two original nine-ray readings for diagnosis. */
export function focusCoverage(depth: number[], zones: {
  narrow: number[]; wide: number[]; area: number[]; areaHits: number[];
}) {
  check(zones && [depth,zones.narrow,zones.wide,zones.area].every(
    v => vector(v,depth.length) && v.every(d => d > 0 && d <= 30)) &&
    vector(zones.areaHits,depth.length), "incomplete autofocus data");
  let noHit=0, areaOnly=0;
  for (const [i,d] of depth.entries()) {
    const hits=zones.areaHits[i];
    check(Number.isInteger(hits) && hits>=0 && hits<=25 && (hits>=5 || zones.area[i]>=29.9),
      "invalid area support at "+i);
    const usable=[zones.narrow[i],zones.wide[i],zones.area[i]].filter(v => v<29.9);
    const expected=usable.length ? 2/(1/Math.min(...usable)+1/Math.max(...usable)) : 30;
    check(near(d,expected,0.000501), "inconsistent autofocus target at "+i);
    if (d>=29.9) noHit++;
    else if (zones.narrow[i]>=29.9 && zones.wide[i]>=29.9) areaOnly++;
  }
  return {noHit,areaOnly};
}

/** The parent owns a new, private project with trusted core tools and read-only scan links.
 * If a tool fails, never return a stale or partially measured camera for rendering. */
export function focusCamera(s: Source, d: Settings, draft: string, python: string, glide: GlideSettings, turnCap = 30): Track {
  const track = buildCamera(s,d,glide);
  const docs = cameraDocs(s,d,track,glide,draft);
  const {layout,route} = docs;
  check(finite(turnCap) && turnCap > 0, "invalid turn speed limit");
  const timeline = {...docs.timeline,turnCap};
  const out = (file: string) => join(draft,"tools/out",file);
  const af = join(draft,"src/generated/afdepth.json");
  for (const name of ["tools","tools/out","src","src/generated"]) {
    check(lstatSync(join(draft,name)).isDirectory(), "expected private project directories");
  }
  const names = ["timeline.json","places.json","camera-report.json","focuscheck.png","focus_center.json","clearance.npz","clearance_1.npz"];
  for (const name of [af,...names.map(out)]) check(!lstatSync(name,{throwIfNoEntry:false}), "existing camera data at "+name);
  const log: Record<string,string> = {};
  const run = (name: string, ...args: string[]) => {
    const r = spawnSync(python,["-I","-B","-X","utf8","tools/"+name+".py",...args],{
      encoding:"utf8",cwd:draft,windowsHide:true,timeout:300000,
      env:{...process.env,MPLCONFIGDIR:out("matplotlib")},
    });
    log[name] = (r.stdout ?? "")+(r.stderr ?? "");
    check(!r.error && r.status === 0,name+" failed. "+(r.error?.message ?? log[name]));
  };
  const save = (name: string, value: unknown) => writeFileSync(out(name),JSON.stringify(value),{flag:"wx"});
  save("timeline.json",timeline);
  save("places.json",layout);
  run("turncheck");
  run("afdepth","--doorway");
  const data = read(af);
  check(data.fps === track.fps && data.frames === track.frameCount && vector(data.depth,track.frameCount) &&
    near(data.checksum,track.checksum,0.01001), "autofocus and sampled poses disagree");
  const coverage = focusCoverage(data.depth,data.doorway);
  const rack = rackFocus(data.depth,track.fps);
  track.checksum = data.checksum;
  track.focusSource = "center autofocus (Doorway, two zones with area hits, src/generated/afdepth.json)";
  for (const f of track.frames) Object.assign(f,rack(f.film!.t));
  for (const f of timeline.perFrame) Object.assign(f,rack(f.t));
  writeFileSync(out("timeline.json"),JSON.stringify(timeline));
  run("qa");
  run("focuscheck","--band",String(track.camera.focusBand));
  const {sigma} = read(out("focus_center.json"));
  check(vector(sigma,track.frameCount), "incomplete focus check");
  const over = log.focuscheck.match(/Frames over 2(?:\.0)? px: (\d+)/);
  check(over, "missing focus check count");
  const heights = timeline.perFrame.map(f => f.y-f.floor);
  save("camera-report.json",{...route,checksum:track.checksum,minHeight:Math.min(...heights),maxHeight:Math.max(...heights),
    ...coverage,blurOver2px:Number(over[1]),
    worstBlur:Math.max(...sigma),log});
  return track;
}
