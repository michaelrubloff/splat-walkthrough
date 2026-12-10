import type { FilmDoc, Mark, Segment } from "../film-types.ts";
import type { Note } from "../notes.mts";
import type { Request, Stage } from "../requests.mts";
import { mediaUrl } from "./api.ts";
import type { DraftPreview, PendingDraft } from "./dropView.ts";
import { LIBRARY_DRAG_MIME, parseLibraryDragData, type LibraryDragData } from "./libraryView.ts";
import { clampOffset, frameAt, MAX_ZOOM, MIN_ZOOM, tOf, xOf, zoomAt, type Scale } from "./scale.ts";

export type TimelineOptions = {
  onSeek: (frame: number) => void;
  onLoop: (a: number, b: number) => void;
  onPin: (noteId: number) => void;
  onDrop?: (row: string, t: number, data: LibraryDragData) => void;
  onSelect?: (seg: Segment | null) => void;
  /** The selected block was dragged: `edge` says what moved, `t` is the new time (seconds) of that edge. */
  onRetime?: (seg: Segment, edge: "move" | "start" | "end", t: number) => void;
  /** Delete was pressed with a block selected. */
  onDeleteSelected?: (seg: Segment) => void;
};

export type TimelineRowInfo = {
  id: string;
  label: string;
  kind: string;
  count: number;
};

export type TimelineInfo = {
  rows: TimelineRowInfo[];
  zoom: number;
  offsetS: number;
  widthPx: number;
};

export type TimelineView = {
  setFilm: (film: FilmDoc) => void;
  setPlayhead: (frame: number) => void;
  setLoop: (loop: [number, number] | null) => void;
  setNotes: (notes: Note[]) => void;
  setDrafts: (requests: Request[], previews?: DraftPreview[]) => void;
  setPendingDraft: (pending: PendingDraft | null) => void;
  setSelected: (seg: Segment | null) => void;
  setView: (zoom: number, offsetS: number) => void;
  info: () => TimelineInfo;
  dragRuler: (t0: number, t1: number) => void;
  cancelDrag: () => boolean;
  destroy: () => void;
};

type DisplayLane =
  | {
      id: string;
      label: string;
      kind: "segments";
      segments: Segment[];
      top: number;
      height: number;
    }
  | {
      id: string;
      label: string;
      kind: "marks";
      marks: Mark[];
      top: number;
      height: number;
    }
  | {
      id: string;
      label: string;
      kind: "graph";
      values: number[];
      unit: string;
      maxVal: number;
      top: number;
      height: number;
    }
  | {
      id: string;
      label: string;
      kind: "sound";
      marks: Mark[];
      hasAudio: boolean;
      top: number;
      height: number;
    }
  | {
      id: string;
      label: string;
      kind: "notes";
      top: number;
      height: number;
    };

type WaveformPeaks = {
  url: string;
  durationS: number;
  peaks: Float32Array;
};

type RulerDrag = {
  startX: number;
  curX: number;
  startFrame: number;
  curFrame: number;
};

type SegmentPalette = { fill: string; stroke: string; text: string };

const RULER_HEIGHT = 24;
const SEG_LANE_HEIGHT = 24;
const MARK_LANE_HEIGHT = 20;
const GRAPH_LANE_HEIGHT = 34;
const SOUND_LANE_HEIGHT = 30;
const NOTES_LANE_HEIGHT = 22;
const MIN_BAR_PX = 3;
const MARK_HIT_PX = 6;
const PIN_HIT_PX = 8;

const TICK_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

const FONT_UI = '11px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_RULER = '10px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

const PALETTES: Record<string, SegmentPalette> = {
  walkStop: { fill: "#6b4f1d", stroke: "#b88936", text: "#fdecc8" },
  walkLeg: { fill: "#26466b", stroke: "#4a7eb5", text: "#dcebfa" },
  looks: { fill: "#1f4f4c", stroke: "#3a8a84", text: "#d3f5f2" },
  leans: { fill: "#3c3266", stroke: "#6b5ca8", text: "#e6e1fa" },
  effects: { fill: "#5a2b5e", stroke: "#9e54a6", text: "#f6def8" },
  portals: { fill: "#1a4b63", stroke: "#3892bd", text: "#d4f1ff" },
  graphics: { fill: "#2c4f2b", stroke: "#558f53", text: "#ddf5dc" },
  voice: { fill: "#5e3828", stroke: "#a6674c", text: "#fae3d7" },
  fallback: { fill: "#333b4a", stroke: "#56637a", text: "#e6e9ef" },
};

const segmentPalette = (laneId: string, label: string): SegmentPalette => {
  if (laneId === "walk") {
    return /^stop\b/i.test(label) ? PALETTES.walkStop : PALETTES.walkLeg;
  }
  return PALETTES[laneId] ?? PALETTES.fallback;
};

const formatClock = (seconds: number, decimals: number): string => {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const scale = Math.pow(10, decimals);
  const rounded = Math.round(s * scale) / scale;
  const hrs = Math.floor(rounded / 3600);
  const mins = Math.floor((rounded % 3600) / 60);
  const rem = rounded % 60;
  const secStr =
    decimals > 0
      ? rem.toFixed(decimals).padStart(3 + decimals, "0")
      : String(Math.floor(rem)).padStart(2, "0");
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${secStr}`;
  }
  return `${mins}:${secStr}`;
};

const chooseTickStep = (visibleS: number, widthPx: number): { major: number; minor: number } => {
  if (visibleS <= 0 || widthPx <= 0) return { major: 1, minor: 0.2 };
  const targetS = (84 / widthPx) * visibleS;
  let major = TICK_STEPS[TICK_STEPS.length - 1];
  for (const step of TICK_STEPS) {
    if (step >= targetS) {
      major = step;
      break;
    }
  }
  let sub = 5;
  if (major === 0.2 || major === 2) sub = 4;
  else if (major === 15) sub = 3;
  else if (major === 60 || major === 300 || major === 600 || major === 3600) sub = 6;
  else if (major === 120 || major === 900 || major === 1800) sub = 4;
  return { major, minor: major / sub };
};

const lowerBoundMarks = (marks: Mark[], t: number): number => {
  let lo = 0;
  let hi = marks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (marks[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

const extractPeaks = (audio: AudioBuffer): Float32Array => {
  const totalSamples = audio.length;
  const channels = audio.numberOfChannels;
  if (totalSamples <= 0 || channels <= 0) return new Float32Array(0);
  const bins = Math.min(16384, Math.max(512, Math.ceil(audio.duration * 60)));
  const peaks = new Float32Array(bins);
  for (let c = 0; c < channels; c++) {
    const data = audio.getChannelData(c);
    for (let b = 0; b < bins; b++) {
      const i0 = Math.floor((b * totalSamples) / bins);
      const i1 = Math.min(totalSamples, Math.max(i0 + 1, Math.floor(((b + 1) * totalSamples) / bins)));
      const stride = Math.max(1, Math.floor((i1 - i0) / 64));
      let m = peaks[b];
      for (let i = i0; i < i1; i += stride) {
        const a = Math.abs(data[i]);
        if (a > m) m = a;
      }
      peaks[b] = m;
    }
  }
  return peaks;
};

const clipText = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string => {
  if (maxWidth <= 4) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "...";
  const ellipsisW = ctx.measureText(ellipsis).width;
  if (ellipsisW >= maxWidth) return "";
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (ctx.measureText(text.slice(0, mid)).width + ellipsisW <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${text.slice(0, lo)}${ellipsis}` : "";
};

const resizeCanvas = (
  canvas: HTMLCanvasElement,
  cssW: number,
  cssH: number,
): CanvasRenderingContext2D | null => {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(cssW));
  const h = Math.max(1, Math.round(cssH));
  const backingW = Math.max(1, Math.round(w * dpr));
  const backingH = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== backingW || canvas.height !== backingH) {
    canvas.width = backingW;
    canvas.height = backingH;
  }
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
};

export const createTimeline = (host: HTMLElement, o: TimelineOptions): TimelineView => {
  host.textContent = "";

  const root = document.createElement("div");
  root.className = "tl-root";

  const header = document.createElement("div");
  header.className = "tl-header";

  const corner = document.createElement("button");
  corner.type = "button";
  corner.className = "tl-corner";
  corner.title = "Reset timeline zoom";
  corner.textContent = "1x";

  const rulerWrap = document.createElement("div");
  rulerWrap.className = "tl-ruler-wrap";
  const rulerCanvas = document.createElement("canvas");
  rulerCanvas.className = "tl-ruler-canvas";
  rulerCanvas.title = "Drag to set loop range; click to seek";
  rulerCanvas.setAttribute("role", "img");
  rulerCanvas.setAttribute("aria-label", "Timeline ruler");
  const playheadHead = document.createElement("div");
  playheadHead.className = "tl-playhead-head";
  playheadHead.setAttribute("aria-hidden", "true");
  playheadHead.hidden = true;
  rulerWrap.append(rulerCanvas, playheadHead);

  header.append(corner, rulerWrap);

  const body = document.createElement("div");
  body.className = "tl-body";

  const labelsCol = document.createElement("div");
  labelsCol.className = "tl-labels";

  const lanesWrap = document.createElement("div");
  lanesWrap.className = "tl-lanes-wrap";
  const lanesCanvas = document.createElement("canvas");
  lanesCanvas.className = "tl-lanes-canvas";
  lanesCanvas.setAttribute("role", "img");
  lanesCanvas.setAttribute("aria-label", "Timeline");
  const playheadLine = document.createElement("div");
  playheadLine.className = "tl-playhead-line";
  playheadLine.setAttribute("aria-hidden", "true");
  playheadLine.hidden = true;
  const graphReadoutsEl = document.createElement("div");
  graphReadoutsEl.className = "tl-graph-readouts";
  lanesWrap.append(lanesCanvas, playheadLine, graphReadoutsEl);

  body.append(labelsCol, lanesWrap);

  const hscrollRow = document.createElement("div");
  hscrollRow.className = "tl-hscroll-row";
  hscrollRow.hidden = true;
  const hscrollCorner = document.createElement("div");
  hscrollCorner.className = "tl-hscroll-corner";
  const hscroll = document.createElement("div");
  hscroll.className = "tl-hscroll";
  const hscrollSpacer = document.createElement("div");
  hscrollSpacer.className = "tl-hscroll-spacer";
  hscroll.appendChild(hscrollSpacer);
  hscrollRow.append(hscrollCorner, hscroll);

  const tooltip = document.createElement("div");
  tooltip.className = "tl-tooltip";
  tooltip.hidden = true;

  root.append(header, body, hscrollRow, tooltip);
  host.appendChild(root);

  let film: FilmDoc | null = null;
  let lanes: DisplayLane[] = [];
  let lanesHeight = 0;
  let notes: Note[] = [];
  let draftRequests: Request[] = [];
  let draftPreviewList: DraftPreview[] = [];
  let pendingDraft: PendingDraft | null = null;
  let selectedSeg: Segment | null = null;
  let dragHover: { laneId: string; t: number } | null = null;
  let playheadFrame = 0;
  let loop: [number, number] | null = null;
  let scale: Scale = { durationS: 0, widthPx: 0, zoom: 1, offsetS: 0 };

  let waveform: WaveformPeaks | null = null;
  let waveformUrl: string | null = null;
  let waveformStatus: "none" | "loading" | "ready" | "error" = "none";
  let decodeSeq = 0;

  let rulerDrag: RulerDrag | null = null;
  let rulerPointerId: number | null = null;
  let laneScrubbing = false;
  let lanePointerId: number | null = null;
  let lastScrubFrame = -1;
  let pointerDownPos: { x: number; y: number } | null = null;
  let pointerDownSeg: Segment | null = null;
  type BlockDrag = {
    seg: Segment;
    edge: "move" | "start" | "end";
    startX: number;
    curX: number;
    moved: boolean;
    pointerId: number;
    laneTop: number;
    laneHeight: number;
  };
  let blockDrag: BlockDrag | null = null;
  let hoveredPinId: number | null = null;
  let syncingScroll = false;
  let destroyed = false;

  const sameSegment = (a: Segment | null, b: Segment | null): boolean => {
    if (!a || !b) return false;
    if (a === b) return true;
    if (a.draftId !== undefined && b.draftId !== undefined) return a.draftId === b.draftId;
    return a.t0 === b.t0 && a.t1 === b.t1 && a.label === b.label && a.detail === b.detail;
  };

  const draftStageOf = (draftId: number): Stage | "pending" => {
    if (draftId < 0) return "pending";
    const req = draftRequests.find((r) => r.kind === "draft" && r.id === `d${draftId}`);
    return req?.stage ?? "draft";
  };

  const draftRequestOf = (draftId: number): Request | undefined =>
    draftId >= 0 ? draftRequests.find((r) => r.kind === "draft" && r.id === `d${draftId}`) : undefined;

  const ensureSegmentLane = (
    list: DisplayLane[],
    id: "effects" | "graphics",
    label: string,
    afterIds: string[],
  ): Extract<DisplayLane, { kind: "segments" }> => {
    const existing = list.find((l) => l.id === id && l.kind === "segments");
    if (existing && existing.kind === "segments") return existing;
    const lane: Extract<DisplayLane, { kind: "segments" }> = {
      id,
      label,
      kind: "segments",
      segments: [],
      top: 0,
      height: SEG_LANE_HEIGHT,
    };
    let insertAt = 0;
    for (let i = 0; i < list.length; i++) {
      if (afterIds.includes(list[i].id)) insertAt = i + 1;
    }
    list.splice(insertAt, 0, lane);
    return lane;
  };

  const graphValueEls = new Map<string, HTMLDivElement>();

  const frameCount = (): number => {
    if (!film) return 0;
    return film.timeline.frames > 0 ? film.timeline.frames : film.track.frames.length;
  };

  const fpsOf = (): number => (film && film.timeline.fps > 0 ? film.timeline.fps : 30);

  const timeOfFrame = (frame: number): number => frame / fpsOf();

  const updateZoomLabel = (): void => {
    corner.textContent = scale.zoom >= 10 ? `${Math.round(scale.zoom)}x` : `${Number(scale.zoom.toFixed(1))}x`;
  };

  const syncScrollbarFromScale = (): void => {
    updateZoomLabel();
    const zoomed = scale.zoom > 1.001 && scale.widthPx > 0 && scale.durationS > 0;
    hscrollRow.hidden = !zoomed;
    if (!zoomed) {
      hscrollSpacer.style.width = "100%";
      syncingScroll = true;
      hscroll.scrollLeft = 0;
      syncingScroll = false;
      return;
    }
    const contentW = Math.max(scale.widthPx, Math.round(scale.widthPx * scale.zoom));
    hscrollSpacer.style.width = `${contentW}px`;
    const targetScrollLeft = (scale.offsetS / scale.durationS) * contentW;
    syncingScroll = true;
    hscroll.scrollLeft = targetScrollLeft;
    syncingScroll = false;
  };

  const measureWidth = (): boolean => {
    const vScrollW = Math.max(0, body.offsetWidth - body.clientWidth);
    rulerWrap.style.marginRight = `${vScrollW}px`;
    hscroll.style.marginRight = `${vScrollW}px`;
    const w = lanesWrap.clientWidth || rulerWrap.clientWidth;
    if (w > 0 && w !== scale.widthPx) {
      scale = {
        ...scale,
        widthPx: w,
        offsetS: clampOffset({ ...scale, widthPx: w }, scale.offsetS),
      };
      syncScrollbarFromScale();
      return true;
    }
    return false;
  };

  const updateGraphReadouts = (): void => {
    for (const lane of lanes) {
      if (lane.kind !== "graph") continue;
      const el = graphValueEls.get(lane.id);
      if (!el) continue;
      if (lane.values.length === 0) {
        el.textContent = "";
        continue;
      }
      const idx = Math.max(0, Math.min(lane.values.length - 1, playheadFrame));
      const val = lane.values[idx];
      el.textContent = `${val.toFixed(2)} ${lane.unit}`;
    }
  };

  const updatePlayheadOverlay = (): void => {
    updateGraphReadouts();
    if (!film || scale.durationS <= 0 || scale.widthPx <= 0) {
      playheadHead.hidden = true;
      playheadLine.hidden = true;
      return;
    }
    const px = xOf(scale, timeOfFrame(playheadFrame));
    const visible = px >= -6 && px <= scale.widthPx + 6;
    playheadHead.hidden = !visible;
    playheadLine.hidden = !visible;
    if (visible) {
      const tx = `translateX(${Math.round(px)}px)`;
      playheadHead.style.transform = tx;
      playheadLine.style.transform = tx;
    }
  };

  const updateCanvasAria = (): void => {
    if (!film) {
      rulerCanvas.setAttribute("aria-label", "Timeline ruler");
      lanesCanvas.setAttribute("aria-label", "Timeline");
      return;
    }
    rulerCanvas.setAttribute("aria-label", `Timeline ruler, ${formatClock(scale.durationS, 1)} total.`);
    const parts: string[] = [];
    for (const lane of lanes) {
      if (lane.kind === "segments") {
        const n = lane.segments.length;
        if (lane.id === "walk") {
          parts.push(`${lane.label}: ${n} ${n === 1 ? "part" : "parts"}`);
        } else {
          parts.push(`${lane.label}: ${n}`);
        }
      } else if (lane.kind === "marks") {
        parts.push(`${lane.label}: ${lane.marks.length}`);
      } else if (lane.kind === "graph") {
        parts.push(lane.label);
      } else if (lane.kind === "sound") {
        const n = lane.marks.length;
        if (n > 0) {
          parts.push(`${lane.label}: ${n} ${n === 1 ? "step" : "steps"}`);
        } else {
          parts.push(lane.label);
        }
      } else if (lane.kind === "notes") {
        parts.push(`${lane.label}: ${notes.length}`);
      }
    }
    lanesCanvas.setAttribute(
      "aria-label",
      parts.length > 0 ? `Timeline. ${parts.map((p) => `${p}.`).join(" ")}` : "Timeline.",
    );
  };

  const rebuildLaneDom = (): void => {
    labelsCol.textContent = "";
    graphReadoutsEl.textContent = "";
    graphValueEls.clear();
    for (const lane of lanes) {
      const lbl = document.createElement("div");
      lbl.className = "tl-label";
      lbl.style.height = `${lane.height}px`;
      lbl.textContent = lane.label;
      lbl.title = lane.label;
      labelsCol.appendChild(lbl);

      if (lane.kind === "graph") {
        const valEl = document.createElement("div");
        valEl.className = "tl-graph-value";
        valEl.style.top = `${lane.top + Math.round((lane.height - 18) / 2)}px`;
        graphReadoutsEl.appendChild(valEl);
        graphValueEls.set(lane.id, valEl);
      }
    }
    updateGraphReadouts();
  };

  const buildLanes = (doc: FilmDoc): void => {
    const next: DisplayLane[] = [];
    let addedSound = false;
    const hasAudio = doc.sound !== null;

    for (const row of doc.timeline.rows) {
      if (row.id === "steps") {
        const marks = row.kind === "marks" ? row.marks.slice().sort((a, b) => a.t - b.t) : [];
        if (hasAudio || marks.length > 0) {
          next.push({
            id: "sound",
            label: "Sound",
            kind: "sound",
            marks,
            hasAudio,
            top: 0,
            height: SOUND_LANE_HEIGHT,
          });
          addedSound = true;
        }
        continue;
      }

      if (row.kind === "segments") {
        next.push({
          id: row.id,
          label: row.label,
          kind: "segments",
          segments: row.segments.slice(),
          top: 0,
          height: SEG_LANE_HEIGHT,
        });
      } else if (row.kind === "marks") {
        next.push({
          id: row.id,
          label: row.label,
          kind: "marks",
          marks: row.marks.slice().sort((a, b) => a.t - b.t),
          top: 0,
          height: MARK_LANE_HEIGHT,
        });
      } else if (row.kind === "graph") {
        let maxVal = 0.5;
        for (let i = 0; i < row.values.length; i++) {
          const v = row.values[i];
          if (Number.isFinite(v) && v > maxVal) maxVal = v;
        }
        next.push({
          id: row.id,
          label: row.label,
          kind: "graph",
          values: row.values.slice(),
          unit: row.unit,
          maxVal,
          top: 0,
          height: GRAPH_LANE_HEIGHT,
        });
      }
    }

    if (!addedSound && hasAudio) {
      const speedIdx = next.findIndex((l) => l.id === "speed");
      const soundLane: DisplayLane = {
        id: "sound",
        label: "Sound",
        kind: "sound",
        marks: [],
        hasAudio: true,
        top: 0,
        height: SOUND_LANE_HEIGHT,
      };
      if (speedIdx >= 0) {
        next.splice(speedIdx + 1, 0, soundLane);
      } else {
        next.push(soundLane);
      }
    }

    const effectsLane = ensureSegmentLane(next, "effects", "Effects", ["walk", "looks", "leans"]);
    const graphicsLane = ensureSegmentLane(next, "graphics", "Graphics", ["walk", "looks", "leans", "effects", "portals"]);

    // Merge open drafts that do not yet have a resolved segment in film.timeline.rows (graphics, markers, @ lines).
    const presentDraftIds = new Set<number>();
    for (const lane of next) {
      if (lane.kind !== "segments") continue;
      for (const seg of lane.segments) {
        if (seg.draftId !== undefined) presentDraftIds.add(seg.draftId);
      }
    }
    const dur = doc.timeline.durationS > 0 ? doc.timeline.durationS : frameCount() / fpsOf();
    const defaultSpan = Math.max(1.2, Math.min(3, dur * 0.1));
    const previewById = new Map<number, DraftPreview>();
    for (const p of draftPreviewList) previewById.set(p.id, p);

    for (const r of draftRequests) {
      if (r.kind !== "draft" || r.status !== "open") continue;
      const draftId = Number(r.id.slice(1));
      if (!Number.isInteger(draftId) || presentDraftIds.has(draftId)) continue;
      const t0 = Math.max(0, Math.min(dur, r.t));
      let t1 = Math.min(dur, t0 + defaultSpan);
      if (r.cue && typeof r.cue.back === "number" && Number.isFinite(r.cue.back) && r.cue.back > t0) {
        t1 = Math.min(dur, r.cue.back);
      } else if (r.cue && typeof r.cue.dur === "number" && Number.isFinite(r.cue.dur) && r.cue.dur > 0) {
        t1 = Math.min(dur, t0 + r.cue.dur);
      }
      const preview = previewById.get(draftId);
      const label = r.item ? r.item.name : r.text || r.id;
      const detail =
        preview?.why ??
        (r.item?.group === "Graphics"
          ? "waiting for the agent"
          : r.stage === "taken"
            ? "agent working"
            : r.stage);
      const targetLane = r.item?.group === "Graphics" ? graphicsLane : effectsLane;
      targetLane.segments.push({
        t0,
        t1,
        label,
        detail,
        draftId,
        ...(r.anchor !== null ? { anchor: r.anchor } : {}),
      });
    }

    if (pendingDraft) {
      const t0 = Math.max(0, Math.min(dur, pendingDraft.t));
      const t1 = Math.min(dur, t0 + defaultSpan);
      const targetLane = pendingDraft.group === "Graphics" ? graphicsLane : effectsLane;
      targetLane.segments.push({
        t0,
        t1,
        label: pendingDraft.label,
        detail: "click where it starts",
        draftId: -1,
      });
    }

    next.push({
      id: "notes",
      label: "Notes",
      kind: "notes",
      top: 0,
      height: NOTES_LANE_HEIGHT,
    });

    let y = 0;
    for (const lane of next) {
      lane.top = y;
      y += lane.height;
    }
    lanes = next;
    lanesHeight = Math.max(1, y);
    lanesCanvas.style.height = `${lanesHeight}px`;
    rebuildLaneDom();
  };

  const activeLoopFrames = (): [number, number] | null => {
    if (rulerDrag) {
      const a = Math.min(rulerDrag.startFrame, rulerDrag.curFrame);
      const b = Math.max(rulerDrag.startFrame, rulerDrag.curFrame);
      return [a, b];
    }
    return loop;
  };

  const drawRuler = (): void => {
    const w = scale.widthPx;
    if (w <= 0) return;
    const ctx = resizeCanvas(rulerCanvas, w, RULER_HEIGHT);
    if (!ctx) return;

    ctx.fillStyle = "#15181e";
    ctx.fillRect(0, 0, w, RULER_HEIGHT);

    if (film && scale.durationS > 0) {
      const visibleS = scale.durationS / scale.zoom;
      const viewT0 = scale.offsetS;
      const viewT1 = Math.min(scale.durationS, viewT0 + visibleS);

      const range = activeLoopFrames();
      if (range) {
        const x0 = xOf(scale, timeOfFrame(range[0]));
        const x1 = xOf(scale, timeOfFrame(range[1]));
        const left = Math.max(0, Math.min(x0, x1));
        const right = Math.min(w, Math.max(x0, x1));
        if (right >= 0 && left <= w) {
          const bw = Math.max(2, right - left);
          ctx.fillStyle = rulerDrag ? "rgba(245, 184, 81, 0.32)" : "rgba(59, 130, 246, 0.32)";
          ctx.fillRect(left, 0, bw, RULER_HEIGHT);
          ctx.fillStyle = rulerDrag ? "#f5b851" : "#60a5fa";
          ctx.fillRect(left, RULER_HEIGHT - 3, bw, 3);
        }
      }

      const { major, minor } = chooseTickStep(visibleS, w);
      const showTenths = major < 1;

      const minorStart = Math.max(0, Math.floor(viewT0 / minor));
      const minorEnd = Math.ceil(viewT1 / minor);
      ctx.strokeStyle = "#313846";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let k = minorStart; k <= minorEnd; k++) {
        const t = k * minor;
        if (t > scale.durationS + 1e-6) break;
        const x = Math.round(xOf(scale, t)) + 0.5;
        if (x < 0 || x > w) continue;
        ctx.moveTo(x, RULER_HEIGHT - 5);
        ctx.lineTo(x, RULER_HEIGHT);
      }
      ctx.stroke();

      const majorStart = Math.max(0, Math.floor(viewT0 / major));
      const majorEnd = Math.ceil(viewT1 / major);
      ctx.strokeStyle = "#566175";
      ctx.fillStyle = "#b5bece";
      ctx.font = FONT_RULER;
      ctx.textBaseline = "top";
      ctx.beginPath();
      for (let k = majorStart; k <= majorEnd; k++) {
        const t = k * major;
        if (t > scale.durationS + 1e-6) break;
        const x = Math.round(xOf(scale, t)) + 0.5;
        if (x < -2 || x > w + 2) continue;
        ctx.moveTo(x, RULER_HEIGHT - 10);
        ctx.lineTo(x, RULER_HEIGHT);
        const label = formatClock(t, showTenths ? 1 : 0);
        const textX = Math.min(w - ctx.measureText(label).width - 3, Math.max(3, x + 3));
        ctx.fillText(label, textX, 3);
      }
      ctx.stroke();
    }

    ctx.strokeStyle = "#262b35";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER_HEIGHT - 0.5);
    ctx.lineTo(w, RULER_HEIGHT - 0.5);
    ctx.stroke();
  };

  const drawMarksInLane = (
    ctx: CanvasRenderingContext2D,
    marks: Mark[],
    top: number,
    height: number,
    viewT0: number,
    viewT1: number,
    w: number,
    color: string,
    capDot: boolean,
  ): void => {
    if (marks.length === 0) return;
    const padS = (2 / Math.max(1, w)) * (scale.durationS / scale.zoom);
    let idx = lowerBoundMarks(marks, viewT0 - padS);
    let lastPx = -9999;
    ctx.fillStyle = color;
    const y0 = top + 3;
    const tickH = Math.max(4, height - 6);
    while (idx < marks.length) {
      const m = marks[idx++];
      if (m.t > viewT1 + padS) break;
      const px = Math.round(xOf(scale, m.t));
      if (px < -2 || px > w + 2) continue;
      if (px === lastPx) continue;
      lastPx = px;
      ctx.fillRect(px, y0, 1.5, tickH);
      if (capDot) {
        ctx.fillRect(px - 1, y0, 3.5, 3);
      }
    }
  };

  const BLOCK_EDGE_PX = 6;
  const BLOCK_DRAG_PX = 3;

  /** The time the dragged edge (or the block's start, for a move) is at now. */
  const blockDragT = (d: BlockDrag): number => {
    const dt = tOf(scale, d.curX) - tOf(scale, d.startX);
    const base = d.edge === "end" ? d.seg.t1 : d.seg.t0;
    const fps = fpsOf();
    return Math.max(0, Math.min(scale.durationS, Math.round((base + dt) * fps) / fps));
  };

  const blockDragSpan = (d: BlockDrag): { x0: number; x1: number } => {
    const t = blockDragT(d);
    const len = d.seg.t1 - d.seg.t0;
    if (d.edge === "start") return { x0: xOf(scale, t), x1: xOf(scale, d.seg.t1) };
    if (d.edge === "end") return { x0: xOf(scale, d.seg.t0), x1: xOf(scale, t) };
    return { x0: xOf(scale, t), x1: xOf(scale, t + len) };
  };

  const retimable = (seg: Segment | null): seg is Segment =>
    seg !== null && seg.ref !== undefined && seg.draftId === undefined && o.onRetime !== undefined;

  /** Which part of the selected block x is on: its start edge, its end edge, or the body. */
  const blockPartAt = (seg: Segment, x: number): "move" | "start" | "end" => {
    const x0 = xOf(scale, seg.t0);
    const x1 = xOf(scale, seg.t1);
    if (x1 - x0 < BLOCK_EDGE_PX * 3) return "move";
    if (Math.abs(x - x0) <= BLOCK_EDGE_PX) return "start";
    if (Math.abs(x - x1) <= BLOCK_EDGE_PX) return "end";
    return "move";
  };

  const drawLanes = (): void => {
    const w = scale.widthPx;
    if (w <= 0 || lanesHeight <= 0) return;
    const ctx = resizeCanvas(lanesCanvas, w, lanesHeight);
    if (!ctx) return;

    ctx.fillStyle = "#111419";
    ctx.fillRect(0, 0, w, lanesHeight);

    const visibleS = scale.durationS > 0 ? scale.durationS / scale.zoom : 0;
    const viewT0 = scale.offsetS;
    const viewT1 = viewT0 + visibleS;

    for (let i = 0; i < lanes.length; i++) {
      const lane = lanes[i];
      if (i % 2 === 1) {
        ctx.fillStyle = "#141820";
        ctx.fillRect(0, lane.top, w, lane.height);
      }

      if (film && scale.durationS > 0) {
        if (lane.kind === "segments") {
          ctx.font = FONT_UI;
          ctx.textBaseline = "middle";
          const barY = lane.top + 3;
          const barH = lane.height - 6;
          for (let j = 0; j < lane.segments.length; j++) {
            const seg = lane.segments[j];
            if (seg.t1 < viewT0 || seg.t0 > viewT1) continue;
            const isDraft = seg.draftId !== undefined;
            const rawX0 = xOf(scale, seg.t0);
            const rawX1 = xOf(scale, seg.t1);
            const minPx = isDraft ? 10 : MIN_BAR_PX;
            const isMarkWidth = rawX1 - rawX0 < minPx;
            const x0 = isMarkWidth ? (isDraft ? rawX0 : rawX0 - MIN_BAR_PX * 0.5) : rawX0;
            const x1 = isMarkWidth ? (isDraft ? rawX0 + minPx : rawX0 + MIN_BAR_PX * 0.5) : rawX1;
            const left = Math.max(0, x0);
            const right = Math.min(w, x1);
            const bw = right - left;
            if (bw <= 0) continue;

            const pal = segmentPalette(lane.id, seg.label);
            if (isDraft) {
              const stage = draftStageOf(seg.draftId!);
              const borderColor =
                stage === "taken" ? "#6ed6a0" : stage === "submitted" ? "#7dd3fc" : "#f5c96b";
              const stripeColor =
                stage === "taken"
                  ? "rgba(110, 214, 160, 0.28)"
                  : stage === "submitted"
                    ? "rgba(125, 211, 252, 0.28)"
                    : "rgba(245, 201, 107, 0.28)";

              ctx.save();
              ctx.beginPath();
              ctx.rect(left, barY, bw, barH);
              ctx.clip();
              ctx.fillStyle = pal.fill;
              ctx.globalAlpha = 0.72;
              ctx.fillRect(left, barY, bw, barH);
              ctx.globalAlpha = 1;
              ctx.strokeStyle = stripeColor;
              ctx.lineWidth = 2;
              ctx.beginPath();
              const step = 7;
              for (let sx = left - barH; sx < left + bw + barH; sx += step) {
                ctx.moveTo(sx, barY + barH);
                ctx.lineTo(sx + barH, barY);
              }
              ctx.stroke();
              ctx.restore();

              ctx.save();
              ctx.strokeStyle = borderColor;
              ctx.lineWidth = 1.25;
              ctx.setLineDash([4, 2]);
              ctx.strokeRect(left + 0.5, barY + 0.5, Math.max(0, bw - 1), Math.max(0, barH - 1));
              ctx.restore();

              const stagePrefix =
                stage === "pending"
                  ? ""
                  : stage === "taken"
                    ? "agent: "
                    : stage === "submitted"
                      ? "submitted: "
                      : "draft: ";
              const displayLabel = `${stagePrefix}${seg.label}`;
              if (bw >= 24 && displayLabel) {
                const clipped = clipText(ctx, displayLabel, bw - 8);
                if (clipped) {
                  ctx.fillStyle = "#f4f7fb";
                  ctx.fillText(clipped, left + 4, barY + barH * 0.5 + 0.5);
                }
              }
            } else {
              ctx.fillStyle = pal.fill;
              ctx.fillRect(left, barY, bw, barH);
              ctx.strokeStyle = seg.check ? "#ff6b6b" : pal.stroke; // a failed check shows on the block
              ctx.lineWidth = seg.check ? 2 : 1;
              ctx.strokeRect(left + 0.5, barY + 0.5, Math.max(0, bw - 1), Math.max(0, barH - 1));

              if (bw >= 24 && seg.label) {
                const clipped = clipText(ctx, seg.label, bw - 8);
                if (clipped) {
                  ctx.fillStyle = pal.text;
                  ctx.fillText(clipped, left + 4, barY + barH * 0.5 + 0.5);
                }
              }
            }

            if (seg.anchor) {
              ctx.fillStyle = "#fdecc8";
              ctx.beginPath();
              ctx.arc(left + 3, barY + 3, 2, 0, Math.PI * 2);
              ctx.fill();
            }

            if (sameSegment(seg, selectedSeg)) {
              ctx.strokeStyle = "#ffffff";
              ctx.lineWidth = 2;
              ctx.strokeRect(left + 1, barY + 1, Math.max(0, bw - 2), Math.max(0, barH - 2));
            }
          }
        } else if (lane.kind === "marks") {
          drawMarksInLane(ctx, lane.marks, lane.top, lane.height, viewT0, viewT1, w, "#7dd3fc", true);
        } else if (lane.kind === "graph") {
          const vals = lane.values;
          const n = vals.length;
          if (n > 0) {
            const fps = fpsOf();
            const fStart = Math.max(0, Math.floor(viewT0 * fps) - 1);
            const fEnd = Math.min(n - 1, Math.ceil(viewT1 * fps) + 1);
            const baseY = lane.top + lane.height - 3;
            const topPad = lane.top + 4;
            const plotH = Math.max(4, baseY - topPad);
            const maxVal = lane.maxVal;

            const pts: { x: number; y: number }[] = [];
            if (fEnd - fStart > w * 2) {
              for (let px = 0; px < w; px++) {
                const ta = tOf(scale, px);
                const tb = tOf(scale, px + 1);
                const fa = Math.max(0, Math.floor(ta * fps));
                const fb = Math.min(n - 1, Math.max(fa, Math.ceil(tb * fps)));
                if (fa >= n) break;
                let peak = 0;
                for (let f = fa; f <= fb; f++) {
                  const v = vals[f];
                  if (v > peak) peak = v;
                }
                const y = baseY - (Math.max(0, peak) / maxVal) * plotH;
                pts.push({ x: px + 0.5, y });
              }
            } else {
              for (let f = fStart; f <= fEnd; f++) {
                const x = xOf(scale, f / fps);
                const y = baseY - (Math.max(0, vals[f]) / maxVal) * plotH;
                pts.push({ x, y });
              }
            }

            if (pts.length > 0) {
              ctx.beginPath();
              ctx.moveTo(pts[0].x, baseY);
              for (let k = 0; k < pts.length; k++) {
                ctx.lineTo(pts[k].x, pts[k].y);
              }
              ctx.lineTo(pts[pts.length - 1].x, baseY);
              ctx.closePath();
              ctx.fillStyle = "rgba(92, 184, 138, 0.28)";
              ctx.fill();

              ctx.beginPath();
              ctx.moveTo(pts[0].x, pts[0].y);
              for (let k = 1; k < pts.length; k++) {
                ctx.lineTo(pts[k].x, pts[k].y);
              }
              ctx.strokeStyle = "#6ed6a0";
              ctx.lineWidth = 1.5;
              ctx.stroke();
            }
          }
        } else if (lane.kind === "sound") {
          const midY = lane.top + lane.height * 0.5;
          ctx.strokeStyle = "#242a35";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(0, Math.round(midY) + 0.5);
          ctx.lineTo(w, Math.round(midY) + 0.5);
          ctx.stroke();

          if (waveformStatus === "ready" && waveform && waveform.peaks.length > 0 && waveform.durationS > 0) {
            const peaks = waveform.peaks;
            const binCount = peaks.length;
            const dur = waveform.durationS;
            const maxAmp = lane.height * 0.5 - 3;
            ctx.fillStyle = "rgba(122, 178, 235, 0.55)";
            for (let px = 0; px < w; px++) {
              const ta = tOf(scale, px);
              const tb = tOf(scale, px + 1);
              if (tb < 0 || ta > dur) continue;
              const b0 = Math.max(0, Math.floor((Math.max(0, ta) / dur) * binCount));
              const b1 = Math.min(binCount - 1, Math.max(b0, Math.floor((Math.min(dur, tb) / dur) * binCount)));
              let peak = 0;
              for (let b = b0; b <= b1; b++) {
                if (peaks[b] > peak) peak = peaks[b];
              }
              const h = Math.max(1, peak * maxAmp);
              ctx.fillRect(px, midY - h, 1, h * 2);
            }
          } else if (lane.hasAudio && waveformStatus === "error") {
            ctx.fillStyle = "#8c96a8";
            ctx.font = FONT_RULER;
            ctx.textBaseline = "middle";
            ctx.fillText("waveform not available", 8, midY);
          }

          drawMarksInLane(ctx, lane.marks, lane.top, lane.height, viewT0, viewT1, w, "#f5b851", false);
        } else if (lane.kind === "notes") {
          const stemTop = lane.top + 10;
          const stemBottom = lane.top + lane.height - 2;
          const headY = lane.top + 8;
          for (let j = 0; j < notes.length; j++) {
            const note = notes[j];
            if (note.t < viewT0 - 1 || note.t > viewT1 + 1) continue;
            const px = xOf(scale, note.t);
            if (px < -PIN_HIT_PX || px > w + PIN_HIT_PX) continue;
            const isHover = note.id === hoveredPinId;
            const color = note.status === "done" ? "#6d8f79" : "#f5c96b";
            ctx.strokeStyle = isHover ? "#ffffff" : color;
            ctx.lineWidth = isHover ? 2 : 1.5;
            ctx.beginPath();
            ctx.moveTo(px, stemTop);
            ctx.lineTo(px, stemBottom);
            ctx.stroke();

            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(px, headY, isHover ? 5 : 4, 0, Math.PI * 2);
            ctx.fill();
            if (isHover) {
              ctx.strokeStyle = "#ffffff";
              ctx.lineWidth = 1.5;
              ctx.stroke();
            }
          }
        }
      }

      ctx.strokeStyle = "#222731";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, lane.top + lane.height - 0.5);
      ctx.lineTo(w, lane.top + lane.height - 0.5);
      ctx.stroke();
    }

    if (blockDrag && blockDrag.moved) {
      const { x0, x1 } = blockDragSpan(blockDrag);
      ctx.save();
      ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
      ctx.fillRect(x0, blockDrag.laneTop + 3, Math.max(2, x1 - x0), blockDrag.laneHeight - 6);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 2]);
      ctx.strokeRect(x0 + 0.5, blockDrag.laneTop + 3.5, Math.max(1, x1 - x0 - 1), blockDrag.laneHeight - 7);
      ctx.restore();
    }

    if (dragHover && film && scale.durationS > 0) {
      const hoveredLane = lanes.find((l) => l.id === dragHover!.laneId);
      if (hoveredLane) {
        ctx.fillStyle = "rgba(125, 211, 252, 0.14)";
        ctx.fillRect(0, hoveredLane.top, w, hoveredLane.height);
      }
      const dropX = Math.round(xOf(scale, dragHover.t)) + 0.5;
      if (dropX >= 0 && dropX <= w) {
        ctx.strokeStyle = "#7dd3fc";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(dropX, 0);
        ctx.lineTo(dropX, lanesHeight);
        ctx.stroke();
      }
    }

    if (film && scale.durationS > 0) {
      const range = activeLoopFrames();
      if (range) {
        const x0 = xOf(scale, timeOfFrame(range[0]));
        const x1 = xOf(scale, timeOfFrame(range[1]));
        const left = Math.max(0, Math.min(x0, x1));
        const right = Math.min(w, Math.max(x0, x1));
        if (right >= 0 && left <= w) {
          ctx.fillStyle = rulerDrag ? "rgba(245, 184, 81, 0.14)" : "rgba(59, 130, 246, 0.14)";
          ctx.fillRect(left, 0, Math.max(1, right - left), lanesHeight);
          ctx.strokeStyle = rulerDrag ? "rgba(245, 184, 81, 0.7)" : "rgba(96, 165, 250, 0.6)";
          ctx.lineWidth = 1;
          if (x0 >= 0 && x0 <= w) {
            ctx.beginPath();
            ctx.moveTo(Math.round(x0) + 0.5, 0);
            ctx.lineTo(Math.round(x0) + 0.5, lanesHeight);
            ctx.stroke();
          }
          if (x1 >= 0 && x1 <= w) {
            ctx.beginPath();
            ctx.moveTo(Math.round(x1) + 0.5, 0);
            ctx.lineTo(Math.round(x1) + 0.5, lanesHeight);
            ctx.stroke();
          }
        }
      }
    }
  };

  const draw = (): void => {
    if (destroyed) return;
    drawRuler();
    drawLanes();
    updatePlayheadOverlay();
  };

  const setOffset = (nextOffset: number): void => {
    const clamped = clampOffset(scale, nextOffset);
    if (Math.abs(clamped - scale.offsetS) < 1e-9) return;
    scale = { ...scale, offsetS: clamped };
    syncScrollbarFromScale();
    draw();
  };

  const loadWaveform = async (url: string, seq: number): Promise<void> => {
    try {
      const res = await fetch(url);
      if (seq !== decodeSeq) return;
      if (!res.ok) {
        waveformStatus = "error";
        waveform = null;
        drawLanes();
        return;
      }
      const buf = await res.arrayBuffer();
      if (seq !== decodeSeq) return;
      const AudioCtx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        waveformStatus = "error";
        waveform = null;
        drawLanes();
        return;
      }
      const ctx = new AudioCtx();
      let decoded: AudioBuffer;
      try {
        decoded = await ctx.decodeAudioData(buf);
      } finally {
        void ctx.close().catch(() => {});
      }
      if (seq !== decodeSeq) return;
      waveform = {
        url,
        durationS: decoded.duration,
        peaks: extractPeaks(decoded),
      };
      waveformStatus = "ready";
      drawLanes();
    } catch {
      if (seq !== decodeSeq) return;
      waveform = null;
      waveformStatus = "error";
      drawLanes();
    }
  };

  const laneAtY = (y: number): DisplayLane | null => {
    for (const lane of lanes) {
      if (y >= lane.top && y < lane.top + lane.height) return lane;
    }
    return null;
  };

  const findSegmentAt = (x: number, y: number): Segment | null => {
    const lane = laneAtY(y);
    if (!lane || lane.kind !== "segments" || !film || scale.durationS <= 0) return null;
    for (let j = lane.segments.length - 1; j >= 0; j--) {
      const seg = lane.segments[j];
      const isDraft = seg.draftId !== undefined;
      const rawX0 = xOf(scale, seg.t0);
      const rawX1 = xOf(scale, seg.t1);
      const minPx = isDraft ? 10 : MIN_BAR_PX;
      const isMarkWidth = rawX1 - rawX0 < minPx;
      const left = isMarkWidth ? (isDraft ? rawX0 : rawX0 - MIN_BAR_PX) : rawX0;
      const right = isMarkWidth ? (isDraft ? rawX0 + minPx : rawX0 + MIN_BAR_PX) : rawX1;
      if (x >= left && x <= right) {
        return seg;
      }
    }
    return null;
  };

  const findNotePinAt = (x: number, y: number): Note | null => {
    const lane = laneAtY(y);
    if (!lane || lane.kind !== "notes" || !film || scale.durationS <= 0) return null;
    let best: Note | null = null;
    let bestDist = PIN_HIT_PX;
    for (const note of notes) {
      const px = xOf(scale, note.t);
      const dist = Math.abs(px - x);
      if (dist <= bestDist) {
        bestDist = dist;
        best = note;
      }
    }
    return best;
  };

  const findNearestMark = (marks: Mark[], x: number): Mark | null => {
    if (marks.length === 0 || scale.widthPx <= 0 || scale.durationS <= 0) return null;
    const t = tOf(scale, x);
    const idx = lowerBoundMarks(marks, t);
    let best: Mark | null = null;
    let bestDist = MARK_HIT_PX;
    for (let k = Math.max(0, idx - 1); k <= Math.min(marks.length - 1, idx); k++) {
      const m = marks[k];
      const dist = Math.abs(xOf(scale, m.t) - x);
      if (dist <= bestDist) {
        bestDist = dist;
        best = m;
      }
    }
    return best;
  };

  const hideTooltip = (): void => {
    tooltip.hidden = true;
    if (hoveredPinId !== null) {
      hoveredPinId = null;
      drawLanes();
    }
  };

  const showTooltip = (lines: string[], clientX: number, clientY: number): void => {
    tooltip.textContent = "";
    for (let i = 0; i < lines.length; i++) {
      const div = document.createElement("div");
      div.className = i === 0 ? "tl-tooltip-title" : "tl-tooltip-detail";
      div.textContent = lines[i];
      tooltip.appendChild(div);
    }
    tooltip.hidden = false;
    const pad = 12;
    const tipW = tooltip.offsetWidth;
    const tipH = tooltip.offsetHeight;
    let left = clientX + pad;
    let top = clientY - tipH - 10;
    if (left + tipW + 8 > window.innerWidth) {
      left = Math.max(8, clientX - tipW - pad);
    }
    if (top < 8) {
      top = Math.min(window.innerHeight - tipH - 8, clientY + 14);
    }
    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
  };

  const updateHover = (e: PointerEvent): void => {
    if (!film || scale.durationS <= 0 || laneScrubbing || rulerDrag) {
      hideTooltip();
      return;
    }
    const rect = lanesCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const lane = laneAtY(y);
    if (!lane) {
      lanesCanvas.style.cursor = "default";
      hideTooltip();
      return;
    }

    const prevHoverPin = hoveredPinId;
    hoveredPinId = null;

    if (lane.kind === "notes") {
      const hit = findNotePinAt(x, y);
      if (hit) {
        hoveredPinId = hit.id;
        lanesCanvas.style.cursor = "pointer";
        const firstLine = hit.text.split(/\r?\n/)[0]?.trim() || "(no text)";
        const statusSuffix = hit.status === "done" ? " (done)" : "";
        showTooltip([`#${hit.id} ${firstLine}${statusSuffix}`, formatClock(hit.t, 2)], e.clientX, e.clientY);
        if (prevHoverPin !== hoveredPinId) drawLanes();
        return;
      }
      lanesCanvas.style.cursor = "crosshair";
      hideTooltip();
      if (prevHoverPin !== hoveredPinId) drawLanes();
      return;
    }

    if (prevHoverPin !== null) {
      drawLanes();
    }
    lanesCanvas.style.cursor = "crosshair";

    if (lane.kind === "segments") {
      const hitSeg = findSegmentAt(x, y);
      if (!hitSeg) {
        hideTooltip();
        return;
      }
      lanesCanvas.style.cursor = hitSeg.draftId !== undefined ? "pointer" : "crosshair";
      if (retimable(hitSeg) && sameSegment(hitSeg, selectedSeg)) {
        const part = blockPartAt(hitSeg, x);
        lanesCanvas.style.cursor = part === "move" ? "grab" : "ew-resize";
      }
      const lines = [hitSeg.label];
      if (hitSeg.draftId !== undefined) {
        const req = draftRequestOf(hitSeg.draftId);
        const st = draftStageOf(hitSeg.draftId);
        const stText = st === "taken" ? "agent working" : st;
        lines[0] = req ? `${req.id} · ${hitSeg.label} (${stText})` : `${hitSeg.label} (${stText})`;
        if (req?.text) lines.push(`"${req.text}"`);
      }
      if (hitSeg.detail) lines.push(hitSeg.detail);
      if (hitSeg.check) lines.push(`Check failed: ${hitSeg.check}`);
      const timeLine =
        Math.abs(hitSeg.t1 - hitSeg.t0) < 1e-4
          ? formatClock(hitSeg.t0, 2)
          : `${formatClock(hitSeg.t0, 2)} to ${formatClock(hitSeg.t1, 2)}`;
      lines.push(timeLine);
      showTooltip(lines, e.clientX, e.clientY);
      return;
    }

    if (lane.kind === "marks" || lane.kind === "sound") {
      const mark = findNearestMark(lane.marks, x);
      if (!mark) {
        hideTooltip();
        return;
      }
      showTooltip([mark.label, formatClock(mark.t, 2)], e.clientX, e.clientY);
      return;
    }

    if (lane.kind === "graph") {
      if (lane.values.length === 0) {
        hideTooltip();
        return;
      }
      const f = frameAt(scale, x, fpsOf(), lane.values.length);
      const val = lane.values[f];
      showTooltip([`${val.toFixed(2)} ${lane.unit}`, formatClock(timeOfFrame(f), 2)], e.clientX, e.clientY);
      return;
    }

    hideTooltip();
  };

  const releaseCapture = (el: HTMLElement, pid: number | null): void => {
    if (pid === null) return;
    try {
      if (el.hasPointerCapture(pid)) {
        el.releasePointerCapture(pid);
      }
    } catch {
      // Ignore if pointer capture is already released.
    }
  };

  const cancelRulerDrag = (): boolean => {
    if (!rulerDrag) return false;
    const pid = rulerPointerId;
    rulerPointerId = null;
    rulerDrag = null;
    releaseCapture(rulerCanvas, pid);
    draw();
    return true;
  };

  const cancelLaneScrub = (): boolean => {
    if (!laneScrubbing) return false;
    const pid = lanePointerId;
    laneScrubbing = false;
    lanePointerId = null;
    lastScrubFrame = -1;
    pointerDownPos = null;
    pointerDownSeg = null;
    releaseCapture(lanesCanvas, pid);
    return true;
  };

  const cancelBlockDrag = (): boolean => {
    if (!blockDrag) return false;
    const pid = blockDrag.pointerId;
    blockDrag = null;
    releaseCapture(lanesCanvas, pid);
    drawLanes();
    return true;
  };

  const cancelActiveDrag = (): boolean => {
    const cancelledRuler = cancelRulerDrag();
    const cancelledLane = cancelLaneScrub();
    const cancelledBlock = cancelBlockDrag();
    return cancelledRuler || cancelledLane || cancelledBlock;
  };

  // Ruler drag handlers shared between live pointer drags and __review.dragRuler.
  const onRulerDown = (x: number): void => {
    if (!film || scale.durationS <= 0) return;
    const f = frameAt(scale, x, fpsOf(), frameCount());
    rulerDrag = { startX: x, curX: x, startFrame: f, curFrame: f };
    draw();
  };

  const onRulerMove = (x: number): void => {
    if (!rulerDrag || !film) return;
    rulerDrag.curX = x;
    rulerDrag.curFrame = frameAt(scale, x, fpsOf(), frameCount());
    draw();
  };

  const onRulerUp = (x: number): void => {
    if (!rulerDrag || !film) return;
    rulerDrag.curX = x;
    rulerDrag.curFrame = frameAt(scale, x, fpsOf(), frameCount());
    const a = Math.min(rulerDrag.startFrame, rulerDrag.curFrame);
    const b = Math.max(rulerDrag.startFrame, rulerDrag.curFrame);
    rulerDrag = null;
    draw();
    if (a !== b) {
      o.onLoop(a, b);
    } else {
      o.onSeek(a);
    }
  };

  rulerCanvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !film) return;
    e.preventDefault();
    rulerPointerId = e.pointerId;
    try {
      rulerCanvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without an active pointer.
    }
    const rect = rulerCanvas.getBoundingClientRect();
    onRulerDown(e.clientX - rect.left);
  });

  rulerCanvas.addEventListener("pointermove", (e) => {
    if (!rulerDrag) return;
    if (rulerPointerId !== null && e.pointerId !== rulerPointerId) return;
    const rect = rulerCanvas.getBoundingClientRect();
    onRulerMove(e.clientX - rect.left);
  });

  const finishRulerPointer = (e: PointerEvent): void => {
    if (!rulerDrag) return;
    if (rulerPointerId !== null && e.pointerId !== rulerPointerId) return;
    const pid = rulerPointerId;
    rulerPointerId = null;
    const rect = rulerCanvas.getBoundingClientRect();
    onRulerUp(e.clientX - rect.left);
    releaseCapture(rulerCanvas, pid);
  };

  const abortRulerPointer = (e: PointerEvent): void => {
    if (!rulerDrag) return;
    if (rulerPointerId !== null && e.pointerId !== rulerPointerId) return;
    cancelRulerDrag();
  };

  rulerCanvas.addEventListener("pointerup", finishRulerPointer);
  rulerCanvas.addEventListener("pointercancel", abortRulerPointer);
  rulerCanvas.addEventListener("lostpointercapture", abortRulerPointer);

  lanesCanvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !film) return;
    e.preventDefault();
    const rect = lanesCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hitNote = findNotePinAt(x, y);
    if (hitNote) {
      o.onPin(hitNote.id);
      return;
    }
    const downHit = findSegmentAt(x, y);
    const lane = laneAtY(y);
    if (downHit && lane && sameSegment(downHit, selectedSeg) && retimable(downHit)) {
      blockDrag = {
        seg: downHit,
        edge: blockPartAt(downHit, x),
        startX: x,
        curX: x,
        moved: false,
        pointerId: e.pointerId,
        laneTop: lane.top,
        laneHeight: lane.height,
      };
      hideTooltip();
      try {
        lanesCanvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic events without an active pointer.
      }
      return;
    }
    pointerDownPos = { x, y };
    pointerDownSeg = downHit;
    laneScrubbing = true;
    lanePointerId = e.pointerId;
    hideTooltip();
    try {
      lanesCanvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without an active pointer.
    }
    const f = frameAt(scale, x, fpsOf(), frameCount());
    lastScrubFrame = f;
    o.onSeek(f);
  });

  lanesCanvas.addEventListener("pointermove", (e) => {
    if (blockDrag) {
      if (e.pointerId !== blockDrag.pointerId) return;
      const rect = lanesCanvas.getBoundingClientRect();
      blockDrag.curX = e.clientX - rect.left;
      if (Math.abs(blockDrag.curX - blockDrag.startX) > BLOCK_DRAG_PX) blockDrag.moved = true;
      if (blockDrag.moved) drawLanes();
      return;
    }
    if (laneScrubbing) {
      if (lanePointerId !== null && e.pointerId !== lanePointerId) return;
      if (!film) return;
      const rect = lanesCanvas.getBoundingClientRect();
      const f = frameAt(scale, e.clientX - rect.left, fpsOf(), frameCount());
      if (f !== lastScrubFrame) {
        lastScrubFrame = f;
        o.onSeek(f);
      }
      return;
    }
    updateHover(e);
  });

  const endBlockDrag = (e: PointerEvent): boolean => {
    if (!blockDrag) return false;
    if (e.pointerId !== blockDrag.pointerId) return true;
    const d = blockDrag;
    blockDrag = null;
    releaseCapture(lanesCanvas, d.pointerId);
    if (e.type === "pointerup") {
      const rect = lanesCanvas.getBoundingClientRect();
      d.curX = e.clientX - rect.left;
      if (d.moved || Math.abs(d.curX - d.startX) > BLOCK_DRAG_PX) {
        const t = blockDragT(d);
        drawLanes();
        o.onRetime?.(d.seg, d.edge, t);
        return true;
      }
    }
    drawLanes();
    return true;
  };

  const endLaneScrub = (e: PointerEvent): void => {
    if (endBlockDrag(e)) return;
    if (!laneScrubbing) return;
    if (lanePointerId !== null && e.pointerId !== lanePointerId) return;
    const downPos = pointerDownPos;
    const downSeg = pointerDownSeg;
    cancelLaneScrub();
    if (e.type === "pointerup" && downPos) {
      const rect = lanesCanvas.getBoundingClientRect();
      const dist = Math.hypot(e.clientX - rect.left - downPos.x, e.clientY - rect.top - downPos.y);
      if (dist <= 4) {
        if (downSeg && (downSeg.draftId === undefined || downSeg.draftId >= 0)) {
          selectedSeg = downSeg;
          drawLanes();
          o.onSelect?.(selectedSeg);
        } else if (!downSeg && selectedSeg !== null) {
          selectedSeg = null;
          drawLanes();
          o.onSelect?.(null);
        }
      }
    }
  };

  lanesCanvas.addEventListener("contextmenu", (e) => {
    if (!film) return;
    const rect = lanesCanvas.getBoundingClientRect();
    const hit = findSegmentAt(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit || hit.draftId === undefined || hit.draftId < 0) return;
    e.preventDefault();
    selectedSeg = hit;
    drawLanes();
    o.onSelect?.(hit);
  });

  const hasLibraryDrag = (e: DragEvent): boolean =>
    Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes(LIBRARY_DRAG_MIME));

  lanesWrap.addEventListener("dragover", (e) => {
    if (!film || scale.durationS <= 0 || !hasLibraryDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    const rect = lanesCanvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(scale.widthPx, e.clientX - rect.left));
    const y = e.clientY - rect.top;
    const lane = laneAtY(y);
    const t = Math.max(0, Math.min(scale.durationS, tOf(scale, x)));
    dragHover = { laneId: lane?.id ?? "effects", t };
    drawLanes();
  });

  lanesWrap.addEventListener("dragleave", (e) => {
    if (!dragHover) return;
    if (e.relatedTarget instanceof Node && lanesWrap.contains(e.relatedTarget)) return;
    dragHover = null;
    drawLanes();
  });

  lanesWrap.addEventListener("drop", (e) => {
    if (!film || scale.durationS <= 0 || !e.dataTransfer) return;
    const raw = e.dataTransfer.getData(LIBRARY_DRAG_MIME);
    const data = parseLibraryDragData(raw);
    dragHover = null;
    drawLanes();
    if (!data) return;
    e.preventDefault();
    const rect = lanesCanvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(scale.widthPx, e.clientX - rect.left));
    const y = e.clientY - rect.top;
    const lane = laneAtY(y);
    const t = Math.max(0, Math.min(scale.durationS, tOf(scale, x)));
    const rowId = lane?.id ?? (data.group === "Graphics" ? "graphics" : "effects");
    o.onDrop?.(rowId, t, data);
  });

  lanesCanvas.addEventListener("pointerup", endLaneScrub);
  lanesCanvas.addEventListener("pointercancel", endLaneScrub);
  lanesCanvas.addEventListener("lostpointercapture", endLaneScrub);
  lanesCanvas.addEventListener("pointerleave", () => {
    if (!laneScrubbing) hideTooltip();
  });

  const onWheel = (e: WheelEvent): void => {
    if (!film || scale.durationS <= 0) return;
    measureWidth();
    if (scale.widthPx <= 0) return;

    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 0) {
      if (scale.zoom > 1) {
        e.preventDefault();
        const deltaS = (e.deltaX / (scale.widthPx * scale.zoom)) * scale.durationS;
        setOffset(scale.offsetS + deltaS);
      }
      return;
    }

    if (e.deltaY === 0) return;
    e.preventDefault();
    const rect = rulerCanvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(scale.widthPx, e.clientX - rect.left));
    const deltaPx = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 120 : e.deltaY;
    const clamped = Math.max(-240, Math.min(240, deltaPx));
    const factor = Math.pow(2, -clamped / 240);
    scale = zoomAt(scale, x, factor);
    syncScrollbarFromScale();
    draw();
  };

  rulerWrap.addEventListener("wheel", onWheel, { passive: false });
  lanesWrap.addEventListener("wheel", onWheel, { passive: false });

  hscroll.addEventListener("scroll", () => {
    if (syncingScroll || !film || scale.durationS <= 0 || scale.widthPx <= 0) return;
    const contentW = Math.max(scale.widthPx, hscrollSpacer.offsetWidth);
    const nextOffset = (hscroll.scrollLeft / contentW) * scale.durationS;
    const clamped = clampOffset(scale, nextOffset);
    if (Math.abs(clamped - scale.offsetS) > 1e-9) {
      scale = { ...scale, offsetS: clamped };
      draw();
    }
  });

  corner.addEventListener("click", () => {
    corner.blur();
    if (scale.zoom === 1 && scale.offsetS === 0) return;
    scale = { ...scale, zoom: 1, offsetS: 0 };
    syncScrollbarFromScale();
    draw();
  });

  const onWindowResize = (): void => {
    if (measureWidth()) {
      draw();
    }
  };

  const onWindowKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Delete" && selectedSeg && o.onDeleteSelected) {
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      o.onDeleteSelected(selectedSeg);
      return;
    }
    if (e.key !== "Escape") return;
    if (cancelActiveDrag()) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };

  const onWindowBlur = (): void => {
    cancelActiveDrag();
  };

  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => {
      if (measureWidth()) {
        draw();
      }
    });
    ro.observe(lanesWrap);
    ro.observe(body);
  }
  window.addEventListener("resize", onWindowResize);
  window.addEventListener("keydown", onWindowKeyDown, true);
  window.addEventListener("blur", onWindowBlur);

  return {
    setFilm: (nextFilm: FilmDoc): void => {
      film = nextFilm;
      const nextDuration =
        nextFilm.timeline.durationS > 0
          ? nextFilm.timeline.durationS
          : frameCount() / fpsOf();
      scale = {
        durationS: nextDuration,
        widthPx: scale.widthPx,
        zoom: scale.zoom,
        offsetS: clampOffset({ ...scale, durationS: nextDuration }, scale.offsetS),
      };
      buildLanes(nextFilm);
      updateCanvasAria();
      measureWidth();
      syncScrollbarFromScale();

      const nextUrl = nextFilm.sound ? mediaUrl(nextFilm.sound) : null;
      if (nextUrl !== waveformUrl) {
        waveformUrl = nextUrl;
        waveform = null;
        waveformStatus = nextUrl !== null ? "loading" : "none";
        decodeSeq += 1;
        if (nextUrl !== null) {
          void loadWaveform(nextUrl, decodeSeq);
        }
      }
      draw();
    },

    setPlayhead: (frame: number): void => {
      if (!Number.isFinite(frame)) return;
      const rounded = Math.max(0, Math.round(frame));
      if (rounded === playheadFrame) return;
      playheadFrame = rounded;
      updatePlayheadOverlay();
    },

    setLoop: (nextLoop: [number, number] | null): void => {
      const same =
        (loop === null && nextLoop === null) ||
        (loop !== null && nextLoop !== null && loop[0] === nextLoop[0] && loop[1] === nextLoop[1]);
      if (same) return;
      loop = nextLoop ? [nextLoop[0], nextLoop[1]] : null;
      draw();
    },

    setNotes: (nextNotes: Note[]): void => {
      notes = nextNotes.slice();
      updateCanvasAria();
      drawLanes();
    },

    setDrafts: (nextRequests: Request[], previews?: DraftPreview[]): void => {
      draftRequests = nextRequests.slice();
      if (previews !== undefined) draftPreviewList = previews.slice();
      if (film) {
        buildLanes(film);
        updateCanvasAria();
        measureWidth();
        draw();
      }
    },

    setPendingDraft: (nextPending: PendingDraft | null): void => {
      pendingDraft = nextPending;
      if (film) {
        buildLanes(film);
        updateCanvasAria();
        measureWidth();
        draw();
      }
    },

    setSelected: (seg: Segment | null): void => {
      selectedSeg = seg;
      drawLanes();
    },

    setView: (zoom: number, offsetS: number): void => {
      const nextZoom = Number.isFinite(zoom)
        ? Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom))
        : MIN_ZOOM;
      const nextScale: Scale = { ...scale, zoom: nextZoom };
      scale = { ...nextScale, offsetS: clampOffset(nextScale, offsetS) };
      measureWidth();
      syncScrollbarFromScale();
      draw();
    },

    info: (): TimelineInfo => {
      measureWidth();
      return {
        rows: lanes.map((lane) => {
          let count = 0;
          if (lane.kind === "segments") count = lane.segments.length;
          else if (lane.kind === "marks") count = lane.marks.length;
          else if (lane.kind === "graph") count = lane.values.length;
          else if (lane.kind === "sound") count = lane.marks.length;
          else if (lane.kind === "notes") count = notes.length;
          return { id: lane.id, label: lane.label, kind: lane.kind, count };
        }),
        zoom: scale.zoom,
        offsetS: scale.offsetS,
        widthPx: scale.widthPx,
      };
    },

    dragRuler: (t0: number, t1: number): void => {
      if (!film || scale.durationS <= 0) return;
      measureWidth();
      const x0 = xOf(scale, t0);
      const x1 = xOf(scale, t1);
      onRulerDown(x0);
      onRulerMove((x0 + x1) * 0.5);
      onRulerMove(x1);
      onRulerUp(x1);
    },

    cancelDrag: (): boolean => cancelActiveDrag(),

    destroy: (): void => {
      if (destroyed) return;
      destroyed = true;
      decodeSeq += 1;
      cancelActiveDrag();
      ro?.disconnect();
      ro = null;
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("keydown", onWindowKeyDown, true);
      window.removeEventListener("blur", onWindowBlur);
      host.textContent = "";
    },
  };
};
