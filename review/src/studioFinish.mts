import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { shapeSize } from "../../core/src/shape.ts";
import type { FilmDoc } from "./film-types.ts";
import { editProjectFile, fileVersion } from "./filmEdit.mts";
import { focusFindings, framing, outputFilm, type Framing, type FramingSet } from "./outputFilm.ts";
import { readProgress } from "./progress.mts";
import { renderPython } from "./renderPython.mts";

const execute = promisify(execFile);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const meta = "review/out/framing.json", log = "review/out/deliveries.json";
const af = "src/generated/afdepth.json", ae = "src/generated/exposure.json";
const core = resolve(import.meta.dirname, "../../core/tools");
const tools = resolve(import.meta.dirname, "../../tools");
const py = (root: string) => renderPython(root, process.platform);
const bad = (message: string) => Object.assign(new Error(message), { status: 409 });
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(-500);

function read(root: string, file: string, fallback: any = {}) {
  const v = fileVersion(root, file);
  return v ? JSON.parse(readFileSync(join(root, file),"utf8")) : fallback;
}
function out(root: string) {
  const folder = join(root, "review/out");
  mkdirSync(folder, { recursive:true });
  if (realpathSync.native(folder) !== join(realpathSync.native(root), "review/out")) throw bad("Use a project-local output directory.");
  return folder;
}
function requireSources(root: string, film: FilmDoc) {
  if (!film.sourceVersions || Object.entries(film.sourceVersions).some(([file,v]) => fileVersion(root,file) !== v))
    throw bad("The cut changed. Reopen Finish on the rebuilt film.");
  for (const name of new Set(["scene.ply", ...film.track.film?.places.flatMap(p => p.files) ?? []])) {
    const st = statSync(join(root,"public",name), {throwIfNoEntry:false});
    if (!st || film.scanStamps[name] !== st.size + "-" + st.mtimeMs) throw bad("Missing or changed scan. Restore the source and rebuild.");
  }
}
const pose = (film: FilmDoc) => hash([film.track.scene, film.scanStamps, film.track.camera, film.track.frames.map(f=>[f.pos,f.quat])]);
const exposureKey = (film: FilmDoc) => {
  const effects=film.track.fx;
  const saved=effects?.items.filter(item=>!("draft" in item && item.draft));
  return hash([pose(film),saved?.length ? {...effects,items:saved} : null,film.background,film.track.frames.map(f=>f.focus),film.sourceVersions]);
};
export const renderIdentity = (film: FilmDoc, spec: unknown) =>
  hash(["review-draft-v1", film.sourceVersions, film.engineKey, film.scanStamps, film.track, film.background, spec]);

// Install just the measured data. A failed rebuild must not overwrite a later writer.
async function install(root: string, film: FilmDoc, rel: string, old: string, value: any, refresh: () => Promise<any>) {
  requireSources(root,film);
  let before: string | null = null;
  const written = editProjectFile(root,rel,source => { before=source; return JSON.stringify(value); },old);
  try {
    const next: FilmDoc = (await refresh()).film;
    requireSources(root,next);
    if (fileVersion(root,rel) !== written || pose(next) !== pose(film) ||
        (rel === af ? !!next.stale.focus :
          exposureKey(next)!==value.review.key || next.track.frames.some((f,i)=>f.ev !== value.ev[i] || hash(f.wb)!==hash(value.wb[i]))))
      throw bad("Rebuild did not match these measurements. Retry.");
    return next;
  } catch (e) {
    if (fileVersion(root,rel) === written) {
      editProjectFile(root,rel,()=>before,written);
      await refresh().catch(()=>{});
    }
    throw e;
  }
}

async function focus(root: string, film: FilmDoc, refresh: () => Promise<any>) {
  if (film.track.film) throw bad("Multi-place focus needs the full scene timeline. Run tools/afdepth.py.");
  const old = fileVersion(root,af);
  const work = mkdtempSync(join(out(root),"af-"));
  try {
    for (const dir of ["src/generated","tools/out"]) mkdirSync(join(work,dir),{recursive:true});
    for (const file of ["afdepth.py","scene.py","depthgrid.py"]) copyFileSync(join(core,file), join(work,"tools",file));
    // Only a path to the read-only source is given to the existing Python meter.
    writeFileSync(join(work,"src/scene.json"), JSON.stringify({...read(root,"src/scene.json"),ply:join(root,"public/scene.ply")}));
    const perFrame = film.track.frames.map(({pos:[x,y,z], quat:[a,b,c,w]}) => ({
      x,y,z, yaw:Math.atan2(2*(a*a+b*b)-1, -2*(a*c+b*w)), pitch:Math.asin(Math.max(-1,Math.min(1,2*(a*w-b*c)))),
    }));
    writeFileSync(join(work,"tools/out/timeline.json"),JSON.stringify({perFrame,fps:film.track.fps,size:film.track.size}));
    const meter=resolve(import.meta.dirname,"../scripts/studio-focus.py");
    await execute(py(root),["-I","-B","-X","utf8",meter],{cwd:work,windowsHide:true,timeout:120000});
    const measured = read(work,af);
    if (measured.frames !== film.timeline.frames || !measured.depth.some((d:number)=>d < 29.9)) throw bad("No reliable focus hits. Check calibration.");
    // AF's checksum uses t=f/fps, but rays above use the optical pose at mid-readout.
    measured.checksum = film.track.checksum;
    const before = focusFindings(film,measured.studioCenter.samples);
    measured.review = { pose:pose(film), before };
    const next = await install(root,film,af,old,measured,refresh);
    return { before, after:focusFindings(next,measured.studioCenter.samples) };
  } finally { rmSync(work,{recursive:true,force:true,maxRetries:3}); }
}

type Audio = { source:string; level:number; delay:number; fade:number; digest:string } | null;
type Tier = "preview" | "1080p" | "4K";
type Spec = { lo:number; hi:number; config:Framing; meter:boolean; audio:Audio; tier:Tier };
type RecordRow = Spec & {
  id:string; key:string; base:string; state:"running"|"failed"|"cancelled"|"complete"|"measured";
  file?:string; sha?:string; bytes?:number; reason?:string; warning?:string; width:number; height:number; fps:number;
  started:number; seconds?:number; checked?:string; samples?:number[];
};
type Job = {
  row:RecordRow; cut:FilmDoc; next:number; scratch:string; path:string; current:boolean;
  encoder:ChildProcessWithoutNullStreams; exit:Promise<number|null>; tail:string; timer?:NodeJS.Timeout;
  aeVersion:string; sealing:boolean; stop?:Promise<void>; chunks:Buffer[]; received:number; writer:string;
};
const jobs = new Map<string,Job>();
// A failed final write leaves the running row on disk. Keep the verified
// result available to all tabs until Review closes this project.
const unsaved = new Map<string,Map<string,RecordRow>>();
const measuring = new Map<string,Promise<unknown>>();
export const activity = (root:string) => jobs.get(root)?.row.meter ? "exposure measurement" :
  jobs.has(root) ? "draft render" : measuring.has(root) ? "focus measurement" : null;
export const busy = (root:string) => !!activity(root);
function rows(root:string):RecordRow[] {
  const results=unsaved.get(root);
  return read(root,log,[]).map((saved:RecordRow)=>{
    const result=saved.state==="running" && results?.get(saved.id);
    return result ? {...result,unsaved:true} : saved;
  });
}
function save(root:string,row:RecordRow) {
  editProjectFile(root,log,src=>JSON.stringify([row,...(src ? JSON.parse(src) : []).filter((x:RecordRow)=>x.id!==row.id)]));
}
function fileHash(path:string) {
  const h=createHash("sha256"), block=Buffer.allocUnsafe(1024*1024);
  const fd=openSync(path,"r");
  try {
    for (let size;(size=readSync(fd,block))>0;) h.update(block.subarray(0,size));
    return h.digest("hex");
  } finally { closeSync(fd); }
}
const verified = new Map<string,{stamp:string; sha:string}>();
function playable(root:string,row:RecordRow) {
  if (row.state !== "complete" || !row.file || !/^review\/out\/cut_\d+x\d+_v\d+\.mp4$/.test(row.file)) return null;
  const path = join(out(root),row.file.slice("review/out/".length));
  const st = lstatSync(path,{bigint:true,throwIfNoEntry:false});
  if (!st?.isFile() || Number(st.size)!==row.bytes) return null;
  const stamp = [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join("/");
  let entry = verified.get(path);
  if (entry?.stamp!==stamp) {
    entry = {stamp,sha:fileHash(path)};
    verified.set(path,entry);
  }
  return entry.sha===row.sha ? path : null;
}
export function movie(root:string,id:string) {
  const row = unsaved.get(root)?.get(id) ?? rows(root).find(r=>r.id===id);
  return row ? playable(root,row) : null;
}
function finishRow(root:string,job:Job,state:RecordRow["state"],reason?:string) {
  if (jobs.get(root)!==job) return;
  jobs.delete(root);
  clearTimeout(job.timer);
  Object.assign(job.row,{state,seconds:(Date.now()-job.row.started)/1000,reason});
  let recordWarning: string | undefined;
  try { save(root,job.row); } catch (err) {
    console.warn("Could not save draft status.",err);
    if (state==="complete" || state==="measured") {
      const results=unsaved.get(root) ?? new Map<string,RecordRow>();
      results.set(job.row.id,job.row);
      unsaved.set(root,results);
      const saved=state==="complete" ? "The movie is in "+job.row.file+"." : "Exposure was rebuilt and checked.";
      recordWarning=saved+" Its record could not be written. "+errorText(err);
    }
  }
  try { rmSync(job.scratch,{recursive:true,force:true,maxRetries:3}); }
  catch (err) { console.warn("Could not remove draft files.",err); }
  return recordWarning;
}
function stop(root:string,job:Job,reason?:string) {
  return job.stop ??= (async()=>{
    clearTimeout(job.timer);
    job.encoder.stdin.end(); // cooperative EOF, no killTree
    await job.exit;
    finishRow(root,job,reason ? "failed" : "cancelled",reason);
  })();
}
export async function close(root:string) {
  const job=jobs.get(root); if(job) await stop(root,job);
  await measuring.get(root)?.catch(()=>{});
  unsaved.delete(root);
}
function touch(root:string,job:Job) {
  clearTimeout(job.timer);
  job.timer = setTimeout(()=>void stop(root,job,"Drawing stopped. Reopen the project and retry.").catch(err=>console.warn("Could not stop draft.",err)),120000);
  job.timer.unref();
}

// Only a parent that holds the machine-wide reservation can supply this token (never accepted over HTTP).
function inheritedLock() {
  const {SPLAT_GPU_LOCK:path,SPLAT_STUDIO_PARENT_TOKEN:token}=process.env;
  if (!path || !token) return false;
  const record = JSON.parse(readFileSync(path,"utf8"));
  if (record.token !== token || !Number.isInteger(record.pid)) throw bad("The parent reservation changed.");
  process.kill(record.pid,0);
  return true;
}

function audioSpec(root:string,film:FilmDoc,values:any):Audio {
  if (!values?.on) return null;
  const source = film.sound;
  const {level,delay,fade} = values;
  if (!source || !["mix.wav","audio.wav","ambience.wav"].includes(source) || ![level,delay,fade].every(Number.isFinite) ||
    level < -60 || level > 6 || delay < 0 || delay > 60 || fade < 0 || fade > 30) throw bad("Check sound source, level, delay and fades.");
  return {source,level,delay,fade,digest:fileVersion(root,"public/"+source)};
}
function command(root:string,row:RecordRow,path:string) {
  const {fps,lo,hi,audio}=row, duration=(hi+1-lo)/fps;
  const args=["-hide_banner","-loglevel","error","-nostdin","-f","image2pipe","-framerate",String(fps),"-c:v","png","-i","pipe:0"];
  if (audio) {
    const fade = Math.min(duration/2,audio.fade);
    args.push("-i",join(root,"public",audio.source),"-af",
      ["adelay="+Math.round(1000*audio.delay)+":all=1","apad","atrim=start="+lo/fps+":duration="+duration,"asetpts=PTS-STARTPTS",
       "volume="+audio.level+"dB",...(fade ? ["afade=t=in:d="+fade,"afade=t=out:st="+(duration-fade)+":d="+fade] : [])].join(","),
      "-c:a","aac","-ar","48000","-b:a","192k");
  } else args.push("-an");
  args.push("-vf","scale=out_color_matrix=bt709:out_range=tv,format=yuv420p","-color_primaries","bt709",
    "-color_trc","bt709","-colorspace","bt709","-c:v","libx264","-crf",row.meter?"14":row.tier==="4K"?"10":row.tier==="1080p"?"12":"17",
    "-bsf:v","h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0",
    "-movflags","+faststart","-n",path);
  return inheritedLock() ? ["ffmpeg",...args] : [py(root),"-I","-B",join(tools,"gpulock.py"),"run","--name","Review draft",
    "--wait","0","--project",root,"--warn-low-memory","--new-output",path,"--","ffmpeg",...args];
}
export function checkDisk(free:number,frames:number,width:number,height:number) {
  const required = Math.ceil(16*1024*1024 + frames * width * height * .45);
  if (free < required) throw bad("Insufficient disk space. Free "+Math.ceil(required/1048576)+" MiB and retry.");
  return required;
}
async function start(root:string,film:FilmDoc,b:any) {
  const {lo,hi,base}=b, meter=b.meter===true;
  if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo<0 || lo>hi || hi>=film.timeline.frames ||
      (meter && (lo!==0 || hi!==film.timeline.frames-1))) throw bad("Check the inclusive frame range.");
  const config:Framing=meter ? {shape:film.track.shape??"16:9",from:0,yaw:0,pitch:0,look:null,grade:null,light:1}
    : framing(b.config,film.timeline.frames);
  const cut=outputFilm(film,config);
  const tier:Tier=meter?"preview":b.tier??"preview";
  if (!["preview","1080p","4K"].includes(tier)) throw bad("Choose a supported output resolution.");
  const [width,height]=shapeSize(config.shape,meter?"meter":tier);
  const spec={lo,hi,config,meter,tier,audio:meter?null:audioSpec(root,film,b.audio)};
  const key=renderIdentity(cut,spec);
  const previous=rows(root);
  if (!meter) {
    const reusable=previous.find(r=>r.key===key && playable(root,r));
    if (reusable) return {reused:true,row:reusable};
  }
  const dir=out(root), disk=statfsSync(dir);
  checkDisk(disk.bavail*disk.bsize,hi-lo+1,width,height);
  const row:RecordRow={...spec,id:randomUUID(),key,base,state:"running",width,height,fps:film.timeline.fps,started:Date.now()};
  const scratch=mkdtempSync(join(dir,"draft-")), path=join(scratch,"render.mp4");
  const [exe,...args]=command(root,row,path);
  const encoder=spawn(exe,args,{cwd:root,windowsHide:true,stdio:"pipe"});
  const exit=new Promise<number|null>(done=>{ encoder.once("close",done); encoder.once("error",()=>done(null)); });
  const job:Job={row,cut,next:lo,scratch,path,current:false,encoder,exit,tail:"",aeVersion:fileVersion(root,ae),sealing:false,chunks:[],received:0,writer:randomUUID()};
  const collect=(data:Buffer)=>{job.tail=(job.tail+data.toString()).slice(-2048);};
  encoder.stderr.on("data",collect);
  encoder.stdin.on("error",e=>collect(Buffer.from(e.message)));
  jobs.set(root,job);
  try {
    save(root,row);
    if (exe!=="ffmpeg") {
      const ready=new Promise<void>((ok,fail)=>{
        createInterface({input:encoder.stdout}).on("line",line=>{
          if (line.startsWith("[gpulock] warning ")) row.warning=line.slice("[gpulock] warning ".length);
          if (line==="[gpulock] output reserved") ok();
        });
        void exit.then(()=>fail(bad(job.tail||"Encoder failed to reserve the GPU.")));
      });
      await ready;
      if (row.warning) save(root,row);
    }
    touch(root,job);
    return {row,cut,next:job.next,writer:job.writer};
  } catch (err) { await stop(root,job,errorText(err)); throw err; }
}

async function push(root:string,job:Job,b:any) {
  if (job.current || job.stop || job.sealing || b.frame!==job.next || job.next>job.row.hi) throw bad("Frame already received or out of order.");
  job.current=true;
  try {
    if (process.env.SPLAT_STUDIO_PARENT_TOKEN && !inheritedLock()) throw bad("The parent reservation ended.");
    if ((b.offset??0)!==job.received || typeof b.png!=="string") throw bad("Out-of-order image bytes.");
    const piece=Buffer.from(b.png.replace(/^data:image\/png;base64,/,""),"base64");
    job.received+=piece.length;
    if (!piece.length || job.received>job.row.width*job.row.height*5+65536) throw bad("Unexpected image size.");
    if (b.more===true) {
      job.chunks.push(piece);
      touch(root,job);
      return {received:job.received};
    }
    const png=job.chunks.length?Buffer.concat([...job.chunks,piece]):piece;
    job.chunks=[]; job.received=0;
    if (png.length<33 || png.readUInt32BE(0)!==0x89504e47 ||
        png.readUInt32BE(16)!==job.row.width || png.readUInt32BE(20)!==job.row.height)
      throw bad("Invalid PNG or wrong output size.");
    if ([job.row.lo,Math.floor((job.row.lo+job.row.hi)/2),job.row.hi].includes(b.frame)) {
      writeFileSync(join(job.scratch,b.frame+".png"),png,{flag:"wx"});
      (job.row.samples??=[]).push(b.frame);
    }
    await new Promise<void>((done,fail)=>job.encoder.stdin.write(png,e=>e?fail(e):done()));
    touch(root,job);
    return {next:++job.next};
  } catch (e) { await stop(root,job,errorText(e)); throw e; }
  finally { job.current=false; }
}

async function end(root:string,job:Job,refresh:()=>Promise<any>) {
  const {row,cut,path}=job;
  if (job.current || job.sealing || job.stop || job.next!==row.hi+1) throw bad("Not all frames have arrived.");
  job.sealing=true;
  clearTimeout(job.timer);
  job.encoder.stdin.end();
  try {
    const count=row.hi+1-row.lo;
    if (await job.exit!==0) throw bad(job.tail||"Video encoding failed.");
    const info=JSON.parse((await execute("ffprobe",["-v","error","-count_frames","-show_streams","-of","json",path],{windowsHide:true,timeout:120000})).stdout);
    const v=info.streams.find((s:any)=>s.codec_type==="video");
    if (v?.width!==row.width || v?.height!==row.height || Number(v.nb_read_frames)!==count || !Number.isFinite(Number(v.duration)) ||
        Math.abs(Number(v.duration)-count/row.fps)>0.001 || [v.color_space,v.color_transfer,v.color_primaries].some(c=>c!=="bt709") ||
        info.streams.some((s:any)=>s.codec_type==="audio")!==!!row.audio) throw bad("Decoded frames, timing, color or sound do not match the plan.");
    if (job.stop) throw bad("Cancelled.");
    if (row.meter) {
      const target=join(job.scratch,"exposure.json");
      await execute(py(root),["-I","-B",join(core,"exposure.py"),path,target],{windowsHide:true,timeout:120000});
      const values=JSON.parse(readFileSync(target,"utf8"));
      if (values.ev.length!==count || !values.ev.every(Number.isFinite)) throw bad("Missing exposure samples.");
      if (job.stop) throw bad("Cancelled.");
      values.review={key:exposureKey(cut)};
      await install(root,cut,ae,job.aeVersion,values,refresh);
      row.checked="Metered all frames and verified exposure after rebuild.";
    } else {
      const {stdout}=await execute(py(root),["-I","-B","-X","utf8",join(tools,"vidqa.py"),path,"--frames",String(count),
        ...(row.audio?[]:["--no-audio-ok"])],{windowsHide:true,timeout:120000}).catch(e=>{throw bad(e.stdout||errorText(e));});
      if (job.stop) throw bad("Cancelled.");
      row.checked=stdout.trim();
      const folder=out(root), prefix="cut_"+row.width+"x"+row.height+"_v";
      let n=1;
      while (existsSync(join(folder,prefix+n+".mp4"))) n++;
      const name=prefix+n+".mp4";
      const proof=join(folder,row.id);
      mkdirSync(proof);
      for (const frame of row.samples??[]) copyFileSync(join(job.scratch,frame+".png"),join(proof,frame+".png"));
      writeFileSync(join(proof,"track.json"),JSON.stringify(cut.track));
      row.bytes=statSync(path).size;
      row.sha=fileHash(path);
      // Never replace an earlier version, even on a volume without hard links.
      try { linkSync(path,join(folder,name)); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code==="EEXIST") throw e;
        copyFileSync(path,join(folder,name),constants.COPYFILE_EXCL);
      }
      row.file="review/out/"+name;
    }
    return {row,recordWarning:finishRow(root,job,row.meter?"measured":"complete")};
  } catch (err) { await stop(root,job,errorText(err)); throw err; }
}

async function status(root:string,film:FilmDoc,job?:Job) {
  const depth=read(root,af), levels=read(root,ae);
  const records=rows(root).map(row=>{
    if (row.state==="running" && row.id!==job?.row.id) return {...row,state:"failed",reason:"Worker interrupted. Retry this range."};
    if (row.state==="complete" && !playable(root,row)) return {...row,state:"failed",reason:"Missing or changed movie. Restore the file or retry."};
    return row;
  });
  const survey=await readProgress(root);
  const measured=depth.review?.pose===pose(film) && !film.stale.focus && depth.studioCenter?.samples;
  const exposure=levels.review?.key===exposureKey(film) && !film.stale.exposure;
  return {
    records, active:job && {row:job.row,next:job.next,sealing:job.sealing},
    config:read(root,meta) as FramingSet, revision:fileVersion(root,meta),
    focus:measured ? {before:depth.review.before,after:focusFindings(film,depth.studioCenter.samples),
      estimated:depth.studioCenter.estimated,zoneMissing:depth.studioCenter.zoneMissing,
      isEstimate:depth.studioCenter.isEstimate} : null,
    focusState:measured?"measured":film.stale.focus || depth.review ? "stale" : "unknown",
    exposure:exposure ? {low:Math.min(...levels.ev),high:Math.max(...levels.ev)} : null,
    exposureState:exposure?"measured":film.stale.exposure || levels.review ? "stale" : "unknown",
    people:{views:survey.views, reviewed:survey.reviewed, uncertain:survey.uncertain, found:survey.found, issue:survey.issue},
  };
}
export async function finish(root:string,film:FilmDoc,b:any,refresh:()=>Promise<any>):Promise<any> {
  const job=jobs.get(root);
  if (b.op==="status") return status(root,film,job);
  if (["cancel","resume","frame","end","fail"].includes(b.op)) {
    if (!job || job.row.id!==b.id) throw bad("This render is no longer active.");
    // An explicitly resumed tab becomes the only writer. A delayed frame or failure from
    // a previously suspended tab must not corrupt the new stream or cancel that work.
    if (["frame","end","fail"].includes(b.op) && b.writer!==job.writer) throw bad("This render moved to a different tab.");
    if (b.op==="cancel" || b.op==="fail") { await stop(root,job,b.op==="fail"?String(b.reason).slice(0,300):undefined); return {row:job.row}; }
    if (b.op==="frame") return push(root,job,b);
    if (b.op==="end") return end(root,job,refresh);
    if (job.current || job.sealing || job.stop || job.cut.engineKey!==film.engineKey || hash(job.cut.scanStamps)!==hash(film.scanStamps) ||
        job.cut.sourceVersions?.["src/gfxItems.ts"]!==film.sourceVersions?.["src/gfxItems.ts"])
      throw bad("Cannot resume this drawing. Cancel and retry.");
    job.chunks=[]; job.received=0; job.writer=randomUUID();
    touch(root,job);
    return {row:job.row,cut:job.cut,next:job.next,writer:job.writer};
  }
  requireSources(root,film);
  if (b.op==="save") {
    const config=framing(b.config,film.timeline.frames);
    outputFilm(film,config);
    editProjectFile(root,meta,s=>JSON.stringify({...s?JSON.parse(s):{},[config.shape]:config}),b.revision);
    return {config,revision:fileVersion(root,meta)};
  }
  if (busy(root)) throw bad("A finishing operation is already running.");
  if (b.op==="focus") {
    const task=focus(root,film,refresh);
    measuring.set(root,task);
    try { return await task; } finally { measuring.delete(root); }
  }
  if (b.op==="start") return start(root,film,b);
  throw bad("Choose a finishing operation.");
}
