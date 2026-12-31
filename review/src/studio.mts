import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { FilmDoc } from "./film-types.ts";
import { editProjectFile, fileVersion, transferCue, recipeGrades } from "./filmEdit.mts";
import { framing, type Framing } from "./outputFilm.ts";
import type { History } from "./history.mts";
import { lastIssuedStepId } from "./history.mts";
import { readProgress } from "./progress.mts";
import { cameraDigest, digest, studioFile, verifyLock, type ProtectedRange } from "./studioLock.mts";
import { cameraEdit, cameraMap, cameraRecipe, validateCameraSource } from "./studioCamera.mts";
import { propose } from "./studioAssistant.mts";
import { finish } from "./studioFinish.mts";

const path = "src/blocking.ts";
const framingFile = "review/out/framing.json";
function outputPreferences(root:string,frames:number) {
  if (!fileVersion(root,framingFile)) return [];
  const raw=JSON.parse(readFileSync(join(root,framingFile),"utf8")) as Record<string,Framing>;
  return Object.values(raw).map(v=>framing(v,frames));
}
const conflict = (message="This cut has changed. Review the current film before trying again."): never => {
  throw Object.assign(new Error(message),{status:409});
};
const label = (s:unknown) => typeof s==="string" && s.trim() && s.length<=80 ? s.trim() : conflict("Give the cut a name of up to 80 characters.");
type Meta = {id:string;name:string;base:string;at:string;frames:number;file:string;scene:string};
type Recent = {step:number;parent:number;before:string;after:string;content:string;title:string;lock?:string};
type Index = {versions:Meta[];lock:ProtectedRange|null;recent?:Recent};
type Snapshot = {source:string;film:FilmDoc;recipe?:unknown;dependencies:Record<string,string>};
type Options = {film:()=>FilmDoc|null;history:History;refresh:()=>Promise<{film:FilmDoc}>;busy:()=>boolean};
const snapshotPath = (key:string) => /^[0-9a-f]{64}$/.test(key) ? "review/cuts/"+key+".json" : conflict("Invalid snapshot.");
function readIndex(root:string) {
  const revision=fileVersion(root,studioFile);
  const index:Index=revision ? JSON.parse(readFileSync(join(root,studioFile),"utf8")) : {versions:[],lock:null};
  if (!Array.isArray(index.versions)) conflict("Check the version catalog in review/studio.json.");
  return {index,revision};
}
function identity(root:string,film:FilmDoc,index:Index) {
  if (!film.scanStamps["scene.ply"]) conflict("Missing scan. Relink public/scene.ply and check the calibration.");
  const versions = film.sourceVersions;
  for (const key of [path,"src/gfxItems.ts","src/scene.json"] as const) {
    if (versions?.[key]!==fileVersion(root,key)) conflict("Wait for the updated film to load and retry.");
  }
  for (const [name,stamp] of Object.entries(film.scanStamps)) {
    if (!name || name.includes("..") || /[\\/:]/.test(name)) conflict("Check the project scan names.");
    const st=statSync(join(root,"public",name),{throwIfNoEntry:false});
    if (!st?.isFile() || st.size+"-"+st.mtimeMs!==stamp) conflict("The scan changed or disappeared. Restore it and check calibration before editing.");
  }
  const deps=Object.fromEntries(["src/motion.ts","src/room.ts","src/shape.ts","src/generated/floor.json",
    "src/generated/afdepth.json","src/generated/exposure.json","walk-brief.json","tools/out/survey-review.json"].map(k=>[k,fileVersion(root,k)]));
  const scene=digest(JSON.stringify([film.scanStamps,versions?.["src/scene.json"],deps["src/motion.ts"],deps["src/generated/floor.json"]]));
  const content=digest(JSON.stringify([scene,versions,deps,film.fxKey,film.walkKey]));
  return {deps,scene,content,base:digest(JSON.stringify([content,index.lock]))};
}
export function timelineStudio(root:string,o:Options) {
  let applying=false;
  const current=()=>o.film() ?? conflict("Wait for a playable film.");
  function state() {
    const film=current(), {index,revision}=readIndex(root);
    const {base,scene,content}=identity(root,film,index);
    const recent=index.recent, step=o.history.lastStepId();
    const redo=recent && step===recent.parent && lastIssuedStepId(root)===recent.step && recent.before===content;
    return {base,content,revision,step,redo:redo?recent.title:null,undo:recent?.step===step&&content===recent.after&&(!index.lock||index.lock.digest===recent.lock)?recent.title:null,
      lock:index.lock, versions:index.versions.map(v=>({...v,compatible:v.scene===scene,current:v.base===content})),
      history:o.history.list(10).map(({id,at,label,who})=>({id,at,label,who}))};
  }
  async function run(action:string,body:any) {
    if (action==="state") return state();
    const film=current();
    if (action==="finish" && ["status","frame","end","cancel","resume","fail"].includes(body.op)) return finish(root,film,body,o.refresh);
    const {index,revision}=readIndex(root);
    const initial=identity(root,film,index);
    const check=()=>{
      if (body.base!==initial.base || identity(root,current(),index).base!==initial.base || fileVersion(root,studioFile)!==revision)
        conflict();
    };
    check();
    const persist=()=>editProjectFile(root,studioFile,()=>JSON.stringify(index),revision);
    const getVersion=()=>index.versions.find(v=>v.id===body.id) ?? conflict("Choose a saved cut.");
    function load(v:Meta):Snapshot {
      const file=snapshotPath(v.file);
      if (fileVersion(root,file)!==v.file) conflict("The saved cut is missing or damaged. The working cut is unchanged.");
      const data:Snapshot=JSON.parse(readFileSync(join(root,file),"utf8"));
      if (digest(data.source)!==data.film.sourceVersions?.[path]) conflict("The saved source no longer matches its camera.");
      return data;
    }
    function save(doc:FilmDoc,name:string) {
      const {content,scene,deps}=identity(root,doc,index);
      let recipe:unknown;
      try { recipe=cameraRecipe(root,doc); } catch { /* Existing free-form walks are still valid snapshots. */ }
      const raw=JSON.stringify({source:readFileSync(join(root,path),"utf8"),film:doc,recipe,dependencies:deps});
      const file=digest(raw), rel=snapshotPath(file);
      if (fileVersion(root,rel)!==file) editProjectFile(root,rel,()=>raw,"");
      const entry={id:randomUUID(),name,base:content,at:new Date().toISOString(),frames:doc.timeline.frames,file,scene};
      index.versions.push(entry);
      return entry.id;
    }
    if (action==="map") return cameraMap(root,film);
    if (action==="propose") return propose(root,film,body);
    if (action==="finish") {
      if (applying || o.busy()) conflict("Wait for the current change or master render to finish.");
      return finish(root,film,body,o.refresh);
    }
    if (action==="snapshot") {
      const v=getVersion();
      if (v.scene!==initial.scene) conflict("Saved camera belongs to a different scan or calibration.");
      const saved=load(v);
      let working;
      try {working=cameraRecipe(root,film);} catch { /* Free-form walks can still compare by time. */ }
      return {film:saved.film,recipe:saved.recipe,working,name:v.name};
    }
    if (action==="recipe") {
      const camera=cameraRecipe(root,film);
      return {format:"review-recipe",version:1,camera,shape:film.track.shape??"16:9",fps:film.timeline.fps,
        outputs:["16:9","9:16"],framing:outputPreferences(root,film.timeline.frames),
        grades:recipeGrades(readFileSync(join(root,path),"utf8"))};
    }
    if (action==="measure") {
      const {source,samples,...result}=await cameraEdit(root,film,body.edit);
      check();
      if (samples) verifyLock(root,film,samples);
      return result;
    }
    if (action==="preferences") {
      if (!Array.isArray(body.framing) || body.framing.length>4 || o.busy() || applying) conflict("Check the framing settings and retry.");
      const prefs=body.framing.map((f:Framing)=>framing(f,film.timeline.frames));
      if(prefs.some((f:Framing)=>f.look && !film.looks?.some(l=>l.id===f.look&&!l.problem))) conflict("Match the saved look in this room first.");
      editProjectFile(root,framingFile,s=>{
        const settings=s?JSON.parse(s):{};
        for(const p of prefs) settings[p.shape]=p;
        return JSON.stringify(settings);
      },body.framingRevision);
      return {shapes:prefs.map((f:Framing)=>f.shape)};
    }
    if (applying || o.busy()) conflict("Finish the current edit or master render first.");
    applying=true;
    try {
      if (action==="lock") {
        index.lock=body.clear ? null : {lo:body.lo,hi:body.hi,digest:cameraDigest(film,body.lo,body.hi)};
        persist();
        return {lock:index.lock};
      }
      if (action==="save" || action==="duplicate" || action==="rename" || action==="discard") {
        if (body.revision!==undefined && body.revision!==revision) conflict("The list of cuts changed in another tab.");
        let id=body.id;
        if (action==="save") id=save(film,label(body.name));
        else {
          const v=getVersion();
          if (action==="duplicate") {
            id=randomUUID();
            index.versions.push({...v,id,name:label(body.name),at:new Date().toISOString()});
          } else if (action==="rename") v.name=label(body.name);
          else index.versions.splice(index.versions.indexOf(v),1);
        }
        persist();
        return {id};
      }
      if (action==="undo") {
        if (body.step!==index.recent?.step || !state().undo) conflict("Undo only the latest studio edit here.");
        const step=o.history.undo();
        await o.refresh();
        return {step:step.id};
      }
      let next="", expected=0, details:string[]=[], title="Edit camera", result:object={};
      const name=body.saveAs===undefined?undefined:label(body.saveAs);
      if (action==="redo") {
        const recent=index.recent;
        if (!recent || !state().redo) return conflict("A later edit prevents redo.");
        next=recent.content;
        title=recent.title;
      } else if (action==="restore" || action==="copy" || action==="previewCopy") {
        const v=getVersion();
        if (v.scene!==initial.scene) conflict("Calibration or scan changed. Resolve landmarks on the new layout first.");
        const saved=load(v);
        if (action==="restore") {
          next=saved.source;
          title="Restore "+v.name;
          expected=v.frames;
          details=["Restores blocking and look cues. Current graphics, notes, survey and derived measurements stay in the project."];
        } else {
          const copy=transferCue(readFileSync(join(root,path),"utf8"),saved.source,body.list,body.index);
          if (action==="previewCopy") return {...copy.preview,ticket:digest(JSON.stringify(copy.preview))};
          if (body.ticket!==digest(JSON.stringify(copy.preview))) conflict("Review the changed cue first.");
          next=copy.source;
          title="Copy "+body.list+" "+(body.index+1)+" from "+v.name;
        }
      } else if (action==="camera") {
        const change=await cameraEdit(root,film,body.edit);
        if (change.samples) verifyLock(root,film,change.samples);
        const {source,samples,...info}=change;
        next=source;
        details=change.details;
        expected=change.frames;
        result=info;
        if (name) title="Direct "+name;
      } else throw Error("Unknown studio action.");
      if (action!=="redo" && fileVersion(root,"walk-brief.json")) {
        const progress=await readProgress(root);
        if (!progress.canPlan) conflict(progress.issue??"Confirm landmarks first.");
        if (action==="copy" || action==="restore") {
          const measured=await validateCameraSource(root,film,next);
          verifyLock(root,film,measured.samples);
          expected=measured.frames;
          details.push(...measured.details);
        }
      }
      check();
      if (o.busy()) conflict();
      const previous=readFileSync(join(root,path),"utf8");
      if (next===previous) {
        if (!name) return {frames:film.timeline.frames,details:["Already current."],unchanged:true};
        const id=save(film,name);
        persist();
        return {id,frames:film.timeline.frames,details,unchanged:true};
      }
      if (!index.versions.length) save(film,"Original");
      o.history.record([path],"outside","file changed outside the window");
      const parent=o.history.lastStepId();
      const written=editProjectFile(root,path,()=>next,film.sourceVersions![path]);
      let step;
      try {
        step=o.history.record([path],"window",title);
        if (!step) conflict();
        const rebuilt=(await o.refresh()).film;
        const updated=identity(root,rebuilt,index);
        if (rebuilt.sourceVersions?.[path]!==written || current().sourceVersions?.[path]!==written ||
            (expected && rebuilt.timeline.frames!==expected) || updated.scene!==initial.scene ||
            rebuilt.sourceVersions?.["src/gfxItems.ts"]!==film.sourceVersions?.["src/gfxItems.ts"] ||
            Object.keys(initial.deps).some(key=>updated.deps[key]!==initial.deps[key]) || o.history.lastStepId()!==step!.id) conflict();
        verifyLock(root,rebuilt);
        const id=name?save(rebuilt,name):undefined;
        index.recent={step:step!.id,parent,before:initial.content,after:updated.content,content:next,title,lock:index.lock?.digest};
        persist();
        return {...result,id,step:step!.id,frames:rebuilt.timeline.frames,details};
      } catch (err) {
        if (fileVersion(root,path)===written) {
          if (step && o.history.lastStepId()===step.id) o.history.undo();
          else {
            editProjectFile(root,path,()=>previous,written);
            o.history.record([path],"window","Recover last playable cut");
          }
          await o.refresh().catch(()=>{});
        }
        throw err;
      }
    } finally { applying=false; }
  }
  return {run,state,active:()=>applying,locked:()=>!!readIndex(root).index.lock};
}
