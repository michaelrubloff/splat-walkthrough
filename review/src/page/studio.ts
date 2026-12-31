import type { StudioApi } from "./studioApi.ts";
import type { FilmDoc } from "../film-types.ts";
import type { Mode } from "@project/phone.ts";
import { createView, type View } from "./view.ts";
import { bindCamera } from "./studioCamera.ts";
import { bindAssistant } from "./studioAssistant.ts";
import { bindFinish } from "./studioFinish.ts";

type Controls = Pick<StudioApi,"film"|"frame"|"seek"|"loop"|"pick"|"selection"> & {
  mode():Mode; size():[number,number]; cancelPick():void;
};
const errorText = (e:unknown) => e instanceof Error ? e.message : String(e);
const tabs = ["Route","Direct","Cuts","Finish"] as const;
type Tab = typeof tabs[number];

export function bindStudio(controls:Controls) {
  const btn=document.querySelector<HTMLButtonElement>("#btn-studio")!;
  const dock=document.createElement("aside");
  dock.id="studio";
  dock.hidden=true;
  dock.setAttribute("aria-label","Timeline studio");
  dock.innerHTML=`<header><strong>Timeline studio</strong><span id="studio-time"></span>
    <button aria-label="Close studio" id="studio-close">×</button></header>
    <nav aria-label="Studio tools">${tabs.map(k=>`<button type="button" id="studio-tab-${k}">${k}</button>`).join("")}</nav>
    <div class="studio-message" role="status"></div><div class="studio-scroll"></div>`;
  document.body.append(dock);
  const status=dock.querySelector<HTMLElement>(".studio-message")!;
  const message=(text:string)=>{status.textContent=text; status.title=text;};
  const error=(e:unknown)=>message(errorText(e));
  let selected:Tab="Route", data:any, lastFilm: FilmDoc | undefined, serial=0;
  const refresh = new Map<Tab,()=>void>();
  const sections = new Map<Tab,HTMLElement>();
  const factories = {Route:bindCamera, Direct:bindAssistant, Cuts:bindCuts, Finish:bindFinish};
  for (const tab of tabs) {
    const panel=document.createElement("section");
    panel.id="studio-"+tab;
    dock.querySelector(".studio-scroll")!.append(panel);
    sections.set(tab,panel);
    dock.querySelector<HTMLButtonElement>("#studio-tab-"+tab)!.onclick=()=>choose(tab);
  }
  async function send(action:string,args:object={}) {
    const response=await fetch("/api/studio/"+action,{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({base:data?.base,revision:data?.revision,...args})});
    const result=await response.json();
    if (!response.ok) throw Object.assign(Error(result.error),{issue:result.issue,status:response.status});
    return result.data;
  }
  const call:StudioApi["call"]=async(action,args)=>{
    if (action==="state") {
      const n=++serial;
      const next=await send("state");
      if (n===serial) { data=next; paint(); }
      return next;
    }
    try {
      const value=await send(action,args);
      if (!["finish","propose","map","measure","snapshot","previewCopy","recipe"].includes(action)) await call("state");
      return value;
    } catch(e) {
      if ((e as any)?.status===409 && action!=="finish") void call("state").catch(error);
      throw e;
    }
  };
  const api:StudioApi={...controls,state:()=>data,call,message};
  function paint() {
    if (dock.hidden || !data) return;
    const f=controls.frame();
    dock.querySelector("#studio-time")!.textContent=`f${f}  ·  ${(f/controls.film().timeline.fps).toFixed(2)} s`;
    if (!refresh.has(selected)) refresh.set(selected,factories[selected](sections.get(selected)!,api));
    refresh.get(selected)!();
  }
  let stopComparison=()=>{};
  function choose(tab: Tab) {
    if (selected!==tab) {
      controls.cancelPick();
      stopComparison();
      message("");
      dock.querySelector(".studio-scroll")!.scrollTop=0;
    }
    selected=tab;
    for (const [k,section] of sections) {
      section.hidden=k!==tab;
      dock.querySelector("#studio-tab-"+k)!.setAttribute("aria-pressed",String(k===tab));
    }
    paint();
  }
  function toggle() {
    dock.hidden=!dock.hidden;
    btn.setAttribute("aria-pressed", String(!dock.hidden));
    document.body.classList.toggle("studio-open",!dock.hidden);
    if (dock.hidden) {
      controls.cancelPick();
      stopComparison();
      btn.focus();
    } else {
      data=null;
      lastFilm=controls.film();
      choose(selected);
      void call("state").catch(error);
    }
  }
  btn.onclick=toggle;
  dock.querySelector<HTMLButtonElement>("#studio-close")!.onclick=toggle;
  function bindCuts(host:HTMLElement,api:StudioApi) {
    host.innerHTML=`<h3>Working cut</h3>
      <div class="studio-row"><input id="cut-name" maxlength="80" aria-label="Cut name" placeholder="Name this cut"><button class="primary" id="cut-save">Save cut</button></div>
      <div class="studio-row"><button id="cut-undo">Undo</button><button id="cut-redo">Redo</button></div>
      <div id="cut-lock"></div>
      <div class="studio-row"><button id="cut-protect">Lock loop or opening</button><button id="cut-release">Unlock</button></div>
      <h3>Saved cuts</h3>
      <select id="cut-select" aria-label="Saved cut"></select><p id="cut-info"></p>
      <div class="studio-row"><button id="cut-compare" class="primary">Compare</button><button id="cut-restore">Restore</button><button id="cut-duplicate">Duplicate</button><button id="cut-rename">Rename</button><button id="cut-discard">Discard</button></div>
      <div id="cut-pair" hidden>
        <div class="studio-row"><select id="cut-layout" aria-label="Layout"><option>Split</option><option>Side by side</option><option>Saved only</option><option>Working only</option></select>
        <select id="cut-sync" aria-label="Sync"><option>Frame</option><option>Elapsed time</option><option>Beat</option></select></div>
        <input type="range" aria-label="Split position" id="cut-split" value="50"><p id="cut-readout"></p>
        <button id="cut-stop">End comparison</button>
      </div>
      <details><summary>Copy one change</summary>
        <div class="studio-row"><select id="cut-kind" aria-label="Component"><option value="LOOKS">Gaze</option><option value="PATH">Waypoint</option><option value="EFFECTS">Look or effect</option></select>
        <label>Entry <input id="cut-index" type="number" min="1" value="1"></label><button id="cut-preview">Review</button></div>
        <pre id="cut-diff"></pre><button id="cut-apply" hidden>Apply this change</button>
      </details>
      <details><summary>Reuse a recipe</summary>
        <p>Save pacing, named shots, lens and output preferences. Plan the new room with confirmed landmarks before importing.</p>
        <button id="cut-export">Save recipe</button>
        <label>Load recipe <input id="cut-import" type="file" accept=".json"></label><p id="cut-recipe"></p>
        <button id="cut-transfer" hidden>Apply measured recipe</button>
        <button id="cut-framing" hidden>Replace matching shape settings</button>
      </details>
      <details open><summary>History</summary><ol id="cut-history"></ol></details>`;
    const el=<T extends HTMLElement=HTMLButtonElement>(key:string)=>host.querySelector<T>("#"+key)!;
    const name=el<HTMLInputElement>("cut-name"), list=el<HTMLSelectElement>("cut-select");
    const id=()=>list.value;
    const entry=()=>data.versions.find((v:any)=>v.id===id());
    const click=(key:string,fn:()=>Promise<any>)=>{
      const button=el(key);
      button.onclick=async()=>{
        button.disabled=true;
        message("");
        try { await fn(); }
        catch(e) { error(e); }
        finally { button.disabled=false; paint(); }
      };
    };
    let cue:any, recipe:any, seen="",discard="";
    const change=()=>{
      discard="";
      el("cut-discard").textContent="Discard";
      cue=null;
      el("cut-apply").hidden=true;
      el("cut-diff").textContent="";
      const v=entry();
      el("cut-info").textContent=v ? `${v.frames} frames · ${new Date(v.at).toLocaleString()} · ${v.current?"current":"saved"}${v.compatible?"":" · calibration changed"}` : "Save your working cut before comparing.";
      for (const action of ["restore","compare","duplicate","rename","discard","preview"]) el("cut-"+action).disabled=!v;
    };
    list.onchange=()=>{stopComparison();change();};
    for (const action of ["save","duplicate","rename","discard","restore","undo","redo"]) click("cut-"+action,async()=>{
      if (action==="discard" && discard!==id()) {
        discard=id();
        el("cut-discard").textContent="Confirm discard";
        message("Remove this name from the list? Prior rendered files stay on disk.");
        return;
      }
      stopComparison();
      const result=await call(action,{id:id(),step:data.step,name:name.value.trim()||(action==="duplicate"?entry().name+" copy":"")});
      if (result.id && action!=="discard") list.value=result.id;
      if (["save","duplicate","rename"].includes(action)) name.value="";
      change();
      message(result.details?.join(" ") || (action==="save"?"Cut saved.":action==="discard"?"Removed from the list.":"Updated."));
    });
    click("cut-protect",async()=>{
      const [lo,hi]=api.selection().loop??[0,api.frame()];
      await call("lock",{lo,hi});
    });
    click("cut-release",()=>call("lock",{clear:true}));
    click("cut-preview",async()=>{
      const args={id:id(),list:el<HTMLSelectElement>("cut-kind").value,index:Number(el<HTMLInputElement>("cut-index").value)-1};
      const base=data.base;
      const preview=await call("previewCopy",args);
      cue={...args,base,ticket:preview.ticket};
      el("cut-diff").textContent="Working\n"+preview.before+"\n\nReplace with\n"+preview.after+"\n\nCheck dependent cues and sightlines after applying.";
      el("cut-apply").hidden=preview.before===preview.after;
    });
    for (const key of ["cut-kind","cut-index"]) el(key).oninput=change;
    click("cut-apply",async()=>{if(cue) await call("copy",cue);change();});
    click("cut-export",async()=>{
      const obj=await call("recipe");
      const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:"application/json"}));
      a.download="walk-recipe.json";a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),2000);
    });
    const read=(key:string,handle:(v:any)=>Promise<void>)=>{
      const input=el<HTMLInputElement>(key);
      input.onchange=async()=>{
        try {
          const file=input.files?.[0];
          if (!file || file.size>64000) throw Error("Choose a small local JSON file.");
          await handle(JSON.parse((await file.text()).replace(/^\uFEFF/,"")));
        } catch(e) {error(e);}
        input.value="";
      };
    };
    read("cut-import",async v=>{
      recipe=null;
      el("cut-transfer").hidden=true;
      el("cut-framing").hidden=true;
      if(v.format!=="review-recipe" || v.version!==1 || !Array.isArray(v.camera) || v.camera.length!==1 || v.camera[0].kind!=="recipe") throw Error("Choose a Review recipe.");
      const edit=[...v.camera,...(v.grades??[]).filter((g:any)=>Number.isFinite(g.at)&&Number.isFinite(g.amount)).map((g:any)=>({kind:"grade",amount:g.amount,at:g.at}))];
      const base=data.base;
      const preview=await call("measure",{edit});
      const frameState=await call("finish",{op:"status"});
      recipe={edit,base,framing:v.framing??[],framingRevision:frameState.revision};
      const corrections=recipe.framing.map((f:any)=>f.shape+" from f"+f.from+" · pan "+f.yaw+"°, tilt "+f.pitch+"°").join(" / ");
      el("cut-recipe").textContent=`${preview.frames} frames · ${v.shape} · ${v.outputs.join(" + ")} · ${preview.details.join(" ")} Review framing separately. ${corrections}`;
      el("cut-transfer").hidden=false;
    });
    click("cut-transfer",async()=>{
      if(!recipe) return;
      await call("camera",recipe);
      recipe.base=data.base;
      el("cut-transfer").hidden=true;
      el("cut-framing").hidden=!recipe.framing.length;
      message("Measured route applied. Inspect the new room and check output framing.");
    });
    click("cut-framing",async()=>{
      await call("preferences",recipe);
      el("cut-framing").hidden=true;
      refresh.delete("Finish");
      message("Output settings applied. Check both shapes in Finish.");
    });
    const pair=el("cut-pair"), split=el<HTMLInputElement>("cut-split");
    const sync=el<HTMLSelectElement>("cut-sync"), layout=el<HTMLSelectElement>("cut-layout");
    const stage=document.getElementById("stage")!;
    let alt:View|undefined, saved:FilmDoc|undefined, generation=0, drawing=false, rendered="",wanted="";
    let workingBeats:string[]=[],savedBeats:string[]=[];
    const overlay=document.createElement("div");
    overlay.className="studio-compare";
    const divider=document.createElement("div");
    divider.className="studio-divider";
    divider.onpointerdown=e=>divider.setPointerCapture(e.pointerId);
    divider.onpointermove=e=>{
      if(!divider.hasPointerCapture(e.pointerId)) return;
      const rect=stage.getBoundingClientRect();
      split.value=String(100*(e.clientX-rect.left)/rect.width);
      layoutPair();
    };
    function layoutPair() {
      if (!saved) return;
      const side=layout.value==="Side by side",swipe=layout.value==="Split";
      stage.classList.toggle("studio-side",side);
      overlay.hidden=layout.value==="Working only";
      overlay.style.clipPath=swipe?"inset(0 "+(100-Number(split.value))+"% 0 0)":"none";
      divider.hidden=split.hidden=!swipe;
      divider.style.left=split.value+"%";
    }
    split.oninput=layoutPair;
    layout.onchange=()=>{layoutPair();void draw();};
    stopComparison=()=>{
      generation++;
      if(alt) void alt.dispose().catch(error);
      alt=undefined;saved=undefined;
      overlay.remove();divider.remove();
      stage.classList.remove("studio-side");
      pair.hidden=true;rendered="";
    };
    el("cut-stop").onclick=stopComparison;
    function target(a:FilmDoc,b:FilmDoc,frame:number) {
      const t=frame/a.timeline.fps;
      let f=sync.value==="Frame"?frame:Math.round(t*b.timeline.fps);
      let note=a.timeline.durationS===b.timeline.durationS?"":"Retimed · correspondence is approximate";
      if(sync.value==="Beat") {
        const cues=(film:FilmDoc,names:string[])=>film.timeline.rows.flatMap(r=>r.id==="walk" && r.kind==="segments"
          ?r.segments.filter(s=>s.label.startsWith("stop ")).map((s,i)=>({...s,label:names[i]??s.label})):[]);
        const here=cues(a,workingBeats).find(s=>t>=s.t0&&t<s.t1);
        const matches=cues(b,savedBeats).filter(s=>s.label===here?.label);
        if(here && matches.length===1) {
          const there=matches[0];
          f=Math.round((there.t0+(there.t1-there.t0)*(t-here.t0)/(here.t1-here.t0))*b.timeline.fps);
          note=here.label+(here.t0===there.t0&&here.t1===there.t1?"":" · retimed, relative position");
        } else note="No matching stop · using elapsed time";
      }
      if(f>=b.timeline.frames) note="Saved cut ended · holding last frame";
      return {f:Math.min(f,b.timeline.frames-1),note};
    }
    async function draw() {
      if (!saved || !alt) return;
      const {f,note}=target(controls.film(),saved,controls.frame());
      wanted=[generation,f,controls.mode(),sync.value,layout.value].join("/");
      if (drawing || wanted===rendered) return;
      const key=wanted, job=generation;
      drawing=true;
      try {
        await alt.drawExact(f,controls.mode());
        if(job===generation) {
          rendered=key;
          const display=layout.value==="Working only"?"Working cut":layout.value==="Saved only"?"Saved cut · f"+f:"Saved left · f"+f+" / Working right";
          el("cut-readout").textContent=display+" · timeline f"+controls.frame()+". "+note;
        }
      } catch(e) { if(job===generation){stopComparison();error(e);} }
      finally { drawing=false; if(key!==wanted) void draw(); }
    }
    sync.onchange=()=>void draw();
    click("cut-compare",async()=>{
      stopComparison();
      const job=generation;
      message("Loading saved camera and effects…");
      const snap=await call("snapshot",{id:id()});
      if(job!==generation) return;
      const film:FilmDoc=snap.film;
      const names=(recipe:any):string[]=>recipe?.[0]?.stops?.map((s:any)=>s.name)??[];
      workingBeats=names(snap.working);
      savedBeats=names(snap.recipe);
      if (film.sourceVersions?.["src/gfxItems.ts"]!==api.film().sourceVersions?.["src/gfxItems.ts"]) throw Error("Graphics changed. Rebuild the cut with the current graphics before comparing.");
      overlay.replaceChildren();
      stage.append(overlay,divider);
      const view=await createView(overlay,film,controls.size(),()=>false,{exactOnly:true}).catch(e=>{stopComparison();throw e;});
      if(job!==generation) return view.dispose();
      alt=view;saved=film;
      await view.setBackground(film.background);
      pair.hidden=false;
      layoutPair();
      await draw();
      message("Saved camera snapshot · drawn locally. Play or loop the timeline to compare.");
    });
    return ()=>{
      const versionKey=[data.revision,data.base,data.step].join(":");
      if (seen!==versionKey) {
        seen=versionKey;
        const prior=id();
        list.replaceChildren(...data.versions.map((v:any)=>new Option(v.name+" · "+v.base.slice(0,6),v.id)));
        if (data.versions.some((v:any)=>v.id===prior)) list.value=prior;
        el("cut-history").replaceChildren(...data.history.map((v:any)=>{
          const li=document.createElement("li");
          li.textContent=v.label+" · "+v.who;
          return li;
        }));
        change();
      }
      el("cut-undo").disabled=!data.undo;
      el("cut-redo").disabled=!data.redo;
      el("cut-release").disabled=!data.lock;
      el("cut-lock").textContent=data.lock?`Locked frames ${data.lock.lo}–${data.lock.hi}`:"Protect a loop, or the opening through this frame.";
      if (saved) void draw();
    };
  }
  return ()=>{
    if (dock.hidden) return;
    if (lastFilm!==controls.film()) {
      stopComparison();
      lastFilm=controls.film();
      void call("state").catch(error);
    }
    if (document.getElementById("stage")?.classList.contains("stage-pick-armed") && selected==="Cuts") stopComparison();
    paint();
  };
}
