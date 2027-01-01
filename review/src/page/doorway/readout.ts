import { Euler, Quaternion } from "three";
import type { FrameInputs } from "../../../../core/src/track.ts";
import { sampleAt, sourceTime, type Settings, type Source } from "./model.ts";

const rotation = (a: number[], i = 0) => new Quaternion().fromArray(a,i);

// The original qTab stores RAW phone orientations relative to each frame's stabilized reference.
// Undo that reference, interpolate in source time, apply the edit throughout readout, and rebase.
export function readout(s: Source) {
  const {track:t} = s;
  const {t0,t1,count} = t.qTab;
  const step = (t1-t0)/(count-1);
  const raw = t.frames.flatMap(f => Array.from({length:count},(_,i) => ({
    time:f.frame/t.fps+t0+step*i, quat:rotation(f.quat).multiply(rotation(f.qTab,4*i)),
  }))).sort((a,b) => a.time-b.time);
  const level = (q: Quaternion) => Math.abs(new Euler().setFromQuaternion(q,"YXZ").z) < 1e-9;
  return (d: Settings, f: FrameInputs): FrameInputs => {
    if (!d.approach && !d.gaze && d.speed === 1 && d.crossing === +s.crossing.toFixed(2)) return f;
    const base = {...d,gaze:0,approach:0};
    let k = 0;
    const inverse = rotation(f.quat).invert();
    const qTab: number[] = [];
    for (let j=0;j<count;j++) {
      const time = f.frame/t.fps+t0+step*j;
      const st = sourceTime(s,d,time);
      // The first sample can be any seek. Subsequent rows advance in time.
      if (!j) {
        let hi = raw.length-1;
        while (k+1 < hi) {
          const mid = Math.floor((k+hi)/2);
          if (raw[mid].time < st) k = mid;
          else hi = mid;
        }
      } else while (k+2 < raw.length && raw[k+1].time < st) k++;
      const a = raw[k], b = raw[k+1];
      const u = b.time === a.time ? 0 : Math.max(0,Math.min(1,(st-a.time)/(b.time-a.time)));
      const edited = rotation(sampleAt(s,d,f.frame,time).quat);
      const original = rotation(sampleAt(s,base,f.frame,time).quat);
      const interpolated = a.quat.clone().slerp(b.quat,u);
      if (u>1e-10 && u<1-1e-10 && level(a.quat) && level(b.quat)) {
        // Source glide samples are roll-free. Remove only the slerp-induced bank, as in sampleAt.
        const angles = new Euler().setFromQuaternion(interpolated,"YXZ");
        angles.z = 0;
        interpolated.setFromEuler(angles);
      }
      const relative = inverse.clone().multiply(edited).multiply(original.invert()).multiply(interpolated);
      if (relative.w < 0) relative.set(-relative.x,-relative.y,-relative.z,-relative.w);
      qTab.push(...relative.normalize().toArray());
    }
    return {...f,qTab};
  };
}
