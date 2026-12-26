/**
 * Camera-triggered graphic wakes and companion effect cues.
 *
 * A graphic may defer its `t0` with `wake` until the camera comes within a distance or brings the item into view;
 * `resolveGfx` resolves those wakes once against the known walk and returns a copy without `wake`. `companionCues`
 * turns any item's `fx` entries into ordinary `FxCue`s anchored on the ground under the item, using each kind's
 * registered "land" or "rise" moment when requested.
 *
 * Runs in Node and in the browser: no DOM, no three.js.
 */
import { boardCheck } from "./kinds/boardPlan.ts";
import { screenCheck } from "./kinds/screenPlan.ts";
import { festoonCheck } from "./kinds/festoonPlan.ts";
import { lanternCheck } from "./kinds/lanternPlan.ts";
import {
  faceOf,
  festoonPoints,
  paintGroundAt,
  readableFacing,
  routeDefaults,
  routeGround,
  routeUV,
  world,
  type CompanionFx,
  type GfxConfig,
  type GfxItem,
  type PaintItem,
  type PylonItem,
  type V3,
} from "./gfxPlan.ts";
import { marqueeCheck } from "./kinds/marqueePlan.ts";
import type { FxCue } from "./room.ts";
import { PHONE, frameInputs, type Motion, type PhoneCam } from "./track.ts";

export type CamPose = { pos: V3; quat: [number, number, number, number] };
export type FilmCam = {
  fps: number;
  frames: number;
  frameSize: [number, number];
  hFov: number;
  pose(f: number): { pos: V3; quat: [number, number, number, number] };
};
export type CamSpec = Pick<FilmCam, "frameSize" | "hFov">;

export type MotionLike = Motion & {
  DURATION_IN_FRAMES: number;
  FRAME_SIZE: [number, number];
  FRAME_HFOV: number;
};

// Modest, local defaults for companion effects (derived from guide-effects.md, blocking.ts, and catalog.json examples).
export const COMPANION_RIPPLE_SPEED = 3.0; // m/s outward wave speed, matching the catalog ripple example
export const COMPANION_RIPPLE_AMP = 0.08; // m peak vertical lift for a local impact (vs 0.2 m room-wide example)
export const COMPANION_RIPPLE_WAVE = 1.4; // m wavelength for a compact ring (vs 2.0-2.1 m room-wide example)
export const COMPANION_RIPPLE_LIFE = 1.6; // s lifetime before final fade (vs 3.0-3.4 s room-wide example)
export const COMPANION_DISSOLVE_REACH = 2.5; // m local radius around the piece's base (vs 12-20 m scene-wide example)
export const COMPANION_DISSOLVE_SPEED = 4.0; // m/s front speed, matching the catalog dissolve example
export const COMPANION_DISSOLVE_BACK_S = 1.2; // s after `at` when the local dissolve begins to re-form

export type Moments<T = GfxItem> = {
  landAt?: (it: T) => number;
  riseAt?: (it: T) => number;
};

const momentsRegistry = new Map<string, Moments<GfxItem>>();

/** Registers a graphic kind's named animation moments (e.g. landAt for arrow, riseAt for paint). */
export function registerMoments<T = GfxItem>(kind: string, moments: Moments<T>): void {
  momentsRegistry.set(kind, { ...(moments as Moments<GfxItem>) });
}

registerMoments<PaintItem>("paint", { riseAt: it => it.t0 });
registerMoments<PylonItem>("pylon", { riseAt: it => it.t0 }); // it starts to rise out of the ground at t0

const mid = (a: V3, b: V3): V3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const lerp3 = (a: V3, b: V3, k: number): V3 => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
  a[2] + (b[2] - a[2]) * k,
];

// Rotate vector v by the inverse of unit quaternion q = [x, y, z, w].
const rotateByInverseQuat = (v: V3, q: [number, number, number, number]): V3 => {
  const len2 = q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3];
  const inv = len2 > 0 ? 1 / len2 : 1;
  const qx = -q[0] * inv;
  const qy = -q[1] * inv;
  const qz = -q[2] * inv;
  const qw = q[3] * inv;
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ];
};

/** Projects a world point [x, y, z] into pixel coordinates and depth for the given camera pose, or null if behind. */
export const projectPoint = (
  p: V3,
  pose: CamPose,
  cam: CamSpec,
): { x: number; y: number; d: number } | null => {
  const [W, H] = cam.frameSize;
  const tx = Math.tan((cam.hFov / 2) * (Math.PI / 180));
  const ty = (tx * H) / W;
  const c = rotateByInverseQuat([p[0] - pose.pos[0], p[1] - pose.pos[1], p[2] - pose.pos[2]], pose.quat);
  if (c[2] >= -0.01) return null;
  const d = -c[2];
  return { x: (1 + c[0] / d / tx) * (W / 2), y: (1 - c[1] / d / ty) * (H / 2), d };
};

/** The item's anchor on the ground as [u, v, y] in the first place's room frame (matching EFFECTS cues). */
export const anchorRoom = (it: GfxItem): V3 => {
  if (it.kind === "paint") return [it.at.u, it.at.v, paintGroundAt(it.ground, it.at.u, it.at.v).y];
  if (it.kind === "route") {
    const R = routeDefaults(it);
    if (R.len <= 0) return [it.from.u, it.from.v, routeGround(it, 0)];
    const s = (R.s0 + R.len) / 2;
    const [u, v] = routeUV(it, s);
    return [u, v, routeGround(it, s)];
  }
  if (it.kind === "ticker" || it.kind === "festoon") {
    return [(it.from.u + it.to.u) / 2, (it.from.v + it.to.v) / 2, 0];
  }
  if (it.kind === "dimension" || it.kind === "arrow" || it.kind === "pylon") return [it.at.u, it.at.v, it.ground];
  if (it.kind === "title") return [it.at.u, it.at.v, it.base];
  if (it.kind === "label") {
    if (it.post) return [it.at.u, it.at.v, it.post.floor];
    if (it.anchor) return [it.anchor.u, it.anchor.v, it.anchor.y];
    return [it.at.u, it.at.v, 0];
  }
  if (it.kind === "neon" || it.kind === "board" || it.kind === "blade" || it.kind === "marquee" || it.kind === "screen" || it.kind === "lantern") return [it.at.u, it.at.v, it.at.y];
  return [it.at.u, it.at.v, 0]; // sign
};

/**
 * True when the item counts as in frame for this camera pose: all four corners for plates/titles, the middle and far
 * end for a route, and at least a third of a ticker's or a festoon's length. From either side: a view wake (resolveGfx) wakes on it,
 * as it did before the front rule. The reports and the reading distance ask inFrameFromFront.
 */
export const inFrame = (it: GfxItem, pose: CamPose, cam: CamSpec): boolean => {
  const [W, H] = cam.frameSize;
  const inside = (p: ReturnType<typeof projectPoint>) => !!p && p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H;
  // A wake tests the hover point before the arrow starts its entrance.
  if (it.kind === "arrow") return inside(projectPoint(world(it.at.u, it.at.v, it.at.y), pose, cam));
  if (it.kind === "festoon") return festoonPoints(it).filter(p => inside(projectPoint(p, pose, cam))).length >= 3;
  const face = faceOf(it);
  if (it.kind === "ticker") {
    const left = mid(face.corners[0], face.corners[2]);
    const right = mid(face.corners[1], face.corners[3]);
    let count = 0;
    for (let k = 0; k < 9; k++) {
      if (inside(projectPoint(lerp3(left, right, k / 8), pose, cam))) count++;
    }
    return count >= 3;
  }
  const pts = it.kind === "route" ? face.corners.slice(1) : face.corners;
  return pts.every((p) => inside(projectPoint(p, pose, cam)));
};

/**
 * inFrame, and seen from its front when its face reads one way (readableFacing): from behind, the walker sees its
 * back. What scripts/export-gfx.mts reports as in frame (and gfx-add's checks read) and what the reading distance
 * (gfxReading.ts) is measured over. A view wake does not ask it.
 */
export const inFrameFromFront = (it: GfxItem, pose: CamPose, cam: CamSpec): boolean => {
  if (!inFrame(it, pose, cam)) return false;
  if (it.kind === "arrow") return true; // read from anywhere
  const front = readableFacing(it);
  if (!front) return true;
  const { center } = faceOf(it);
  return front.reduce((sum, v, i) => sum + v * (pose.pos[i] - center[i]), 0) > 0;
};

/** Builds a lazy, frame-cached FilmCam from the walker model and src/track.ts frameInputs. */
export const filmCamFromMotion = (
  motion: MotionLike,
  cam: Pick<PhoneCam, "readout" | "exposure"> & { hFov?: number } = { ...PHONE, hFov: motion.FRAME_HFOV },
): FilmCam => {
  const cache = new Map<number, CamPose>();
  return {
    fps: motion.FPS,
    frames: motion.DURATION_IN_FRAMES,
    frameSize: motion.FRAME_SIZE,
    hFov: cam.hFov ?? motion.FRAME_HFOV,
    pose(f: number) {
      let p = cache.get(f);
      if (!p) {
        const inp = frameInputs(f, motion, cam);
        p = { pos: inp.pos, quat: inp.quat };
        cache.set(f, p);
      }
      return p;
    },
  };
};

/**
 * Resolves every item's `wake` against the walk's camera track, returning a pure copy whose items have `t0` moved to
 * the first frame at or after `t0` where the wake holds and `wake` removed.
 */
export const resolveGfx = (cfg: GfxConfig, cam: FilmCam): GfxConfig => {
  const cache = new Map<number, CamPose>();
  const poseAt = (f: number): CamPose => {
    let p = cache.get(f);
    if (!p) {
      p = cam.pose(f);
      cache.set(f, p);
    }
    return p;
  };
  // a marquee with too many bulbs, or letters it cannot draw, stops the film here, naming it
  for (const it of cfg.items) if (it.kind === "marquee") marqueeCheck(it);
  const items = cfg.items.map((it): GfxItem => {
    if (it.kind === "board") boardCheck(it); // a message the board cannot hold stops the film here, naming the board
    if (it.kind === "screen") screenCheck(it); // so does a screen it cannot draw (its size, its clip's folder)
    if (it.kind === "festoon") festoonCheck(it); // and set dressing with a setting out of its limits
    if (it.kind === "lantern") lanternCheck(it);
    const { wake, ...rest } = it;
    if (!wake) return rest as GfxItem;
    const finish = (t: number): GfxItem => {
      if (it.until !== undefined && t >= it.until) {
        throw new Error(`graphic "${it.name}": its wake happens at ${t.toFixed(2)} s, after its until (${it.until.toFixed(2)} s)`);
      }
      return { ...rest, t0: t } as GfxItem;
    };
    const start = Math.max(0, Math.ceil(it.t0 * cam.fps - 1e-9));
    if ("within" in wake) {
      if (!(typeof wake.within === "number" && Number.isFinite(wake.within) && wake.within >= 0)) {
        throw new Error(`graphic "${it.name}": wake.within must be a non-negative finite number`);
      }
      const anchor = world(...anchorRoom(it));
      for (let f = start; f < cam.frames; f++) {
        const pos = poseAt(f).pos;
        // Horizontal distance along the walk so an eye-height camera triggers floor and overhead graphics cleanly.
        if (Math.hypot(pos[0] - anchor[0], pos[2] - anchor[2]) <= wake.within) {
          return finish(f / cam.fps);
        }
      }
      throw new Error(`graphic "${it.name}": its wake never happens in this walk (camera never within ${wake.within} m)`);
    }
    for (let f = start; f < cam.frames; f++) {
      if (inFrame(it, poseAt(f), cam)) {
        return finish(f / cam.fps);
      }
    }
    throw new Error(`graphic "${it.name}": its wake never happens in this walk (never in view)`);
  });
  return { ...cfg, items };
};

/**
 * Turns each graphic's `fx` companions into ordinary `FxCue`s anchored on the ground under the item.
 * Call after `resolveGfx` so `"land"` and `"rise"` moments use the wake-resolved `t0`.
 */
export const companionCues = (cfg: GfxConfig): FxCue[] => {
  const out: FxCue[] = [];
  for (const it of cfg.items) {
    if (!it.fx?.length) continue;
    const from = anchorRoom(it);
    it.fx.forEach((fx: CompanionFx, i: number) => {
      const fail = (why: string): never => {
        throw new Error(`graphic "${it.name}" fx[${i}]: ${why}`);
      };
      const num = (field: string, value: number, min: number) => {
        if (typeof value === "number" && Number.isFinite(value) && value >= min) return value;
        return fail(`${field} must be a number of ${min} or more`);
      };
      const resolveMoment = (at: "land" | "rise" | number, expected: "land" | "rise"): number => {
        if (typeof at === "number") {
          if (!Number.isFinite(at)) fail(`at must be a finite number or "${expected}"`);
          return at;
        }
        if (at !== expected) fail(`at must be a finite number or "${expected}"`);
        const fn = expected === "land" ? momentsRegistry.get(it.kind)?.landAt : momentsRegistry.get(it.kind)?.riseAt;
        if (!fn) return fail(`${it.kind} has no "${expected}" moment`);
        const t = fn(it);
        if (!Number.isFinite(t)) fail(`${it.kind} "${expected}" moment is not finite`);
        return t;
      };
      if (fx.kind === "ripple") {
        const at = resolveMoment(fx.at, "land");
        out.push({
          kind: "ripple",
          at,
          from: [...from],
          speed: num("speed", fx.speed ?? COMPANION_RIPPLE_SPEED, 0.01),
          amp: num("amp", fx.amp ?? COMPANION_RIPPLE_AMP, 0),
          wave: num("wave", fx.wave ?? COMPANION_RIPPLE_WAVE, 0.05),
          life: num("life", fx.life ?? COMPANION_RIPPLE_LIFE, 0.1),
        });
        return;
      }
      if (fx.kind === "dissolve") {
        const at = resolveMoment(fx.at, "rise");
        const back = fx.back === undefined ? at + COMPANION_DISSOLVE_BACK_S : fx.back;
        if (!(typeof back === "number" && Number.isFinite(back) && back > at)) {
          fail("back must come after at");
        }
        out.push({
          kind: "dissolve",
          at,
          from: [...from],
          speed: num("speed", fx.speed ?? COMPANION_DISSOLVE_SPEED, 0.01),
          reach: num("reach", fx.reach ?? COMPANION_DISSOLVE_REACH, 0.1),
          back,
        });
        return;
      }
      fail(`unknown kind ${JSON.stringify((fx as { kind: unknown }).kind)}`);
    });
  }
  return out;
};
