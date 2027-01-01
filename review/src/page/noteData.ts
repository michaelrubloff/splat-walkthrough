import { Quaternion, Vector3 } from "three";
import type { FilmDoc, Segment, Vec3 } from "../film-types.ts";
import type { NewNote } from "../notesFormat.ts";

const cleanZero = (n: number): number => (n === 0 ? 0 : n);

const segmentRow = (film: FilmDoc, id: string): Segment[] => {
  for (const row of film.timeline.rows) {
    if (row.kind === "segments" && row.id === id) {
      return row.segments.filter(segment => segment.draftId === undefined);
    }
  }
  return [];
};

const firstSegmentCovering = (film: FilmDoc, id: string, t: number): string | null => {
  const segs = segmentRow(film, id);
  for (const seg of segs) {
    if (seg.t0 <= t && t < seg.t1) {
      return seg.label;
    }
  }
  for (const seg of segs) {
    if (seg.t0 <= t && t <= seg.t1) {
      return seg.label;
    }
  }
  return null;
};

const allSegmentsCovering = (film: FilmDoc, id: string, t: number): string[] => {
  const segs = segmentRow(film, id);
  const endT = film.timeline.durationS;
  const out: string[] = [];
  for (const seg of segs) {
    if (
      seg.t0 <= t &&
      (t < seg.t1 || (t === seg.t1 && (seg.t0 === seg.t1 || seg.t1 >= endT - 1e-6)))
    ) {
      out.push(seg.label);
    }
  }
  return out;
};

const clampFrameIndex = (film: FilmDoc, frame: number): number => {
  const count = film.track.frames.length;
  if (count === 0) {
    throw new Error("the film has no frames");
  }
  const rounded = Number.isFinite(frame) ? Math.round(frame) : 0;
  return Math.max(0, Math.min(count - 1, rounded));
};

export const roomOf = (room: FilmDoc["room"], x: number, z: number): { u: number; v: number } => {
  const det = room.A[0] * room.N[1] - room.N[0] * room.A[1];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return { u: 0, v: 0 };
  }
  const dx = x - room.C[0];
  const dz = z - room.C[1];
  const u = (dx * room.N[1] - dz * room.N[0]) / det;
  const v = (room.A[0] * dz - room.A[1] * dx) / det;
  return { u: cleanZero(u), v: cleanZero(v) };
};

export const noteAt = (
  film: FilmDoc,
  frame: number,
): Pick<NewNote, "t" | "frame" | "where" | "looking" | "active"> => {
  const idx = clampFrameIndex(film, frame);
  const fi = film.track.frames[idx];
  const pf = film.perFrame.length > 0 ? film.perFrame[Math.min(idx, film.perFrame.length - 1)] : undefined;
  const fps = film.timeline.fps > 0 ? film.timeline.fps : film.track.fps > 0 ? film.track.fps : 30;
  const t = idx / fps;
  const { u, v } = roomOf(film.room, fi.pos[0], fi.pos[2]);
  const place = pf ? pf.place : (fi.film?.place ?? 0);

  return {
    t,
    frame: idx,
    where: {
      u,
      v,
      y: cleanZero(fi.pos[1]),
      place,
      world: [fi.pos[0], fi.pos[1], fi.pos[2]],
    },
    looking: {
      yawDeg: pf ? pf.yawDeg : 0,
      pitchDeg: pf ? pf.pitchDeg : 0,
      target: firstSegmentCovering(film, "looks", t),
    },
    active: {
      walk: firstSegmentCovering(film, "walk", t),
      effects: allSegmentsCovering(film, "effects", t),
      graphics: allSegmentsCovering(film, "graphics", t),
      speed: pf ? pf.speed : 0,
    },
  };
};

export const rayOf = (
  film: FilmDoc,
  frame: number,
  px: number,
  py: number,
  size: [number, number],
): { origin: Vec3; dir: Vec3 } => {
  const idx = clampFrameIndex(film, frame);
  const fi = film.track.frames[idx];
  const w = size[0] > 0 ? size[0] : 1;
  const h = size[1] > 0 ? size[1] : 1;

  const tx = Math.tan((film.track.camera.hFov / 2) * (Math.PI / 180));
  const ty = (tx * h) / w;
  const ndcX = (px / w) * 2 - 1;
  const ndcY = 1 - (py / h) * 2;

  const lxRaw = ndcX * tx;
  const lyRaw = ndcY * ty;
  const lzRaw = -1;
  const lLen = Math.hypot(lxRaw, lyRaw, lzRaw) || 1;
  const vx = lxRaw / lLen;
  const vy = lyRaw / lLen;
  const vz = lzRaw / lLen;

  const [rqx, rqy, rqz, rqw] = fi.quat;
  const qLen = Math.hypot(rqx, rqy, rqz, rqw) || 1;
  const qx = rqx / qLen;
  const qy = rqy / qLen;
  const qz = rqz / qLen;
  const qw = rqw / qLen;

  // v' = v + 2 * cross(q.xyz, cross(q.xyz, v) + q.w * v)
  const cx = qy * vz - qz * vy;
  const cy = qz * vx - qx * vz;
  const cz = qx * vy - qy * vx;
  const tx2 = 2 * cx;
  const ty2 = 2 * cy;
  const tz2 = 2 * cz;

  const rxRaw = vx + qw * tx2 + (qy * tz2 - qz * ty2);
  const ryRaw = vy + qw * ty2 + (qz * tx2 - qx * tz2);
  const rzRaw = vz + qw * tz2 + (qx * ty2 - qy * tx2);
  const rLen = Math.hypot(rxRaw, ryRaw, rzRaw) || 1;

  return {
    origin: [fi.pos[0], fi.pos[1], fi.pos[2]],
    dir: [cleanZero(rxRaw / rLen), cleanZero(ryRaw / rLen), cleanZero(rzRaw / rLen)],
  };
};

export const SPOT_WARNING = "this spot may be behind what you clicked: click again to replace it";

export const spotFeedback = (
  film: FilmDoc | null,
  frame: number,
  spot: { y: number; dist: number },
): { summary: string; warning: string | null } => {
  const distStr = cleanZero(Number(spot.dist.toFixed(1))).toFixed(1);
  const yStr = cleanZero(Number(spot.y.toFixed(2))).toFixed(2);
  const summary = `spot: ${distStr} m from the lens, y ${yStr}`;
  if (!film || film.track.frames.length === 0) {
    return { summary, warning: null };
  }
  let minLensY = Infinity;
  for (const f of film.track.frames) {
    if (Number.isFinite(f.pos[1]) && f.pos[1] < minLensY) {
      minLensY = f.pos[1];
    }
  }
  const idx = clampFrameIndex(film, frame);
  const focus = film.track.frames[idx]?.focus;
  const belowMinLens = Number.isFinite(minLensY) && spot.y < minLensY - 2.5;
  const farBeyondFocus =
    typeof focus === "number" && Number.isFinite(focus) && focus > 0 && spot.dist > 4 * focus;
  return {
    summary,
    warning: belowMinLens || farBeyondFocus ? SPOT_WARNING : null,
  };
};

/** Project a world-space note with the same camera and pixel convention used by rayOf. */
export const projectPoint = (film: FilmDoc, frame: number, world: Vec3, [w, h]: [number, number]): [number, number] | null => {
  const pose = film.track.frames[clampFrameIndex(film, frame)];
  const local = new Vector3(...world).sub(new Vector3(...pose.pos))
    .applyQuaternion(new Quaternion(...pose.quat).normalize().invert());
  if (local.z >= 0) return null;
  const scale = w / (-2 * local.z * Math.tan(film.track.camera.hFov * Math.PI / 360));
  const x = w / 2 + local.x * scale;
  const y = h / 2 - local.y * scale;
  return x >= 0 && x <= w && y >= 0 && y <= h ? [x, y] : null;
};
