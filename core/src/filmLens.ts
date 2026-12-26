import { Quaternion, Vector3 } from "three";
import { QTAB } from "./camera-sim.ts";
import { tabWindow, type FrameInputs, type PhoneCam } from "./track.ts";
import type { V3 } from "./gfxPlan.ts";

export type LensFrame = Pick<FrameInputs, "pos" | "quat" | "qTab">;

// camera-sim.tsl.ts nlerpQ uses normalized linear interpolation on the short arc.
function mix(a: Quaternion, b: Quaternion, t: number) {
  const s = a.dot(b) < 0 ? -t : t;
  const u = 1 - t;
  return new Quaternion(u*a.x + s*b.x, u*a.y + s*b.y, u*a.z + s*b.z, u*a.w + s*b.w).normalize();
}

/** Invert the sensor's green ray at mid-exposure. Depth stays in the reference camera. */
export function filmPixel(p: V3, frame: LensFrame, cam: PhoneCam, [w, h]: [number, number]) {
  const view = new Vector3(...p).sub(new Vector3(...frame.pos)).applyQuaternion(new Quaternion(...frame.quat).invert());
  const d = -view.z;
  if (d <= 0.01) return null;
  const focal = w / (2 * Math.tan(cam.hFov * Math.PI / 360));
  const [start, end] = tabWindow(cam);
  const sample = (i: number) => new Quaternion().fromArray(frame.qTab, 4 * i);
  const at = (time: number) => {
    const f = (QTAB - 1) * Math.min(1, Math.max(0, (time - start) / (end - start)));
    const i = Math.min(Math.floor(f), QTAB - 2);
    return mix(sample(i), sample(i + 1), f - i);
  };
  const mid = at(cam.readout / 2);
  let x = w / 2 + focal * view.x / d, y = h / 2 - focal * view.y / d;
  for (let i = 0; i < 12; i++) {
    const row = at(cam.readout * Math.min(1, Math.max(0, y / h)));
    const estimate = mix(mid, row, cam.rsCorrection);
    const ray = view.clone().applyQuaternion(row.invert()).applyQuaternion(estimate);
    if (ray.z >= 0) return null;
    const u = focal * ray.x / -ray.z, v = focal * ray.y / -ray.z;
    // With radius in units of the half-diagonal, solve r + k1*r^3 = observed.
    const observed = Math.hypot(u, v) / Math.hypot(w / 2, h / 2);
    let r = observed;
    for (let j = 0; j < 20; j++) {
      const k = cam.k1 * r * r;
      const step = (r * (1 + k) - observed) / (1 + 3 * k);
      r -= step;
      if (Math.abs(step) < 1e-10) break;
    }
    const scale = 1 / (1 + cam.k1 * r * r);
    const nx = w / 2 + u * scale, ny = h / 2 - v * scale;
    if (Math.hypot(nx - x, ny - y) < 0.001) return { x: nx, y: ny, d };
    x = nx;
    y = ny;
  }
  return { x, y, d };
}
