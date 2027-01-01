import { shapeSize, type Shape } from "../../../core/src/shape.ts";
import type { FilmDoc } from "../film-types.ts";
import { framing, motionFindings, outputFilm, type Framing, type FramingSet } from "../outputFilm.ts";
import { projectPoint } from "./noteData.ts";
import type { StudioApi } from "./studioApi.ts";
import { createView } from "./view.ts";

export function bindFinish(host:HTMLElement,api:StudioApi) {
  host.innerHTML=`
    <style>
      .finish-row {display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin:6px 0}
      .finish-row label {display:grid;gap:2px;flex:1;min-width:60px}
      .finish-row :is(input,select) {min-width:0;width:100%;box-sizing:border-box}
      .finish-row input[type=checkbox] {width:auto}
      .finish-hint {font-size:11px;line-height:1.45;overflow-wrap:anywhere;opacity:.89}
      #finish-checks {display:grid;gap:4px;margin:8px 0}
      #finish-checks button {white-space:normal;text-align:left;height:auto;line-height:1.45;padding:5px}
      #finish-shot {position:relative;margin:6px auto;max-height:220px;max-width:100%;width:fit-content}
      #finish-shot:empty {display:none}
      #finish-shot img {max-height:220px;max-width:100%;display:block}
      #finish-shot:after {content:'';position:absolute;inset:10%;border:1px dashed #fff9;pointer-events:none}
      #finish-output details {overflow-wrap:anywhere;margin:4px 0}
      #finish-output a {color:inherit;text-decoration:underline}
      #finish-feedback[data-active=true] {position:sticky;bottom:0;background:#171d26;padding:6px 0;z-index:1}
      #finish-progress {width:100%;accent-color:#79d9bb}
    </style>
    <strong>Check the cut</strong>
    <div id="finish-checks"></div>
    <div class="finish-row">
      <button id="finish-focus">Rebuild focus</button><button id="finish-meter">Meter exposure</button>
    </div>
    <div id="finish-current" class="finish-hint"></div><div id="finish-warning" class="finish-hint"></div>
    <hr>
    <strong>Output framing</strong>
    <div class="finish-row">
      <label>Shape<select id="finish-shape"><option>16:9</option><option>9:16</option><option>1:1</option><option>4:5</option></select></label>
      <label>From frame<input id="finish-from" type="number" min="0" value="0"></label>
      <button id="finish-here">Here</button>
    </div>
    <div class="finish-row">
      <label>Pan right °<input id="finish-yaw" type="number" min="-30" max="30" step=".5" value="0"></label>
      <label>Tilt up °<input id="finish-pitch" type="number" min="-30" max="30" step=".5" value="0"></label>
    </div>
    <div class="finish-hint">At frame 0 the offset applies throughout. Later corrections ease in over one second. Each shape saves separately.</div>
    <div class="finish-row">
      <label>Saved look<select id="finish-look"><option value="">As edited</option></select></label>
      <label>Grade %<input type="number" id="finish-grade" min="0" max="100" placeholder="As saved"></label>
      <label>Lights ×<input type="number" id="finish-light" value="1" min="0" max="3" step=".1"></label>
    </div>
    <div class="finish-row">
      <button id="finish-preview">Preview frame</button><button id="finish-original">Original</button><button id="finish-save">Save framing</button>
    </div>
    <div id="finish-shot"></div><div id="finish-caption" class="finish-hint"></div>
    <hr>
    <strong>Local renders</strong>
    <div class="finish-row">
      <label>Exact Review picture<select id="finish-tier"><option value="preview">Draft · 360p</option><option value="1080p">1080p · CRF 12</option><option value="4K">4K · CRF 10</option></select></label>
    </div>
    <div class="finish-row">
      <label>First frame<input id="finish-lo" type="number" min="0" value="0"></label>
      <label>Last frame<input id="finish-hi" type="number" min="0" value="29"></label>
      <button id="finish-selection">Use loop</button>
    </div>
    <details id="finish-sound">
      <summary>Sound</summary>
      <div class="finish-row"><input id="finish-audio" type="checkbox"><label for="finish-audio">Include project audio</label></div>
      <div class="finish-row">
        <label>Gain dB<input type="number" id="finish-level" min="-60" max="6" value="0"></label>
        <label>Delay s<input type="number" id="finish-delay" min="0" max="60" step=".01" value="0"></label>
        <label>Fades s<input type="number" id="finish-fade" min="0" max="30" step=".1" value="0"></label>
      </div>
      <div class="finish-hint">Use a permitted local mix. Delay follows the film clock. Fades apply at range edges. Keep −20 LUFS and verify by ear.</div>
    </details>
    <div id="finish-plan" class="finish-hint"></div>
    <div class="finish-row">
      <button id="finish-render">Render range</button><button id="finish-full">Full draft</button>
      <button id="finish-cancel" hidden>Cancel</button><button id="finish-resume" hidden>Resume</button>
    </div>
    <div id="finish-feedback">
    <progress id="finish-progress" value="0" max="1"></progress>
    <div class="finish-hint" id="finish-memory" role="alert"></div>
    <div class="finish-hint" id="finish-status" role="status"></div></div>
    <div id="finish-output" class="finish-hint"></div>
    <div class="finish-row"><button id="finish-master">Project masters · Render</button></div>
    <div class="finish-hint">Local proof files use these settings and omit unsaved effects. For engine masters use Render with the project's saved shape, look and sound. Compare 4K against the approved 1080p master before delivery.</div>`;
  const el=(name:string)=>host.querySelector<HTMLElement>("#finish-"+name)!;
  const input=(name:string)=>el(name) as HTMLInputElement;
  const num=(name:string)=>input(name).valueAsNumber;
  const set=(name:string,text:string)=>el(name).textContent=text;
  const call=(args:object)=>api.call("finish",args);
  const shape=()=>input("shape").value as Shape;
  const tier=()=>input("tier").value as "preview"|"1080p"|"4K";
  const progress=el("progress") as HTMLProgressElement;
  let data:any, stamp="", operation=false, active="", snapshot="", statusRequest=0;
  let config:FramingSet={};
  const fields=["yaw","pitch","from","look","light","grade"] as const;
  const drafts=new Map<Shape,{values:Record<string,string>;revision:string;original?:Framing}>();
  let refused:Shape|undefined, failure="";
  function remember() {
    const key=shape(), draft=drafts.get(key);
    const values=Object.fromEntries(fields.map(id=>[id,input(id).value]));
    drafts.set(key,{values,revision:draft?.revision??data?.revision,original:draft ? draft.original : config[key]});
  }
  for(const id of fields) input(id).oninput=remember;
  function atFrame() {
    const index=api.frame();
    const sigma=(value:number|null|undefined)=>value==null?"?":value.toFixed(2);
    const focus=data?.focus;
    const source=focus?.after.sigma[index]==null?"unknown depth":focus?.isEstimate[index]?"estimated center":"center zone";
    const label=focus?"f"+index+" · "+source+" · blur "+sigma(focus.before.sigma[index])+" → "+sigma(focus.after.sigma[index])+" px at 1080p":"";
    if(el("current").textContent!==label) set("current",label);
  }
  const defaults=():Framing=>({shape:shape(),from:0,yaw:0,pitch:0,look:null,grade:null,light:1});
  const selected=()=>framing({shape:shape(),from:num("from"),yaw:num("yaw"),pitch:num("pitch"),look:input("look").value||null,
    grade:input("grade").value===""?null:num("grade")/100,light:num("light")},api.film().timeline.frames);
  function plan() {
    const [w,h]=shapeSize(shape(),tier());
    set("full",tier()==="preview"?"Full draft":"Full "+tier());
    const frames=api.film().timeline.frames;
    const estimate=(n:number)=>n+" frames · ~"+Math.ceil(16+n*w*h*.45/1048576)+" MiB · ~"+Math.ceil(5+n*(.07+.03*w*h/230400))+" s";
    set("plan",String(api.state()?.base??"").slice(0,8)+" · "+w+" × "+h+" · estimates · review/out/\n"+
      "Range "+estimate(Math.max(0,num("hi")-num("lo")+1))+" · Full "+estimate(frames));
  }
  function checks() {
    const film=api.film(), list=el("checks");
    list.replaceChildren();
    function check(text:string,frame?:number) {
      const node=document.createElement(frame===undefined?"div":"button");
      node.className="finish-hint";
      node.textContent=text+(frame===undefined?"":" · f"+frame+" ↗");
      if(frame!==undefined) node.onclick=()=>api.seek(frame);
      list.append(node);
    }
    let view:FilmDoc;
    try { view=outputFilm(film,selected()); } catch(e) { check((e as Error).message); return; }
    const fx=view.track.fx?.items??[];
    input("grade").disabled=!fx.some(item=>item.kind==="grade");
    input("light").disabled=!fx.some(item=>item.kind==="night" && item.pick);
    const focus=data?.focus, exposure=data?.exposure;
    if(focus) {
      const {before,after}=focus;
      check("Focus · "+before.count+" → "+after.count+" frames over 2 px · "+after.missing+" unknown. Inspect the turn.",
        after.first>=0?after.first:Math.max(0,before.frame));
      check("Depth · "+(film.timeline.frames-focus.zoneMissing)+" center-zone hits · "+focus.estimated+
        " estimated from nearby splats · "+after.missing+" unresolved. Verify at playback speed.");
    } else check("Focus · "+(data?.focusState??"unknown")+" · Rebuild to measure center blur.");
    check("Exposure · "+(exposure?exposure.low.toFixed(2)+" to "+exposure.high.toFixed(2)+" EV · inspect flicker at speed."
      :(data?.exposureState??"unknown")+" · Meter the whole cut."));
    const {turn,brake,speed}=motionFindings(view);
    for(const [label,units,item] of [["Turn","°/s",turn],["Braking"," m/s²",brake],["Speed"," m/s",speed]] as const)
      check(label+" · peak "+item.peak.toFixed(2)+units+(item.first<0?"":" · ease or retime here"),item.first<0?item.frame:item.first);
    // Flag a subject leaving the 80% rectangle if it was near the original center.
    const clipped=film.subjects.flatMap(s=>{
      const xyz:[number,number,number]=[s.x,s.y,s.z];
      const frame=film.track.frames.findIndex((_,f)=>{
        const a=projectPoint(film,f,xyz,film.track.size??[1920,1080]);
        const [w,h]=film.track.size??[1920,1080];
        if(!a || Math.abs(a[0]/w-.5)>.23 || Math.abs(a[1]/h-.5)>.23) return false;
        const [x,y]=view.track.size??[1920,1080];
        const b=projectPoint(view,f,xyz,[x,y]);
        return !b || b[0]<.1*x || b[0]>.9*x || b[1]<.1*y || b[1]>.9*y;
      });
      return frame<0?[]:[{name:s.name,frame}];
    });
    if(clipped.length) for(const {name,frame} of clipped) check(name+" leaves safe area · adjust pan or tilt.",frame);
    else check("Framing · check edges and occlusion in Preview. Safe area 80%.");
    const p=data?.people;
    check("People · "+(p?p.reviewed+"/"+p.views+" views · "+p.found+" seen · "+p.uncertain+" uncertain":"unknown")+" · inspect the entire cut before sharing.");
    if (p?.issue) check("Survey · "+p.issue);
    check("Sound · "+(film.sound??"silent")+" · "+(film.stale.sound??"listening pending"));
    input("audio").disabled=!film.sound;
    if(!film.sound) input("audio").checked=false;
    check("Delivery · draft only · human approval pending.");
    set("warning","Focus and exposure refer to the shared camera. Recheck the picture after a shape or look change.");
  }
  function load() {
    const c=config[shape()]??defaults(), draft=drafts.get(shape());
    const looks=el("look") as HTMLSelectElement;
    looks.replaceChildren(new Option("As edited",""));
    for(const look of api.film().looks??[]) if(!look.problem) looks.add(new Option(look.name,look.id));
    for(const key of fields) {
      const value=draft?.values[key]??String(key==="grade" && c.grade!==null ? c.grade*100 : c[key]??"");
      if(input(key).value!==value) input(key).value=value;
      if(key==="look" && value && !input(key).value) {
        looks.add(new Option("Unavailable · "+value,value));
        looks.value=value;
        api.message("The selected look is unavailable. Choose a look before saving.");
      }
    }
    el("shot").replaceChildren(); set("caption",""); plan(); checks();
  }
  function controls() {
    el("feedback").dataset.active=String(!!active);
    for(const id of ["render","full","focus","meter","preview","original"]) input(id).disabled=operation || !!active;
    input("save").disabled=operation || !data || !!refused;
    el("cancel").hidden=!active;
    el("resume").hidden=operation || !active;
  }
  function records() {
    const list=el("output");
    list.replaceChildren();
    for(const row of data.records) {
      const detail=document.createElement("details"), summary=document.createElement("summary");
      const state=row.state+(row.unsaved?" · record unsaved":"");
      summary.textContent=state+" · "+(row.meter?"meter":row.config.shape+" "+(row.tier??"preview"))+" · "+row.lo+"–"+row.hi+" · "+String(row.base).slice(0,8);
      detail.append(summary);
      if(row.state==="complete") {
        const link=document.createElement("a");
        link.textContent="Play "+row.file;
        link.href="/studio/movie/"+row.id; link.target="_blank"; link.rel="noopener";
        detail.append(link);
      }
      const report=document.createElement("div");
      report.textContent=[row.seconds&&row.seconds.toFixed(1)+" s",row.checked,row.reason,row.state==="failed" && row.warning].filter(Boolean).join(" · ");
      detail.append(report);
      if(row.state==="failed" || row.state==="cancelled") {
        const retry=document.createElement("button");
        retry.textContent="Retry on current cut";
        retry.onclick=()=>run(()=>start(row.lo,row.hi,row.meter,row.config,row.audio?{...row.audio,on:true}:null,row.tier));
        detail.append(retry);
      }
      list.append(detail);
    }
  }
  async function sync(reset=false) {
    const seq=++statusRequest;
    const response=await call({op:"status"});
    if(seq!==statusRequest) return;
    const changed=data && JSON.stringify(config[shape()])!==JSON.stringify(response.config[shape()]);
    data=response;
    config=data.config;
    active=data.active?.row?.id??"";
    if(refused) {
      const draft=drafts.get(refused);
      if(draft && JSON.stringify(draft.original)!==JSON.stringify(config[refused])) {
        drafts.delete(refused);
        input("shape").value=refused;
        reset=true;
        failure="Framing changed in another tab. Review the saved "+refused+" values now shown before editing again.";
      } else if(draft) draft.revision=data.revision;
      refused=undefined;
    }
    if(changed && !drafts.has(shape())) api.message("Showing the latest saved "+shape()+" framing.");
    if(reset || changed) load(); else checks();
    if(active) set("memory",data.active.row.warning??"");
    if(failure) set("status",failure);
    else if(active && !operation) set("status","Render in progress at f"+data.active.next+". Resume here if the drawing tab closed.");
    controls(); records(); plan(); atFrame();
  }
  async function run(task:()=>Promise<unknown>) {
    if(operation) return;
    operation=true; failure=""; controls();
    try { await task(); }
    catch(e) { failure||=(e as Error).message; set("status",failure); }
    finally {
      operation=false; controls();
      await sync().catch(e=>set("status",failure||e.message));
    }
  }
  function action(name:string,fn:()=>Promise<unknown>) {el(name).onclick=()=>void run(fn);}
  async function draw(cut:FilmDoc,size:[number,number],fn:(view:Awaited<ReturnType<typeof createView>>)=>Promise<void>,onLoss?:()=>void) {
    const layer=document.createElement("div"); layer.hidden=true;
    document.body.append(layer);
    try {
      const view=await createView(layer,cut,size,()=>false,{exactOnly:true,onLoss});
      try {
        await view.sharpen?.();
        await view.complete?.();
        if(view.notices.some(x=>/unavailable|cannot|fail/i.test(x))) throw new Error(view.notices.join(" "));
        await fn(view);
      } finally { await view.dispose(); }
    } finally { layer.remove(); }
  }
  async function preview(original:boolean) {
    const config=original?defaults():selected(), frame=api.frame();
    const cut=outputFilm(api.film(),config);
    await draw(cut,shapeSize(config.shape,"preview"),async view=>{
      if(await view.drawExact(frame,"final",true)!=="exact") throw new Error("The picture did not settle.");
      const img=new Image(); img.src=await view.canvasPng(); img.alt="Output frame "+frame;
      el("shot").replaceChildren(img);
      snapshot=stamp; set("caption",(original?"Original":"Adjusted")+" · "+config.shape+" · f"+frame+" · 80% safe area");
    });
  }
  async function render(job:any) {
    const {row,cut,writer}=job;
    if(job.reused) { set("status","Reused verified "+row.file); progress.max=1;progress.value=1;return; }
    const id=row.id;
    let lost=false;
    const checkDevice=()=>{ if(lost) throw Error("The graphics device was lost. Retry the draft."); };
    active=id; controls();
    set("memory",row.warning??"");
    progress.max=row.hi-row.lo+1;progress.value=job.next-row.lo;
    el("feedback").scrollIntoView({block:"nearest"});
    try {
      await draw(cut,[row.width,row.height],async view=>{
        for(let f=job.next;f<=row.hi;f++) {
          if(active!==id) return;
          if(await view.drawExact(f,row.meter?"meter":"final",true)!=="exact") throw new Error("Unsettled frame "+f);
          const data=(await view.canvasPng()).split(",")[1];
          checkDevice();
          if (!data) throw Error("Insufficient memory for this frame. Try a smaller size.");
          // Bounded posts also support noisy 4K PNGs without raising the server's request limit.
          const chunk=4*1024*1024;
          for(let i=0;i<data.length;i+=chunk) {
            if(active!==id) return;
            await call({op:"frame",id,writer,frame:f,png:data.slice(i,i+chunk),more:i+chunk<data.length,offset:i/4*3});
          }
          progress.value=f-row.lo+1;
          set("status",(row.meter?"Metering ":"Drawing ")+progress.value+" / "+progress.max+" · "+row.width+" × "+row.height);
        }
      },()=>{ lost=true; });
      if(active!==id) return;
      set("status","Checking decoded frames…");
      checkDevice();
      const result=await call({op:"end",id,writer});
      if(result.recordWarning) failure=result.recordWarning;
      if(row.meter) await api.call("state");
      set("status",failure || (result.row.file?"Verified "+result.row.file:"Exposure rebuilt and checked."));
    } catch(e) {
      if(active===id) { await call({op:"fail",id,writer,reason:(e as Error).message}).catch(()=>{});
        throw new Error([(e as Error).message,row.warning].filter(Boolean).join(" ")); }
    } finally { active=""; set("memory",""); }
  }
  async function start(lo:number,hi:number,meter=false,c=selected(),audio:any=undefined,size=tier()) {
    set("memory","");
    set("status","Preparing "+(meter?"meter":size)+"…");
    progress.value=0;
    el("feedback").scrollIntoView({block:"nearest"});
    await render(await call({op:"start",config:c,lo,hi,meter,tier:size,audio:audio===undefined?{
      on:input("audio").checked,level:num("level"),delay:num("delay"),fade:num("fade")}:audio}));
  }
  action("focus",async()=>{
    set("status","Measuring center depth…");
    const result=await call({op:"focus"}); await api.call("state");
    set("status","Focus rebuilt · "+result.before.count+" → "+result.after.count+" frames over 2 px.");
  });
  action("meter",()=>start(0,api.film().timeline.frames-1,true));
  action("save",async()=>{
    const key=shape(), draft=drafts.get(key), revision=draft?.revision??data.revision;
    const result=await call({op:"save",config:selected(),revision}).catch(e=>{
      if(e.status===409) refused=key;
      throw e;
    });
    if(drafts.get(key)===draft) drafts.delete(key);
    for(const [other,copy] of drafts) if(copy.revision===revision) {
      copy.revision=result.revision;
      if(other===key) copy.original=result.config;
    }
    config[key]=result.config;
    data.revision=result.revision;
    await api.call("state"); set("status","Saved "+key+" framing in this project.");
  });
  action("preview",()=>preview(false));
  action("original",()=>preview(true));
  action("full",()=>start(0,api.film().timeline.frames-1));
  action("render",()=>start(num("lo"),num("hi")));
  action("resume",async()=>render(await call({op:"resume",id:active})));
  el("cancel").onclick=async()=>{
    const id=active; active=""; failure="";
    try { await call({op:"cancel",id}); set("status","Cancelled. No partial file was published."); }
    catch(e) { set("status",(e as Error).message); }
    await sync().catch(()=>{});
  };
  el("master").onclick=()=>{
    const render=document.querySelector<HTMLButtonElement>("#btn-render");
    if (!render || render.disabled) return set("status","Finish the current edit and return to the saved shape, then open Render.");
    document.getElementById("studio-close")?.click();
    render.click();
  };
  el("here").onclick=()=>{input("from").value=String(api.frame());remember();checks();};
  el("selection").onclick=()=>{
    const range=api.selection().loop;
    if(!range) return set("status","Select a loop on the timeline first.");
    input("lo").value=String(range[0]);input("hi").value=String(range[1]);plan();
  };
  input("shape").onchange=load;
  host.addEventListener("change",()=>{plan();checks();});
  return ()=>{
    const film=api.film();
    if(!film || !api.state()?.base) return;
    const current=[api.state().base,film.walkKey,film.fxKey,film.sceneKey].join("|");
    if(stamp===current) {atFrame(); return;}
    stamp=current;
    if(snapshot && snapshot!==stamp) set("caption","Cached frame · preview again after changes.");
    if(!data && !drafts.size) input("shape").value=film.track.shape??"16:9";
    controls();
    if(num("hi")>=film.timeline.frames) {
      input("hi").value=String(film.timeline.frames-1);
      if(data) api.message("The cut is shorter. Last frame now matches its end.");
    }
    void sync(true).catch(e=>set("status",e.message));
  };
}
