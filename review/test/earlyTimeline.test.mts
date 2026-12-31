import assert from "node:assert/strict";
import { test } from "node:test";
import { bindTimelineIntro, isExampleFocusWarning } from "../src/page/earlyTimeline.ts";
import { staleWarningLines } from "../src/renderFormat.ts";

const starter = {
  project: { name: "new scan", engine: "remotion" as const },
  move: "walk" as const,
  route: { curve: "catmull-rom-centripetal" as const, waypoints: [
    { x: 23, z: 7, u: 0, v: 0, dwell: 2 },
    { x: 23, z: 9, u: 2, v: 0, dwell: 2, speed: 0.5 },
  ] },
  subjects: [{ name: "ahead", u: 4, v: 0, x: 23, z: 11, y: 1.5 }],
  values: { looks: [{ target: "ahead", o: 0, dur: 0.01 }] },
};

function mount(search = "?timeline=1") {
  const button = new EventTarget();
  const banner = { hidden: true, querySelector: () => button };
  const update = bindTimelineIntro(search, banner as unknown as HTMLElement);
  return { banner, update, dismiss: () => button.dispatchEvent(new Event("click")) };
}

test("only a timeline launch shows the tip for the starter route, independent of world coordinates", () => {
  for (const search of ["", "?timeline=0", "?timeline=true", "?other=timeline=1", "?cache=0&timeline=1"]) {
    const { update, banner } = mount(search);
    update(starter);
    assert.equal(banner.hidden, search !== "?cache=0&timeline=1");
  }
});

test("an existing walk, custom gaze, glide or older project opens without the starter tip", () => {
  const [start, end] = starter.route.waypoints;
  for (const changes of [
    { route: { ...starter.route, waypoints: [start, { ...end, v: 1 }] } },
    { subjects: [{ ...starter.subjects[0], name: "cafe" }] },
    { values: { looks: [{ target: "path", o: 0, dur: 0.01 }] } },
    { move: "glide" as const },
    { values: undefined },
  ]) {
    const { update, banner } = mount();
    update({ ...starter, ...changes });
    assert.ok(banner.hidden);
  }
});

test("a new route retires the tip during a live update", () => {
  const { update, banner } = mount();
  update(starter);
  assert.equal(banner.hidden, false);
  update({ ...starter, route: { ...starter.route, waypoints: [] } });
  assert.ok(banner.hidden);
  update(starter);
  assert.ok(banner.hidden);
});

test("dismissal survives a film update even when session storage is unavailable", () => {
  const { update, banner, dismiss } = mount();
  update(starter);
  assert.equal(banner.hidden, false);
  dismiss();
  assert.ok(banner.hidden);
  update(starter);
  assert.ok(banner.hidden);
});

test("only the starter's empty focus sample gets a shorter explanation, independently of dismissal", () => {
  const focus = "subject points: afdepth.json is stale (frames 0 vs 288, checksum 0 vs 852.58); run tools/afdepth.py";
  const lines = staleWarningLines({ focus, exposure: "missing", sound: "missing" });
  const { update, dismiss } = mount();
  update(starter);
  dismiss();
  const search = "?timeline=1";
  assert.deepEqual(lines.map(line => isExampleFocusWarning(search, starter, line)), [false, true, false]);
  const line = lines[1];
  assert.equal(isExampleFocusWarning("", starter, line), false);
  assert.equal(isExampleFocusWarning(search, { ...starter, move: "glide" }, line), false);
  assert.equal(isExampleFocusWarning(search, starter, line.replace("frames 0", "frames 200")), false);
  assert.equal(isExampleFocusWarning(search, starter, line + " (another failure)"), false);
});

import { previewPose, floorNotice, focusAdvice } from "../src/page/earlyTimeline.ts";
import type { FilmDoc } from "../src/film-types.ts";

test("only the matching starter scene can display an estimate", {timeout:2000}, () => {
  const film = {starterScene:true,calibrated:false,track:{scene:{floor:0}},scanStamps:{"scene.ply":"s"},
    sourceVersions:{"src/scene.json":"v"}} as unknown as FilmDoc;
  const estimate = {stamp:"s",version:"v",pose:{rot:[0,0,0],flipX:true,floor:5.2}};
  assert.equal(previewPose(film,estimate),estimate.pose);
  assert.equal(film.track.scene.floor,0);
  assert.equal(previewPose({...film,starterScene:false},estimate),undefined);
  assert.equal(previewPose(film,{...estimate,stamp:"old"}),undefined);
  assert.equal(previewPose(film,{...estimate,version:"old"}),undefined);
  assert.match(floorNotice(false),/upright.*automatically.*floor/);
  assert.match(floorNotice(true),/Provisional.*survey/);
});

test("Review directs stale focus to the available control", {timeout:2000}, () => {
  const warning="Focus: stale file; run tools/afdepth.py";
  assert.match(focusAdvice(warning,true),/Studio → Finish → Rebuild focus$/);
  assert.equal(focusAdvice(warning,false),warning);
  assert.equal(focusAdvice("Other diagnostic",true),"Other diagnostic");
});
