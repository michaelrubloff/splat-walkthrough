import { GFX } from "@project/gfxItems.ts";
import { ENGINE_KIND } from "@project/phone.ts";
import { fetchFilm, fetchState, scanWorkerOptions } from "../api.ts";
import { appearance, camera, limits, materials, mix, renderIssue, sample, shapes, source, starters, unpack, validate,
  type NumberKey, type Preset, type Settings } from "./model.ts";
import { preview } from "./preview.ts";

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (text:string, click:()=>void) => {
  const b = document.createElement("button");
  b.textContent=text; b.type="button"; b.onclick=click;
  return b;
};
const say = (text:string) => { get("notice").textContent=text; };
const error = (msg:string) => { get("problem").textContent=msg; get("problem").hidden=!msg; };
const message = (e:unknown) => e instanceof Error ? e.message : String(e);
const pressed = (el:Element, on:boolean) => el.setAttribute("aria-pressed", String(on));

async function start() {
  const [doc,state] = await Promise.all([fetchFilm(),fetchState()]);
  if (state.error || ENGINE_KIND!=="radix" || GFX.items.length) throw Error(state.error || "Use a Radix film without graphics.");
  const s=source(doc.track);
  const presets=starters(s);
  let d=presets[0];
  const fps=s.track.fps, last=s.track.frames.length-1;
  get("route").textContent=s.film.places.map(p=>p.name).join("   →   ");
  const controls=get("controls"), seek=get<HTMLInputElement>("seek"), play=get<HTMLButtonElement>("play");
  const name=get<HTMLInputElement>("name");
  let mode="Rim", frame=0, playing=false, queued=false, drawing=false, tick=0, epoch=0;
  let view:Awaited<ReturnType<typeof preview>>|undefined;
  const jumps = () => [0, d.ignite+d.openS, d.crossing, last/fps].map(t=>Math.min(last,Math.round(t*fps)));
  seek.max=String(last);
  function stop() {
    playing=false; cancelAnimationFrame(tick);
    play.textContent="▶"; play.setAttribute("aria-label","Play");
  }
  function paintTime() {
    seek.value=String(frame);
    get("time").textContent=(frame/fps).toFixed(2)+" s";
    get("frame").textContent=(frame+1)+" / "+(last+1);
    const j=jumps();
    Array.from(get("jumps").children).forEach((el,k)=>pressed(el,frame===j[k]));
  }
  async function draw() {
    paintTime();
    queued=true;
    if (drawing || !view) return;
    drawing=true;
    try {
      while (queued) {
        queued=false;
        const settings=d, i=frame;
        get("scope").textContent=renderIssue(settings) ??
          "Export JSON to rebuild a glide with fresh focus. The preview keeps the original focus. The film stays unchanged.";
        try {
          await view.draw(settings,i);
          get("picture").dataset.drawn=String(i);
          get("picture").dataset.sequence=String(1+Number(get("picture").dataset.sequence??0));
          const t=i/fps;
          get("phase").textContent=Math.abs(t-settings.crossing)<0.04?"Crossing":s.film.places[t<settings.crossing?0:1].name;
          get("loading").hidden=true;
          error("");
        } catch (e) {
          stop(); error(message(e));
          get("loading").textContent="Preview paused · "+message(e);
          get("loading").hidden=false;
        }
      }
    } finally {drawing=false;}
  }
  function jump(i:number) {
    stop(); frame=Math.min(last,Math.max(0,i)); void draw();
  }
  ["Start","Open","Cross","Arrival"].forEach((label,k)=>get("jumps").append(button(label,()=>jump(jumps()[k]))));
  seek.oninput=()=>jump(seek.valueAsNumber);
  function advance(now:number) {
    if (!playing) return;
    const i=Math.max(0,Math.floor((now-epoch)*fps/1000));
    if (i>=last) return jump(last);
    if (frame!==i) { frame=i; void draw(); }
    if (playing) tick=requestAnimationFrame(advance);
  }
  play.onclick=()=>{
    if (playing) return stop();
    if (frame===last) jump(0);
    playing=true; play.textContent="Ⅱ"; play.setAttribute("aria-label","Pause");
    epoch=performance.now()-frame*1000/fps; tick=requestAnimationFrame(advance);
  };
  document.addEventListener("visibilitychange",()=>{if(document.hidden) stop();});
  document.addEventListener("keydown",e=>{
    if ((e.target as HTMLElement).matches("button,input,select") || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code==="Space") {e.preventDefault();play.click();}
    if (e.key==="ArrowLeft" || e.key==="ArrowRight") {e.preventDefault(); jump(frame+(e.key==="ArrowLeft"?-1:1));}
  });

  function refresh() {
    Array.from(get("starters").children).forEach((el,k)=>pressed(el,JSON.stringify(d)===JSON.stringify(presets[k])));
    void draw();
  }
  function apply(next:Settings) {
    stop(); d={...next}; panel(); refresh();
  }
  function tile(title:string, detail:string, item:Settings, badge?:string) {
    const b=button("",()=>apply(item)); b.className="tile";
    if (badge) {const icon=document.createElement("i");icon.textContent=badge;b.append(icon);}
    const words=document.createElement("span"), h=document.createElement("b"), info=document.createElement("em");
    h.textContent=title; info.textContent=detail; words.append(h,info); b.append(words);
    return b;
  }
  get("starters").append(tile("Bright ring","Straight exit",presets[0],"A"),tile("Soft ring","Turned exit",presets[1],"B"));
  get("reset").onclick=()=>apply(presets[0]);
  for (const tab of ["Rim","Camera","Timing"]) get("tabs").append(button(tab,()=>{mode=tab;panel();}));

  function slider(key:NumberKey,label:string,step:number,unit="",upper?:number) {
    const input=document.createElement("input"), caption=document.createElement("label"), row=document.createElement("div");
    const value=document.createElement("output");
    caption.className="group"; row.className="row"; row.append(label,value);
    input.type="range"; input.id="d-"+key; input.setAttribute("aria-label",label);
    input.min=String(limits[key][0]); input.max=String(upper??limits[key][1]); input.step=String(step);
    input.value=String(d[key]);
    const show=()=>{value.textContent=d[key].toFixed(step>=1?0:step>=0.1?1:2)+unit;};
    show();
    input.oninput=()=>{
      stop(); d={...d,[key]:input.valueAsNumber}; show(); refresh();
    };
    caption.append(row,input); controls.append(caption);
  }
  function choice(key:"shape"|"material"|"density",label:string,values:readonly string[]) {
    const field=document.createElement("label"), sel=document.createElement("select");
    sel.id="d-"+key;
    for(const v of values) sel.add(new Option(v,v));
    sel.value=d[key];
    sel.onchange=()=>{apply({...d,[key]:sel.value});get(sel.id).focus();};
    field.append(label,sel); controls.append(field);
  }
  function pair(text:string[],keys:readonly (keyof Settings)[]) {
    const group=document.createElement("div");group.className="pair row";
    text.forEach((label,i)=>group.append(button(label,()=>apply(mix(d,presets[i],keys)))));
    controls.append(group);
  }
  function panel() {
    controls.replaceChildren();
    Array.from(get("tabs").children).forEach(el=>pressed(el,el.textContent===mode));
    if(mode==="Rim") {
      pair(["A · Bright rim","B · Soft rim"],appearance);
      choice("material","Appearance",materials); choice("shape","Opening",shapes);
      if(d.shape!=="Circle") {
        slider("width","Width",0.01,"×");slider("height","Height",0.01,"×");
        if(d.shape==="Custom") slider("corners","Corner exponent",1);
      }
      if(d.material!=="Seamless") {
        choice("density","Ring density",["Full","Soft"]);
        slider("brightness","Brightness",0.01,"×");slider("glow","Glow",0.01);
        slider("sparks","Sparks",25);slider("opacity","Opacity",0.01);
      }
    } else if(mode==="Camera") {
      pair(["A · Straight","B · Turned"],camera);
      slider("approach","Approach angle",1,"°");slider("speed","Travel speed",0.01,"×");
      slider("crossing","Cross at",0.01," s",s.duration);
      slider("exit","Exit angle",0.01,"°"); slider("side","Landing right",0.01," m");
      slider("forward","Landing forward",0.01," m");slider("gaze","Look right",0.1,"°");
    } else {
      slider("ignite","Start opening",0.01," s",s.duration);
      slider("openS","Opening duration",0.01," s",Math.min(10,s.duration));
      slider("crossing","Cross at",0.01," s",s.duration);
      slider("close","Start closing",0.01," s",s.duration);
      slider("closeS","Closing duration",0.01," s",Math.min(10,s.duration));
      const info=document.createElement("p"); info.textContent="Keep the opening fully clear at the crossing. The rim closes behind the camera.";controls.append(info);
    }
  }

  const storeKey="review.doorway.v1";
  const saved:Preset[]=[];
  function showSaved() {
    get("saved").replaceChildren();
    for (const item of saved) {
      const b=tile(item.name,item.settings.material+" · "+item.settings.shape,item.settings);
      b.onclick=()=>{name.value=item.name;apply(item.settings);};
      get("saved").append(b);
    }
    if (!saved.length) get("saved").textContent="No saved presets yet";
  }
  try {
    const rows:unknown=JSON.parse(localStorage.getItem(storeKey) || "[]");
    if (Array.isArray(rows)) for(const item of rows) saved.push(unpack(item,3600));
  } catch {say("Browser storage unavailable or invalid. Export a JSON file to keep this draft.");}
  showSaved();
  const snapshot=()=>{
    const item=unpack({name:name.value.trim()||"Doorway", version:1, settings:d},s.duration);
    sample(s,d,jumps()[2]);
    return item;
  };
  get("save").onsubmit=e=>{
    e.preventDefault();
    try {
      const item=snapshot();
      if(saved.some(x=>x.name===item.name)) throw Error("That name is taken. Choose a new name to keep both versions.");
      localStorage.setItem(storeKey,JSON.stringify([item,...saved]));saved.unshift(item);showSaved();
      say("Saved here. Export JSON to use this preset on another server.");
    } catch (err) {say(message(err));}
  };
  get("export").onclick=()=>{
    try {
      const item=snapshot();
      const url=URL.createObjectURL(new Blob([JSON.stringify(item,null,2)+"\n"],{type:"application/json"}));
      const link=document.createElement("a"); link.href=url; link.download="doorway-"+item.name.replace(/[^a-z0-9_-]+/gi,"-")+".json"; link.click();
      setTimeout(()=>URL.revokeObjectURL(url),5000);
    } catch (err) {say(message(err));}
  };
  const file=get<HTMLInputElement>("file");
  get("import").onclick=()=>file.click();
  file.onchange=async()=>{
    const f=file.files?.[0]; if (!f) return;
    try {
      if (f.size>8192) throw Error("Choose a doorway preset smaller than 8 KiB.");
      const item=unpack(JSON.parse(await f.text()),s.duration);
      name.value=item.name;apply(item.settings);say("Imported. Save here to add it to My presets.");
    } catch(err) {say(message(err));}
    file.value="";
  };
  validate(d,s.duration);
  frame=jumps()[1];panel();refresh();
  get("loading").textContent="Loading both places from this computer…";
  const workers=scanWorkerOptions({scanWorkerHash:state.scanWorkerHash,search:location.search,hardwareConcurrency:navigator.hardwareConcurrency});
  view=await preview(get("picture"),doc,s,workers);
  get("gpu").textContent=view.gpu.backend+" · Draft";
  window.addEventListener("pagehide",e=>{if(!e.persisted) {stop();view?.close();}},{once:true});
  await draw();play.disabled=false;
}
void start().catch(e=>{get("loading").hidden=false;get("loading").textContent=message(e);});
