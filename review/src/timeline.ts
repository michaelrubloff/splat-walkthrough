import type { Mark, Segment, TimelineRow } from "./film-types.ts";

export type TimelineInput = {
  fps: number;
  frames: number;
  durationS: number;
  move: "walk" | "glide";
  stops: { wp: number; arr: number; dep: number }[];
  looks: { t: number; dur: number; target: string }[];
  leans: { t0: number; t1: number; label: string }[];
  effects: { kind: string; place: string; from: number; to: number }[];
  portals: { ignite: number; openS: number; close: number; closeS: number; cross: number | null }[];
  graphics: { name: string; kind: string; t0: number }[];
  speed: number[]; // per frame, m/s
  steps: { t: number }[];
  voice: { t0: number; t1: number; text: string }[];
  marks: { t: number; label: string; row?: string }[];
};

const meanSpeed = (speed: number[], fps: number, t0: number, t1: number): number => {
  const n = speed.length;
  if (n === 0) return 0;
  const f0 = Math.max(0, Math.min(n, Math.round(t0 * fps)));
  const f1 = Math.max(f0, Math.min(n, Math.round(t1 * fps)));
  if (f1 <= f0) return speed[Math.min(f0, n - 1)];
  let sum = 0;
  for (let f = f0; f < f1; f++) sum += speed[f];
  return sum / (f1 - f0);
};

export const rowsFromFilm = (i: TimelineInput): TimelineRow[] => {
  const rows: TimelineRow[] = [];

  if (i.stops.length > 0) {
    const segments: Segment[] = [];
    for (let k = 0; k < i.stops.length; k++) {
      const stop = i.stops[k];
      segments.push({ t0: stop.arr, t1: stop.dep, label: `stop ${k}` });
      if (k + 1 < i.stops.length) {
        const next = i.stops[k + 1];
        if (next.arr > stop.dep) {
          const avg = meanSpeed(i.speed, i.fps, stop.dep, next.arr);
          segments.push({ t0: stop.dep, t1: next.arr, label: `${i.move} ${avg.toFixed(2)} m/s` });
        }
      }
    }
    rows.push({ id: "walk", label: "Walk", kind: "segments", segments });
  }

  if (i.looks.length > 0) {
    rows.push({
      id: "looks",
      label: "Looks",
      kind: "segments",
      segments: i.looks.map((l) => ({ t0: l.t, t1: l.t + l.dur, label: l.target })),
    });
  }

  if (i.leans.length > 0) {
    rows.push({
      id: "leans",
      label: "Leans",
      kind: "segments",
      segments: i.leans.map((l) => ({ t0: l.t0, t1: l.t1, label: l.label })),
    });
  }

  if (i.effects.length > 0) {
    const segments: Segment[] = [];
    for (const e of i.effects) {
      const t0 = Math.max(0, e.from);
      const t1 = Math.min(i.durationS, e.to);
      if (t1 <= t0) continue;
      segments.push(e.place ? { t0, t1, label: e.kind, detail: e.place } : { t0, t1, label: e.kind });
    }
    if (segments.length > 0) {
      rows.push({ id: "effects", label: "Effects", kind: "segments", segments });
    }
  }

  if (i.portals.length > 0) {
    const segments: Segment[] = [];
    const pushClipped = (rawT0: number, rawT1: number, label: string, detail?: string) => {
      const t0 = Math.max(0, rawT0);
      const t1 = Math.min(i.durationS, rawT1);
      if (t1 <= t0) return;
      segments.push(detail !== undefined ? { t0, t1, label, detail } : { t0, t1, label });
    };
    for (const p of i.portals) {
      const openAt = p.ignite + p.openS;
      pushClipped(p.ignite, openAt, "ring opens");
      const detail = p.cross !== null ? `crossed at ${p.cross.toFixed(2)} s` : undefined;
      pushClipped(openAt, p.close, "open", detail);
      pushClipped(p.close, p.close + p.closeS, "shuts");
    }
    if (segments.length > 0) {
      rows.push({ id: "portals", label: "Portals", kind: "segments", segments });
    }
  }

  if (i.graphics.length > 0) {
    const segments: Segment[] = [];
    for (const g of i.graphics) {
      const t0 = Math.max(0, g.t0);
      if (t0 >= i.durationS) continue;
      segments.push({ t0, t1: i.durationS, label: g.name, detail: g.kind });
    }
    if (segments.length > 0) {
      rows.push({ id: "graphics", label: "Graphics", kind: "segments", segments });
    }
  }

  rows.push({ id: "speed", label: "Speed", kind: "graph", values: i.speed.slice(), unit: "m/s" });

  if (i.steps.length > 0) {
    rows.push({
      id: "steps",
      label: "Steps",
      kind: "marks",
      marks: i.steps.map((s) => ({ t: s.t, label: "step" })),
    });
  }

  if (i.voice.length > 0) {
    rows.push({
      id: "voice",
      label: "Voice",
      kind: "segments",
      segments: i.voice.map((v) => ({ t0: v.t0, t1: v.t1, label: v.text })),
    });
  }

  if (i.marks.length > 0) {
    const groups = new Map<string, Mark[]>();
    for (const m of i.marks) {
      const rowName = m.row || "Marks";
      let list = groups.get(rowName);
      if (!list) {
        list = [];
        groups.set(rowName, list);
      }
      list.push({ t: m.t, label: m.label });
    }
    for (const [rowName, marks] of groups) {
      rows.push({ id: `marks:${rowName}`, label: rowName, kind: "marks", marks });
    }
  }

  return rows;
};
