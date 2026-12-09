// Run with: node scripts/fxcheck.mts
// The film's effects (src/blocking.ts EFFECTS), checked against the walk before anything is rendered: each one's
// numbers are sane, it starts inside the film, its anchor is somewhere the lens can see it from, and nothing it needs
// is missing (a far plane beyond the stars, a backdrop for a night with no sky). Prints when each is at work.
// Exit code 1 on a FAIL. A film with no effects passes with one line.
import * as THREE from "three";
import SCENE from "../src/scene.json" with { type: "json" };
import { EFFECTS_COUNT, FX, FX_LABELS, FX_WINDOWS, RESOLVED_GFX } from "../src/fxState.ts";
import { world, type V3 } from "../src/gfxPlan.ts";
import { anchorRoom } from "../src/gfxResolve.ts";
import { FX_NEVER, type FxItem } from "../src/track.ts";
import { DURATION_S, camPositionAt } from "../src/motion.ts";
import { FAR, PLACES } from "../src/places.ts";
import { FILM } from "../src/portalState.ts";
import * as BLOCKING from "../src/blocking.ts";

let bad = 0;
const say = (status: "PASS" | "WARN" | "FAIL" | "INFO", msg: string) => {
  if (status === "FAIL") bad++;
  console.log(`${status.padEnd(5)} ${msg}`);
};

const background = (BLOCKING as { BACKGROUND?: { color?: unknown; sky?: { top?: unknown; low?: unknown } } | null }).BACKGROUND;
if (background) {
  const colors = background.sky ? [background.sky.top, background.sky.low] : [background.color];
  const valid = (rgb: unknown) => Array.isArray(rgb) && rgb.length === 3 &&
    Array.from(rgb).every(v => Number.isFinite(v) && v >= 0 && v <= 1);
  if (!colors.every(valid)) say("FAIL", "BACKGROUND: each color channel must be a number from 0 to 1");
}
if (!FX) {
  if (!bad) say("PASS", `no effects (src/blocking.ts EFFECTS is empty${EFFECTS_COUNT ? "?" : ""})`);
  process.exit(bad ? 1 : 0);
}
const look = (BLOCKING as { PORTAL_LOOK?: { glow: number; glowKey: number } | null }).PORTAL_LOOK;
const ringSetsGlow = !!FILM?.look && !!look && look.glow > 0;
const key = ringSetsGlow ? look!.glowKey : FX.glowKey;

if (background && FX.items.some(it => it.kind === "night" && it.sky)) {
  say("FAIL", "a night effect with a sky and BACKGROUND are both set: keep one");
}
function reaches(it: FxItem, [x, y, z]: V3) {
  switch (it.kind) {
    case "dissolve":
      return y >= it.minY && Math.hypot(x - it.anchor[0], y - it.anchor[1], z - it.anchor[2]) <= it.reach;
    case "scan":
    case "unroll": {
      const along = (x - it.from[0]) * it.dir[0] + (z - it.from[2]) * it.dir[2];
      return along >= 0 && along <= it.reach;
    }
    case "ripple":
      return Math.hypot(x - it.anchor[0], z - it.anchor[2]) <= it.speed * it.life;
    case "pattern":
      return Math.hypot(x - it.center[0], y - it.center[1], z - it.center[2]) <= it.settings.radiusMeters;
    default:
      return false; // Morph requires two places. Graphics only support one.
  }
}
FX.items.forEach((it, i) => {
  const w = FX_WINDOWS[i];
  const name = `${FX_LABELS[i] ?? `EFFECTS[${i}]`} ${it.kind} (${w.place})`;
  const span = w.ends ? `${w.from.toFixed(2)}-${w.to.toFixed(2)} s` : `${w.from.toFixed(2)} s to the end`;
  say("INFO", `${name}: at work ${span} of ${DURATION_S.toFixed(2)} s`);
  // Authored effects precede the appended companions, which may deliberately move the scan at their piece.
  if (it.place === 0 && i < BLOCKING.EFFECTS.length) for (const piece of RESOLVED_GFX.items) {
    const from = Math.max(w.from, piece.t0), to = Math.min(w.to, piece.until ?? DURATION_S);
    if (from < to && reaches(it, world(...anchorRoom(piece)))) {
      say("FAIL", `EFFECTS[${i}] ${it.kind} reaches graphic "${piece.name}" while it is shown (${from.toFixed(2)}-${to.toFixed(2)} s): move one or change their times`);
    }
  }
  if (it.kind !== "unroll" && (it.t0 < 0 || it.t0 >= DURATION_S)) say("FAIL", `${name}: it starts at ${it.t0.toFixed(2)} s, outside the film`);
  if (it.kind === "unroll" && it.t0 >= DURATION_S) say("FAIL", `${name}: the front starts at ${it.t0.toFixed(2)} s, after the film ends: the place never builds`);
  // how far the lens is from the effect's anchor when it starts
  const anchor = it.kind === "dissolve" || it.kind === "ripple" ? it.anchor
    : it.kind === "scan" || it.kind === "unroll" ? it.from
    : it.kind === "pattern" || it.kind === "morph" ? it.center : null;
  if (anchor) {
    const p = camPositionAt(Math.min(Math.max(it.t0, 0), DURATION_S));
    const d = Math.hypot(p.x - anchor[0], p.y - anchor[1], p.z - anchor[2]);
    say(d > 60 ? "WARN" : "INFO", `${name}: its anchor is ${d.toFixed(1)} m from the lens when it starts${d > 60 ? " (far: will it be seen?)" : ""}`);
  }
  if (it.kind === "dissolve" && it.tBack < 1e9 && it.tBack <= it.t0) say("FAIL", `${name}: it re-forms (back) before it starts`);
  if (it.kind === "pattern" && it.tBack < FX_NEVER && it.tBack <= it.t0) say("FAIL", `${name}: back must come after at`);
  // fxState resolves each morph through its named portal and fails there if the two places do not match its ends.
  if (it.kind === "night") {
    if (it.tDawn < 1e9 && it.tDawn <= it.t0) say("FAIL", `${name}: dawn comes before night falls`);
    if (it.stars && it.stars.radius * 1.02 > FAR) {
      say("FAIL", `${name}: the stars are ${it.stars.radius} m out and the far plane is ${FAR} m: set "far" in src/scene.json beyond them`);
    }
    const hasSky = PLACES[it.place].files.length > 1;
    if (it.stars && hasSky) {
      // a sky file is a dome of opaque splats: stars beyond it are hidden. tools/addplace.py --sky records how near
      // the dome comes ("skyNear", meters from the capture's origin)
      const entry = (it.place === 0 ? SCENE : (SCENE as { places?: unknown[] }).places?.[it.place - 1]) as { skyNear?: number; scale?: number } | undefined;
      const skyNear = entry?.skyNear === undefined ? undefined : Math.round(entry.skyNear * (entry.scale ?? 1)); // meters
      const origin = new THREE.Vector3().applyMatrix4(PLACES[it.place].matrix);
      let lensOut = 0;
      for (let t = 0; t <= DURATION_S; t += 0.5) lensOut = Math.max(lensOut, camPositionAt(t).distanceTo(origin));
      if (entry?.skyNear === undefined) {
        say("WARN", `${name}: this place has a sky file and src/scene.json does not say how near its dome comes: stars beyond it are hidden. Run tools/addplace.py --sky again (it records "skyNear") and keep the stars nearer`);
      } else if (skyNear !== undefined && it.stars.radius + lensOut >= skyNear) {
        say("FAIL", `${name}: the stars are ${it.stars.radius} m from the lens, which gets ${lensOut.toFixed(0)} m from the capture's origin, and the sky file's dome begins ${skyNear} m out: they would be hidden behind it. Use a radius under ${Math.floor(skyNear - lensOut - 1)}`);
      }
    }
    if (!hasSky && !it.sky && !background) {
      say("WARN", `${name}: this place has no sky file and the effect has no "sky": wherever the capture is open, the frame stays black by day and by night`);
    }
    if (hasSky && it.sky) say("WARN", `${name}: this place has a sky file, which covers the "sky" backdrop: leave one of them out`);
  }
  if (it.kind === "snow" && it.tMelt < 1e9 && it.tMelt <= it.t0) say("FAIL", `${name}: it melts before it starts`);
  // Splat positions are stored as 16-bit floats unless src/scene.json asks for more: fine near the world's origin
  // (no stepping measured 15 m out), coarser far from it (by the format: 3 cm steps beyond 32 m, 6 cm beyond 64 m)
  if (it.kind !== "night" && !(SCENE as { extSplats?: boolean }).extSplats) {
    const p = camPositionAt(Math.min(Math.max(it.t0, 0), DURATION_S));
    const far = Math.max(Math.abs(p.x), Math.abs(p.z));
    if (far > 32) say("WARN", `${name}: the lens is ${far.toFixed(0)} m from the world's origin, where splat positions are coarse: set "extSplats": true in src/scene.json or what the effect moves will step`);
  }
});

// two effects that both move the same place's splats at once: allowed, but look at it
const movers = FX.items.map((it, i) => ({ it, i, w: FX_WINDOWS[i] })).filter((x) => ["dissolve", "unroll", "ripple", "scan", "pattern"].includes(x.it.kind));
for (let a = 0; a < movers.length; a++) {
  for (let b = a + 1; b < movers.length; b++) {
    const x = movers[a];
    const y = movers[b];
    if (x.it.place === y.it.place && x.w.from < y.w.to && y.w.from < x.w.to) {
      say("WARN", `${FX_LABELS[x.i] ?? `EFFECTS[${x.i}]`} ${x.it.kind} and ${FX_LABELS[y.i] ?? `EFFECTS[${y.i}]`} ${y.it.kind} move the same place's splats at the same time (${Math.max(x.w.from, y.w.from).toFixed(2)}-${Math.min(x.w.to, y.w.to).toFixed(2)} s): check stills`);
    }
  }
}
const glows = FX.items.some((it) => it.kind === "dissolve" || it.kind === "scan" || it.kind === "unroll" || (it.kind === "night" && (it.pick || it.stars)));
if (glows) {
  say(
    "INFO",
    `glow: key ${key}${ringSetsGlow ? " (the portals' look sets it; FX_LOOK is not used)" : `, strength ${FX.glow}`}. ` +
      `With every effect idle, a still must render the same with debug.noGlow ([glow-key])`,
  );
}
console.log(bad ? `FAIL  ${bad} problem(s)` : "PASS  effects");
process.exit(bad ? 1 : 0);
