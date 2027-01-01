import fs from "node:fs";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { FilmDoc } from "../src/film-types.ts";
import { framing, focusFindings, outputFilm, motionFindings, type Framing } from "../src/outputFilm.ts";
import { activity, checkDisk, close, finish, renderIdentity, movie } from "../src/studioFinish.mts";
import { fileVersion } from "../src/filmEdit.mts";

const settings:Framing={shape:"9:16",yaw:5,pitch:3,from:60,light:1,grade:null,look:null};
function sample() {
  return {
    track:{
      scene:{},shape:"16:9",lensFov:64,size:[1920,1080],fps:30,camera:{hFov:64,focusBand:.2},
      frames:Array.from({length:90},(_,frame)=>({frame,pos:[frame/30,0,0],quat:[0,0,0,1],qTab:[0,.01,0,.99995],pupilMm:10,focus:1})),
      fx:{items:[{kind:"grade",amount:.7},{kind:"night",pick:{gain:2}},{kind:"fog",draft:true}]},
    },
    timeline:{fps:30,frames:90}, perFrame:Array.from({length:90},()=>({speed:.4})),stale:{},sourceVersions:{},scanStamps:{},
  } as unknown as FilmDoc;
}
test("a vertical ending preserves positions, preceding samples, original grade and independent horizontal identity",()=>{
  const film=sample();
  const before=structuredClone(film);
  const wide={...settings,shape:"16:9" as const,yaw:0,pitch:0};
  const a=renderIdentity(outputFilm(film,wide),wide);
  const b=outputFilm(film,{...settings,light:1.5,grade:.2});
  assert.deepEqual(film,before);
  assert.deepEqual(b.track.frames.slice(0,60),film.track.frames.slice(0,60));
  assert.deepEqual(b.track.frames.map(f=>f.pos),film.track.frames.map(f=>f.pos));
  assert.notDeepEqual(b.track.frames[89].quat,film.track.frames[89].quat);
  assert.notDeepEqual(b.track.frames[89].qTab,film.track.frames[89].qTab);
  assert.deepEqual(b.track.size,[1080,1920]);
  assert.deepEqual(b.track.fx?.items,[{kind:"grade",amount:.2},{kind:"night",pick:{gain:3}}]);
  assert.equal(renderIdentity(outputFilm(film,wide),wide),a);
  assert.notEqual(renderIdentity(b,settings),a);
  assert.notEqual(renderIdentity(b,{...settings,lo:5}),renderIdentity(b,{...settings,lo:1}));
  assert.ok(motionFindings(b).turn.frame>60);
  assert.equal(motionFindings(b).brake.peak,0);
});
test("focus metrics distinguish unknown hits from measured blur, range and free space fail early",()=>{
  const film=sample();
  const depth=film.track.frames.map((_,i)=>i===25 ? 30 : i===40 ? .3 : 1);
  const m=focusFindings(film,depth);
  assert.equal(m.first,40); assert.equal(m.count,1); assert.equal(m.missing,1);
  assert.throws(()=>framing({...settings,from:90},90));
  assert.throws(()=>framing({...settings,light:NaN},90));
  assert.throws(()=>framing({...settings,shape:"__proto__" as any},90));
  assert.throws(()=>checkDisk(1024,450,640,360),/Insufficient/);
  assert.ok(checkDisk(2**30,450,640,360)>2**24);
});
for (const mode of ["failure","timeout with failed save"] as const)
test("draft warnings persist through resume and " + mode, {timeout:10_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),"draft-"));
  const encoder=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  encoder.stdin.once("finish",()=>{encoder.stdout.end();encoder.stderr.end();encoder.emit("close",1);});
  t.after(async()=>{
    t.mock.restoreAll(); syncBuiltinESMExports();
    await close(root);
    rmSync(root,{recursive:true,force:true});
  });
  const warning="Low graphics memory. 400 MiB free and this scan may need about 1,025 MiB.";
  t.mock.method(childProcess,"spawn",(_exe:string,args:string[])=>{
    assert.ok(args.includes("--warn-low-memory"));
    encoder.stdout.write("[gpulock] warn");
    encoder.stdout.write("ing "+warning+"\r\n[gpulock] output reserved\r\n");
    return encoder;
  });
  syncBuiltinESMExports();
  const film=sample();
  mkdirSync(join(root,"public"));
  const scan=join(root,"public/scene.ply");
  writeFileSync(scan,"synthetic");
  const st=statSync(scan);
  film.scanStamps["scene.ply"]=st.size+"-"+st.mtimeMs;
  const call=(args:any)=>finish(root,film,args,async()=>{throw Error("No rebuild");});
  let expire!:()=>void;
  if (mode!=="failure") {
    const original = globalThis.setTimeout;
    t.mock.method(globalThis,"setTimeout",(fn:()=>void,ms:number,...args:any[])=>{
      if (ms===120000) expire=fn;
      return original(fn,ms,...args);
    });
  }
  const {row}=await call({op:"start",config:settings,lo:0,hi:1});
  assert.equal(row.warning,warning);
  const {id}=row;
  assert.equal((await call({op:"status"})).active.row.warning,warning);
  const resumed=await call({op:"resume",id});
  assert.equal(resumed.row.warning,warning);
  assert.equal(activity(root),"draft render");
  if (mode!=="failure") {
    writeFileSync(join(root,"review/out/deliveries.json"),"invalid");
    const warn=t.mock.method(console,"warn",()=>{});
    expire();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(warn.mock.callCount(),1);
    assert.equal(activity(root),null);
    assert.deepEqual(fs.readdirSync(join(root,"review/out")).filter(x=>x.startsWith("draft-")),[]);
    return;
  }
  await call({op:"fail",id,writer:resumed.writer,reason:"Drawing failed."});
  const [failed]=(await call({op:"status"})).records;
  assert.equal(failed.state,"failed");
  assert.equal(failed.reason,"Drawing failed.");
  assert.equal(failed.warning,warning);
});

for (const meter of [false,true])
test("a failed final record warns and cleans up a good "+(meter?"measurement":"movie"),{timeout:10_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),"draft-"));
  const original=childProcess.execFile;
  let worker:typeof import("../src/studioFinish.mts");
  t.after(async()=>{
    childProcess.execFile=original;
    t.mock.restoreAll(); syncBuiltinESMExports();
    await worker?.close(root);
    rmSync(root,{recursive:true,force:true});
  });
  const film=sample();
  film.track.frames.length=film.timeline.frames=1;
  mkdirSync(join(root,"public"));
  const scan=join(root,"public/scene.ply");
  writeFileSync(scan,"synthetic");
  film.scanStamps["scene.ply"]="9-"+statSync(scan).mtimeMs;
  t.mock.method(childProcess,"spawn",(_exe:string,args:string[])=>{
    const encoder=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
    writeFileSync(args.at(-1)!,"checked movie");
    encoder.stdout.write("[gpulock] output reserved\n");
    encoder.stdin.once("finish",()=>{encoder.stdout.end();encoder.stderr.end();encoder.emit("close",0);});
    return encoder;
  });
  // Import with stand-ins for the probe and checks, before the module captures promisified execFile.
  const stream={codec_type:"video",nb_read_frames:1,duration:1/30,color_space:"bt709",color_transfer:"bt709",color_primaries:"bt709"};
  Object.assign(childProcess,{execFile:(exe:string,args:string[],_:unknown,done:Function)=>{
    if(args.at(-1)?.endsWith("exposure.json")) writeFileSync(args.at(-1)!,JSON.stringify({ev:[0],wb:[[1,1,1]]}));
    done(null,{stdout:exe==="ffprobe"?JSON.stringify({streams:[stream]}):"checked"});
  }});
  syncBuiltinESMExports();
  worker=await import(new URL("../src/studioFinish.mts?meter="+meter,import.meta.url).href);
  const call=(b:object)=>worker.finish(root,film,b,async()=>{
    Object.assign(film.track.frames[0],{ev:0,wb:[1,1,1]});
    return {film};
  });
  const start={op:"start",config:{...settings,from:0},meter,lo:0,hi:0};
  const {row,writer}=await call(start);
  Object.assign(stream,{width:row.width,height:row.height});
  const png=Buffer.alloc(33);
  png.writeUInt32BE(0x89504e47); png.writeUInt32BE(row.width,16); png.writeUInt32BE(row.height,20);
  await call({op:"frame",id:row.id,writer,frame:0,png:png.toString("base64")});
  const rename=fs.renameSync;
  // editProjectFile resolves the parent, including a Windows short name in the temp path.
  const record=join(fs.realpathSync.native(join(root,"review/out")),"deliveries.json");
  t.mock.method(fs,"renameSync",(from:string,to:string)=>{
    if(to===record) throw Error("Disk full");
    rename(from,to);
  });
  t.mock.method(console,"warn",()=>{});
  syncBuiltinESMExports();
  const result=await call({op:"end",id:row.id,writer});
  assert.equal(result.row.state,meter?"measured":"complete");
  assert.match(result.recordWarning,/record could not be written.*Disk full/);
  const [listed]=(await call({op:"status"})).records;
  assert.equal(listed.state,result.row.state);
  assert.equal(listed.unsaved,true);
  assert.equal(listed.reason,undefined);
  assert.equal(JSON.parse(readFileSync(record,"utf8"))[0].state,"running");
  if(meter) assert.match(result.recordWarning,/Exposure was rebuilt/);
  else {
    assert.ok(result.recordWarning.includes("review/out/") && result.recordWarning.includes(row.file));
    assert.equal(worker.movie(root,row.id),join(root,row.file));
    assert.equal(readFileSync(join(root,row.file),"utf8"),"checked movie");
    assert.deepEqual(await call(start),{reused:true,row:listed});
  }
  assert.equal(worker.activity(root),null);
  assert.deepEqual(fs.readdirSync(join(root,"review/out")).filter(x=>x.startsWith("draft-")),[]);
});

test("writes are scoped to one framing, reject stale changes, hide interrupted or replaced output",{timeout:10_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),"draft-"));
  try {
    const film=sample();
    const call=(args:any)=>finish(root,film,args,async()=>{throw Error("No rebuild");});
    await assert.rejects(call({op:"save",config:settings,revision:""}),/Missing or changed scan/);
    mkdirSync(join(root,"public"));
    const scan=join(root,"public/scene.ply");
    writeFileSync(scan,"synthetic");
    film.scanStamps["scene.ply"]=statSync(scan).size+"-"+statSync(scan).mtimeMs;
    const {revision}=await call({op:"save",config:settings,revision:""});
    await assert.rejects(call({op:"save",config:settings,revision:""}),/changed/);
    await call({op:"save",config:{...settings,shape:"16:9"},revision});
    const shape=JSON.parse(readFileSync(join(root,"review/out/framing.json"),"utf8"));
    assert.deepEqual(shape["9:16"],settings);
    assert.deepEqual(shape["16:9"],{...settings,shape:"16:9"});
    const file="review/out/cut_360x640_v1.mp4";
    writeFileSync(join(root,file),"demo");
    const row={file,id:"demo",state:"complete",bytes:4,sha:fileVersion(root,file)};
    writeFileSync(join(root,"review/out/deliveries.json"),JSON.stringify([row,{...row,id:"bad",state:"running"}]));
    const open=fs.openSync;
    let reads=0;
    t.mock.method(fs,"openSync",(...args:Parameters<typeof open>)=>{
      if (args[0]===join(root,file)) ++reads;
      return open(...args);
    });
    syncBuiltinESMExports();
    t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
    for (let i=0;i<2;i++) assert.equal((await call({op:"status"})).records[0].state,"complete");
    assert.equal(movie(root,"bad"),null);
    assert.equal(movie(root,"demo"),join(root,file));
    assert.equal(reads,1);
    writeFileSync(join(root,file),"evil");
    fs.utimesSync(join(root,file),1,1);
    assert.equal(movie(root,"demo"),null);
    await assert.rejects(call({op:"start",lo:0,hi:90}),/range/);
    await assert.rejects(call({op:"frame",id:"bad"}),/no longer active/);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
