import type { StudioApi } from "./studioApi.ts";
import type { FilmDoc, Vec3 } from "../film-types.ts";

type Point = [number,number];
type Stop = {wp:number;name:string;arr:number;dep:number};
type Look = {target:string;t:number;dur:number;o:number;ease:number};
type MapData = {
  rows:string[];res:number;origin:Point; geometry:{floorSamples:number};
  stops:Stop[]; looks:Look[]; height:number; hfov:number; extended:boolean;
  beats:{name:string;lo:number;hi:number}[];
};
const pair=(v:number)=>v.toFixed(2);
const limit=(v:number,a:number,b:number)=>Math.min(b,Math.max(a,v));
const distance=(a:Point,b:Point)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
function world(film:FilmDoc,u:number,v:number):Point {
  const {C,A,N}=film.room;
  return [C[0]+A[0]*u+N[0]*v,C[1]+A[1]*u+N[1]*v];
}
function room(film:FilmDoc,x:number,z:number):Point {
  const {C,A,N}=film.room,det=A[0]*N[1]-A[1]*N[0];
  return [((x-C[0])*N[1]-(z-C[1])*N[0])/det,((z-C[1])*A[0]-(x-C[0])*A[1])/det];
}

const width=320,height=184;
const colors:Record<string,string>={"?":"#12171e",".":"#324554","-":"#655843","#":"#d07f63"};
function raster(data:MapData) {
  const canvas=document.createElement("canvas");
  canvas.width=width*2;canvas.height=height*2;
  const ctx=canvas.getContext("2d")!;
  ctx.scale(2,2);
  ctx.fillStyle=colors["?"];
  ctx.fillRect(0,0,width,height);
  const [x0,z0]=data.origin, {rows,res}=data;
  let left=rows[0].length,right=0,top=rows.length,bottom=0;
  rows.forEach((row,z)=>[...row].forEach((c,x)=>{
    if(c==="?") return;
    left=Math.min(x,left);right=Math.max(x+1,right);top=Math.min(z,top);bottom=Math.max(z+1,bottom);
  }));
  const cell=Math.min((width-20)/(right-left),(height-20)/(bottom-top));
  const cx=width/2-(right+left)*cell/2, cz=height/2-(top+bottom)*cell/2;
  rows.forEach((row,z)=>[...row].forEach((c,x)=>{
    ctx.fillStyle=colors[c];ctx.fillRect(cx+x*cell,cz+z*cell,cell+.5,cell+.5);
  }));
  const scale=cell/res;
  const to=(x:number,z:number):Point=>[cx+(x-x0)*scale,cz+(z-z0)*scale];
  const from=(x:number,z:number):Point=>[x0+(x-cx)/scale,z0+(z-cz)/scale];
  ctx.strokeStyle="#bac7d5";ctx.beginPath();ctx.moveTo(8,height-8);ctx.lineTo(8+scale,height-8);ctx.stroke();
  ctx.fillStyle="#bac7d5";ctx.fillText("1 m",10+scale,height-5);
  return {canvas,to,from,scale};
}

export function bindCamera(host:HTMLElement,api:StudioApi) {
  host.innerHTML=`
    <style>
    .cameraRow,.cameraTabs {display:flex;align-items:center;gap:5px;margin:6px 0;flex-wrap:wrap}
    .cameraRow label {display:grid;gap:3px;flex:1;min-width:56px}
    .cameraRow :is(select,input) {width:100%;min-width:0}
    .cameraTabs button {flex:1}
    .cameraTabs button[aria-pressed=true] {background:#274368;color:#f4fcff;border-color:#70a7c4}
    .cameraNote,#cameraStatus,#cameraDetails {overflow-wrap:anywhere;font-size:11.5px;line-height:1.45;color:#b3c6d7}
    #cameraStatus[data-error=true] {color:#ffb793}
    #cameraStatus {margin:7px 0}
    #cameraMap,#cameraBar {display:block;background:#12171e;border-radius:6px;width:100%;height:auto;touch-action:none;cursor:crosshair}
    #cameraMap:focus-visible,#cameraBar:focus-visible {outline:2px solid #67cecb}
    #cameraBar {cursor:ew-resize}
    #cameraDetails ul {padding:0 0 0 16px;margin:4px 0}
    #cameraControls fieldset {padding:0;border:0;margin:0;min-width:0}
    #cameraControls fieldset[hidden],#cameraControls [hidden] {display:none}
    #cameraReadout {font-variant-numeric:tabular-nums;color:#9fe2d9;margin-top:5px}
    </style>
    <div class="cameraRow"><strong>Overhead</strong><button id="cameraRefresh">Measure floor</button></div>
    <div id="cameraControls" hidden>
      <details open><summary id="cameraSummary">Camera path</summary>
        <canvas id="cameraMap" width="640" height="368" tabindex="0" aria-label="Camera path. Select a handle. Arrow keys move it five centimetres. Escape cancels."></canvas>
        <div class="cameraNote"><span style="color:#9db9d5">■ Floor</span> · <span style="color:#e2b476">■ Margin</span> · <span style="color:#ff997d">■ Obstacle</span> · Dark = unknown</div>
        <div class="cameraNote">Drag a numbered stop or nudge with arrows. Esc cancels. The cone shows the view and diamonds mark gaze targets.</div>
      </details>
      <div id="cameraReadout" class="cameraNote"></div>
      <div id="cameraFeedback"></div>
      <button id="cameraTiming" hidden>Apply suggested timing and gaze</button>
      <div class="cameraRow"><label>Handle<select id="cameraPoint"></select></label><label>Beat<select id="cameraBeat"></select></label><button id="cameraLoop">Loop</button></div>
      <div class="cameraTabs">
        <button id="cameraMoveTab">Position</button><button id="cameraLookTab">Gaze</button>
        <button id="cameraTimeTab">Time</button><button id="cameraLensTab">Lens</button>
      </div>
      <fieldset id="cameraMoveTools">
        <div class="cameraRow">
          <label>U · m<input id="cameraU" type="number" step=".05"></label>
          <label>V · m<input id="cameraV" type="number" step=".05"></label>
          <button id="cameraMove">Move</button>
        </div>
        <div class="cameraRow"><button id="cameraInsert">+ Waypoint</button><button id="cameraInsertStop">+ Stop</button><button id="cameraRemove">Remove</button></div>
        <div class="cameraNote">Insert midway along the next leg, or the preceding leg at the end.</div>
      </fieldset>
      <fieldset id="cameraLookTools" hidden>
        <div class="cameraRow"><label>Gaze key<select id="cameraLook"></select></label><label>Subject<select id="cameraTarget"></select></label></div>
        <div class="cameraRow"><button id="cameraPick">Pick surface in film</button><span id="cameraXYZ" class="cameraNote"></span></div>
        <div class="cameraRow"><label>Offset · s<input id="cameraOffset" type="number" step=".05"></label>
          <label>Turn · s<input id="cameraDuration" type="number" step=".05" min=".01"></label>
          <label>Ease · %<input id="cameraEase" type="number" step="5" min="0" max="100"></label></div>
        <div id="cameraArrival" class="cameraNote"></div>
        <div class="cameraRow"><button id="cameraAim">Apply gaze</button><button id="cameraWatch">Inspect turn</button></div>
      </fieldset>
      <fieldset id="cameraTimeTools" hidden>
        <canvas id="cameraBar" width="640" height="92" aria-label="Hold edges. Drag the right edge of a stop or set its hold below."></canvas>
        <div class="cameraNote">Drag the right edge to retime a hold. Amber spans are walks.</div>
        <div class="cameraRow"><label>Hold · s<input id="cameraHold" type="number" min=".1" step=".05"></label>
          <button id="cameraHoldApply">Set hold</button></div>
        <div class="cameraRow"><label>Arrival · m/s<input id="cameraPace" type="number" min=".1" max=".85" step=".05"></label>
          <button id="cameraPaceApply">Set pace</button><button id="cameraSpan">Pace loop</button></div>
        <div class="cameraNote">Pace loop changes all walking legs touched by the loop.</div>
        <div class="cameraRow"><label>Beat name<input id="cameraName" maxlength="64"></label><button id="cameraRename">Name beat</button></div>
      </fieldset>
      <fieldset id="cameraLensTools" hidden>
        <div class="cameraRow"><label>Level height · m<input id="cameraHeight" type="number" step=".01" min="1.5" max="1.8"></label>
          <label>16:9 lens · °<input id="cameraFov" type="number" step="1" min="35" max="105"></label></div>
        <div class="cameraNote">This sets the common lens. Use delivery framing for one shape.</div>
        <div class="cameraRow"><button id="cameraLens">Set lens</button></div>
      </fieldset>
      <label><input type="checkbox" id="cameraKeep" checked> Keep total duration</label>
      <div class="cameraNote">Uses the last available hold. Uncheck to let the length change.</div>
      <div class="cameraRow"><button id="cameraPreview">Preview timing</button><button id="cameraCheck">Check path</button></div>
    </div>
    <div id="cameraStatus" role="status"></div>
    <div class="cameraRow"><button hidden id="cameraJump">Inspect frame</button><button hidden id="cameraDetour">Try bypass</button></div>
    <details id="cameraDetails" hidden><summary>Timing and checks</summary><ul></ul></details>`;
  const get=<T extends HTMLElement=HTMLElement>(id:string)=>host.querySelector<T>("#camera"+id)!;
  const input=(id:string)=>get<HTMLInputElement>(id);
  const sel=(id:string)=>get<HTMLSelectElement>(id);
  const btn=(id:string)=>get<HTMLButtonElement>(id);
  const num=(id:string)=>input(id).valueAsNumber;
  const set=(id:string,v:number)=>input(id).value=String(Number(v.toFixed(5)));
  const canvas=get<HTMLCanvasElement>("Map"), bar=get<HTMLCanvasElement>("Bar");
  const ctx=canvas.getContext("2d")!, clock=bar.getContext("2d")!;
  let data:MapData|undefined, floor:ReturnType<typeof raster>|undefined;
  let completion="", adjustment="", cache="", busy=false, loading="", selected=0, look=1, tab="Move";
  let lastStop=-1, initial=true, timing="hold";
  let picked:Vec3|null=null;
  const fields:Record<string,string[]>={move:["U","V"],hold:["Hold"],pace:["Pace"],name:["Name"],
    look:["Offset","Duration","Ease","Target"],lens:["Height","Fov"]};
  const drafts=new Map<string,string>();
  const key=(kind:string,id:string,index:number)=>id+":"+(kind==="lens" ? 0 : index);
  const indexFor=(kind:string)=>kind==="look"?look:selected;
  for(const [kind,ids] of Object.entries(fields)) for(const id of ids)
    input(id).addEventListener("input",()=>drafts.set(key(kind,id,indexFor(kind)),input(id).value));
  function load(kind:string,id:string,value:string|number) {
    const name=key(kind,id,indexFor(kind)), draft=drafts.get(name);
    if(draft!==undefined) {
      if(!input(id).disabled && (id!=="Target" || Array.from(sel(id).options).some(o=>o.value===draft))) {
        if(input(id).value!==draft) input(id).value=draft;
        return;
      }
      drafts.delete(name);
      api.message("The route changed. "+id+" is unavailable, so its unsaved value was cleared.");
    }
    if(typeof value==="string") input(id).value=value;
    else set(id,value);
  }
  let drag:{id:number;at:Point;now:Point;offset:Point;kind:"move"|"hold";base:string;dwell?:number}|null=null;
  let rejected:{a:Point;b:Point}|null=null;
  const status=(text:string,error=false)=>{
    const el=get("Status");
    if(get("Controls").hidden) host.append(el);
    else if(el.parentElement!==get("Feedback"))get("Feedback").append(el);
    el.textContent=text;el.dataset.error=String(error);
  };
  const details=(rows:string[])=>{
    get("Details").hidden=!rows.length;
    get("Details").querySelector("ul")!.replaceChildren(...rows.map(text=>{const li=document.createElement("li");li.textContent=text;return li;}));
  };
  const options=(id:string,entries:string[],value:number)=>{
    sel(id).replaceChildren(...entries.map((text,i)=>new Option(text,String(i))));
    sel(id).selectedIndex=limit(value,0,entries.length-1);
  };
  function fillLook() {
    if(!data) return;
    look=sel("Look").selectedIndex;
    const l=data.looks[look];if(!l) return;
    picked=null;
    get("XYZ").textContent="";
    input("Offset").disabled=input("Duration").disabled=look===0;
    input("Ease").disabled=!data.extended || look===0;
    load("look","Target",l.target);
    load("look","Offset",l.o);load("look","Duration",l.dur);load("look","Ease",100*l.ease);
    get("Arrival").textContent=look? "Offset from "+pair(l.t-l.o)+" s. More ease softens the endpoints. Turn speed may extend the duration." : "Opening gaze from frame 0.";
  }
  function choose(index:number,seek=false) {
    if(!data) return;
    const film=api.film(),points=film.route.waypoints;
    selected=limit(index,0,points.length-1);
    const wp=points[selected];
    sel("Point").selectedIndex=selected;
    load("move","U",wp.u);load("move","V",wp.v);load("pace","Pace",wp.speed??.55);
    const stop=data.stops.find(s=>s.wp===selected);
    timing=stop?"hold":"pace";
    input("Name").disabled=input("Hold").disabled=btn("HoldApply").disabled=btn("Rename").disabled=!stop;
    load("name","Name",stop?.name??"");load("hold","Hold",wp.dwell??0);
    btn("PaceApply").disabled=selected===0;
    btn("Remove").disabled=selected===0||selected===points.length-1;
    if(stop) sel("Beat").selectedIndex=data.beats.findIndex(b=>b.name===stop.name);
    if(seek) {
      let f=stop?Math.round(stop.arr*film.timeline.fps):0, best=Infinity;
      if(!stop) film.perFrame.forEach((p,i)=>{
        const d=Math.hypot(p.u-wp.u,p.v-wp.v);
        if(d<best) {best=d;f=i;}
      });
      api.seek(f);
    }
    draw();
  }
  function fill() {
    if(!data)return;
    const film=api.film();
    lastStop=currentStop();
    if(initial && lastStop>=0)selected=lastStop;
    initial=false;
    for(const name of drafts.keys()) {
      const id=name.split(":")[0];
      if(fields.lens.includes(id)) continue;
      const changed=fields.look.includes(id) ? sel("Look").options.length!==data.looks.length :
        sel("Point").options.length!==film.route.waypoints.length;
      if(changed) {
        drafts.delete(name);
        api.message("The number of handles or gaze keys changed. Unsaved values for those controls were cleared.");
      }
    }
    options("Point",film.route.waypoints.map((w,i)=>(i+1)+" · "+(data!.stops.find(s=>s.wp===i)?.name??"Waypoint")),selected);
    options("Look",data.looks.map((l,i)=>(i===0?"Start":"Turn "+i)+" · "+l.target),look);
    sel("Target").replaceChildren(...[...film.subjects.map(s=>s.name),"path","pathLow"].map(name=>new Option(name,name)));
    options("Beat",data.beats.map(b=>b.name),0);
    input("Height").disabled=!data.extended;
    load("lens","Height",data.height);load("lens","Fov",data.hfov);
    get("Summary").textContent="Route · "+data.geometry.floorSamples+" floor samples · "+Math.round(100*data.res)+" cm grid";
    get("Controls").hidden=false;
    fillLook();choose(selected);
  }
  function currentStop() {
    const time=api.frame()/api.film().timeline.fps;
    return data?.stops.find(s=>s.arr<=time && s.dep>time)?.wp ?? -1;
  }

  function draw() {
    const film=api.film();
    if(!floor || !data || !film || !host.offsetWidth)return;
    const points=film.route.waypoints, f=limit(api.frame(),0,film.timeline.frames-1), p=film.perFrame[f];
    if(!p) return;
    const {fps,frames}=film.timeline;
    const yaw=p.yawDeg*Math.PI/180;
    const prev=film.perFrame[Math.max(0,f-1)];
    const delta=(p.yawDeg-prev.yawDeg+540)%360-180;
    const rate=Math.hypot(delta*Math.cos(p.pitchDeg*Math.PI/180),p.pitchDeg-prev.pitchDeg)*fps;
    get("Readout").textContent="f"+f+" · "+pair(f/fps)+" s · "+pair(p.speed)+" m/s · "+rate.toFixed(1)+"°/s";
    const to=floor.to;
    const handles=points.map(w=>to(w.x,w.z));
    canvas.dataset.handles=JSON.stringify(handles.map(([x,y])=>[x/width,y/height]));
    if(drag?.kind==="move") handles[selected]=drag.now;
    if(get("Summary").parentElement?.hasAttribute("open")) {
      ctx.setTransform(2,0,0,2,0,0);
      ctx.drawImage(floor.canvas,0,0,width,height);
      function line(path:Point[],color:string,weight=2) {
        ctx.beginPath();for(const [x,y] of path)ctx.lineTo(x,y);
        ctx.lineWidth=weight;ctx.strokeStyle=color;ctx.stroke();
      }
      const path=film.perFrame.map(p=>to(...world(film,p.u,p.v)));
      line(path,"#62d9cf");
      if(drag?.kind==="move") {
        ctx.setLineDash([4,3]);line(handles,"#fff");ctx.setLineDash([]);
      }
      if(rejected) line([to(...rejected.a),to(...rejected.b)],"#ff836e",3);
      const [x,y]=to(film.track.frames[f].pos[0],film.track.frames[f].pos[2]);
      const half=film.track.camera.hFov*Math.PI/360;
      ctx.beginPath();ctx.moveTo(x,y);ctx.arc(x,y,1.3*floor.scale,yaw-half,yaw+half);
      ctx.closePath();ctx.fillStyle="#8bd9ff3b";ctx.fill();ctx.lineWidth=1;ctx.strokeStyle="#9edafb";ctx.stroke();
      line([[x,y],[x+Math.cos(yaw)*floor.scale,y+Math.sin(yaw)*floor.scale]],"#d8f2ff",1);
      const foot=path[f];
      ctx.beginPath();ctx.arc(foot[0],foot[1],.3*floor.scale,0,Math.PI*2);
      ctx.strokeStyle="#e2fff2";ctx.stroke();
      const dot=(a:number,b:number,r:number,color:string)=>{
        ctx.fillStyle=color;ctx.beginPath();ctx.arc(a,b,r,0,Math.PI*2);ctx.fill();
      };
      dot(x,y,3.5,"#fff");
      ctx.textAlign="center";ctx.textBaseline="middle";ctx.font="bold 10px system-ui";
      handles.forEach(([a,b],i)=>{
        dot(a,b,i===selected?9:7,i===selected?"#fff":"#83d7cc");
        ctx.fillStyle="#122d30";ctx.fillText(String(i+1),a,b);
      });
      for(const s of film.subjects) {
        const [a,b]=to(s.x,s.z);
        ctx.fillStyle=s.name===sel("Target").value?"#ffd679":"#b2abd3";
        ctx.beginPath();ctx.moveTo(a,b-5);ctx.lineTo(a+5,b);ctx.lineTo(a,b+5);ctx.lineTo(a-5,b);ctx.fill();
      }
      if(picked) {const [a,b]=to(picked[0],picked[2]);dot(a,b,4,"#ffd679");}
    }
    if(tab==="Time") {
      clock.setTransform(2,0,0,2,0,0);
      clock.clearRect(0,0,width,46);
      clock.fillStyle="#886947";clock.fillRect(6,8,width-12,24);
      clock.font="10px system-ui";clock.textAlign="left";
      data.stops.forEach(s=>{
        const start=edge(s.arr),end=edge(s.dep);
        const d=drag?.kind==="hold" && s.wp===selected ? drag.dwell : undefined;
        clock.fillStyle=s.wp===selected?"#63cabc":"#4a827e";
        clock.fillRect(start,8,end-start,24);
        if(end-start>=16) {
          clock.fillStyle="#101b21";clock.fillText(String(s.wp+1),start+3,23);
        }
        clock.fillStyle="#def8f1";clock.fillRect((d!==undefined?edge(s.arr+d):end)-3,5,5,30);
      });
      clock.fillStyle="#ffbe73";clock.fillRect(edge(f/fps)-1,1,2,40);
      clock.textAlign="right";clock.fillStyle="#a8bfd0";clock.fillText(pair(frames/fps)+"s",width-8,45);
    }
  }
  function edge(t:number) {const {frames,fps}=api.film().timeline;return 6+(width-12)*limit(t*fps/frames,0,1);}
  const base=()=>api.state()?.base;
  async function refresh() {
    const key=base();
    if(!key || loading || busy || !host.offsetWidth) return;
    loading=key;
    const measuring = adjustment+"Measuring observed floor…";
    btn("Timing").hidden=true;
    status(measuring);
    api.message(measuring);
    try {
      const map=await api.call("map");
      if(key!==base()) return;
      data=map;floor=raster(map);cache=key;
      fill();
      const done = completion || "Floor measured. Check the path to test the exported camera.";
      status(done);
      api.message(done);
      adjustment=completion="";
    } catch(err:any) {
      cache=key;data=undefined;floor=undefined;get("Controls").hidden=true;
      adjustment=completion="";api.message("Floor measurement failed.");
      status(err.message || String(err),true);
    } finally {loading="";if(base() && key!==base()) void refresh();}
  }
  function cameraFields(kind:string):any {
    const common={kind,index:selected,keep:input("Keep").checked};
    switch(kind) {
      case "move":return {...common,u:num("U"),v:num("V")};
      case "hold":return {...common,dwell:num("Hold")};
      case "pace":return {...common,speed:num("Pace")};
      case "look":return {...common,index:look,...(picked?{point:picked}:{target:sel("Target").value}),
        ...(look?{offset:num("Offset"),duration:num("Duration"),ease:num("Ease")/100}:{})};
      case "lens":return {...common,height:num("Height"),hfov:num("Fov")};
      case "name":return {...common,name:input("Name").value};
      default:return common;
    }
  }
  function unavailable() {
    if (!busy && !loading) return false;
    const reason=loading ? "Measuring the floor. Try again when the map is ready." : "Checking the previous edit. Try again when it finishes.";
    status(reason);
    api.message(reason);
    return true;
  }
  async function send(edit:any,preview=false) {
    if(unavailable() || !data)return;
    if(cache!==base()) {void refresh();return;}
    busy=true;
    const active=cache;
    const submitted=new Map(drafts);
    const jump=btn("Jump"),detour=btn("Detour"),suggest=btn("Timing");
    suggest.hidden=true;
    jump.hidden=detour.hidden=true; rejected=null;details([]);
    status("Sampling the full walk and checking sightlines…");
    try {
      const result=await api.call(preview?"measure":"camera",{edit});
      if(preview && base()!==active) {
        completion="The cut changed. Preview the updated walk again.";
        status(completion);
        return;
      }
      if(!preview) for(const change of Array.isArray(edit)?edit:[edit]) {
        for(const id of fields[change.kind]??[]) {
          const name=key(change.kind,id,change.index);
          if(drafts.get(name)===submitted.get(name)) drafts.delete(name);
        }
      }
      const summary = (result.adjustment ? result.adjustment+" " : "") +
        (preview?"Preview only":"Rebuilt")+" · "+result.frames+" frames";
      status(summary+" · "+(result.details?.[1]??"Measured camera"));
      details(result.details??[]);
      get<HTMLDetailsElement>("Details").open=preview;
      if(preview && edit.detour) {
        detour.hidden=false;
        detour.textContent="Apply bypass";
        detour.onclick=()=>{if(active===cache)void send(edit);};
      }
      if(!preview && !result.unchanged) {
        cache="";
        if(edit.kind==="insert")selected=edit.index;
        if(edit.kind==="remove")selected=Math.max(0,selected-1);
        adjustment=result.adjustment ? result.adjustment+" " : "";
        completion=summary+" · Floor measured.";
      }
    } catch(error:any) {
      status(error.message||String(error),true);
      const issue=error.issue;
      if(issue?.kind==="timing" && active===base()) {
        suggest.textContent=edit.kind==="move" ? "Apply move and suggested hold" : "Apply suggested timing and gaze";
        suggest.hidden=false;
        suggest.onclick=()=>{
          if(active!==base()) {suggest.hidden=true;status("The cut changed. Check the edit again.");return;}
          if(issue.actions.some((a:any)=>a.keep===false)) input("Keep").checked=false;
          void send(issue.actions);
        };
      }
      if(issue && Number.isInteger(issue.frame)) {
        const pts=api.film().route.waypoints.map(w=>[w.x,w.z] as Point);
        if(edit.kind==="move")pts[edit.index]=world(api.film(),edit.u,edit.v);
        if(pts[issue.segment+1])rejected={a:pts[issue.segment],b:pts[issue.segment+1]};
        jump.hidden=false;
        jump.textContent="Inspect f"+issue.frame;
        jump.onclick=()=>api.seek(Math.min(issue.frame,api.film().timeline.frames-1));
        if(issue.detour?.length && !Array.isArray(edit) && !edit.detour) {
          detour.hidden=false;
          detour.textContent="Try bypass";
          detour.onclick=()=>{if(active===cache)void send({...edit,detour:true},preview);};
        }
        status((error.message||String(error))+" Showing the last valid film.",true);
      }
    } finally {busy=false;sync();}
  }
  function coords(el:HTMLCanvasElement,event:PointerEvent):Point {
    const r=el.getBoundingClientRect();
    return [(event.clientX-r.left)*width/r.width,(event.clientY-r.top)*(el===canvas?height:46)/r.height];
  }
  function cancel() {
    if(!drag)return;
    const el=drag.kind==="move"?canvas:bar;
    const id=drag.id;drag=null;
    if(el.hasPointerCapture(id))el.releasePointerCapture(id);
    choose(selected);status("Gesture cancelled.");
  }
  for(const el of [canvas,bar]){
    el.onpointerdown=e=>{
      if(e.button!==0 || unavailable() || !data || !floor || drag)return;
      const pos=coords(el,e);
      let index=-1,best=14;
      if(el===canvas) {
        api.film().route.waypoints.forEach((p,i)=>{
          const d=distance(floor!.to(p.x,p.z),pos);
          if(d<best){index=i;best=d;}
        });
        if(index<0) {
          let frame=-1;
          const film=api.film();
          film.perFrame.forEach((p,f)=>{
            const d=distance(floor!.to(...world(film,p.u,p.v)),pos);
            if(d<best){frame=f;best=d;}
          });
          if(frame>=0)api.seek(frame);
          return;
        }
      } else {
        data.stops.forEach(s=>{
          const d=Math.abs(edge(s.dep)-pos[0]);
          if(d<best){index=s.wp;best=d;}
        });
      }
      if(index<0)return;
      rejected=null;
      choose(index);
      el.focus();el.setPointerCapture(e.pointerId);
      const point=api.film().route.waypoints[index];
      const at=el===canvas ? floor.to(point.x,point.z) : pos;
      drag={id:e.pointerId,at,now:at,offset:[at[0]-pos[0],at[1]-pos[1]],kind:el===canvas?"move":"hold",base:base()};
    };
    el.onpointermove=e=>{
      if(!drag || e.pointerId!==drag.id || !floor || !data)return;
      const [x,y]=coords(el,e);
      drag.now=[x+drag.offset[0],y+drag.offset[1]];
      const film=api.film();
      if(el===canvas){
        const [u,v]=room(film,...floor.from(...drag.now));
        set("U",u);set("V",v);
        const [x,z]=floor.from(...drag.now);
        const hit=data.rows[Math.floor((z-data.origin[1])/data.res)]?.[Math.floor((x-data.origin[0])/data.res)];
        const risk=hit==="."?"observed floor":hit==="#"?"obstacle":hit==="-"?"low clearance":"unknown";
        status("Preview · "+pair(u)+", "+pair(v)+" m · "+risk+" · Esc cancels",hit!==".");
      } else {
        const delta=(drag.now[0]-drag.at[0])/(width-12)*film.timeline.frames;
        drag.dwell=Math.max(.1,film.route.waypoints[selected].dwell!+Math.round(delta)/film.timeline.fps);
        set("Hold",drag.dwell);
        status("Preview · hold "+pair(drag.dwell)+" s · Esc cancels");
      }
      draw();
    };
    el.onpointerup=e=>{
      if(!drag || e.pointerId!==drag.id)return;
      const {kind,at,now,base:key}=drag;
      drag=null;el.releasePointerCapture(e.pointerId);
      if(key!==base()) {status("Film changed. Try the gesture again.",true);return;}
      // Only a click seeks. A small map move can be under two pixels on a wide floor.
      const moved=distance(at,now);
      if(moved<(kind==="move" && floor ? .02*floor.scale : 2)) {
        choose(selected,at===now);
        if(at!==now) status("No change.");
      } else void send(cameraFields(kind));
    };
    el.onpointercancel=el.onlostpointercapture=cancel;
  }
  window.addEventListener("keydown",e=>{
    if(drag && e.key==="Escape") {e.stopImmediatePropagation();e.preventDefault();cancel();}
  },true);
  canvas.onkeydown=e=>{
    if(unavailable() || !floor || !data || drag)return;
    const delta:Record<string,Point>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    if(!delta[e.key])return;
    e.preventDefault();e.stopPropagation();
    const [dx,dz]=delta[e.key],w=api.film().route.waypoints[selected],step=e.shiftKey ? .01 : .05;
    const [u,v]=room(api.film(),w.x+dx*step,w.z+dz*step);
    void send({...cameraFields("move"),u,v});
  };

  host.addEventListener("input",()=>{btn("Timing").hidden=true;});
  const tabs=["Move","Look","Time","Lens"];
  function openTab(next:string) {
    tab=next;
    for(const t of tabs) {
      get(t+"Tools").hidden=t!==next;
      btn(t+"Tab").setAttribute("aria-pressed",String(t===next));
    }
    draw();
  }
  for(const t of tabs) btn(t+"Tab").onclick=()=>openTab(t);
  sel("Point").onchange=()=>choose(sel("Point").selectedIndex,true);
  sel("Look").onchange=()=>{fillLook();draw();};
  sel("Beat").onchange=()=>{
    const b=data?.beats[sel("Beat").selectedIndex];
    if(b)api.seek(b.lo);
  };
  sel("Target").onchange=()=>{picked=null;get("XYZ").textContent="";draw();};
  btn("Loop").onclick=()=>{
    const b=data?.beats[sel("Beat").selectedIndex];
    if(b) api.loop(b.lo,b.hi);
  };
  btn("Watch").onclick=()=>{
    const l=data?.looks[look], {fps,frames}=api.film().timeline;
    if(l) api.loop(Math.max(0,Math.floor((l.t-.25)*fps)),Math.min(frames-1,Math.ceil((l.t+l.dur+.75)*fps)));
  };
  btn("Pick").onclick=()=>{
    const key=cache;
    status("Click the surface to frame in the picture. Confirm it with Apply gaze.");
    api.pick(point=>{
      if(key!==cache)return;
      btn("Timing").hidden=true;
      picked=point;
      get("XYZ").textContent=point.map(pair).join(", ")+" m";
      status("Surface picked. Apply gaze to measure this turn.");draw();
    });
  };
  btn("Refresh").onclick=()=>void refresh();
  for(const [id,kind] of Object.entries({Move:"move",Aim:"look",HoldApply:"hold",PaceApply:"pace",Remove:"remove",Rename:"name",Lens:"lens"}))
    btn(id).onclick=()=>void send(cameraFields(kind));
  for(const insertStop of [false,true]) btn(insertStop?"InsertStop":"Insert").onclick=()=>{
    const points=api.film().route.waypoints, index=Math.min(points.length-1,selected+1);
    const a=points[index-1],b=points[index];
    void send({...cameraFields("insert"),index,u:(a.u+b.u)/2,v:(a.v+b.v)/2,...(insertStop?{dwell:.6}:{})});
  };
  btn("Span").onclick=()=>{
    const loop=api.selection().loop;
    if(!data || !loop) {status("Select a loop with a walking leg first.",true);return;}
    const edits:any[]=[];
    const fps=api.film().timeline.fps;
    for(let i=1;i<data.stops.length;i++) {
      const s=data.stops[i], p=data.stops[i-1];
      if(loop[0]>=Math.round(s.arr*fps) || loop[1]<Math.round(p.dep*fps))continue;
      for(let index=p.wp+1;index<=s.wp;index++) edits.push({...cameraFields("pace"),index});
    }
    if(edits.length)void send(edits);
    else status("The loop only contains holds. Select a walking leg.",true);
  };
  btn("Check").onclick=()=>void send({kind:"check"},true);
  input("Pace").oninput=()=>{timing="pace";};
  input("Hold").oninput=()=>{timing="hold";};
  btn("Preview").onclick=()=>{
    const action=tab==="Time" ? timing : tab.toLowerCase();
    void send(cameraFields(action),true);
  };
  function sync() {
    if(!host.offsetWidth)return;
    if(!busy && !loading && base() && base()!==cache) {cancel();void refresh();}
    if(data && !drag && !busy && !loading) {
      const stop=currentStop();
      if(stop!==lastStop && stop>=0 && !host.contains(document.activeElement) &&
        !["U","V","Hold","Pace","Name"].some(id=>drafts.has(id+":"+selected))) choose(stop);
      lastStop=stop;
    }
    draw();
  }
  new ResizeObserver(sync).observe(host);
  openTab("Move");
  return sync;
}
