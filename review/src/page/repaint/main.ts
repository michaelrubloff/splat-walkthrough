import { hit, initial, layers, matches, maxBytes, preset, render, restore, study,
  type Layer, type Mode, type Paint, type Study, type View } from "./model.ts";
import { residual } from "./residual.ts";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const field = (id: string) => el<HTMLInputElement>(id);
const canvas = el<HTMLCanvasElement>("view");
const output = canvas.getContext("2d")!;
const angles = el<HTMLSelectElement>("angle"), objects = el<HTMLSelectElement>("objects");
let d: Study, layer: Layer, subject=0, angle=0, mode: Mode="original", task=0;
let paint: Paint = { ...initial };
let auditId=0;

function status(message: string, error=false) {
  el("notice").textContent=message;
  el("notice").dataset.error=String(error);
}

async function decode(v: View): Promise<Layer> {
  const source=atob(v.png);
  const bytes=new Uint8Array(source.length);
  for(let i=0;i<source.length;i++) bytes[i]=source.charCodeAt(i);
  const picture = await createImageBitmap(new Blob([bytes],{type:"image/png"}), {colorSpaceConversion:"none"});
  try {
    if (picture.width!==3*v.width || picture.height!==v.height*(1+(v.bands??0))) throw Error("Wrong layer size.");
    const temp = document.createElement("canvas");
    temp.width=picture.width; temp.height=picture.height;
    const ctx = temp.getContext("2d")!;
    ctx.drawImage(picture,0,0);
    return layers(ctx.getImageData(0,0,temp.width,temp.height).data,v.width,v.height,v.bands);
  } finally { picture.close(); }
}

function save(name: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value)],{type:"application/json"}));
  const a = document.createElement("a");
  a.download=name; a.href=url; a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function message(error: unknown) {
  return error instanceof SyntaxError ? "Choose a valid local JSON file." :
    error instanceof Error ? error.message : "Could not read this file.";
}

function explain(pixels: Uint8ClampedArray) {
  const { flags, patches, weak } = residual(layer,pixels);
  const detail = el<HTMLCanvasElement>("detail");
  const inside = patches.filter(p=>!p.fringe).length;
  const largest = patches[0];
  el("details").hidden=false;
  detail.hidden=!largest;
  el("issue").textContent = weak ? "Low original color" :
    largest ? inside + " inside · " + (patches.length-inside) + " nearby" : "No matching patches found";
  el("finding").textContent = weak ? "The original object has too little color for this test. Check the mask manually." :
    largest ? (largest.fringe ? "Nearest materials may match the old color. Largest nearby patch" :
      "Largest patch inside the mask") + " · " + largest.count + " pixels." :
    "Fine flecks and neutral areas can escape the test.";
  if (!largest) return;
  // Show a clean, undyed comparison crop before placing the red flags.
  const {x,y,w,h}=largest;
  const sx=Math.min(canvas.width,Math.max(96,w+16,(h+16)*2)), sy=Math.min(canvas.height,sx/2);
  const ctx=detail.getContext("2d")!;
  ctx.imageSmoothingEnabled=false;
  ctx.drawImage(canvas,Math.max(0,Math.min(canvas.width-sx,x+(w-sx)/2)),
    Math.max(0,Math.min(canvas.height-sy,y+(h-sy)/2)),sx,sy,0,0,detail.width,detail.height);
  for (let n=0;n<flags.length;n++) if (flags[n]) {
    pixels[n*4]=255; pixels[n*4+1]=flags[n]===3?54:187; pixels[n*4+2]=55;
  }
}

function draw(next: Mode) {
  mode=next;
  const pixels=render(layer,paint,mode);
  const image=output.createImageData(layer.width,layer.height);
  image.data.set(pixels);
  output.putImageData(image,0,0);
  el("details").hidden=true;
  if (mode==="check") {
    explain(image.data);
    output.putImageData(image,0,0);
  }
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>("[data-mode]")))
    b.setAttribute("aria-pressed", String(b.dataset.mode===mode));
  el("explain").textContent = {
    original:"Click the object or choose Paint to preview your finish.",
    selection:"Mint shows visible mask coverage after occlusion. Check more than one angle.",
    paint:"Choose Original to compare. Reset restores the exact source pixels and clears the finish.",
    check:"Red marks possible old color inside the mask. Amber marks nearby materials. Groups under eight pixels are ignored.",
  }[mode];
}

const ranges = [
  ["strength","Color strength",0,100], ["brightness","Brightness",-50,50],
  ["highlights","Protect highlights",0,100], ["edge","Edge cleanup",0,100],
] as const;

function sync() {
  field("color").value=paint.color;
  for (const [key] of ranges) {
    field(key).value=String(paint[key]);
    el(key+"Value").textContent=paint[key]+"%";
  }
  for (const btn of Array.from(el("swatches").querySelectorAll("button")))
    btn.setAttribute("aria-pressed",String(btn.dataset.color===paint.color.toLowerCase()));
}

function control() {
  clearAudit();
  sync();
  draw(mode==="check" ? "check" : "paint");
  status("Previewing " + d.objects[subject].name + " · " + paint.color.toUpperCase());
}

for (const [key,name,min,max] of ranges) {
  const label = document.createElement("label"), meter = document.createElement("output"), input=document.createElement("input");
  meter.id=key+"Value"; meter.htmlFor.add(key);
  input.id=key; input.type="range"; input.min=String(min); input.max=String(max);
  input.oninput=()=>{paint[key]=input.valueAsNumber; control();};
  label.htmlFor=key;
  label.append(name,meter,input);
  el("knobs").append(label);
}
for (const [name,color] of Object.entries({Lake:"#1386ca",Jade:"#13856f",Ochre:"#dfa53b",Clay:"#cb603b",Berry:"#9c4877",Slate:"#687886"})) {
  const btn=document.createElement("button");
  btn.dataset.color=color;
  btn.title=name;
  btn.setAttribute("aria-label",name);
  btn.style.background=color;
  btn.onclick=()=>{paint.color=color;control();};
  el("swatches").append(btn);
}

function commit(study: Study, index:number, frame:number, view:Layer, settings:Paint, next:Mode) {
  if (study!==d || index!==subject || settings!==paint) clearAudit();
  d=study; subject=index; angle=frame; layer=view; paint=settings;
  const o=d.objects[index];
  el("subject").textContent=o.name;
  el("place").textContent=o.place;
  objects.replaceChildren(...d.objects.map((s,i)=>new Option(s.name+" · "+s.place,String(i))));
  objects.value=String(index);
  angles.replaceChildren(...o.views.map((s,i)=>new Option(s.title,String(i))));
  angles.value=String(frame);
  el("count").textContent=(frame+1)+" of "+o.views.length;
  button("prev").disabled=frame===0;
  button("next").disabled=frame===o.views.length-1;
  canvas.width=layer.width; canvas.height=layer.height;
  el("welcome").hidden=true; el("editor").hidden=false; el("export").hidden=false;
  sync(); draw(next);
  status(o.name+" · "+o.views[frame].title);
}

async function change(index: number, frame: number, next?: Mode) {
  const id=++task;
  status("Opening the angle…");
  try {
    const loaded = await decode(d.objects[index].views[frame]);
    if (id===task) commit(d,index,frame,loaded,paint,next ?? mode);
  } catch (error) {
    if (id!==task) return;
    angles.value=String(angle); objects.value=String(subject);
    status(message(error),true);
  }
}

async function open(source: File|string, look=false) {
  const id=++task;
  status("Reading the local file…");
  try {
    if ((typeof source==="string" ? source.length : source.size) > (look ? 8192 : maxBytes))
      throw Error(look ? "Choose a look under 8 KiB." : "Choose a study under 64 MiB.");
    const value=JSON.parse(typeof source==="string" ? source : await source.text());
    if (id!==task) return;
    const loaded=look ? d : study(value);
    const choice=look ? restore(loaded,value) : {index:0,paint:{...initial}};
    const frame=look && choice.index===subject ? angle : 0;
    const layer=await decode(loaded.objects[choice.index].views[frame]);
    if (id===task) commit(loaded,choice.index,frame,layer,choice.paint,look ? "paint":"original");
  } catch (error) {
    if (id===task) status(message(error),true);
  }
}

for (const [key,trigger] of [["file","open"],["lookFile","restore"]]) {
  const input=field(key);
  button(trigger).onclick=()=>input.click();
  input.onchange=()=>{
    const file=input.files?.[0];
    input.value="";
    if (file) void open(file,key==="lookFile");
  };
}
button("choose").onclick=()=>field("file").click();
button("export").onclick=()=>save("objects.repaint",d);
button("save").onclick=()=>save(d.objects[subject].id+"-look.json",preset(d.objects[subject],paint));
button("reset").onclick=()=>{
  ++task;
  clearAudit();
  angles.value=String(angle); objects.value=String(subject);
  paint={...initial}; sync(); draw("original");
  status("Reset · original pixels restored.");
};
el("search").onsubmit=e=>{
  e.preventDefault();
  const found=matches(d,field("query").value);
  if (found.length===1) void change(found[0],found[0]===subject ? angle : 0,"paint");
  else status(found.length ? "Several matches. Include the station or choose from the list." :
    "No matching object. Try a name from the list.",true);
};
field("color").oninput=()=>{paint.color=field("color").value;control();};
objects.onchange=()=>void change(Number(objects.value),0,"paint");
angles.onchange=()=>void change(subject,Number(angles.value));
button("prev").onclick=()=>void change(subject,angle-1);
button("next").onclick=()=>void change(subject,angle+1);
el("modes").onclick=e=>{
  const mode=(e.target as HTMLElement).dataset.mode as Mode|undefined;
  if (mode) draw(mode);
};
button("picture").onclick=e=>{
  const bounds=canvas.getBoundingClientRect();
  const scale=Math.min(bounds.width/layer.width,bounds.height/layer.height);
  const x=(e.clientX-bounds.left-bounds.width/2)/(layer.width*scale)+.5;
  const y=(e.clientY-bounds.top-bounds.height/2)/(layer.height*scale)+.5;
  if (!e.detail || hit(layer,x,y)) {
    draw("paint"); status("Selected " + d.objects[subject].name + ".");
  } else status("No object here. Choose Mask to see the editable area.",true);
};
const embedded=document.getElementById("study");
if (embedded?.textContent) void open(embedded.textContent);

function clearAudit() {
  auditId++;
  button("audit").textContent="Check all angles";
  el("findings").replaceChildren();
}

button("audit").onclick=async()=>{
  if (button("audit").textContent==="Stop check") { clearAudit(); return; }
  clearAudit();
  const id=auditId, views=d.objects[subject].views;
  const rows: HTMLButtonElement[]=[];
  button("audit").textContent="Stop check";
  try {
    for (let i=0;i<views.length;i++) {
      el("findings").textContent="Checking angle "+(i+1)+" of "+views.length;
      const v=await decode(views[i]);
      if (id!==auditId) return;
      const {patches,weak}=residual(v,render(v,paint,"paint"));
      const inside=patches.filter(p=>!p.fringe).length;
      const row=document.createElement("button");
      row.textContent=views[i].title+" · "+(weak ? "Low color" : inside+" inside, "+(patches.length-inside)+" nearby");
      row.onclick=()=>void change(subject,i,"check");
      rows.push(row);
    }
    el("findings").replaceChildren(...rows);
  } catch(error) {
    if (id===auditId) el("findings").textContent=message(error);
  } finally {
    if (id===auditId) button("audit").textContent="Check all angles";
  }
};
