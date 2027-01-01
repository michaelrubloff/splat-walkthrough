// Studio works only on measured single-room walks. Every proposal is exported
// and checked in an isolated transaction before the caller can install it.
import { execFile } from "node:child_process";
import type { AimAdvice } from "./aimTiming.ts";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import ts from "typescript";
import { applyToSources, fileVersion } from "./filmEdit.mts";
import type { FilmDoc, StopTie } from "./film-types.ts";
import { loadDrafts } from "./drafts.mts";
import { loadNotes } from "./notes.mts";
import { projectPoint } from "./page/noteData.ts";
import { renderPython } from "./renderPython.mts";

const blocking = "src/blocking.ts";
const exec = promisify(execFile);
type Step = {u:number; v:number; dwell?:number; speed?:number};
type Stop = { wp:number; arr:number; dep:number };
type Look = { target:string; t:number; dur:number };
type Metrics = { stops:Stop[]; looks:Look[]; frames:number; duration:number; turn:number; clearance:number;
  acceleration:number; peakSpeed:number; noDepth:number; lensHeight:number; blurOver2px:number };
type Issue = { frame:number; message:string; segment:number; kind:string; detour?:[number,number][] };
type Geometry = { metrics:Metrics; issues:Issue[]; warnings:string[]; error?:string; anchorSignature:string };
type Sample = Pick<FilmDoc["track"]["frames"][number], "pos" | "quat" | "qTab">;

function check(ok: unknown, reason:string): asserts ok {
  if (!ok) throw Object.assign(Error(reason), {status:422});
}
function num(n:unknown, lo:number, hi:number, name:string) {
  check(typeof n === "number" && Number.isFinite(n) && n >= lo && n <= hi, name + " must be " + lo + " to " + hi + ".");
  return Number(n.toFixed(6));
}
function read(root:string, file:string) { return readFileSync(join(root, file), "utf8"); }
function controls(root:string, film:FilmDoc) {
  check(film.move === "walk", "The map editor needs a walking shot. Keep this glide in the main timeline.");
  check(film.sourceVersions?.[blocking] === fileVersion(root, blocking), "Wait for the current walk to load.");
  return read(root, blocking);
}
function field(source:string, name:string) {
  const file = ts.createSourceFile(blocking, source, ts.ScriptTarget.Latest, true);
  let found: ts.Expression | undefined;
  for (const st of file.statements) {
    if (!ts.isVariableStatement(st) || !st.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === name) {
        check(!found && d.initializer, "Ambiguous " + name + " declaration.");
        found = d.initializer;
      }
    }
  }
  return found;
}
function setting<T>(source:string, name:string, fallback:T):T {
  const init = field(source, name);
  if (!init) return fallback;
  try { return JSON.parse(init.getText()); }
  catch { throw Error("Use a simple value for " + name + " before editing this walk."); }
}
function setSetting(source:string, name:string, value:number | number[] | string[]) {
  const init = field(source, name);
  const text = JSON.stringify(value);
  if (init) {
    setting(source, name, null);
    return source.slice(0, init.getStart()) + text + source.slice(init.end);
  }
  check(name !== "LENS_HFOV", "Set a lens in this project first.");
  return source + "\nexport const " + name + " = " + text + ";\n";
}
function segments(film:FilmDoc, id:string) {
  const row = film.timeline.rows.find(r=>r.id===id);
  return row?.kind === "segments" ? row.segments : [];
}
function timings(source:string, film:FilmDoc) {
  const names = setting<string[]>(source,"BEAT_NAMES",[]);
  const ease = setting<number[]>(source,"TURN_EASE",[]);
  const handles = film.route.waypoints.flatMap((w,i)=>w.dwell === undefined ? [] : [i]);
  const stops = segments(film,"walk").filter(s=>s.label.startsWith("stop ")).map((s,i)=>({
    wp:handles[i],arr:s.t0,dep:s.t1,name:names[i] || (i===0 ? "Opening" : i===handles.length-1 ? "Landing" : "Stop "+(i+1)),
  }));
  const looks = segments(film,"looks").map((l,i)=>({
    target:l.label, t:l.t0, dur:l.t1-l.t0, o:l.anchor?.o ?? 0, a:l.anchor?.a, ease:ease[i] ?? 1,
  }));
  return {stops,looks,height:setting(source,"WALK_LENS_HEIGHT",1.64),hfov:film.track.lensFov ?? 64};
}
function beats(m:{stops:Stop[]; looks:Look[]; frames:number}, labels:string[], fps:number) {
  const spans:{name:string; lo:number; hi:number}[]=[];
  const add = (name:string, a:number, b:number) => {
    const lo=Math.max(0,Math.round(a*fps)), hi=Math.min(m.frames-1,Math.round(b*fps)-1);
    if (lo<=hi) spans.push({name,lo,hi});
  };
  m.stops.forEach((s,i)=>{
    add(labels[i] || "Stop "+(i+1),s.arr,s.dep);
    if (m.stops[i+1]) add("Walk "+(i+1),s.dep,m.stops[i+1].arr);
  });
  m.looks.slice(1).forEach((l,i)=>add("Reveal "+l.target,l.t,m.looks[i+2]?.t ?? m.frames/fps));
  return spans;
}
export function cameraRecipe(root:string, film:FilmDoc) {
  const source=controls(root,film);
  const {stops, looks, height, hfov} = timings(source,film);
  return [{kind:"recipe", height,hfov,
    stops:stops.map(s=>({name:s.name,dwell:film.route.waypoints[s.wp].dwell,speed:film.route.waypoints[s.wp].speed})),
    looks:looks.map(({target,o,dur,ease})=>({target,o,dur,ease})),
  }];
}

async function geometry(root:string, folder:string):Promise<Geometry> {
  await exec(renderPython(root,process.platform),
    ["-I","-B","-X","utf8",resolve(import.meta.dirname,"../../tools/walk_edit.py"),folder],
    {cwd:root,timeout:90000,windowsHide:true});
  const data=JSON.parse(read(folder,"geometry.json"));
  check(!data.error, data.error);
  return data;
}
export async function cameraMap(root:string, film:FilmDoc) {
  const source=controls(root,film);
  const at=timings(source,film);
  const folder=mkdtempSync(join(root,"review/out/map-"));
  try {
    const geom=await geometry(root,folder);
    check(source===controls(root,film),"Walk changed. Refresh the map.");
    return {...geom,...at, beats:beats({...at, frames:film.timeline.frames},at.stops.map(s=>s.name),film.timeline.fps),
      extended:read(root,"src/motion.ts").includes("WALK_LENS_HEIGHT")};
  } finally { rmSync(folder,{recursive:true,force:true,maxRetries:3}); }
}

// Explicit stop ties follow the same physical stop when a new one is inserted.
// Never rebind a deleted stop or silently rewrite external graphics or drafts.
function renumber(source:string, root:string, at:number, delta:1|-1) {
  function adjust(code:string, external=false) {
    const file=ts.createSourceFile(blocking,code,ts.ScriptTarget.Latest,true);
    const edits:ts.NumericLiteral[]=[];
    function visit(node:ts.Node) {
      if (ts.isArrayLiteralExpression(node) && node.elements.length===2) {
        const [kind,idx]=node.elements;
        if (ts.isStringLiteral(kind) && (kind.text==="arr" || kind.text==="dep")) {
          check(ts.isNumericLiteral(idx), "A computed cue needs review before renumbering stops.");
          const n=Number(idx.text);
          if (n>=at) {
            check(!external, "A graphic uses this stop. Move its tie first.");
            check(delta>0 || n!==at, "A cue uses the stop being removed. Move its tie first.");
            edits.push(idx);
          }
        }
      }
      ts.forEachChild(node,visit);
    }
    visit(file);
    for (const idx of edits.reverse()) code=code.slice(0,idx.getStart())+(Number(idx.text)+delta)+code.slice(idx.end);
    return code;
  }
  adjust(read(root,"src/gfxItems.ts"),true);
  check(!loadDrafts(root).some(d=>d.status==="open" && d.anchor && d.anchor.a[1]>=at),
    "An open draft is tied to a stop being renumbered. Resolve that draft first.");
  return adjust(source);
}
function splicePoint(source:string,index:number, point?:Step) {
  const path=field(source,"PATH");
  check(path && ts.isArrayLiteralExpression(path) && path.elements.every(ts.isObjectLiteralExpression),
    "Edit an explicit waypoint list for this operation.");
  const here=path.elements[index];
  check(here, "Refresh the selected waypoint.");
  const a=here.getStart();
  if (point) return source.slice(0,a)+JSON.stringify(point)+",\n  "+source.slice(a);
  // Interior elements always have a following comma. Find its token, leaving
  // any full-line comments on the following waypoint attached to that waypoint.
  const comma=path.getChildren()[1].getChildren().find(n=>n.kind===ts.SyntaxKind.CommaToken && n.pos>=here.end);
  check(comma,"Can't identify a separator after this waypoint.");
  return source.slice(0,a)+source.slice(comma.end);
}
function addSubject(source:string,film:FilmDoc,point:number[],names:string[]) {
  const subj=field(source,"SUBJ");
  check(subj && ts.isObjectLiteralExpression(subj) && Array.isArray(point) && point.length===3,
    "Pick one measured surface for this look.");
  const [x,y,z]=point.map(v=>num(v,-1e5,1e5,"Target coordinate"));
  const {A,N,C}=film.room, det=A[0]*N[1]-A[1]*N[0];
  const u=num(((x-C[0])*N[1]-(z-C[1])*N[0])/det,-1e5,1e5,"Target U");
  const v=num(((z-C[1])*A[0]-(x-C[0])*A[1])/det,-1e5,1e5,"Target V");
  let name="picked", k=1;
  while(names.includes(name)) name="picked_"+(++k);
  names.push(name);
  const a=subj.getStart()+1;
  return {source:source.slice(0,a)+"\n  "+name+": at("+[u,v,y].join(", ")+"),"+source.slice(a),name};
}

// No raw source or paths from callers. Reuse Review's checked literal editor.
export async function prepareCamera(root:string, film:FilmDoc, input:any) {
  let source=controls(root,film);
  const current=timings(source,film);
  const path:Step[]=film.route.waypoints.map(({u,v,dwell,speed})=>({u,v,dwell,speed}));
  const names=film.subjects.map(s=>s.name);
  const ease=current.looks.map(l=>l.ease);
  const labels=current.stops.map(s=>s.name);
  const extended=read(root,"src/motion.ts").includes("WALK_LENS_HEIGHT");
  let keep=true,detour=false;
  const changedHolds=new Set<Step>();
  const list:Array<any>=Array.isArray(input)?input:[input];
  check(list.length>0 && list.length<=64,"Choose 1 to 64 camera changes.");
  check(path.length>=2 && current.stops.length>=2 && current.looks.length,"Measure a first walk before using the camera tools.");
  const stops=()=>path.flatMap((w,i)=>w.dwell===undefined?[]:[i]);
  function setStep(index:number,key:"u"|"v"|"dwell"|"speed",value:number) {
    check(path[index], "Select a waypoint on this path.");
    source=applyToSources({[blocking]:source},{op:"set",ref:{list:"PATH",index},path:[key],value}).sources[blocking]!;
    path[index][key]=value;
  }
  function setLook(index:number,key:string,value:string|number) {
    source=applyToSources({[blocking]:source},{op:"set",ref:{list:"LOOKS",index},path:[key],value}).sources[blocking]!;
  }
  function label(index:number,value:string) {
    check(typeof value==="string" && value.trim().length>0 && value.length<=64,"Choose a beat name up to 64 characters.");
    labels[index]=value.trim();
    source=setSetting(source,"BEAT_NAMES",labels);
  }
  const expanded=list.flatMap(edit=>{
    if(edit?.kind!=="recipe") return [edit];
    check(Array.isArray(edit.stops) && Array.isArray(edit.looks) && edit.stops.length===current.stops.length &&
      edit.looks.length===current.looks.length, "Plan a fresh walk with the same number of beats and turns first.");
    const result:any[]=[{kind:"lens",hfov:edit.hfov,height:edit.height,keep:false}];
    edit.stops.forEach((s:any,i:number)=>{
      const index=current.stops[i].wp;
      result.push({kind:"hold",index,dwell:s.dwell},{kind:"name",index,name:s.name});
      if(i && s.speed!==undefined) result.push({kind:"pace",index,speed:s.speed});
    });
    edit.looks.forEach((l:any,index:number)=>{
      check(typeof l.target==="string" && !/^picked(_\d+)?$/.test(l.target),
        "Name and confirm the picked target in this room before reuse.");
      result.push({kind:"look",index,target:l.target,offset:l.o,duration:l.dur,ease:l.ease});
    });
    return result;
  });
  for (const e of expanded) {
    check(e && typeof e.kind==="string","Choose a camera action.");
    if (e.keep===false) keep=false;
    if (e.detour===true) detour=true;
    const i=e.index;
    if (!["lens","grade","check"].includes(e.kind)) check(Number.isInteger(i) && i>=0, "Choose an existing handle.");
    switch(e.kind) {
      case "check": break;
      case "move":
        setStep(i,"u",num(e.u,-1e5,1e5,"U"));
        setStep(i,"v",num(e.v,-1e5,1e5,"V"));
        break;
      case "pace":
        check(i>0,"The first handle has no arriving leg.");
        setStep(i,"speed",num(e.speed,.1,.85,"Arrival speed"));
        break;
      case "hold":
        setStep(i,"dwell",num(e.dwell,.1,120,"Hold"));
        changedHolds.add(path[i]);
        break;
      case "name":
        check(stops().includes(i),"Select a stop to name.");
        label(stops().indexOf(i),e.name);
        break;
      case "insert":
      case "remove": {
        const insert=e.kind==="insert";
        check(i>0 && i<path.length-(insert?0:1) && (!insert || path.length<40),"Choose an interior handle or segment (up to 40).");
        const step:Step|undefined=insert ? {u:num(e.u,-1e5,1e5,"U"),v:num(e.v,-1e5,1e5,"V"),
          ...(e.dwell===undefined?{}:{dwell:num(e.dwell,.1,120,"Hold")}),speed:path[i].speed} : undefined;
        if ((step ?? path[i]).dwell!==undefined) {
          const rank=stops().filter(idx=>idx<i).length;
          source=renumber(source,root,rank,insert?1:-1);
          if (insert) labels.splice(rank,0,"Stop "+(rank+1));
          else labels.splice(rank,1);
          source=setSetting(source,"BEAT_NAMES",labels);
        }
        source=splicePoint(source,i,step);
        if (step) path.splice(i,0,step);
        else path.splice(i,1);
        break;
      }
      case "lens":
        if(e.hfov!==undefined) source=setSetting(source,"LENS_HFOV",num(e.hfov,35,105,"Lens angle"));
        if(e.height!==undefined && e.height!==current.height) {
          check(extended,"This older project uses a fixed walking height.");
          source=setSetting(source,"WALK_LENS_HEIGHT",num(e.height,1.5,1.8,"Lens height"));
        }
        break;
      case "look": {
        check(current.looks[i],"Choose an existing gaze key.");
        let target=e.target;
        if(e.point!==undefined) {
          const added=addSubject(source,film,e.point,names);
          source=added.source;
          target=added.name;
        }
        if(target!==undefined) {
          check(typeof target==="string" && (names.includes(target) || ["path","pathLow"].includes(target)),
            "Confirm the target in this room first.");
          setLook(i,"target",target);
        }
        if(e.offset!==undefined) setLook(i,"o",num(e.offset,i ? -120:0,i ? 120:0,"Turn offset"));
        if(e.duration!==undefined) setLook(i,"dur",num(e.duration,.01,120,"Turn duration"));
        if(e.ease!==undefined && e.ease!==ease[i]) {
          check(extended,"This older project uses fixed minimum jerk easing.");
          ease[i]=num(e.ease,0,1,"Ease");
          source=setSetting(source,"TURN_EASE",ease);
        }
        break;
      }
      case "grade": {
        const {gradeEdit}=await import("./studioAssistant.mts");
        source=gradeEdit(source,film,e);
        break;
      }
      default: throw Error("Unknown camera edit.");
    }
  }
  for(let i=1;i<path.length;i++) check(Math.hypot(path[i].u-path[i-1].u,path[i].v-path[i-1].v)>=.08,
    "Leave at least 8 cm between handles.");
  const adjust=path.findLastIndex(w=>w.dwell!==undefined && !changedHolds.has(w));
  return {source,keep,adjust,dwell:path[adjust]?.dwell ?? 0,labels,detour};
}

type CueContext = {hfov:number;size:[number,number];sounds:(StopTie|number|null)[]};
function changes(root:string, film:FilmDoc, m:Metrics, labels:string[], samples:Sample[], cues:CueContext) {
  const {fps,frames}=film.timeline;
  const secs=(t:number)=>t.toFixed(2)+" s";
  const details=[
    frames+" → "+m.frames+" frames · "+secs(m.duration),
    "Clearance "+m.clearance.toFixed(2)+" m · peak "+m.peakSpeed.toFixed(2)+" m/s · "+m.turn.toFixed(1)+"°/s · "+m.acceleration.toFixed(2)+" m/s²",
    "Estimated soft centre on "+m.blurOver2px+" frames · "+m.noDepth+" without depth. Check focus after applying.",
  ];
  if(m.lensHeight<1.62 || m.lensHeight>1.68) details.push("Inspect the custom walking height. Median lens "+m.lensHeight.toFixed(2)+" m.");
  m.stops.forEach((s,i)=>details.push(labels[i]+" · "+secs(s.arr)+"–"+secs(Math.min(m.duration,s.dep))));
  m.looks.slice(1).forEach(l=>details.push("Turn to "+l.target+" at "+secs(l.t)+" over "+secs(l.dur)));
  const old=segments(film,"walk").filter(s=>s.label.startsWith("stop "));
  const shifted=m.stops.length!==old.length;
  const time=(t:number,tie?:StopTie|null)=>{
    if (tie) {
      const [kind,i]=tie.a;
      const s=m.stops[i];
      if(shifted || !s) return "stop numbers changed · review";
      return secs(t)+" → "+secs(s[kind]+tie.o)+" ("+kind+" "+(i+1)+")";
    }
    return secs(t)+(t>=m.frames/fps ? " · past new end" : " fixed");
  };
  if (!shifted) old.forEach((s,i)=>{
    const before=s.t1-s.t0, after=m.stops[i].dep-m.stops[i].arr;
    if(Math.abs(before-after)>.01) details.push(labels[i]+" hold "+secs(before)+" → "+secs(after));
  });
  for(const row of film.timeline.rows) {
    if(row.kind!=="segments" || ["walk","looks"].includes(row.id)) continue;
    for(const s of row.segments) {
      if(s.draftId!==undefined) continue;
      details.push(row.label+" · "+s.label+" · "+(s.wake?"wake follows picture · inspect":time(s.t0,s.anchor))+
        (s.endAt!==undefined?" to "+time(s.endAt,s.endAnchor):""));
    }
  }
  // Never include note text, draft values or world coordinates in an edit report.
  const notes=loadNotes(root).filter(n=>n.status==="open");
  const drafts=loadDrafts(root).filter(d=>d.status==="open");
  const times=notes.map(n=>n.frame);
  for(const d of drafts) times.push(d.frame);
  const pins=[...notes,...drafts].filter(n=>n.point).length;
  details.push(notes.length+" notes · "+drafts.length+" drafts/directions · "+pins+" world pins. Frame references and pins stay fixed. "+
    times.filter(f=>f>=m.frames).length+" beyond the new end. Review pins and stop-linked drafts.");
  if (pins) {
    const candidate={...film,track:{...film.track,camera:{...film.track.camera,hFov:cues.hfov},
      frames:samples.map((pose,frame)=>({...film.track.frames[0],...pose,frame}))}};
    for (const {frame,point} of [...notes,...drafts]) {
      if (!point || frame>=m.frames) continue;
      const visible=projectPoint(candidate,frame,point.world,cues.size);
      details.push("Pin at f"+frame+" · "+(visible ? "in frame, check occlusion" : "outside the new picture"));
    }
  }
  cues.sounds.forEach((at,i)=>{
    const label="Sound "+(i+1)+" · ";
    if (typeof at==="number") details.push(label+time(at));
    else if (at && Array.isArray(at.a)) {
      const [kind,index]=at.a, prior=old[index];
      if (shifted || !prior) details.push(label+"stop numbers changed · review");
      else details.push(label+time((kind==="arr"?prior.t0:prior.t1)+at.o,at));
    } else details.push(label+"follows its effect");
  });
  details.push("Sound follows its effect or stop tie. Fixed times and recorded tracks stay put. Recheck sync and rebuild the mix.");
  return details;
}

export async function cameraEdit(root:string,film:FilmDoc,edit:any):Promise<CameraResult> {
  const original=controls(root,film);
  const prepared=await prepareCamera(root,film,edit);
  return validate(root,film,original,prepared,edit);
}

// Called only with an internally verified snapshot or literal-transfer result.
// Never pass a client-supplied string to the project module loader.
export function validateCameraSource(root:string,film:FilmDoc,source:string) {
  return validate(root,film,controls(root,film),{
    source,keep:false,adjust:-1,dwell:0,detour:false,labels:setting<string[]>(source,"BEAT_NAMES",[]),
  });
}

async function validate(root:string,film:FilmDoc,original:string,prepared:Awaited<ReturnType<typeof prepareCamera>>,edit?:any):Promise<CameraResult> {
  const folder=mkdtempSync(join(root,"review/out/camera-"));
  try {
    const {source,keep,adjust,dwell,labels,detour}=prepared;
    writeFileSync(join(folder,"candidate.ts"),source);
    writeFileSync(join(folder,"fit.json"),JSON.stringify({frames:keep?film.timeline.frames:0,adjust,dwell,
      aim:edit?.kind==="look" ? edit.index : undefined,move:edit?.kind==="move"}));
    try {
      await exec(process.execPath,[resolve(import.meta.dirname,"../scripts/studio-camera.mts"),folder],{cwd:root,windowsHide:true,timeout:60000});
    } catch(err:any) {
      const message=String(err.stderr || err.message).split(/\r?\n/).find(s=>/^\w*Error:/.test(s));
      throw Error(message ?? "Unable to sample the new camera. Check motion and retry.");
    }
    const {issues,metrics,warnings,anchorSignature}=await geometry(root,folder);
    check(original===controls(root,film),"Walk changed. Review the latest camera before editing.");
    if(issues.length) {
      const issue=issues[0];
      if(detour && issue.detour?.length) {
        const actions=(Array.isArray(edit)?edit:[edit]).map(e=>({...e,detour:false}));
        issue.detour.forEach(([u,v],j)=>actions.push({kind:"insert",index:issue.segment+j+1,u,v}));
        const result:CameraResult=await cameraEdit(root,film,actions);
        result.details.unshift("Measured bypass · added "+issue.detour.length+" handles.");
        return result;
      }
      throw Object.assign(Error("Frame "+issue.frame+" · "+issue.message),{status:422,issue,issues});
    }
    const advice:AimAdvice|undefined = existsSync(join(folder,"aim.json")) ? JSON.parse(read(folder,"aim.json")) : undefined;
    if (advice && !advice.automatic) {
      // Only offer values that passed the complete camera and geometry checks.
      const {duration,hold,offset}=advice.fix;
      const actions=[{...edit,...(duration && {duration}),...(hold && {keep:false})}];
      if (offset) actions.push({kind:"look",index:offset.index,offset:offset.value});
      if (hold) actions.push({kind:"hold",...hold,keep:false});
      throw Object.assign(Error(advice.message),{status:422,issue:{kind:"timing",actions}});
    }
    metrics.stops.forEach((_,i)=>{labels[i] ||= "Stop "+(i+1);});
    const samples:Sample[]=JSON.parse(read(folder,"samples.json"));
    const cues:CueContext=JSON.parse(read(folder,"cues.json"));
    return {source:read(folder,"result.ts"),adjustment:advice?.message,details:[...changes(root,film,metrics,labels,samples,cues),...warnings],
      frames:metrics.frames,metrics,anchorSignature,beats:beats(metrics,labels,film.timeline.fps),
      samples};
  } finally { rmSync(folder,{recursive:true,force:true,maxRetries:3}); }
}
type CameraResult={source:string;adjustment?:string;details:string[];frames:number;metrics:Metrics;anchorSignature:string;
  beats:{name:string;lo:number;hi:number}[];samples:Sample[]};
