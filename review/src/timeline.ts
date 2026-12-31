import type { Mark, Segment, StopTie, TimelineRow } from "./film-types.ts";
import type { EntryRef } from "./filmEdit-types.ts";

/** What a block edits and how its start is tied; optional on every input record. */
export type Edits = { ref?: EntryRef; anchor?: StopTie | null; endAnchor?: StopTie | null; endAt?: number };

const edits = (e: Edits): Pick<Segment, "ref" | "anchor" | "endAnchor" | "endAt"> => ({
  ...(e.ref !== undefined ? { ref: e.ref } : {}),
  ...(e.anchor !== undefined ? { anchor: e.anchor } : {}),
  ...(e.endAnchor !== undefined ? { endAnchor: e.endAnchor } : {}),
  ...(e.endAt !== undefined ? { endAt: e.endAt } : {}),
});

export type TimelineInput = {
  starterScene?: boolean;
  fps: number;
  frames: number;
  durationS: number;
  move: "walk" | "glide";
  stops: { wp: number; arr: number; dep: number }[];
  looks: ({ t: number; dur: number; target: string; detail?: string } & Edits)[];
  leans: ({ t0: number; t1: number; label: string } & Edits)[];
  effects: ({ kind: string; place: string; detail?: string; from: number; to: number; fxIndex?: number; draftId?: number; wake?: boolean } & Edits)[];
  portals: {
    ignite: number;
    openS: number;
    close: number;
    closeS: number;
    cross: number | null;
    ref?: EntryRef;
    igniteAnchor?: StopTie | null;
    closeAnchor?: StopTie | null;
  }[];
  graphics: { name: string; kind: string; t0: number; until?: number; wake?: boolean; ref?: EntryRef }[];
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
          segments.push({ t0: stop.dep, t1: next.arr, label: i.starterScene ? i.move : `${i.move} ${avg.toFixed(2)} m/s` });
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
      segments: i.looks.map((l) => ({ t0: l.t, t1: l.t + l.dur, label: l.target, ...(l.detail ? { detail: l.detail } : {}), ...edits(l) })),
    });
  }

  if (i.leans.length > 0) {
    rows.push({
      id: "leans",
      label: "Leans",
      kind: "segments",
      segments: i.leans.map((l) => ({ t0: l.t0, t1: l.t1, label: l.label, ...edits(l) })),
    });
  }

  if (i.effects.length > 0) {
    const segments: Segment[] = [];
    for (const e of i.effects) {
      const t0 = Math.max(0, e.from);
      const t1 = Math.min(i.durationS, e.to);
      if (t1 <= t0) continue;
      const extra = {
        ...edits(e),
        ...(e.fxIndex !== undefined ? { fxIndex: e.fxIndex } : {}),
        ...(e.draftId !== undefined ? { draftId: e.draftId } : {}),
        ...(e.wake ? { wake: true } : {}),
      };
      const detail = e.detail ?? e.place;
      segments.push(detail ? { t0, t1, label: e.kind, detail, ...extra } : { t0, t1, label: e.kind, ...extra });
    }
    if (segments.length > 0) {
      rows.push({ id: "effects", label: "Effects", kind: "segments", segments });
    }
  }

  if (i.portals.length > 0) {
    const segments: Segment[] = [];
    const pushClipped = (rawT0: number, rawT1: number, label: string, extra: Edits, detail?: string) => {
      const t0 = Math.max(0, rawT0);
      const t1 = Math.min(i.durationS, rawT1);
      if (t1 <= t0) return;
      segments.push(detail !== undefined ? { t0, t1, label, detail, ...edits(extra) } : { t0, t1, label, ...edits(extra) });
    };
    for (const p of i.portals) {
      const openAt = p.ignite + p.openS;
      pushClipped(p.ignite, openAt, "ring opens", { ref: p.ref, anchor: p.igniteAnchor });
      const detail = p.cross !== null ? `crossed at ${p.cross.toFixed(2)} s` : undefined;
      pushClipped(openAt, p.close, "open", p.ref ? { ref: p.ref, endAnchor: p.closeAnchor, endAt: p.close } : {}, detail);
      pushClipped(p.close, p.close + p.closeS, "shuts", { ref: p.ref, anchor: p.closeAnchor });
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
      const t1 = g.until !== undefined ? Math.min(i.durationS, g.until) : i.durationS;
      if (t1 <= t0) continue;
      segments.push({
        t0,
        t1,
        label: g.name,
        detail: g.kind,
        ...(g.ref !== undefined ? { ref: g.ref } : {}),
        ...(g.ref !== undefined && g.until !== undefined ? { endAnchor: null, endAt: g.until } : {}),
        ...(g.wake ? { wake: true } : {}),
      });
    }
    if (segments.length > 0) {
      rows.push({ id: "graphics", label: "Graphics", kind: "segments", segments });
    }
  }

  if (!i.starterScene) rows.push({ id: "speed", label: "Speed", kind: "graph", values: i.speed.slice(), unit: "m/s" });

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
