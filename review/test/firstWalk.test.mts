import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { firstWalk } from "../src/firstWalk.mts";
import { fileVersion } from "../src/filmEdit.mts";
import type { FilmDoc } from "../src/film-types.ts";
import { openHistory } from "../src/history.mts";
import type { WalkProgress } from "../src/progress.mts";

function setup(t: TestContext, existing = false) {
  const root = mkdtempSync(resolve(tmpdir(), "measure-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  mkdirSync(resolve(root,"src"));
  mkdirSync(resolve(root,"review/out"),{recursive:true});
  const path = resolve(root,"src/blocking.ts");
  const src = readFileSync(resolve(import.meta.dirname, "../../core/src/blocking.ts"), "utf8");
  const before = src.replace('"16:9";','"4:5";').replace("Background | null = null;", "Background | null = {color:[1,0,0]};") + (existing ? "// my route" : "");
  const after = before.replace("dwell: 2.0", "dwell: 3.0");
  writeFileSync(path,src);
  const starterHash = fileVersion(root,"src/blocking.ts");
  writeFileSync(path,before);
  const history = openHistory(root);
  const film = () => ({timeline:{frames:318},sourceVersions:{"src/blocking.ts":fileVersion(root,"src/blocking.ts")}} as FilmDoc);
  const p = {brief:{brief:"A",starterHash},version:"a",canPlan:true} as WalkProgress;
  const hooks = {beforeReturn:()=>{}, afterWrite:()=>{}};
  let count = 0;
  const open = () => firstWalk(root, {
    history, film, busy:()=>false, progress:async()=>structuredClone(p),
    run: async (_,out,_signal,update) => {
      count++;
      update("validation","Checking motion");
      writeFileSync(resolve(out,"blocking.ts"),after);
      await setImmediate();
      hooks.beforeReturn();
      return {status:"ready",reason:"ok",metrics:{frames:318,duration:10.63}};
    },
    refresh:async()=>{ hooks.afterWrite(); return {film:film()}; },
  });
  const walk=open();
  const wait=async()=>{
    for(let i=0;i<50 && walk.active();i++) await setImmediate();
    assert.equal(walk.active(),false);
    return walk.status(p);
  };
  const plan = () => walk.start({action:"plan",version:"a"});
  return {root,walk,plan,wait,path,before,after,history,hooks,p,open,count:()=>count,read:()=>readFileSync(path,"utf8")};
}

test("An untouched route changes once, keeps framing and background and can be undone after a restart",async t=>{
  const x=setup(t);
  await x.plan();
  assert.equal(x.walk.status(x.p).state,"validating");
  await assert.rejects(x.plan(),/already in progress/);
  assert.equal((await x.wait()).state,"ready");
  assert.equal(x.read(),x.after);
  await assert.rejects(x.plan(),/already exists/);
  const other=x.open();
  assert.equal(other.status(x.p).state,"ready");
  assert.equal(x.count(),1);
  assert.equal(x.history.undo().label,"measured first walk");
  assert.equal(x.read(),x.before);
  assert.equal(other.status(x.p).state,"proposal");
  x.p.version="b";
  assert.equal(other.status(x.p).state,"stale");
});

test("Existing work requires explicit review, can be reconciled after a source change",async t=>{
  const x=setup(t,true);
  await x.plan();
  const proposal=await x.wait();
  assert.equal(proposal.state,"proposal");
  assert.equal(x.read(),x.before);
  writeFileSync(x.path,x.before+"// external writer");
  await assert.rejects(x.walk.start({action:"apply",id:proposal.id}),/changed/);
  assert.equal(x.walk.status(x.p).state,"stale");
  assert.equal(x.history.list().length,0);
  writeFileSync(x.path,x.before);
  await x.walk.start({action:"apply",id:proposal.id});
  assert.equal((await x.wait()).state,"ready");
  assert.equal(x.read(),x.after);
});

test("A competing camera edit or a new brief invalidates running measurements",async t=>{
  for (const mode of ["source","brief"]) {
    const x=setup(t);
    x.hooks.beforeReturn=()=>{
      if (mode==="source") writeFileSync(x.path,"other edit");
      else x.p.version="b";
    };
    await x.plan();
    assert.equal((await x.wait()).state,"stale");
    assert.equal(x.read(),mode==="source"?"other edit":x.before);
  }
});

test("A failed rebuild restores only this job's bytes",async t=>{
  for(const changed of [true,false]) {
    const x=setup(t);
    x.hooks.afterWrite=()=>{
      if (changed) writeFileSync(x.path,"later");
      throw Error("bad preview");
    };
    await x.plan();
    assert.equal((await x.wait()).state,"blocked");
    assert.equal(x.read(),changed?"later":x.before);
  }
});

test("A forged starter stamp requires review and malformed proposals cannot be installed",async t=>{
  const x=setup(t);
  x.p.brief!.starterHash="0".repeat(64);
  await x.plan();
  assert.equal((await x.wait()).state,"proposal");
  assert.equal(x.read(),x.before);
  writeFileSync(resolve(x.root,"review/out/first-walk.json"),'{"id":null,"details":{}}');
  const restarted=x.open();
  assert.equal(restarted.status(x.p).state,"blocked");
  await assert.rejects(restarted.start({action:"apply"}),/changed/);
});
