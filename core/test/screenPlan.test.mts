import assert from "node:assert/strict";
import { test } from "node:test";
import type { ScreenItem } from "../src/gfxPlan.ts";
import {
  BEZEL, clipFrame, CRT, crtOpen, backlightAt, LED, LED_MODULE, ledTrim, ledWake, screenCheck, screenDesign, screenLightPower, screenOn,
  screenSpan, screenState, SCREEN_POWER_ON,
} from "../src/kinds/screenPlan.ts";

const limit = { timeout: 10_000 };
const base: ScreenItem = { kind: "screen", name: "wall", t0: 2, at: { u: 1, v: 2, y: 1.6 }, mount: "wall", normal: { u: 0, v: 1 }, w: 1.6, src: "clip" };
const item = (more: Record<string, unknown> = {}) => ({ ...base, ...more }) as ScreenItem;

test("a 24 fps clip in a 30 fps film (extracted at the film's rate) shows frames 0, 1, 2 at tOn, tOn + 1/24, tOn + 2/24 - 1e-4", limit, () => {
  const tOn = screenOn(base);
  assert.equal(tOn, 2 + SCREEN_POWER_ON);
  assert.equal(SCREEN_POWER_ON, 0.6);
  // gfx-add runs screenframes.py at the film's fps: the manifest says 30
  const frames = [tOn, tOn + 1 / 24, tOn + 2 / 24 - 1e-4].map(t => clipFrame(t, tOn, 30, 240));
  assert.deepEqual(frames, [0, 1, 2]);
  // the rule itself: floor((t - tOn) * fps + 1e-6), so a time computed as a frame over the rate stays on its frame
  for (let n = 0; n < 240; n++) {
    assert.equal(clipFrame(tOn + n / 30, tOn, 30, 240), n, `frame ${n}`);
    assert.equal(clipFrame(tOn + n / 30 - 1e-9, tOn, 30, 240), n, `frame ${n}, a hair early`);
  }
});

test("past the end a clip holds its last frame, or wraps with loop", limit, () => {
  const tOn = 2.6, count = 90; // 3 s at 30 fps
  for (const [t, hold, loop] of [[tOn + 2.99, 89, 89], [tOn + 3, 89, 0], [tOn + 3 + 1 / 30, 89, 1], [tOn + 7.5, 89, 45], [tOn + 99, 89, 0], [tOn + 100, 89, 30]] as const) {
    assert.equal(clipFrame(t, tOn, 30, count), hold, `hold at ${t}`);
    assert.equal(clipFrame(t, tOn, 30, count, true), loop, `loop at ${t}`);
  }
  // a single image is a one-frame clip: it holds, and loops onto itself
  assert.equal(clipFrame(tOn + 5, tOn, 30, 1), 0);
  assert.equal(clipFrame(tOn + 5, tOn, 30, 1, true), 0);
  const st = (t: number, loop?: boolean) => screenState(item({ loop }), t, { fps: 30, count });
  assert.equal(st(tOn + 4).frame, 89);
  assert.equal(st(tOn + 4, true).frame, 30);
});

test("before tOn the screen is dark: no clip frame, whatever its rate", limit, () => {
  const tOn = screenOn(base);
  for (const fps of [24, 25, 30, 60]) {
    assert.equal(clipFrame(tOn - 1 / fps, tOn, fps, 100), undefined);
    assert.equal(clipFrame(tOn - 0.001, tOn, fps, 100), undefined);
    assert.equal(clipFrame(0, tOn, fps, 100, true), undefined);
    assert.equal(clipFrame(tOn, tOn, fps, 100), 0);
  }
  const st = screenState(base, base.t0 + 0.3, { fps: 30, count: 10 });
  assert.equal(st.on, false);
  assert.equal(st.frame, undefined);
  assert.equal(screenState(base, tOn, { fps: 30, count: 10 }).on, true);
});

test("power-on: modules wake in a seeded sweep within 0.6 s, the backlight fades up from black, the CRT opens from a line", limit, () => {
  const wakes = Array.from({ length: 8 }, (_, c) => ledWake(c, 0, 8, 7));
  assert.ok(wakes.every(w => w >= 0 && w < SCREEN_POWER_ON - LED.flash / 2), wakes.join());
  assert.ok(wakes[7] > wakes[0] + 0.3, "left to right");
  assert.deepEqual(wakes, Array.from({ length: 8 }, (_, c) => ledWake(c, 0, 8, 7)), "seeded");
  assert.notDeepEqual(wakes, Array.from({ length: 8 }, (_, c) => ledWake(c, 0, 8, 8)));
  const trims = Array.from({ length: 30 }, (_, i) => ledTrim(i % 6, Math.floor(i / 6), 6, 3));
  assert.ok(trims.every(m => m.gain >= 0.97 && m.gain <= 1.03 && m.tint >= -1 && m.tint <= 1));
  assert.ok(new Set(trims.map(m => m.gain.toFixed(4))).size > 20, "every module its own");
  assert.equal(backlightAt(0), 0);
  assert.equal(backlightAt(-1), 0);
  assert.equal(backlightAt(SCREEN_POWER_ON), 1);
  assert.ok(backlightAt(0.2) > 0 && backlightAt(0.2) < backlightAt(0.4) && backlightAt(0.4) < 1);
  assert.deepEqual(crtOpen(0), { line: 0, open: 0 });
  assert.ok(crtOpen(0.1).line > 0.5 && crtOpen(0.1).open === 0, "a line first");
  assert.ok(crtOpen(0.3).open > 0 && crtOpen(0.3).open < 1, "then it opens");
  assert.equal(crtOpen(SCREEN_POWER_ON).open, 1);
});

test("each design's size: whole LED modules, a bezel round the panel, three monitors across", limit, () => {
  const led = screenSpan(item());
  assert.equal(LED_MODULE, 0.192);
  assert.equal(led.cols, 8); // 1.6 / 0.192 = 8.3
  assert.equal(led.rows, 5); // 0.9 / 0.192 = 4.7
  assert.ok(Math.abs(led.picture.w - 8 * 0.192) < 1e-12 && Math.abs(led.picture.h - 5 * 0.192) < 1e-12);
  assert.ok(Math.abs(led.w - (led.picture.w + 2 * LED.trim)) < 1e-12);
  assert.ok(led.face >= 0.08 && led.hardware === LED.mount, "ruling R9: the face stands 0.08 m off the wall or more");
  assert.equal(screenSpan(item({ h: 0.5 })).rows, 3, "h wins over the clip's aspect");
  assert.equal(screenSpan(item(), 1).rows, 8, "the clip's own aspect");
  const panel = screenSpan(item({ design: "bezel" }), 9 / 16);
  assert.ok(Math.abs(panel.picture.w - 1.6) < 1e-12 && Math.abs(panel.picture.h - 0.9) < 1e-12);
  assert.ok(Math.abs(panel.w - (1.6 + 2 * BEZEL.side)) < 1e-12 && Math.abs(panel.h - (0.9 + BEZEL.top + BEZEL.bottom)) < 1e-12);
  assert.ok(panel.face >= 0.08 && panel.face > panel.hardware);
  const crt = screenSpan(item({ design: "crtStack" }));
  assert.deepEqual([crt.cols, crt.rows], [3, 2]);
  assert.ok(Math.abs(3 * crt.caseW + 2 * CRT.gap - 1.6) < 1e-12);
  assert.ok(Math.abs(crt.picture.h / crt.picture.w - 0.75) < 1e-12, "4:3 tubes");
  assert.ok(crt.face >= 0.08 && crt.caseD > 0.4);
  assert.equal(screenDesign(base), "ledWall");
});

test("a screen that cannot be drawn names itself and the limit", limit, () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ w: 0.1 }, 'screen "wall": w must be from 0.4 to 12 m for ledWall, not 0.1'],
    [{ design: "bezel", w: 5 }, 'screen "wall": w must be from 0.3 to 3 m for bezel, not 5'],
    [{ design: "bezel", h: 3 }, 'screen "wall": h must be from 0.2 to 2 m for bezel, not 3'],
    [{ design: "crtStack", h: 1 }, `screen "wall": a crtStack's monitors take their size from w alone: leave h out`],
    [{ design: "crtStack", w: 0.5 }, 'screen "wall": w must be from 0.9 to 3 m for crtStack, not 0.5'],
    [{ src: "../x" }, 'screen "wall": src "../x" must name a folder in public/screens/ (letters, digits, - and _; gfx-add --src makes it)'],
    [{ src: undefined }, 'screen "wall": src undefined must name a folder in public/screens/ (letters, digits, - and _; gfx-add --src makes it)'],
    [{ loop: "yes" }, 'screen "wall": loop must be true or false'],
    [{ mount: "floor" }, 'screen "wall": mount must be "wall" or "hang", not "floor"'],
    [{ normal: { u: 0, v: 0 } }, 'screen "wall": normal must be a direction out of the wall'],
    [{ mount: "hang", hangTo: 1, faceToward: { u: 0, v: 5 } }, `screen "wall": hangTo 1 must be above the screen's top edge (at.y 1.6)`],
    [{ mount: "hang", hangTo: 3, faceToward: undefined }, 'screen "wall": faceToward must be a point of the room'],
  ];
  for (const [change, message] of cases) assert.throws(() => screenCheck(item(change)), { message }, JSON.stringify(change));
  screenCheck(base);
  screenCheck(item({ design: "crtStack", w: 1.6, loop: true }));
});

test("the light's strength grows with the lit area and falls with dead parts", limit, () => {
  const p = screenLightPower(base, 1);
  assert.ok(p > 0);
  assert.ok(Math.abs(screenLightPower(base, 0.88) - 0.88 * p) < 1e-12);
  assert.ok(screenLightPower(item({ w: 4 }), 1) > p);
  assert.equal(screenLightPower(base, 0), 0);
});
