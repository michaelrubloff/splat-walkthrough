import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { readAir, type AirStamp } from "../src/air.ts";
import { needsFit } from "../src/gfxDesign.ts";
import SCENE from "../src/scene.json" with { type: "json" };
import { RESOLVED_GFX, type FxFilm } from "../src/fxState.ts";
import { world, type V3 } from "../src/gfxPlan.ts";
import { anchorRoom } from "../src/gfxResolve.ts";
import { FX_NEVER, type FxItem } from "../src/track.ts";
import { DURATION_IN_FRAMES, FPS, DURATION_S, camPositionAt } from "../src/motion.ts";
import { FAR, PLACES } from "../src/places.ts";
import { FILM } from "../src/portalState.ts";
import * as BLOCKING from "../src/blocking.ts";
import { fullyRisen } from "../src/fxHold.ts";
import { skyLimits } from "../src/lookWalk.ts";

export function airStamp(): AirStamp {
  const scan = statSync(new URL("../public/scene.ply", import.meta.url), { bigint: true });
  let sum = 0;
  for (let f = 0; f < DURATION_IN_FRAMES; f++) {
    const p = camPositionAt(f / FPS);
    sum += p.x + p.y + p.z;
  }
  return { bytes: Number(scan.size), modified: Number(scan.mtimeMs), frames: DURATION_IN_FRAMES, checksum: Math.round(sum * 100) / 100 };
}

function airWarning() {
  try {
    const { stamp } = readAir(JSON.parse(readFileSync(new URL("../public/air.json", import.meta.url), "utf8")));
    const current = airStamp();
    if (Object.entries(current).some(([k, v]) => Reflect.get(stamp, k) !== v)) return "stale";
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "damaged";
  }
}

export type Say = (status: "PASS" | "WARN" | "FAIL" | "INFO", message: string) => void;

/**
 * Keep the CLI's wording and ordering. tools/preflight.py reads these lines.
 * `limitsOf` lets a caller that has measured a sky file say where its dome begins.
 */
export function checkFx(film: FxFilm, emit: Say, limitsOf: (place: number) => { skyNear?: number; lensOut: number } = skyLimits): number {
  let bad = 0;
  const say: Say = (status, message) => {
    if (status === "FAIL") bad++;
    emit(status, message);
  };
  const { fx: FX, labels: FX_LABELS, windows: FX_WINDOWS } = film;
  const background = film.background as { color?: unknown; sky?: { top?: unknown; low?: unknown } } | null;
  if (background) {
    const colors = background.sky ? [background.sky.top, background.sky.low] : [background.color];
    const valid = (rgb: unknown) => Array.isArray(rgb) && rgb.length === 3 &&
      Array.from(rgb).every(v => Number.isFinite(v) && v >= 0 && v <= 1);
    if (!colors.every(valid)) say("FAIL", "BACKGROUND: each color channel must be a number from 0 to 1");
  }
  for (const place of PLACES) for (const file of place.added ?? []) {
    if (!statSync(resolve(import.meta.dirname, "../public", file), { throwIfNoEntry: false })?.isFile()) {
      say("FAIL", `${place.name}: added file public/${file} is missing`);
    }
  }
  if (!FX) {
    if (!bad) say("PASS", `no effects (src/blocking.ts EFFECTS is empty${FX_WINDOWS.length ? "?" : ""})`);
    return bad;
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
    if (it.place === 0 && i < film.authored) for (const piece of RESOLVED_GFX.items) {
      const from = Math.max(w.from, piece.t0), to = Math.min(w.to, piece.until ?? DURATION_S);
      if (from < to && reaches(it, world(...anchorRoom(piece)))) {
        say("FAIL", `${FX_LABELS[i]} ${it.kind} reaches graphic "${piece.name}" while it is shown (${from.toFixed(2)}-${to.toFixed(2)} s): move one or change their times`);
      }
    }
    if (it.kind !== "unroll" && ((it.t0 < 0 && !fullyRisen(it)) || it.t0 >= DURATION_S)) say("FAIL", `${name}: it starts at ${it.t0.toFixed(2)} s, outside the film`);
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
      const place = PLACES[it.place];
      const hasSky = place.files.length > 1 + (place.added?.length ?? 0);
      if (it.stars && hasSky) {
        // a sky file is a dome of opaque splats: stars beyond it are hidden. tools/addplace.py --sky records how near
        // the dome comes ("skyNear", meters from the capture's origin)
        const { skyNear, lensOut } = limitsOf(it.place);
        if (skyNear === undefined) {
          say("WARN", `${name}: this place has a sky file and src/scene.json does not say how near its dome comes: stars beyond it are hidden. Run tools/addplace.py --sky again (it records "skyNear") and keep the stars nearer`);
        } else if (it.stars.radius + lensOut >= skyNear) {
          say("FAIL", `${name}: the stars are ${it.stars.radius} m from the lens, which gets ${lensOut.toFixed(0)} m from the capture's origin, and the sky file's dome begins ${skyNear} m out: they would be hidden behind it. Use a radius under ${Math.floor(skyNear - lensOut - 1)}`);
        }
      }
      if (!hasSky && !it.sky && !background) {
        say("WARN", `${name}: this place has no sky file and the effect has no "sky": wherever the capture is open, the frame stays black by day and by night`);
      }
      if (hasSky && it.sky) say("WARN", `${name}: this place has a sky file, which covers the "sky" backdrop: leave one of them out`);
    }
    if (it.kind === "fog") {
      if (i === FX.items.findIndex(item => item.kind === "fog")) {
        const issue = airWarning();
        if (issue) say("WARN", name + ": " + issue + " public/air.json, run tools/airmap.py");
      }
      if (PLACES.length > 1) say("FAIL", name + ": fog cannot span several places");
      if (RESOLVED_GFX.items.length) {
        const kind = needsFit(RESOLVED_GFX) ? "fitted graphics" : "graphics";
        say("FAIL", name + ": this film has " + kind + ". Fog cannot be drawn with graphics. Remove the fog or the graphics.");
      }
      for (let j = 0; j < i; j++) {
        const other = FX_WINDOWS[j];
        if (FX.items[j].kind === "fog" && w.from < other.to && other.from < w.to) {
          say("FAIL", name + ": fog overlaps " + FX_LABELS[j]);
        }
      }
      return;
    }
    if (it.kind === "builtSnow") {
      if (!PLACES[it.place].added?.includes("snow.ply")) say("FAIL", `${name}: run tools/snowbuild.py --install to add public/snow.ply`);
      if (FX.items.slice(0, i).some(other => other.kind === "builtSnow" && other.place === it.place)) {
        say("FAIL", `${name}: use one builtSnow cue per place`);
      }
    }
    if ((it.kind === "snow" || it.kind === "builtSnow") && it.tMelt < 1e9 && it.tMelt <= it.t0) say("FAIL", `${name}: it melts before it starts`);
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
  if (!bad) say("PASS", "effects");
  return bad;
}
