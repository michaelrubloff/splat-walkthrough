import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { checkAllocation } from "../src/page/radixResize.ts";

test("a lost device rejects the drawing frame even with clean error scopes", {timeout:5000}, async()=>{
  let lose!: (info:{message:string})=>void;
  const device={lost:new Promise<{message:string}>(resolve=>{lose=resolve;}),
    pushErrorScope(){}, async popErrorScope(){return null;}};
  const engine={renderer:{getContext:()=>({getConfiguration:()=>({device})})}} as never;
  await checkAllocation(engine,async()=>{});
  await assert.rejects(checkAllocation(engine,async()=>lose({message:"reset"})), /device was lost.*reset/);
  await assert.rejects(checkAllocation(engine,async()=>assert.fail("drew again")), /device was lost/);
});

test("Studio preserves edits, stops on last-frame loss and reports a failed record save", {timeout:10000}, async t=>{
  const hook=registerHooks({resolve(name,context,next) {
    if(name!=="./view.ts") return next(name,context);
    return {shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(`
      export async function createView(layer,cut,size,playing,{onLoss}) {
        const device=globalThis.draftDevice;
        device.lose=onLoss;
        let frame;
        return {notices:[],dispose(){},canvasPng(){
            if(device.when==="read" && frame===device.last) onLoss();
            return "data:,AAAA";
          },
          drawExact(f,mode,check) {
            frame=f;
            if(device.when==="draw" && f===1 && check) throw Error("Device lost at frame 1");
            return "exact";
          }};
      }`)};
  }});
  t.after(()=>hook.deregister());
  const {bindStudio}=await import("../src/page/studio.ts");
  const nodes=new Map<string,any>();
  function find(id:string) {
    if(!nodes.has(id)) nodes.set(id,element());
    return nodes.get(id);
  }
  const noop=()=>{};
  function element():any {
    return {scrollIntoView(){this.scrolled=true;},querySelector:find,offsetWidth:320,append(...items:unknown[]){this.options.push(...items);},remove:noop,contains:()=>false,
      setAttribute:noop,blur:noop,dataset:{},options:[],value:"",get valueAsNumber(){return Number(this.value);},
      replaceChildren(...items:unknown[]){this.options=items;},add(x:unknown){this.options.push(x);},
      addEventListener(type:string,fn:unknown){this["on"+type]=fn;},
      classList:{toggle:noop,contains:()=>false},getContext:()=>new Proxy({},{get:()=>noop})};
  }
  const draftDevice={when:"draw",last:1,lose:noop};
  const records:object[]=[];
  const recordWarning="The movie is in review/out/cut.mp4. Its record could not be written. Disk full.";
  const globals:any={draftDevice,document:{querySelector:find,createElement:element,body:element(),getElementById:(id:string)=>find("#"+id)},
    Option:class {value:string; constructor(_:string,v:string){this.value=v;}},
    ResizeObserver:class {observe(){}}, window:{addEventListener:noop}};
  for(const [k,v] of Object.entries(globals)) {
    Object.defineProperty(globalThis,k,{value:v,configurable:true});
    t.after(()=>{Reflect.deleteProperty(globalThis,k);});
  }
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  let film={track:{camera:{hFov:64},fps:30,frames:[0,1].map(()=>({pos:[0,0,0],quat:[0,0,0,1],qTab:[]}))},
    subjects:[],perFrame:[{speed:0},{speed:0}],timeline:{fps:30,frames:2},stale:{},
    room:{C:[0,0],A:[1,0],N:[0,1]},route:{waypoints:[{u:1,v:1,x:1,z:1},{u:2,v:2,x:2,z:2}]}};
  let finishMap:(()=>void)|undefined;
  let base="first", revision="one", yaw=0, active=false;
  const requests:any[]=[];
  t.mock.method(globalThis,"fetch",async(url:string,init:RequestInit)=>{
    const b=JSON.parse(String(init.body));
    requests.push(b);
    const ok=(data:unknown)=>({ok:true,json:async()=>({data})});
    if(url.endsWith("/state")) return ok({base});
    if(url.endsWith("/map") && base==="editing") await new Promise<void>(done=>{finishMap=done;});
    if(url.endsWith("/camera")) {
      if (!Array.isArray(b.edit)) return {ok:false,status:422,json:async()=>({error:"Set Hold to 6 s.",
        issue:{kind:"timing",actions:[b.edit,{kind:"hold",index:1,dwell:6,keep:false}]}})};
      base="editing";
      return ok({frames:2});
    }
    if(url.endsWith("/map")) return ok({rows:[".".repeat(30)],origin:[0,0],res:1,geometry:{floorSamples:1},extended:true,
      height:1.64,hfov:64,stops:[],beats:[],looks:[{target:"path",o:0,t:0,dur:1,ease:1}]});
    if(url.endsWith("/measure")) {base="next";film={...film};sync();await tick();return ok({frames:2});}
    if(b.op==="status") return ok({revision,records,active:active?{row:{id:"job"},next:1}:null,
      config:{"16:9":{yaw,pitch:0,from:0,look:null,light:1,grade:null}}});
    if(b.op==="save") {
      base="other";revision="two";yaw=13;
      return {ok:false,status:409,json:async()=>({error:"Conflict"})};
    }
    if(b.op==="start") {active=true;draftDevice.last=b.hi;return ok({row:{id:"job",lo:b.lo,hi:b.hi},cut:film,next:b.lo});}
    if(b.op==="frame" && draftDevice.when==="upload" && b.frame===draftDevice.last) draftDevice.lose();
    if(b.op==="fail" || b.op==="end") active=false;
    if(b.op==="end") {
      const row={id:"job",state:"complete",file:"review/out/cut.mp4",config:{shape:"9:16"},lo:0,hi:1};
      records.push({...row,unsaved:true});
      return ok({row,recordWarning});
    }
    return ok({});
  });
  const seek=t.mock.fn();
  const sync=bindStudio({film:()=>film,frame:()=>0,cancelPick:noop,seek} as never);
  const change=(id:string,value:string)=>{find(id).value=value;find(id).oninput();};
  find("#btn-studio").onclick();await tick();
  const map=find("#cameraMap");
  Object.assign(map,{focus:noop,setPointerCapture:noop,releasePointerCapture:noop,
    getBoundingClientRect:()=>({width:320,height:184,left:0,top:0})});
  const down={button:0,pointerId:1,clientX:22,clientY:97};
  for(const dx of [.1,1]) {
    map.onpointerdown(down);
    map.onpointermove({...down,clientX:down.clientX+dx});
    assert.match(find("#cameraStatus").textContent,/Esc cancels/);
    map.onpointerup({...down,clientX:down.clientX+dx});
    await tick();
    assert.equal(seek.mock.callCount(),0);
    assert.doesNotMatch(find("#cameraStatus").textContent,/Esc cancels/);
  }
  assert.deepEqual(requests.filter(r=>r.edit).map(r=>[r.edit.kind,r.edit.u,r.edit.v]),[["move",1.1,1]]);
  assert.equal(find("#cameraTiming").textContent,"Apply move and suggested hold");
  change("#cameraU","2.75");change("#cameraHeight","1.5");
  const point=find("#cameraPoint");
  for(const index of [1,0]) {point.selectedIndex=index;point.onchange();}
  assert.equal(find("#cameraU").value,"2.75");
  find("#cameraCheck").onclick();await tick();await tick();
  assert.match(find("#cameraStatus").textContent,/cut changed/);
  assert.equal(find("#cameraHeight").value,"1.5");
  assert.equal(find("#cameraU").value,"2.75");
  find("#cameraAim").onclick();await tick();
  assert.equal(find("#cameraTiming").hidden,false);
  find("#cameraTiming").onclick();await tick();
  assert.ok(requests.some(r=>Array.isArray(r.edit) && r.edit[1]?.dwell===6));
  assert.match(find("#cameraStatus").textContent,/Measuring observed floor/);
  find("#cameraMap").onpointerdown({button:0});
  assert.match(find("#cameraStatus").textContent,/Measuring the floor.*Try again/);
  finishMap!();await tick();
  assert.match(find("#cameraStatus").textContent,/Floor measured/);
  const f=(id:string)=>find("#finish-"+id);
  f("tier").value="preview";
  find("#studio-tab-Finish").onclick();await tick();
  change("#finish-yaw","8");change("#finish-pitch","3");
  f("shape").value="9:16";f("shape").onchange();change("#finish-yaw","-2");
  f("shape").value="16:9";f("shape").onchange();
  assert.equal(f("yaw").value,"8");
  film={...film};base="rebuilt";sync();await tick();
  assert.equal(f("pitch").value,"3");
  f("save").onclick();await tick();
  assert.equal(f("yaw").value,"13");
  assert.match(f("status").textContent,/another tab/);
  f("shape").value="9:16";f("shape").onchange();
  assert.equal(f("yaw").value,"-2");
  f("full").onclick();await tick();sync();
  assert.equal(f("feedback").scrolled,true);
  assert.equal(requests.find(b=>b.op==="start").base,"other");
  assert.equal(requests.filter(b=>b.op==="frame").length,1);
  assert.equal(requests.find(b=>b.op==="fail").reason,"Device lost at frame 1");
  assert.ok(!requests.some(b=>b.op==="end"));
  assert.match(f("status").textContent,/Device lost at frame 1/);
  for(const hi of [1,0]) for(const when of ["read","upload"]) {
    draftDevice.when=when;
    requests.length=0;
    f("lo").value="0";f("hi").value=String(hi);
    f("render").onclick();await tick();
    assert.equal(requests.filter(b=>b.op==="frame").length,hi+Number(when==="upload"));
    assert.match(requests.find(b=>b.op==="fail").reason,/device was lost/);
    assert.ok(!requests.some(b=>b.op==="end"));
    assert.match(f("status").textContent,/device was lost/);
  }
  draftDevice.when="never";
  f("full").onclick();await tick();sync();await tick();
  assert.equal(f("status").textContent,recordWarning);
  const [summary,link]=f("output").options[0].options;
  assert.match(summary.textContent,/^complete · record unsaved/);
  assert.equal(link.href,"/studio/movie/job");
});

import { watchGraphics, graphicsStopped, isGraphicsLoss } from "../src/page/graphicsLoss.ts";

test("idle device and context loss notify once and detach on disposal", {timeout:3000}, async t=>{
  const canvas = new EventTarget() as HTMLCanvasElement;
  const listen = () => {
    let resolve!:()=>void;
    const promise = new Promise<void>(done=>{resolve=done;});
    const device = {promise,resolve};
    const stopped = t.mock.fn();
    const end = watchGraphics(canvas,{getConfiguration:()=>({device:{lost:device.promise}})},stopped);
    t.after(end);
    return {device,stopped,end};
  };
  const retired=listen();
  retired.end();
  const gpu=listen();
  retired.device.resolve();
  gpu.device.resolve();
  await gpu.device.promise;
  assert.equal(gpu.stopped.mock.callCount(),1);
  const gl=listen();
  canvas.dispatchEvent(new Event("webglcontextlost"));
  assert.equal(gl.stopped.mock.callCount(),1);
  assert.equal(gpu.stopped.mock.callCount(),1);
  assert.equal(retired.stopped.mock.callCount(),0);
  assert.equal(isGraphicsLoss(Error("A valid external Instance reference no longer exists.")),true);
  assert.equal(isGraphicsLoss(Error("File missing")),false);
  assert.match(graphicsStopped,/device stopped.*Reload/);
});
