// Match the angular check in first_walk.measure, including the end padding,
// yaw wrap and pitch. The full geometry check remains authoritative.
type Timeline = {
  fps: number; frames: number; turnCap?: number;
  perFrame: {yaw: number; pitch: number}[];
  looks: {t: number; dur: number}[];
  stops: {wp: number; arr: number; dep: number}[];
};

export function angularPeak({fps, perFrame}: Timeline) {
  const n = Math.floor(.5 * fps) | 1;
  const kernel = Array.from({length:n}, (_, i) => 1 - Math.cos(2*Math.PI*(i+1)/(n+1)));
  const sum = kernel.reduce((a,b) => a+b);
  function smooth(values: number[]) {
    return values.map((_,i) => kernel.reduce((total,w,j) =>
      total + w*values[Math.max(0,Math.min(values.length-1,i+j-(n>>1)))],0)/sum);
  }
  const yaw = perFrame.map(p=>p.yaw);
  for (let i=1;i<yaw.length;i++) yaw[i] -= 2*Math.PI*Math.round((yaw[i]-yaw[i-1])/(2*Math.PI));
  const y = smooth(yaw), p = smooth(perFrame.map(f=>f.pitch));
  let peak = 0;
  for (let i=0;i<y.length;i++) {
    const a = Math.max(0,i-1), b = Math.min(y.length-1,i+1);
    peak = Math.max(peak, Math.hypot((y[b]-y[a])*Math.cos(p[i]), p[b]-p[a])/(b-a));
  }
  return peak*fps*180/Math.PI;
}

export type AimFix = {
  duration?: number;
  hold?: {index:number; dwell:number};
  offset?: {index:number; value:number};
};
export type AimAdvice = {fix:AimFix; automatic:boolean; message:string};
const nextStep = (seconds:number) => (Math.floor(seconds*20+1e-7)+1)/20;
const up = (seconds:number) => Math.ceil(seconds*20-1e-7)/20;

// Try the control's 50 ms steps in order. The motion model can lengthen a
// turn, and the walking clock rounds twice, so sample every proposed change.
// A moved stop has no edited gaze index. Only extend the final hold in that case.
export async function fitAim(initial: Timeline, index:number | undefined, offsets:number[],
    sample:(fix:AimFix)=>Promise<Timeline>):Promise<AimAdvice | undefined> {
  let tl = initial;
  const fix:AimFix = {};
  let excess = 0;
  for (let trial=0;trial<80;trial++) {
    const last = tl.stops.at(-1)!;
    const current = index === undefined ? undefined : tl.looks[index];
    if (!last || (index !== undefined && !current) || tl.frames > 120*tl.fps) return;
    const overlap = tl.looks.findIndex((l,i,keys)=>i>0 && l.t<keys[i-1].t+keys[i-1].dur);
    const end = Math.max(1.95, ...tl.looks.map(l=>l.t+l.dur+1.25));
    if (overlap>0) {
      if (index === undefined) return;
      const key = tl.looks[overlap], prev = tl.looks[overlap-1];
      if (fix.offset && fix.offset.index!==overlap) return;
      const old = fix.offset?.value ?? offsets[overlap];
      fix.offset = {index:overlap,value:up(old + prev.t+prev.dur-key.t)};
      if (fix.offset.value<=old || fix.offset.value>120) return;
    } else if (end > tl.frames/tl.fps) {
      const minEnd = Math.ceil(end*tl.fps)/tl.fps;
      const dwell = up(minEnd-last.arr);
      if (minEnd>120 || (fix.hold && dwell<=fix.hold.dwell)) return;
      fix.hold = {index:last.wp,dwell};
    } else {
      const over = angularPeak(tl)-(tl.turnCap ?? 30);
      if (over<=0) {
        if (!trial) return;
        const automatic = !fix.hold && !fix.offset && excess<=.15;
        const changes = [
          fix.offset && "Offset on turn "+fix.offset.index+" to "+fix.offset.value.toFixed(2)+" s",
          fix.duration && "Turn "+index+" to "+fix.duration.toFixed(2)+" s",
          fix.hold && "Hold at handle "+(fix.hold.index+1)+" to "+fix.hold.dwell.toFixed(2)+" s",
        ].filter(Boolean);
        const message = automatic ? "Turn lengthened automatically to "+fix.duration!.toFixed(2)+" s to meet the speed limit."
          : (fix.hold ? "The camera needs time to settle. " : "")+"Set "+changes.join(" and ")+". "+
            (fix.hold ? "This turns off Keep total duration." : "");
        return {fix, automatic, message:message.trim()};
      }
      if (!current || index===0) return;
      if (!fix.duration) excess=over;
      const duration = nextStep(current.dur);
      if (duration>120 || current.t+duration+1.25>120) return;
      fix.duration = duration;
    }
    tl = await sample(fix);
  }
}
