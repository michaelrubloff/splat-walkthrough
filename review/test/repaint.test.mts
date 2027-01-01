import test from "node:test";
import assert from "node:assert/strict";
import { hit, initial, layers, matches, preset, render, restore, study } from "../src/page/repaint/model.ts";
import { residual } from "../src/page/repaint/residual.ts";

const png = Buffer.alloc(64);
png.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,6,0,0,0,1,8,2]);
const view = { title:"A", width:2, height:1, png:png.toString("base64") };
const obj = { id:"column", name:"Steel support", place:"Queensboro", words:["pillar","metal"], mask:"0".repeat(64), views:[view] };
const sample = {version:1, format:"splat-repaint", objects:[obj,{...obj, id:"tile",name:"Tiled column",place:"Chambers",words:["pillar","wall"]}]};
const d=study(sample);

function frame(coverage=1,r=160,g=120,b=78,width=8,height=2) {
  const data = new Uint8ClampedArray(width*height*12);
  for (let i=0; i<width*height; i++) {
    const n = 4*(Math.floor(i/width)*width*3+i%width);
    data.set([r,g,b,255],n);
    data.set([coverage*r,coverage*g,coverage*b,255],n+4*width);
    data.set([coverage*255,coverage*255,coverage*255,255],n+8*width);
  }
  return layers(data,width,height);
}

test("Inventory names, literal keywords, station hints and ambiguous names",()=>{
  assert.deepEqual(matches(d,"  STEEL "),[0]);
  assert.deepEqual(matches(d,"pillar"),[0,1]);
  assert.deepEqual(matches(d,"Chambers pillar"),[1]);
  assert.deepEqual(matches(d,"column"),[0]);
  assert.deepEqual(matches(d,""),[]);
  assert.deepEqual(matches(d,"ocean"),[]);
});

test("Refuse malformed versions, labels, repeated IDs, URLs and oversized layer dimensions",()=>{
  for (const bad of [null,{...d,version:2},{...d,objects:[]},{...d,objects:[obj,obj]},
    ...[{...obj,name:""},{...obj,words:[true]},{...obj,mask:"bad"},
    ...[{...view,png:"https://example.invalid/a.png"},{...view,width:3},{...view,height:20000}].map(v=>({...obj,views:[v]}))]
    .map(o=>({...d,objects:[o]}))]) assert.throws(()=>study(bad));
});

test("Look identity requires both the same subject and matching mask",()=>{
  const saved=preset(d.objects[1],initial);
  assert.deepEqual(restore(d,saved),{index:1,paint:initial});
  for (const bad of [{...saved,id:"gone"},{...saved,mask:"4".repeat(64)}, {...saved,version:0},
    ...[{edge:-1},{brightness:80},{strength:NaN},{color:"rgb()"},{highlights:false},{custom:1}].map(delta=>
      ({...saved,paint:{...initial,...delta}}))]) assert.throws(()=>restore(d,bad));
});

test("Pick by visible coverage in image coordinates at or above half",()=>{
  const f=frame(.51);
  assert.equal(hit(f,.5,.5),true);
  assert.equal(hit(f,.999,.999),true);
  assert.equal(hit(f,1,.1),false);
  assert.equal(hit(f,-.1,0),false);
  assert.equal(hit(frame(.49),.1,.2),false);
});

test("Only the visible selected color is replaced. Mixed pixels retain their other contribution",()=>{
  const a = layers(Uint8ClampedArray.from([200,0,90,255,100,0,0,255,128,128,128,255]),1,1);
  const result=render(a,{...initial,strength:100},"paint");
  assert.ok(result[0]>=100 && result[0]<200 && result[2]>=90);
  const mixed=layers(Uint8ClampedArray.from([10,20,30,255,90,60,20,255,0,0,0,255,90,60,20,255,0,0,0,255,255,255,255,255]),2,1);
  assert.deepEqual(render(mixed,initial,"paint").slice(0,4),mixed.original.slice(0,4));
  assert.throws(()=>frame(0), /no visible selection/);
  assert.throws(()=>layers(new Uint8ClampedArray([90,0,0,255,95,0,0,255,200,200,200,255]),1,1));
  assert.throws(()=>layers(new Uint8ClampedArray([90,0,0,255,50,0,0,255,30,30,30,255]),1,1));
});

test("Repaint preserves luma within byte rounding and protects the brightest glints",()=>{
  const luma = (a:Uint8ClampedArray) => a[0]*.2126+a[1]*.7152+a[2]*.0722;
  for (const color of ["#00ff00","#ff0000","#1199bb","#eeeeee"]) for (const v of [1,20,99,128,239,255]) {
    const f=frame(1,v,v,v);
    const image=render(f,{...initial,color},"paint");
    assert.ok(Math.abs(luma(f.original)-luma(image))<=.51);
  }
  const white=frame(1,250,250,250);
  assert.deepEqual(render(white,{...initial,highlights:100,brightness:-50},"paint"),white.original);
  const base=frame();
  assert.ok(luma(render(base,{...initial,brightness:25},"paint"))>luma(base.original));
});

test("Reset, zero strength and repeated color changes are deterministic",()=>{
  const f=frame(), before=f.original.slice();
  const paint=render(f,initial,"paint");
  assert.notDeepEqual(paint,before);
  render(f,{...initial,color:"#4db18f"},"paint");
  assert.deepEqual(render(f,initial,"paint"),paint);
  assert.deepEqual(render(f,initial,"original"),before);
  assert.deepEqual(render(f,{...initial,strength:0,brightness:25},"paint"),before);
  assert.deepEqual(f.original,before);
});

test("Edge cleanup cuts weak bleed but leaves majority membership unchanged",()=>{
  const f=frame(.1);
  assert.deepEqual(render(f,initial,"paint"),f.original);
  assert.notDeepEqual(render(f,{...initial,edge:0},"paint"),f.original);
  for (const coverage of [.51,.75,1]) {
    const a=frame(coverage);
    assert.deepEqual(render(a,initial,"paint"),render(a,{...initial,edge:0},"paint"));
  }
});

test("Color check flags connected old color groups, skips small flecks and warns about neutral originals",()=>{
  const f=frame();
  assert.equal(residual(f,f.original).patches[0].count,16);
  assert.equal(residual(f,render(f,initial,"paint")).patches.length,0);
  const small=frame(1,160,120,78,7,1);
  assert.deepEqual(residual(small,small.original).patches,[]);
  const neutral=frame(1,120,120,120);
  assert.equal(residual(neutral,neutral.original).weak,true);
});

test("Fringe color on adjacent material stays separate from inside patches",()=>{
  const v=frame(1,160,120,78,12,2);
  for (let i=0;i<24;i++) if (i%12>=8) v.selected[i*4+3]=0;
  const result=residual(v,v.original);
  assert.deepEqual(result.patches.map(p=>[p.count,p.fringe]),[[16,0],[8,8]]);
  assert.equal(result.flags[8],4);
  assert.equal(result.flags[7],3);
});

test("Cleanup can suppress a tiny isolated speck without discarding its mask or changing an adjoining edge",()=>{
  const w=200,h=150;
  const rgba=frame(1,160,120,78,w,h).original;
  const planes=new Uint8ClampedArray(w*h*12);
  for(let y=0;y<h;y++){
    const start=y*w*12;
    planes.set(rgba.subarray(0,4*w),start);
    for(let x=0;x<w;x++)if(x<20||(x===55&&y===30)){
      planes.set([160,120,78,255],start+4*(w+x));
      planes.set([255,255,255,255],start+4*(2*w+x));
    }
  }
  const v=layers(planes,w,h), i=(30*w+55)*4;
  const clean=render(v,initial,"paint"), raw=render(v,{...initial,edge:0},"paint");
  assert.deepEqual(clean.slice(i,i+4),v.original.slice(i,i+4));
  assert.notDeepEqual(raw.slice(i,i+4),clean.slice(i,i+4));
  assert.equal(clean[0],raw[0]);
  assert.notEqual(clean[0],v.original[0]);
  assert.ok(hit(v,55/w,30/h));
});

test("tone groups retain highlights lost by averaging before paint", () => {
  const pixels = new Uint8ClampedArray(12*6);
  pixels.set([128,128,128,255, 128,128,128,255, 255,255,255,255]);
  pixels.set([0,0,0,255, 0,0,0,255, 127,127,127,255], 12);
  pixels.set([0,0,0,255, 128,128,128,255, 128,128,128,255], 60);
  const single = layers(pixels.slice(0,12),1,1);
  const split = layers(pixels,1,1,5);
  const p = {...initial, highlights:100, edge:0};
  assert.notDeepEqual(render(single,p,"paint"),single.original);
  assert.deepEqual(render(split,p,"paint"),split.original);
  pixels[68]=100;
  assert.throws(()=>layers(pixels,1,1,5),/tone/i);
});
