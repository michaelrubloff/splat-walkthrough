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

test("Studio preserves typed fields, refreshes conflicts and reports a failed second frame", {timeout:10000}, async t=>{
  const hook=registerHooks({resolve(name,context,next) {
    if(name!=="./view.ts") return next(name,context);
    return {shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(`
      export async function createView() {
        return {notices:[],dispose(){},canvasPng:()=>"data:,AAAA",
          drawExact(f,mode,check) {
            if(f===1 && check) throw Error("Device lost at frame 1");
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
    return {querySelector:find,offsetWidth:320,append:noop,remove:noop,contains:()=>false,
      setAttribute:noop,blur:noop,dataset:{},options:[],value:"",get valueAsNumber(){return Number(this.value);},
      replaceChildren(...items:unknown[]){this.options=items;},add(x:unknown){this.options.push(x);},
      addEventListener(type:string,fn:unknown){this["on"+type]=fn;},
      classList:{toggle:noop,contains:()=>false},getContext:()=>new Proxy({},{get:()=>noop})};
  }
  const globals:any={document:{querySelector:find,createElement:element,body:element(),getElementById:(id:string)=>find("#"+id)},
    Option:class {value:string; constructor(_:string,v:string){this.value=v;}},
    ResizeObserver:class {observe(){}}, window:{addEventListener:noop}};
  for(const [k,v] of Object.entries(globals)) {
    Object.defineProperty(globalThis,k,{value:v,configurable:true});
    t.after(()=>{Reflect.deleteProperty(globalThis,k);});
  }
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  let film={track:{camera:{hFov:64},fps:30,frames:[0,1].map(()=>({pos:[0,0,0],quat:[0,0,0,1],qTab:[]}))},
    subjects:[],perFrame:[{speed:0},{speed:0}],timeline:{fps:30,frames:2},stale:{},
    route:{waypoints:[{u:1,v:1},{u:2,v:2}]}};
  let base="first", revision="one", yaw=0, active=false;
  const requests:any[]=[];
  t.mock.method(globalThis,"fetch",async(url:string,init:RequestInit)=>{
    const b=JSON.parse(String(init.body));
    requests.push(b);
    const ok=(data:unknown)=>({ok:true,json:async()=>({data})});
    if(url.endsWith("/state")) return ok({base});
    if(url.endsWith("/map")) return ok({rows:["."],origin:[0,0],res:1,geometry:{floorSamples:1},extended:true,
      height:1.64,hfov:64,stops:[],beats:[],looks:[{target:"path",o:0,t:0,dur:1,ease:1}]});
    if(url.endsWith("/measure")) {base="next";film={...film};sync();await tick();return ok({frames:2});}
    if(b.op==="status") return ok({revision,records:[],active:active?{row:{id:"job"},next:1}:null,
      config:{"16:9":{yaw,pitch:0,from:0,look:null,light:1,grade:null}}});
    if(b.op==="save") {
      base="other";revision="two";yaw=13;
      return {ok:false,status:409,json:async()=>({error:"Conflict"})};
    }
    if(b.op==="start") {active=true;return ok({row:{id:"job",lo:0,hi:1},cut:film,next:0});}
    return ok({});
  });
  const sync=bindStudio({film:()=>film,frame:()=>0,cancelPick:noop,seek:noop} as never);
  const change=(id:string,value:string)=>{find(id).value=value;find(id).oninput();};
  find("#btn-studio").onclick();await tick();
  change("#cameraU","2.75");change("#cameraHeight","1.5");
  const point=find("#cameraPoint");
  for(const index of [1,0]) {point.selectedIndex=index;point.onchange();}
  assert.equal(find("#cameraU").value,"2.75");
  find("#cameraCheck").onclick();await tick();await tick();
  assert.match(find("#cameraStatus").textContent,/cut changed/);
  assert.equal(find("#cameraHeight").value,"1.5");
  assert.equal(find("#cameraU").value,"2.75");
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
  assert.equal(requests.find(b=>b.op==="start").base,"other");
  assert.equal(requests.filter(b=>b.op==="frame").length,1);
  assert.equal(requests.find(b=>b.op==="fail").reason,"Device lost at frame 1");
  assert.ok(!requests.some(b=>b.op==="end"));
  assert.match(f("status").textContent,/Device lost at frame 1/);
});
