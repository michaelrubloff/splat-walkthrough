import type { Track } from "../../core/src/track.ts";

export type Vec3 = [number, number, number];
export type Background = { color: Vec3 } | { sky: { top: Vec3; low: Vec3 } };
export type GlideSettings = { speed: number; height: number; ease: number };
export type Segment = { t0: number; t1: number; label: string; detail?: string };
export type Mark = { t: number; label: string };
export type TimelineRow =
  | { id: string; label: string; kind: "segments"; segments: Segment[] }
  | { id: string; label: string; kind: "marks"; marks: Mark[] }
  | { id: string; label: string; kind: "graph"; values: number[]; unit: string }; // one value per frame
export type Stale = { focus: string | null; exposure: string | null; sound: string | null };
export type FilmDoc = {
  format: "splat-walkthrough-film";
  version: 1;
  conventions: string;
  project: { name: string; engine: "remotion" | "hyperframes" | "playcanvas" | "unknown" };
  track: Track; // exactly what scripts/export-track.mts writes
  move: "walk" | "glide";
  glide?: GlideSettings;
  background: Background | null;
  supports: { background: boolean; sky?: boolean };
  room: { C: [number, number]; A: [number, number]; N: [number, number] };
  perFrame: { speed: number; u: number; v: number; yawDeg: number; pitchDeg: number; place: number }[];
  route: {
    curve: "catmull-rom-centripetal";
    waypoints: { u: number; v: number; x: number; z: number; dwell?: number; speed?: number }[];
  };
  subjects: { name: string; x: number; y: number; z: number; u: number; v: number }[];
  steps: { t: number; x: number; y: number; z: number; foot: -1 | 1 }[];
  timeline: { fps: number; frames: number; durationS: number; rows: TimelineRow[] };
  stale: Stale;
  sound: string | null; // a file name in public/
  engineKey: string; // sha256 of what the engine was built from; a change means the page must reload
};
