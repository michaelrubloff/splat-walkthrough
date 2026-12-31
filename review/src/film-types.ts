import type { Track } from "../../core/src/track.ts";
import type { FxCue } from "../../core/src/room.ts";
import type { EntryRef, FilmFile } from "./filmEdit-types.ts";

export type Vec3 = [number, number, number];
export type Background = { color: Vec3 } | { sky: { top: Vec3; low: Vec3 } };
export type GlideSettings = { speed: number; height: number; ease: number };
export type StopTie = { a: ["arr" | "dep", number]; o: number };
export type Segment = {
  t0: number;
  t1: number;
  label: string;
  detail?: string;
  ref?: EntryRef; // the film-file entry an edit of this block changes
  anchor?: StopTie | null; // the stop tie of its start; null = a clock time; absent = not retimable by its start
  wake?: boolean; // a graphic timed by `wake`
  endAnchor?: StopTie | null; // the tie of the stored end (`back`, `close`): null = a clock time
  endAt?: number; // the stored end's time in seconds (`back`, `until`, `close`); absent = no stored end
  fxIndex?: number; // a graphic's companion effect: its index in that graphic's `fx` list
  draftId?: number; // a draft block (Task 9)
  check?: string; // a failed check's one-line reason (Task 15)
};
export type Mark = { t: number; label: string };
export type TimelineRow =
  | { id: string; label: string; kind: "segments"; segments: Segment[] }
  | { id: string; label: string; kind: "marks"; marks: Mark[] }
  | { id: string; label: string; kind: "graph"; values: number[]; unit: string }; // one value per frame
export type Stale = { focus: string | null; exposure: string | null; sound: string | null };
/** What the window shows for one open draft: the effect playing, or a marker with the reason. Only here, never in drafts.json. */
export type DraftPreview = { id: number; preview: "playing" | "marker"; why: string | null };
/** The plain settings of each film entry as written in the source (numbers, words, flags; no ties, points or lists), for the inspector. */
export type EntryValues = { [key: string]: number | string | boolean | EntryValues };
export type FilmValues = {
  effects: EntryValues[]; // one per EFFECTS entry
  graphics: (EntryValues & { fx?: never })[]; // one per GFX item
  graphicFx: EntryValues[][]; // per GFX item, its companion effects
  looks: EntryValues[]; // one per LOOKS entry
  leans: EntryValues[]; // one per LEANS entry
  portals: EntryValues[]; // one per PORTAL_KEYS entry
  theme: string | null; // src/scene.json theme
};
export type FilmLook = {
  id: string; name: string; note?: string; cues: FxCue[];
  fx?: Track["fx"]; fxWindows?: [number, number][]; background: Background | null;
  fxKey: string; repaintKey: string | null; repaint?: Track["repaint"]; report: string[]; problem: string | null;
  engines?: ("remotion" | "hyperframes" | "playcanvas")[];
};
export type FilmDoc = {
  calibrated?: boolean;
  calibrationTodo?: boolean;
  starterScene?: boolean;
  looks?: FilmLook[];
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
  compileKey: string; // what the project's own engine was compiled from; equal to engineKey for now
  viewKey: string;
  sceneKey: string;
  fxKey: string;
  walkKey: string;
  scanStamps: Record<string, string>;
  scanCache?: Record<string, { stamp: string; formatKey: string; bytes: number }>;
  fxWindows?: [number, number][]; // active intervals from the project's track module, for edit timing
  drafts: DraftPreview[]; // one per open draft that names an effect or a graphic, in id order
  values?: FilmValues; // what the inspector shows; absent in a film from an older window
  sourceVersions?: Partial<Record<FilmFile, string>>; // the versions (as GET /api/v1/versions) of the film files this export was built from
};
