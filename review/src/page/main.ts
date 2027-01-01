import type { Shape } from "../../../core/src/shape.ts";
import { previewFilm, windowSizePx, type WindowSize } from "./previewShape.ts";
import { latestLook, shownFilm, shownIndex, switchLook } from "./lookPreview.ts";
import { createSwitches, filmEventIsCurrent } from "./switches.ts";
import { createResizeQueue } from "./resizeQueue.ts";
import { freshMountOptions, releaseTables, runFilmEvent, sameFilmKeys, type ScanTables } from "./remount.ts";
import { canKeepTables, dropKeptTables, keepAndReload, takeKeptTables } from "./keptTables.ts";
import type { Mode } from "@project/phone.ts";
import type { Background, FilmDoc, Segment, Stale } from "../film-types.ts";
import type { HistoryStep } from "../history.mts";
import type { NewNote, Note } from "../notesFormat.ts";
import { staleWarningLines } from "../renderFormat.ts";
import type { RenderPanelState } from "../render-types.ts";
import type { Request } from "../requests.mts";
import type { EntryRef } from "../filmEdit-types.ts";
import { measureOptions, timing } from "./timing.ts";
import type { MeasureResult, MeasureSpec } from "./measure.ts";
import { runScanCheck } from "./scanCheck.ts";
import { createScanCache, scanCacheUrl, wantsBaseFirst } from "./scanCache.ts";
import { exactStatus } from "./sharpen.ts";
import {
  type ChangeEvent,
  checkScan,
  createNote,
  fetchFilm,
  fetchNotes,
  fetchScanStamps,
  fetchState,
  mediaUrl,
  patchNote,
  removeNote,
  saveBackground,
  saveShape,
  scanUrl,
  scanWorkerOptions,
} from "./api.ts";
import {
  ApiV1Error,
  answerStill,
  createDraft,
  deleteDraft,
  fetchAgentStatus,
  fetchHistory,
  applyFilmEdit,
  fetchRequests,
  fetchVersions,
  giveBackRequest,
  patchDraft,
  submitRequests,
  undoStep,
  withdrawRequest,
} from "./apiV1.ts";
import { createAgentBar, type AgentBar } from "./agentBar.ts";
import {
  createBackgroundView,
  FLAT_ONLY_REASON,
  NO_BACKGROUND_LINE_REASON,
  type BackgroundUpdateKind,
  type BackgroundView,
  type LookMode,
} from "./backgroundView.ts";
import { cloneBackground, literalOf, parseBackground, sameBackground } from "./color.ts";
import {
  createDropView,
  draftFromAtLine,
  draftFromDrop,
  draftPreviews,
  needsPoint,
  stopsFromFilm,
  type DropLibraryEntry,
  type DropView,
} from "./dropView.ts";
import {
  createInspector,
  cueWith,
  deleteOps,
  describeChange,
  fieldOps,
  fixWakeOps,
  nextChain,
  chainAfterFilm,
  sameFilm,
  planBase,
  runEdits,
  WAKE_QUESTION,
  type Field,
  type OwnChain,
  type Inspector,
  type Versions,
} from "./inspectorView.ts";
import { retimeOps } from "../retime.ts";
import type { EditOp, JsonValue } from "../filmEdit-types.ts";
import { filmChangeFor, fxIndexOfSegment, hasFilmKeys, isLiveValue } from "./liveValues.ts";
import { noteAt, projectPoint } from "./noteData.ts";
import { createNotesView, type NotePoint, type NotesView } from "./notesView.ts";
import { createPlayer, type Player } from "./player.ts";
import { createRenderView, type RenderView, type RenderViewApi } from "./renderView.ts";
import {
  createLibraryView,
  LIBRARY_DRAG_MIME,
  parseLibraryDragData,
  type LibraryDragData,
} from "./libraryView.ts";
import { createTimeline, type TimelineInfo, type TimelineView } from "./timelineView.ts";
import { graphicsStopped, isGraphicsLoss } from "./graphicsLoss.ts";
import { floorNotice, previewPose, focusAdvice, type PreviewFloor, bindTimelineIntro, isExampleFocusWarning } from "./earlyTimeline.ts";
import { bindProgress } from "./progress.ts";
import { bindStudio } from "./studio.ts";
import { createView, supportsRadixResize, type BenchResult, type PickResult, type View, type ViewOptions } from "./view.ts";

type ReviewConfig = {
  res: "preview" | WindowSize;
  projectShape?: Shape;
  startSize?: WindowSize;
  engineKind?: "radix" | "spark";
  size: [number, number];
  shape?: string; // the film's aspect ratio, such as "16:9"
  master?: [number, number]; // the size of the 1080p final render for that shape
};

type ExactStatus = "exact" | "close" | "live" | "unsettled" | "sharpening";

export type LiveTimings = {
  sortMs: number;
  splatMs: number;
  sensorMs: number;
  imageMs: number;
  totalMs: number;
  frames: number;
  sortsPerSecond: number;
};

export type ReviewState = {
  look?: string | null;
  ready: boolean;
  frame: number;
  exact: ExactStatus;
  playing: boolean;
  fpsLive: number;
  loop: [number, number] | null;
  engineKey: string;
  compileKey: string;
  viewKey?: string;
  sceneKey?: string;
  fxKey?: string;
  walkKey?: string;
  bundleHash: string;
  error: string | null;
  reloads: number;
  gl: string;
  updates: number;
  stale: Stale;
  background: Background | null;
  render: RenderPanelState;
};

type ReviewHook = {
  tryLook: (id: string | null) => Promise<void>;
  measure?: (spec: MeasureSpec) => Promise<MeasureResult>;
  scanCheck?: (name?: string) => ReturnType<typeof runScanCheck>;
  state: () => ReviewState;
  seek: (frame: number) => Promise<void>;
  canvasPng: () => Promise<string>;
  /** The canvas as the agent's stills and the notes' thumbnails have it. */
  still: () => Promise<string>;
  thumbnail: () => Promise<string>;
  bench: (from?: number, count?: number, step?: number) => Promise<BenchResult>;
  play: () => Promise<void>;
  pause: () => Promise<void>;
  setLoop: (a: number, b: number) => void;
  clearLoop: () => void;
  timings: () => LiveTimings;
  timeline: () => TimelineInfo;
  dragRuler: (t0: number, t1: number) => void;
  addNote: (text: string, pixel?: [number, number]) => Promise<Note>;
  pick: (px: number, py: number) => Promise<PickResult | null>;
  events: () => ChangeEvent[];
  setBackground: (bg: Background | null) => Promise<void>;
  render: RenderViewApi;
};

type StoredSession = {
  frame: number;
  loop: [number, number] | null;
  look: LookMode;
  background: Background | null;
  muted: boolean;
  zoom: number;
  offsetS: number;
  wasPlaying: boolean;
};

type SavedSession = StoredSession & {
  hasBackground: boolean;
};

type ReviewWindow = Window & {
  __REVIEW__?: ReviewConfig;
  __review?: ReviewHook;
};

type PendingExact = {
  frame: number;
  resolvers: Array<() => void>;
  rejectors: Array<(err: Error) => void>;
};

const AUDIO_DRIFT_LIMIT_S = 0.08;
const AUDIO_DRIFT_COOLDOWN_MS = 250;
const TIMING_WINDOW_MS = 1000;
const UPDATE_TOAST_MS = 2000;
const MAX_EVENT_HISTORY = 20;
const SESSION_KEY = "splat-review-session";
const OWN_SAVE_WINDOW_MS = 10_000;
const SAVED_BACKGROUND_MSG =
  "saved to src/blocking.ts; meter the exposure again before a final render";

const W = window as unknown as ReviewWindow;

const emptyStale = (): Stale => ({ focus: null, exposure: null, sound: null });

const loadSavedSession = (): SavedSession | null => {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(SESSION_KEY);
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null) return null;
    const frame =
      typeof parsed.frame === "number" && Number.isFinite(parsed.frame) && parsed.frame >= 0
        ? Math.round(parsed.frame)
        : 0;
    let loop: [number, number] | null = null;
    if (
      Array.isArray(parsed.loop) &&
      parsed.loop.length === 2 &&
      typeof parsed.loop[0] === "number" &&
      typeof parsed.loop[1] === "number" &&
      Number.isFinite(parsed.loop[0]) &&
      Number.isFinite(parsed.loop[1])
    ) {
      loop = [Math.round(parsed.loop[0]), Math.round(parsed.loop[1])];
    }
    const look: LookMode = parsed.look === "final" ? "final" : "draft";
    const parsedBg = "background" in parsed ? parseBackground(parsed.background) : undefined;
    const hasBackground = parsedBg !== undefined;
    const background = hasBackground ? parsedBg : null;
    const mutedVal = parsed.muted === true;
    const zoom =
      typeof parsed.zoom === "number" && Number.isFinite(parsed.zoom) && parsed.zoom >= 1
        ? parsed.zoom
        : 1;
    const offsetS =
      typeof parsed.offsetS === "number" && Number.isFinite(parsed.offsetS) && parsed.offsetS >= 0
        ? parsed.offsetS
        : 0;
    const wasPlaying = parsed.wasPlaying === true;
    return { frame, loop, look, background, hasBackground, muted: mutedVal, zoom, offsetS, wasPlaying };
  } catch {
    return null;
  }
};

const countReloads = (): number => {
  try {
    const key = "splat-review-reloads";
    const prev = Number(window.sessionStorage.getItem(key) ?? "0");
    const next = Number.isFinite(prev) && prev >= 0 ? prev + 1 : 1;
    window.sessionStorage.setItem(key, String(next));
    return next;
  } catch {
    return 1;
  }
};

const cfg: ReviewConfig = W.__REVIEW__ ?? { res: "preview", size: [640, 360] };

const state: ReviewState = {
  ready: false,
  frame: 0,
  exact: "live",
  playing: false,
  fpsLive: 0,
  loop: null,
  engineKey: "",
  compileKey: "",
  bundleHash: "",
  error: null,
  reloads: countReloads(),
  gl: "",
  updates: 0,
  stale: emptyStale(),
  background: null,
  render: {
    open: false,
    loading: false,
    scanReleased: false,
    plan: null,
    render: { status: "idle" },
    armedForceChoice: null,
    error: null,
  },
};

const elTopbar = document.querySelector<HTMLElement>("header.topbar");
const elTopbarRight = document.querySelector<HTMLElement>(".topbar-right");
const elName = document.getElementById("project-name");
const elMove = document.getElementById("move-badge");
const elTime = document.getElementById("time-readout");
const elFrame = document.getElementById("frame-readout");
const elFps = document.getElementById("fps-readout");
const elSorts = document.getElementById("sorts-readout");
const elLoop = document.getElementById("loop-readout");
const elExact = document.getElementById("exact-badge");
const elRes = document.getElementById("res-badge");
const elStage = document.getElementById("stage");
const elStageWrap = document.querySelector<HTMLElement>("main.stage-wrap");
const elLibraryPanel = document.getElementById("library-panel");
const elError = document.getElementById("error-banner");
const elSoftwareNotice = document.getElementById("software-notice");
const elEngineNotices = document.getElementById("engine-notices");
const updateTimelineIntro = bindTimelineIntro(window.location.search, document.getElementById("timeline-intro"));
const DEFAULT_SOFTWARE_NOTICE =
  "Drawn by a software renderer: colors and speed differ from a render";
const elAudio = document.getElementById("film-audio") as HTMLAudioElement | null;
const elSoundHint = document.getElementById("sound-hint");
const elTransport = document.querySelector<HTMLElement>("footer.transport");

if (elLibraryPanel && elStageWrap && elTransport) {
  const elWorkspace = document.createElement("div");
  elWorkspace.className = "workspace";
  const elReviewPane = document.createElement("div");
  elReviewPane.className = "review-pane";
  elLibraryPanel.insertAdjacentElement("beforebegin", elWorkspace);
  elWorkspace.append(elLibraryPanel, elReviewPane);
  elReviewPane.append(elStageWrap, elTransport);
}

const elDropPrompt = document.createElement("div");
elDropPrompt.id = "drop-prompt-host";
elDropPrompt.className = "drop-prompt-host";
if (elStageWrap) {
  elStageWrap.insertAdjacentElement("beforebegin", elDropPrompt);
} else {
  document.body.appendChild(elDropPrompt);
}

const elWatchError = document.createElement("div");
elWatchError.id = "watch-error-banner";
elWatchError.className = "watch-error-banner";
elWatchError.setAttribute("role", "alert");
elWatchError.hidden = true;
if (elTopbar) {
  elTopbar.insertAdjacentElement("afterend", elWatchError);
} else {
  document.body.prepend(elWatchError);
}

const elUpdateStatus = document.createElement("span");
elUpdateStatus.id = "update-status";
elUpdateStatus.className = "update-status";
elUpdateStatus.hidden = true;
if (elTopbarRight) {
  elTopbarRight.prepend(elUpdateStatus);
}

const elFlagsStrip = document.createElement("div");
elFlagsStrip.id = "flags-strip";
elFlagsStrip.className = "flags-strip";
elFlagsStrip.hidden = true;
if (elStageWrap) {
  elStageWrap.insertAdjacentElement("afterend", elFlagsStrip);
} else if (elTransport) {
  elTransport.insertAdjacentElement("beforebegin", elFlagsStrip);
} else {
  document.body.appendChild(elFlagsStrip);
}

const elAgentBar = document.createElement("section");
elAgentBar.id = "agent-bar";
elAgentBar.className = "agent-bar";
elAgentBar.setAttribute("aria-label", "Agent bar");
if (elTransport) {
  elTransport.insertAdjacentElement("afterend", elAgentBar);
} else {
  document.body.appendChild(elAgentBar);
}

const elDraftMenu = document.createElement("div");
elDraftMenu.id = "draft-menu-host";
elDraftMenu.className = "draft-menu-host";
elAgentBar.insertAdjacentElement("afterend", elDraftMenu);

const elTimeline = document.createElement("section");
elTimeline.id = "timeline-panel";
elTimeline.className = "timeline-panel";
elDraftMenu.insertAdjacentElement("afterend", elTimeline);

const elInspector = document.createElement("section");
elInspector.id = "inspector-panel";
elTimeline.insertAdjacentElement("afterend", elInspector);

const elNotes = document.createElement("section");
elNotes.id = "notes-panel";
elNotes.className = "notes-panel";
elTimeline.insertAdjacentElement("afterend", elNotes);

const elSpotMarker = document.createElement("div");
elSpotMarker.className = "spot-marker";
elSpotMarker.hidden = true;
elStage?.appendChild(elSpotMarker);

const btnHome = document.getElementById("btn-home") as HTMLButtonElement | null;
const btnBackSec = document.getElementById("btn-back-sec") as HTMLButtonElement | null;
const btnBackFrame = document.getElementById("btn-back-frame") as HTMLButtonElement | null;
const btnPlay = document.getElementById("btn-play") as HTMLButtonElement | null;
const btnFwdFrame = document.getElementById("btn-fwd-frame") as HTMLButtonElement | null;
const btnFwdSec = document.getElementById("btn-fwd-sec") as HTMLButtonElement | null;
const btnEnd = document.getElementById("btn-end") as HTMLButtonElement | null;
const btnLoopIn = document.getElementById("btn-loop-in") as HTMLButtonElement | null;
const btnLoopOut = document.getElementById("btn-loop-out") as HTMLButtonElement | null;
const btnLoopClear = document.getElementById("btn-loop-clear") as HTMLButtonElement | null;
const btnMute = document.getElementById("btn-mute") as HTMLButtonElement | null;

const elReloadNotice = document.createElement("span");
elReloadNotice.id = "reload-notice";
elReloadNotice.className = "reload-notice";
elReloadNotice.textContent = "reloaded: press play";
elReloadNotice.hidden = true;
if (btnEnd?.parentElement) {
  btnEnd.parentElement.appendChild(elReloadNotice);
} else if (elTopbarRight) {
  elTopbarRight.prepend(elReloadNotice);
}

const elBgControls = document.createElement("div");
elBgControls.id = "bg-controls";
elBgControls.className = "transport-group bg-controls";
if (elTransport) {
  if (elAudio && elAudio.parentElement === elTransport) {
    elTransport.insertBefore(elBgControls, elAudio);
  } else {
    elTransport.appendChild(elBgControls);
  }
}

const transportButtons = [
  btnHome,
  btnBackSec,
  btnBackFrame,
  btnPlay,
  btnFwdFrame,
  btnFwdSec,
  btnEnd,
  btnLoopIn,
  btnLoopOut,
];

let film: FilmDoc | null = null;
let view: View | null = null;
let scanWorkers: ViewOptions["scanWorkers"];
let scanCacheKey: string | undefined;
let scanCache: ViewOptions["scanCache"];
let savedCopyBroken = false; // a saved scan could not be read to the end
const measuring = measureOptions(window.location.search);
window.addEventListener("pagehide", () => scanCache?.dispose());

function reportFirstFrame() {
  const at = performance.now();
  timing?.open("first-frame", at);
  if (!view?.sharpening) timing?.open("exact-frame", at);
  void scanCache?.firstFrame();
}

let player: Player | null = null;
let switches: ReturnType<typeof createSwitches> = null;
let windowButtons: HTMLButtonElement[] = [];
let shapeStatus: HTMLElement | null = null;
let shapeError = "";
let savedShapeKey: string | null = null;
let fitStage = () => {};
let scanReleasing = false;
let pickingSpot = false;
let marker: { frame: number; point: NotePoint; directionFilm?: FilmDoc } | null = null;
let directionPicking = false;
let studioPick: ((point: NotePoint["world"]) => void) | undefined;
let updateStudio: (()=>void) | undefined;
let mountedStamps: FilmDoc["scanStamps"] = {};
const currentSize = (): [number, number] =>
  switches ? windowSizePx(switches.shape, switches.size) : cfg.size;

const placeMarker = (pixel: [number, number] | null): void => {
  elSpotMarker.hidden = !pixel;
  if (!pixel) return;
  const [w, h] = currentSize();
  elSpotMarker.style.left = `${100 * pixel[0] / w}%`;
  elSpotMarker.style.top = `${100 * pixel[1] / h}%`;
};
let landmark: { frame: number; point: { world: [number,number,number] } } | undefined;
function markLandmark(point: {world:[number,number,number]} | null) {
  if (landmark?.point === (point ?? undefined)) return;
  landmark = point ? { point, frame: state.frame } : undefined;
  placeMarker(null);
  projectMarker();
}
const projectMarker = (): void => {
  if (film?.starterScene) return placeMarker(null);
  if (landmark && film) {
    placeMarker(landmark.frame === state.frame
      ? projectPoint(switches?.film ?? film, state.frame, landmark.point.world, currentSize()) : null);
    return;
  }
  if (!marker || !switches) return;
  placeMarker(marker.frame === state.frame
    ? projectPoint(switches.film, state.frame, marker.point.world, currentSize()) : null);
};

const syncSwitches = (): void => {
  if (!switches) return;
  for (const button of windowButtons) {
    button.disabled = switches.disabled;
    if (button.dataset.size === "4K") {
      const label = view?.liveLight ? "4K \u00b7 live light" : "4K";
      if (button.textContent !== label) button.textContent = label;
    }
    if (button.id === "use-shape") {
      button.hidden = !switches.previewing;
    } else {
      const active = button.dataset.size === switches.size || button.dataset.shape === switches.shape;
      button.setAttribute("aria-pressed", String(active));
      button.classList.toggle("btn-active", active);
    }
  }
  const status = [switches.message, shapeError].filter(Boolean).join(" ");
  if (shapeStatus && shapeStatus.textContent !== status) shapeStatus.textContent = status;
};

const mountWindowSwitches = (doc: FilmDoc): void => {
  if (cfg.engineKind !== "radix") return;
  let storage: Storage | null = null;
  try { storage = window.localStorage; } catch { /* The browser can block the getter. */ }
  switches = createSwitches(cfg.engineKind, doc, {
    storage, startSize: cfg.startSize ?? "1080p", view: () => view,
    unavailable: () => !state.ready || Boolean(fatalError) || scanReleasing || state.render.scanReleased
      || state.render.render.status === "running" || swapInFlight || switchingLook || pickingSpot || dropView.isPickArmed(),
    save: saveShape,
    remount: async () => {
      if (!switches || !view) throw new Error("The scan is not ready.");
      // Film events and render release wait for switches.idle() while the picker owns the view.
      swapWaitingForDraw = true;
      try {
        view.cancelPending?.();
        await currentDrawPromise?.catch(() => {});
        await view.idle?.();
        await remountPreview(switches.film);
      } catch (error) {
        saveSessionAndReload();
        throw error;
      } finally {
        swapWaitingForDraw = false;
        if (state.playing) scheduleRaf();
        else drainPendingExact();
      }
    },
    saved: savedFilm => {
      // The normal film event still updates notes, sound and timing. Keep the
      // mounted scan only if the saved engine inputs match the active preview.
      const before = view && film ? previewFilm(film, savedFilm.track.shape ?? "16:9").track : null;
      const inputs = (track: FilmDoc["track"]) => [track.scene, track.camera, track.size, track.film, track.fx];
      if (before && film?.walkKey === savedFilm.walkKey && JSON.stringify(inputs(before)) === JSON.stringify(inputs(savedFilm.track))) {
        rememberFilmKeys(savedFilm, state.bundleHash);
        savedShapeKey = savedFilm.engineKey;
      }
      renderView.setFilm(savedFilm);
    },
    changed: () => {
      syncSwitches();
      fitStage();
      projectMarker();
      renderFlagsStrip();
      renderView.setShapePreview(switches?.previewing ?? false);
      updateHud();
    },
  });
  const group = document.getElementById("window-switches");
  if (!group || !switches) return;
  if (!supportsRadixResize) {
    group.remove();
    return;
  }
  shapeStatus = document.getElementById("shape-status");
  windowButtons = Array.from(group.querySelectorAll("button"));
  for (const button of windowButtons) {
    button.addEventListener("click", () => {
      if (!switches || switches.disabled) return;
      shapeError = "";
      const operation = button.dataset.size ? switches.chooseSize(button.dataset.size as WindowSize)
        : button.dataset.shape ? switches.chooseShape(button.dataset.shape as Shape) : switches.useShape();
      void operation.catch(error => {
        shapeError = oneLineError(error);
        syncSwitches();
      });
    });
  }
  syncSwitches();
};
let notes: Note[] = [];
let requests: Request[] = [];
let newestStep: HistoryStep | null = null;
let softwareRenderer = false;
let lookMode: LookMode = "draft";
let fatalError: string | null = null;
let deviceStopped = false;
let estimate: PreviewFloor | null = null;
let mountedPose: PreviewFloor["pose"] | undefined;
const floorLine = document.getElementById("floor-notice");
let watchError: string | null = null;
let pendingWatchError: string | null = null;
let pendingOwnSave: { literal: string; expiresAt: number } | null = null;
let reloading = false;
let hasKeeper = false;
let eventSourceStarted = false;

const currentMode = (): Mode => (lookMode === "final" ? "final" : "meter");

const eventHistory: ChangeEvent[] = [];
let updateToastTimer: number | null = null;
let notesFetchSeq = 0;
let requestsFetchSeq = 0;
let historyFetchSeq = 0;

let canvasFrame = -1;
let renderVersion = 0;
let canvasRenderVersion = -1;
let requestedLiveFrame = -1;
let requestedLiveVersion = -1;
let drawInFlight = false;
let swapWaitingForDraw = false;
let currentDrawPromise: Promise<void> | null = null;
let drawingExact = false;
let pendingExact: PendingExact | null = null;
let rafId: number | null = null;
let fpsResetTimer: number | null = null;

const liveDraws: { at: number; totalMs: number }[] = [];

let hasSound = false;
let muted = false;
let audioBlocked = false;
let audioStarting = false;
let audioPlaySeq = 0;
let pendingAudioTime: number | null = null;
let lastAudioFrame: number | null = null;
let lastDriftCorrectionAt = -Infinity;

const recordEvent = (ev: ChangeEvent): void => {
  eventHistory.push(ev);
  while (eventHistory.length > MAX_EVENT_HISTORY) {
    eventHistory.shift();
  }
};

const showUpdateToast = (ms: number): void => {
  elUpdateStatus.textContent = `updated in ${ms} ms`;
  elUpdateStatus.hidden = false;
  if (updateToastTimer !== null) {
    window.clearTimeout(updateToastTimer);
  }
  updateToastTimer = window.setTimeout(() => {
    updateToastTimer = null;
    elUpdateStatus.hidden = true;
  }, UPDATE_TOAST_MS);
};

const renderFlagsStrip = (): void => {
  elFlagsStrip.textContent = "";
  const lines: string[] = film ? staleWarningLines(film.stale) : [];
  if (switches?.size === "720p") {
    lines.push("720p: check focus and sharpness at 1080p or 4K");
  } else if (cfg.res === "preview") {
    lines.push("640\u00d7360: do not judge focus or sharpness here");
  }
  if (film && film.project.engine === "playcanvas") {
    const drawnBy = view?.enginePath === "radix" ? "Radix" : "Spark";
    lines.push(`Drawn with ${drawnBy} here; the delivered picture comes from PlayCanvas`);
  }
  for (const text of lines) {
    const lineEl = document.createElement("div");
    lineEl.className = "flags-line";
    const advice = focusAdvice(text, !!film && !film.starterScene && !film.track.film && !!document.getElementById("btn-studio"));
    if (film && isExampleFocusWarning(window.location.search, film, text)) {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Focus is provisional on this example route. You can keep editing.";
      details.append(summary, advice);
      lineEl.append(details);
    } else {
      lineEl.textContent = advice;
    }
    elFlagsStrip.appendChild(lineEl);
  }
  elFlagsStrip.hidden = lines.length === 0;
};

const saveSessionAndReload = (event?: FilmChangeEvent): void => {
  if (reloading) return;
  if (event) timing?.decision(event, "reload");
  reloading = true;
  scanCache?.dispose();
  const tlInfo = timeline.info();
  const ps = player ? player.state() : null;
  const curFrame = player ? (state.playing ? player.tick() : ps!.frame) : state.frame;
  const saved: StoredSession = {
    frame: curFrame,
    loop: ps?.loop ? [ps.loop[0], ps.loop[1]] : state.loop ? [state.loop[0], state.loop[1]] : null,
    look: lookMode,
    background: cloneBackground(state.background),
    muted,
    zoom: tlInfo.zoom,
    offsetS: tlInfo.offsetS,
    wasPlaying: state.playing,
  };
  try {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(saved));
  } catch {
    // ignore storage errors
  }
  if (event) timing?.reload();
  const reload = () => window.location.reload();
  if (hasKeeper && view && canKeepTables(view, state.ready, fatalError)) {
    const outgoing = view;
    view = null;
    state.ready = false;
    cancelRaf();
    void keepAndReload(window, outgoing, reload);
  } else {
    reload();
  }
};

const pruneLiveDraws = (now: number): void => {
  while (liveDraws.length > 0 && now - liveDraws[0].at > TIMING_WINDOW_MS) {
    liveDraws.shift();
  }
};

const getFpsLive = (now = performance.now()): number => {
  pruneLiveDraws(now);
  return liveDraws.length;
};

const getTimings = (): LiveTimings => {
  const now = performance.now();
  pruneLiveDraws(now);
  const frames = liveDraws.length;
  const sortsPerSecond = view ? view.sortsPerSecond() : 0;
  if (frames === 0) {
    return { sortMs: 0, splatMs: 0, sensorMs: 0, imageMs: 0, totalMs: 0, frames: 0, sortsPerSecond };
  }
  let sum = 0;
  for (const d of liveDraws) {
    sum += d.totalMs;
  }
  return {
    sortMs: 0,
    splatMs: 0,
    sensorMs: 0,
    imageMs: 0,
    totalMs: sum / frames,
    frames,
    sortsPerSecond,
  };
};

const exactLabel = (status: ExactStatus): string => (status === "unsettled" ? "not settled" : status);

const isSoftwareRenderer = (v: View): boolean =>
  v.softwareGpu || /swiftshader|llvmpipe|software|basic render/i.test(v.gl);

const resolvedExactStatus = (raw: "exact" | "live" | "unsettled"): ExactStatus =>
  exactStatus(raw, softwareRenderer, view?.sharpening ?? false);

const SHARPENING_TITLE = "Reflections and view-dependent color are still loading. This is not the final picture.";

const oneLineError = (err: unknown): string => {
  if (deviceStopped || isGraphicsLoss(err)) return graphicsStopped;
  const raw = err instanceof Error ? err.message : String(err);
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^at\s/.test(line));
  return lines[0] ?? "unknown error";
};

const playheadTime = (frame: number): number => {
  if (!film || film.timeline.fps <= 0) return 0;
  return frame / film.timeline.fps;
};

const clampAudioTime = (seconds: number): number => {
  if (!elAudio || !Number.isFinite(seconds)) return 0;
  const clamped = Math.max(0, seconds);
  if (Number.isFinite(elAudio.duration) && elAudio.duration > 0) {
    return Math.min(elAudio.duration, clamped);
  }
  return clamped;
};

const setAudioTime = (seconds: number): void => {
  if (!hasSound || !elAudio) return;
  const target = clampAudioTime(seconds);
  if (elAudio.readyState < 1) {
    pendingAudioTime = target;
    return;
  }
  pendingAudioTime = null;
  try {
    elAudio.currentTime = target;
  } catch {
    pendingAudioTime = target;
  }
};

const isPlayheadInsideSound = (seconds: number): boolean => {
  if (!hasSound || !elAudio) return false;
  if (Number.isFinite(elAudio.duration) && elAudio.duration > 0) {
    return seconds < elAudio.duration - 0.05;
  }
  return true;
};

const updateSoundUi = (): void => {
  if (btnMute) {
    if (!hasSound) {
      btnMute.disabled = true;
      btnMute.textContent = "no sound file";
      btnMute.setAttribute("aria-label", "Mute");
      btnMute.setAttribute("aria-pressed", "false");
    } else {
      btnMute.disabled = !state.ready || fatalError !== null;
      const label = muted ? "Unmute" : "Mute";
      btnMute.textContent = label;
      btnMute.setAttribute("aria-label", label);
      btnMute.setAttribute("aria-pressed", String(muted));
    }
  }
  if (elSoundHint) {
    elSoundHint.hidden = !(hasSound && audioBlocked && state.playing);
  }
};

const startAudio = (frame: number): void => {
  if (!hasSound || !elAudio) return;
  const seq = ++audioPlaySeq;
  elAudio.muted = muted;
  lastDriftCorrectionAt = -Infinity;
  const target = playheadTime(frame);
  if (Number.isFinite(elAudio.duration) && elAudio.duration > 0 && target >= elAudio.duration) {
    setAudioTime(elAudio.duration);
    elAudio.pause();
    audioStarting = false;
    audioBlocked = false;
    updateSoundUi();
    return;
  }
  setAudioTime(target);
  audioStarting = true;
  try {
    const playResult = elAudio.play();
    if (playResult && typeof playResult.then === "function") {
      void playResult.then(
        () => {
          if (seq !== audioPlaySeq) return;
          audioStarting = false;
          audioBlocked = false;
          updateSoundUi();
        },
        () => {
          if (seq !== audioPlaySeq) return;
          audioStarting = false;
          audioBlocked = true;
          updateSoundUi();
        },
      );
    } else {
      audioStarting = false;
      audioBlocked = false;
      updateSoundUi();
    }
  } catch {
    audioStarting = false;
    audioBlocked = true;
    updateSoundUi();
  }
};

const stopAudio = (): void => {
  audioPlaySeq += 1;
  if (elAudio && !elAudio.paused) {
    elAudio.pause();
  }
  lastAudioFrame = null;
  lastDriftCorrectionAt = -Infinity;
  audioStarting = false;
  audioBlocked = false;
  updateSoundUi();
};

const syncAudioDuringPlay = (frame: number, loop: [number, number] | null): void => {
  if (!hasSound || !elAudio) return;
  const target = playheadTime(frame);
  const wrapped = loop !== null && lastAudioFrame !== null && frame < lastAudioFrame;
  lastAudioFrame = frame;

  if (wrapped) {
    lastDriftCorrectionAt = performance.now();
    if (isPlayheadInsideSound(target) && elAudio.paused && !audioBlocked && !audioStarting) {
      startAudio(frame);
    } else {
      setAudioTime(target);
    }
    return;
  }

  if (audioBlocked || !isPlayheadInsideSound(target)) return;
  if (elAudio.paused) {
    if (!audioStarting) {
      startAudio(frame);
    }
    return;
  }
  if (elAudio.seeking || elAudio.readyState < 3) return;
  const now = performance.now();
  if (now - lastDriftCorrectionAt < AUDIO_DRIFT_COOLDOWN_MS) return;
  if (Math.abs(elAudio.currentTime - target) > AUDIO_DRIFT_LIMIT_S) {
    lastDriftCorrectionAt = now;
    setAudioTime(target);
  }
};

const scheduleFpsReset = (): void => {
  if (fpsResetTimer !== null) {
    window.clearTimeout(fpsResetTimer);
  }
  fpsResetTimer = window.setTimeout(() => {
    fpsResetTimer = null;
    updateHud();
  }, TIMING_WINDOW_MS + 50);
};

const formatTitleLine = (f: FilmDoc): string => {
  if (f.move === "glide") {
    return f.glide && !f.starterScene
      ? `${f.project.name} \u00b7 glide ${f.glide.speed.toFixed(2)} m/s at ${f.glide.height.toFixed(2)} m`
      : `${f.project.name} \u00b7 glide`;
  }
  return `${f.project.name} \u00b7 walk`;
};

const updateHud = (): void => {
  const fpsNow = getFpsLive();
  state.fpsLive = fpsNow;
  if (state.playing && view?.enginePath === "radix") {
    state.exact = resolvedExactStatus(view.liveLight ? "live" : "exact");
  }

  if (elName && film) elName.textContent = formatTitleLine(film);
  if (elMove) elMove.textContent = "";
  if (elRes && switches) {
    const master = windowSizePx(switches.projectShape, "1080p");
    elRes.textContent = `${switches.projectShape} · shown at ${currentSize().join(" x ")} · final render ${master.join(" x ")}`;
    elRes.title = elRes.textContent;
  } else if (elRes) {
    const shown = `${cfg.size[0]} x ${cfg.size[1]} (${cfg.res})`;
    elRes.textContent =
      cfg.shape && cfg.master
        ? `${cfg.shape} · shown at ${shown} · final render ${cfg.master[0]} x ${cfg.master[1]}`
        : shown;
  }
  if (elTime) {
    const curS = playheadTime(state.frame);
    // Match the exported frame count. Motion simulation can end between frames.
    const durS = film && film.timeline.fps > 0 ? film.timeline.frames / film.timeline.fps : film?.timeline.durationS ?? 0;
    elTime.textContent = `${curS.toFixed(2)} / ${durS.toFixed(2)} s`;
  }
  if (elFrame) {
    const total = film ? film.timeline.frames : 0;
    elFrame.textContent = total > 0 ? `frame ${state.frame} / ${total}` : `frame ${state.frame}`;
  }
  if (elFps) {
    elFps.textContent = `${fpsNow} fps`;
  }
  if (elSorts) {
    if (view?.enginePath === "radix") {
      elSorts.textContent = "";
    } else {
      const sortsNow = view ? view.sortsPerSecond() : 0;
      elSorts.textContent = `${sortsNow} sorts/s`;
    }
  }
  if (elLoop) {
    elLoop.textContent = state.loop ? `loop ${state.loop[0]}-${state.loop[1]}` : "";
  }
  const provisional = !!film?.starterScene;
  if (floorLine) {
    floorLine.hidden = !provisional || !!fatalError;
    const text = floorNotice(!!mountedPose);
    if (floorLine.textContent !== text) floorLine.textContent = text;
  }
  if (elExact) {
    elExact.hidden = deviceStopped || provisional;
    if (elExact.hidden) {
      elExact.textContent = "";
      elExact.dataset.status = deviceStopped ? "lost" : "provisional";
    } else if (fatalError) {
      elExact.textContent = "error";
      elExact.dataset.status = "error";
    } else if (!state.ready) {
      elExact.textContent = "loading";
      elExact.dataset.status = "loading";
    } else if (!state.playing && drawingExact) {
      elExact.textContent = "drawing";
      elExact.dataset.status = "drawing";
    } else {
      elExact.textContent = exactLabel(state.exact);
      elExact.dataset.status = state.exact;
    }
    const title = elExact.dataset.status === "sharpening" ? SHARPENING_TITLE : "";
    if (elExact.title !== title) elExact.title = title;
  }
  const controlsReady = state.ready && fatalError === null;
  for (const btn of transportButtons) {
    if (btn) btn.disabled = !controlsReady;
  }
  if (btnPlay) {
    const playLabel = state.playing ? "Pause" : "Play";
    btnPlay.textContent = playLabel;
    btnPlay.setAttribute("aria-label", playLabel);
  }
  if (btnLoopClear) {
    btnLoopClear.disabled = !controlsReady || state.loop === null;
  }
  timeline.setPlayhead(state.frame);
  timeline.setLoop(state.loop);
  notesView.setPlayhead(state.frame);
  notesView.setReady(controlsReady);
  agentBar.setReady(controlsReady);
  syncDirectionPick(controlsReady);
  bgView.setReady(controlsReady);
  renderView.setReady(controlsReady && !switches?.busy);
  syncSwitches();
  projectMarker();
  dropView.updateMarkers(switches?.film ?? film, state.frame, currentSize());
  updateSoundUi();
  if (typeof updateStudio === "function") {
    const button = document.querySelector<HTMLButtonElement>("#btn-studio");
    if (button) button.disabled = !state.ready && !document.body.classList.contains("studio-open");
    if (film) updateStudio();
  }
};

const showError = (err: unknown): string => {
  if (isGraphicsLoss(err) || err === graphicsStopped) deviceStopped = true;
  if (deviceStopped) {
    elError?.classList.add("device-stopped");
    if (elStage) elStage.hidden = true;
  }
  const msg = oneLineError(err);
  fatalError = msg;
  state.error = msg;
  state.ready = false;
  state.playing = false;
  drawingExact = false;
  cancelRaf();
  stopAudio();
  failPendingExact(msg);
  elWatchError.hidden = true;
  if (elError) {
    elError.textContent = msg;
    elError.hidden = false;
  }
  updateHud();
  console.error("[review]", err);
  return msg;
};

const clearError = (): void => {
  if (deviceStopped) return;
  fatalError = null;
  state.error = watchError;
  if (elError) {
    elError.textContent = "";
    elError.hidden = true;
  }
};

const showWatchError = (message: string): void => {
  const msg = oneLineError(message);
  watchError = msg;
  state.error = fatalError ?? watchError;
  if (fatalError === null) {
    elWatchError.textContent = msg;
    elWatchError.hidden = false;
  }
  updateHud();
};

const clearWatchError = (): void => {
  watchError = null;
  state.error = fatalError;
  elWatchError.textContent = "";
  elWatchError.hidden = true;
  updateHud();
};

const cancelRaf = (): void => {
  if (rafId !== null) {
    window.cancelAnimationFrame(rafId);
    rafId = null;
  }
};

const cancelPendingExact = (): void => {
  if (!pendingExact) return;
  const resolvers = pendingExact.resolvers;
  pendingExact = null;
  for (const resolve of resolvers) {
    resolve();
  }
};

const failPendingExact = (msg: string): void => {
  if (!pendingExact) return;
  const rejectors = pendingExact.rejectors;
  pendingExact = null;
  const err = new Error(msg);
  for (const reject of rejectors) {
    reject(err);
  }
};

const drainPendingExact = (): void => {
  if (drawInFlight || swapWaitingForDraw || !pendingExact || state.playing || !view || fatalError) {
    return;
  }
  const job = pendingExact;
  pendingExact = null;
  void runExactDraw(job.frame, job.resolvers, job.rejectors);
};

const runExactDraw = async (
  target: number,
  resolvers: Array<() => void>,
  rejectors: Array<(err: Error) => void>,
): Promise<void> => {
  if (!view) {
    const err = new Error(fatalError ?? "review view is not ready");
    for (const reject of rejectors) reject(err);
    return;
  }
  drawInFlight = true;
  const drawVer = renderVersion;
  const run = (async () => {
    try {
      const exact = resolvedExactStatus(await view.drawExact(target, currentMode()));
      // The Library can defer the first draw until after the initial mount.
      if (state.ready) reportFirstFrame();
      canvasFrame = target;
      canvasRenderVersion = drawVer;
      if (!state.playing && !pendingExact) {
        drawingExact = false;
        state.frame = target;
        state.exact = exact;
        updateHud();
      }
      for (const resolve of resolvers) resolve();
    } catch (err) {
      const msg = showError(err);
      const error = new Error(msg);
      for (const reject of rejectors) reject(error);
    } finally {
      drawInFlight = false;
      currentDrawPromise = null;
      drainPendingExact();
    }
  })();
  currentDrawPromise = run;
  await run;
};

const requestExact = (target: number): Promise<void> => {
  if (drawInFlight || swapWaitingForDraw) {
    return new Promise<void>((resolve, reject) => {
      if (pendingExact) {
        pendingExact.frame = target;
        pendingExact.resolvers.push(resolve);
        pendingExact.rejectors.push(reject);
      } else {
        pendingExact = { frame: target, resolvers: [resolve], rejectors: [reject] };
      }
    });
  }
  return new Promise<void>((resolve, reject) => {
    const resolvers = pendingExact ? [...pendingExact.resolvers, resolve] : [resolve];
    const rejectors = pendingExact ? [...pendingExact.rejectors, reject] : [reject];
    pendingExact = null;
    void runExactDraw(target, resolvers, rejectors);
  });
};

const runRadixLiveTick = async (target: number, drawVer: number): Promise<void> => {
  if (!view || !view.drawLiveTick) return;
  const activeView = view;
  drawInFlight = true;
  const run = (async () => {
    try {
      const res = await activeView.drawLiveTick!(target, currentMode());
      if (!res.drawn) return;
      const t1 = performance.now();
      liveDraws.push({ at: t1, totalMs: res.ms });
      pruneLiveDraws(t1);
      canvasFrame = target;
      canvasRenderVersion = drawVer;
      if (!activeView.liveLight && !activeView.sharpening) timing?.open("exact-frame");
      if (state.playing) {
        updateHud();
      }
    } catch (err) {
      player?.pause();
      showError(err);
    } finally {
      drawInFlight = activeView.isBusy ? activeView.isBusy() : false;
      if (!drawInFlight) {
        currentDrawPromise = null;
        drainPendingExact();
      }
    }
  })();
  currentDrawPromise = activeView.idle ? activeView.idle() : run;
  await run;
};

const runLiveDraw = async (target: number): Promise<void> => {
  if (!view) return;
  drawInFlight = true;
  const drawVer = renderVersion;
  const t0 = performance.now();
  const run = (async () => {
    try {
      await view.drawLive(target, currentMode());
      const t1 = performance.now();
      liveDraws.push({ at: t1, totalMs: t1 - t0 });
      pruneLiveDraws(t1);
      canvasFrame = target;
      canvasRenderVersion = drawVer;
      const sortErr = view.sortError();
      if (sortErr) {
        player?.pause();
        showError(sortErr);
        return;
      }
      if (state.playing) {
        state.exact = "live";
        updateHud();
      }
    } catch (err) {
      player?.pause();
      showError(err);
    } finally {
      drawInFlight = false;
      currentDrawPromise = null;
      drainPendingExact();
    }
  })();
  currentDrawPromise = run;
  await run;
};

const scheduleRaf = (): void => {
  if (rafId !== null) return;
  rafId = window.requestAnimationFrame(onAnimationFrame);
};

const onAnimationFrame = (): void => {
  rafId = null;
  if (!state.ready || fatalError || !player || !view || !film || !state.playing) {
    return;
  }
  const sortErr = view.sortError();
  if (sortErr) {
    player.pause();
    showError(sortErr);
    return;
  }
  const f = player.tick();
  const ps = player.state();
  if (!ps.playing) {
    state.playing = false;
    state.frame = f;
    state.loop = ps.loop;
    drawingExact = true;
    state.exact = "live";
    stopAudio();
    updateHud();
    scheduleFpsReset();
    void requestExact(f).catch((err) => {
      showError(err);
    });
    return;
  }

  state.frame = f;
  state.loop = ps.loop;
  syncAudioDuringPlay(f, ps.loop);
  updateHud();

  if (view.enginePath === "radix") {
    if (
      !swapWaitingForDraw &&
      (f !== requestedLiveFrame || requestedLiveVersion !== renderVersion)
    ) {
      requestedLiveFrame = f;
      requestedLiveVersion = renderVersion;
      void runRadixLiveTick(f, renderVersion);
    }
  } else if (
    !drawInFlight &&
    !swapWaitingForDraw &&
    (f !== canvasFrame || canvasRenderVersion !== renderVersion)
  ) {
    void runLiveDraw(f);
  }
  scheduleRaf();
};

const requireReady = (): { film: FilmDoc; view: View; player: Player } => {
  if (fatalError) {
    throw new Error(fatalError);
  }
  if (!state.ready || !film || !view || !player) {
    throw new Error("review view is not ready");
  }
  return { film, view, player };
};

const startPlay = (rewindIfEnded: boolean): void => {
  const ready = requireReady();
  elReloadNotice.hidden = true;
  if (state.playing) return;
  if (fpsResetTimer !== null) {
    window.clearTimeout(fpsResetTimer);
    fpsResetTimer = null;
  }
  if (rewindIfEnded) {
    const cur = ready.player.state();
    const maxFrame = Math.max(0, ready.film.track.frames.length - 1);
    if (!cur.loop && maxFrame > 0 && cur.frame >= maxFrame) {
      ready.player.seek(0);
    }
  }
  cancelPendingExact();
  requestedLiveFrame = -1;
  requestedLiveVersion = -1;
  drawingExact = false;
  ready.player.play();
  const ps = ready.player.state();
  state.playing = ps.playing;
  state.frame = ps.frame;
  state.loop = ps.loop;
  state.exact = "live";
  lastAudioFrame = ps.frame;
  startAudio(ps.frame);
  updateHud();
  scheduleRaf();
};

const pausePlayback = async (): Promise<void> => {
  const ready = requireReady();
  cancelRaf();
  ready.view.cancelPending?.();
  requestedLiveFrame = -1;
  requestedLiveVersion = -1;
  ready.player.pause();
  const ps = ready.player.state();
  state.playing = false;
  state.frame = ps.frame;
  state.loop = ps.loop;
  stopAudio();
  updateHud();
  scheduleFpsReset();
  const settledStatus: ExactStatus = softwareRenderer ? "close" : "exact";
  if (
    !drawInFlight &&
    !pendingExact &&
    !ready.view.liveLight &&
    !switches?.busy &&
    canvasFrame === ps.frame &&
    canvasRenderVersion === renderVersion &&
    state.exact === settledStatus
  ) {
    drawingExact = false;
    updateHud();
    return;
  }
  drawingExact = true;
  state.exact = "live";
  updateHud();
  await requestExact(ps.frame);
};

const seekTo = async (frame: number): Promise<void> => {
  const ready = requireReady();
  if (!Number.isFinite(frame)) {
    throw new Error(`invalid frame: ${String(frame)}`);
  }
  const maxFrame = Math.max(0, ready.film.track.frames.length - 1);
  const target = Math.max(0, Math.min(maxFrame, Math.round(frame)));
  ready.player.seek(target);
  const ps = ready.player.state();
  state.frame = ps.frame;
  state.loop = ps.loop;
  lastAudioFrame = ps.frame;
  if (hasSound && elAudio) {
    const targetS = playheadTime(ps.frame);
    if (state.playing && isPlayheadInsideSound(targetS) && elAudio.paused && !audioBlocked && !audioStarting) {
      startAudio(ps.frame);
    } else {
      setAudioTime(targetS);
    }
  }
  if (!state.playing) {
    drawingExact = true;
    state.exact = "live";
    updateHud();
    await requestExact(ps.frame);
  } else {
    updateHud();
  }
};

const setLoopRange = (a: number, b: number): void => {
  const ready = requireReady();
  const prevFrame = ready.player.state().frame;
  ready.player.setLoop(a, b);
  const ps = ready.player.state();
  state.loop = ps.loop;
  state.frame = ps.frame;
  if (state.playing && ps.frame !== prevFrame && hasSound && elAudio) {
    lastAudioFrame = ps.frame;
    const targetS = playheadTime(ps.frame);
    if (isPlayheadInsideSound(targetS) && elAudio.paused && !audioBlocked && !audioStarting) {
      startAudio(ps.frame);
    } else {
      setAudioTime(targetS);
    }
  }
  updateHud();
};

const clearLoopRange = (): void => {
  const ready = requireReady();
  ready.player.clearLoop();
  const ps = ready.player.state();
  state.loop = ps.loop;
  updateHud();
};

const setLoopInAtPlayhead = (): void => {
  const ready = requireReady();
  const cur = ready.player.tick();
  const ps = ready.player.state();
  const maxFrame = Math.max(0, ready.film.track.frames.length - 1);
  const end = ps.loop ? ps.loop[1] : maxFrame;
  setLoopRange(cur, end);
};

const setLoopOutAtPlayhead = (): void => {
  const ready = requireReady();
  const cur = ready.player.tick();
  const ps = ready.player.state();
  const start = ps.loop ? ps.loop[0] : 0;
  setLoopRange(start, cur);
};

const stepFrames = (delta: number): void => {
  if (!state.ready || !player || !film) return;
  const cur = state.playing ? player.tick() : player.state().frame;
  void seekTo(cur + delta).catch((err) => {
    showError(err);
  });
};

const isColorInput = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement && target.type === "color";

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
};

const retryBlockedAudio = (): void => {
  if (!audioBlocked || !hasSound || !state.playing || !player) return;
  startAudio(player.tick());
};

const syncNotes = (nextNotes: Note[]): void => {
  notes = nextNotes;
  timeline.setNotes(notes);
  notesView.setNotes(notes);
};

const syncRequests = (nextRequests: Request[]): void => {
  requests = nextRequests;
  const previews = draftPreviews(film);
  timeline.setDrafts(requests, previews);
  dropView.setRequests(requests, film);
  agentBar.setRequests(requests);
  dropView.updateMarkers(switches?.film ?? film, state.frame, currentSize());
};

const syncHistory = (steps: HistoryStep[]): void => {
  newestStep = steps[0] ?? null;
  agentBar.setNewestStep(newestStep);
};

const refreshRequestsFromServer = async (): Promise<void> => {
  const seq = ++requestsFetchSeq;
  try {
    const next = await fetchRequests();
    if (seq !== requestsFetchSeq) return;
    syncRequests(next);
  } catch {
    // keep existing requests if a transient fetch fails
  }
};

const refreshHistoryFromServer = async (): Promise<void> => {
  const seq = ++historyFetchSeq;
  try {
    const steps = await fetchHistory(1);
    if (seq !== historyFetchSeq) return;
    syncHistory(steps);
  } catch {
    // keep existing undo label if a transient fetch fails
  }
};

const ensureExactFrame = async (targetFrame: number): Promise<void> => {
  if (state.playing) {
    await pausePlayback();
  }
  if (pendingExact) {
    await new Promise<void>((resolve, reject) => {
      pendingExact!.resolvers.push(resolve);
      pendingExact!.rejectors.push(reject);
    });
  }
  if (canvasFrame !== targetFrame || canvasRenderVersion !== renderVersion) {
    await seekTo(targetFrame);
  }
};

const redrawCurrentFrame = async (): Promise<void> => {
  if (!state.ready || fatalError !== null || !view || !player || !film) return;
  canvasFrame = -1;
  requestedLiveFrame = -1;
  requestedLiveVersion = -1;
  if (state.playing) {
    updateHud();
    scheduleRaf();
    return;
  }
  drawingExact = true;
  state.exact = "live";
  updateHud();
  await requestExact(state.frame);
};

const applyBackground = async (
  bg: Background | null,
  kind: BackgroundUpdateKind,
): Promise<void> => {
  const ready = requireReady();
  const parsed = parseBackground(bg);
  if (parsed === undefined) {
    throw new Error("invalid background");
  }
  if (!switches?.look) await ready.view.setBackground(parsed);
  state.background = cloneBackground(parsed);
  bgView.setBackground(state.background, kind);
  bgView.setStatus(null);
  renderVersion += 1;
  await redrawCurrentFrame();
};

const applyLook = async (nextLook: LookMode): Promise<void> => {
  requireReady();
  if (nextLook === lookMode) return;
  lookMode = nextLook;
  bgView.setLook(lookMode);
  renderVersion += 1;
  await redrawCurrentFrame();
};

const canDrawSky = (doc: FilmDoc): boolean => doc.supports.sky ?? doc.supports.background;
const drawableBackground = (doc: FilmDoc, bg: Background | null) =>
  bg !== null && "sky" in bg && !canDrawSky(doc) ? null : bg;

const useBackgroundForFilm = async (): Promise<void> => {
  const ready = requireReady();
  if (!ready.film.supports.background) {
    bgView.setStatus(canDrawSky(ready.film) ? NO_BACKGROUND_LINE_REASON : FLAT_ONLY_REASON, "error");
    return;
  }
  const bg = cloneBackground(state.background);
  const expectedLiteral = literalOf(bg);
  pendingOwnSave = {
    literal: expectedLiteral,
    expiresAt: performance.now() + OWN_SAVE_WINDOW_MS,
  };
  bgView.setSaving(true);
  try {
    await saveBackground(bg);
    bgView.setStatus(SAVED_BACKGROUND_MSG, "ok");
  } catch (err) {
    if (pendingOwnSave?.literal === expectedLiteral) {
      pendingOwnSave = null;
    }
    bgView.setStatus(oneLineError(err), "error");
  } finally {
    bgView.setSaving(false);
  }
};

const noteCurrentBackground = async (): Promise<void> => {
  requireReady();
  bgView.setNoting(true);
  try {
    if (state.playing) {
      await pausePlayback();
    }
    if (pendingExact) {
      await new Promise<void>((resolve, reject) => {
        pendingExact!.resolvers.push(resolve);
        pendingExact!.rejectors.push(reject);
      });
    }
    const bg = cloneBackground(state.background);
    const text = `background: ${literalOf(bg)}`;
    const created = await saveNoteAtFrame(state.frame, text, null, bg);
    notesView.focusNote(created.id);
  } catch (err) {
    bgView.setStatus(oneLineError(err), "error");
  } finally {
    bgView.setNoting(false);
  }
};

const bgView: BackgroundView = createBackgroundView(elBgControls, {
  onBackground: (bg, kind) => {
    if (!state.ready || fatalError !== null) return;
    retryBlockedAudio();
    void applyBackground(bg, kind).catch((err) => {
      bgView.setStatus(oneLineError(err), "error");
    });
  },
  onLook: (nextLook) => {
    if (!state.ready || fatalError !== null) return;
    retryBlockedAudio();
    void applyLook(nextLook).catch((err) => {
      showError(err);
    });
  },
  onUseForFilm: () => {
    if (!state.ready || fatalError !== null) return;
    retryBlockedAudio();
    void useBackgroundForFilm();
  },
  onNoteBackground: () => {
    if (!state.ready || fatalError !== null) return;
    retryBlockedAudio();
    void noteCurrentBackground();
  },
});

const saveNoteAtFrame = async (
  frame: number,
  text: string,
  point: NotePoint | null,
  background: Background | null = null,
): Promise<Note> => {
  // Wait first: the playhead can move meanwhile, and the thumbnail must show the note's own frame.
  await requireReady().view.complete?.();
  await ensureExactFrame(frame);
  const readyForThumb = requireReady();
  const dataUrl = await readyForThumb.view.canvasThumbJpeg(320);
  const ready = requireReady();
  const settledFrame = state.frame;
  const base = noteAt(ready.film, settledFrame);
  const validPoint = base.frame === frame && !ready.film.starterScene ? point : null;
  const newNote: NewNote = {
    ...base,
    ...(ready.film.starterScene && { provisional: true }),
    text,
    point: validPoint,
    background: cloneBackground(background),
  };
  const match = /^data:image\/jpeg;base64,(.+)$/i.exec(dataUrl);
  const thumb = match ? match[1] : undefined;
  const created = await createNote(newNote, thumb);
  syncNotes([...notes.filter((n) => n.id !== created.id), created].sort((a, b) => a.id - b.id));
  return created;
};

const openNoteEditor = (): void => {
  if (!state.ready || !film || !player) return;
  if (state.playing) {
    void pausePlayback().catch((err) => {
      showError(err);
    });
  }
  notesView.openEditor(state.frame);
};

const syncPickArmedClass = (): void => {
  if (typeof studioPick === "function" && (directionPicking || notesView.isPickArmed() || dropView.isPickArmed())) studioPick=undefined;
  elStage?.classList.toggle("stage-pick-armed", typeof studioPick === "function" || directionPicking || notesView.isPickArmed() || dropView.isPickArmed());
  syncSwitches();
};

const pickSpotAt = async (frame: number, px: number, py: number): Promise<PickResult | null> => {
  const ready = requireReady();
  if (ready.film.starterScene) throw Error("Calibrate before marking a measured spot.");
  pickingSpot = true;
  syncSwitches();
  try {
    await ensureExactFrame(frame);
    return await ready.view.pick(state.frame, px, py);
  } catch (error) {
    if (deviceStopped || isGraphicsLoss(error)) throw Error(showError(error));
    throw error;
  } finally {
    pickingSpot = false;
    syncSwitches();
  }
};

const notesView: NotesView = createNotesView(elNotes, {
  onRequestOpen: () => {
    openNoteEditor();
  },
  onSeek: (frame, point) => {
    if (switches) {
      marker = point ? { point, frame } : null;
      if (!marker) placeMarker(null);
    }
    if (!state.ready || !film) return;
    retryBlockedAudio();
    void seekTo(frame).catch((err) => {
      showError(err);
    });
  },
  onPick: pickSpotAt,
  onSave: async (frame, text, point) => {
    await saveNoteAtFrame(frame, text, point);
  },
  onReopen: async (id) => {
    const updated = await patchNote(id, { status: "open" });
    syncNotes(notes.map((n) => (n.id === id ? updated : n)));
  },
  onDelete: async (id) => {
    await removeNote(id);
    syncNotes(notes.filter((n) => n.id !== id));
  },
  onArmPickChange: (armed) => {
    if (armed) dropView.cancelPick();
    syncPickArmedClass();
  },
  onSpotMarkerChange: (pixel, point, frame) => {
    marker = switches && point && frame !== undefined ? { point, frame } : null;
    if (marker) projectMarker();
    else placeMarker(pixel);
  },
});

const commitDrop: typeof createDraft = (draft) => {
  if (!timing) return createDraft(draft);
  const cancel = timing.post();
  return createDraft(draft).catch(err => { cancel(); throw err; });
};

const dropView: DropView = createDropView(
  {
    stage: elStage ?? document.body,
    promptHost: elDropPrompt,
    menuHost: elDraftMenu,
  },
  {
    onPick: pickSpotAt,
    onCommitDraft: async (draft) => {
      const created = await commitDrop(draft);
      await refreshRequestsFromServer();
      agentBar.setStatus(`${draft.item?.name ?? created.id} draft added`, "ok");
      return created;
    },
    onDeleteDraft: async (id) => {
      try {
        await deleteDraft(id);
      } finally {
        await refreshRequestsFromServer();
      }
    },
    onWithdrawRequest: async (id) => {
      try {
        await withdrawRequest(id);
      } finally {
        await refreshRequestsFromServer();
      }
    },
    onGiveBackRequest: async (id) => {
      try {
        await giveBackRequest(id);
      } finally {
        await refreshRequestsFromServer();
      }
    },
    onPickArmedChange: (armed) => {
      if (armed) notesView.disarmPick();
      syncPickArmedClass();
    },
    onPendingChange: (pending) => {
      timeline.setPendingDraft(pending);
    },
    onCloseSelection: () => {
      timeline.setSelected(null);
      showInspector(null);
      dropView.updateMarkers(switches?.film ?? film, state.frame, currentSize());
    },
  },
);

const agentBar: AgentBar = createAgentBar(elAgentBar, {
  direction: {
    current: () => ({
      film, frame: state.frame, loop: state.loop, selected: selectedBlock,
      point: marker?.frame === state.frame && marker.directionFilm === film ? marker.point : null,
      look: switches?.look ?? null,
    }),
    pause: async () => { if (state.playing) await pausePlayback(); },
    show: async frame => {
      if (state.playing) await pausePlayback();
      await seekTo(frame);
    },
    still: async frame => {
      const current = requireReady();
      await current.view.complete?.();
      await ensureExactFrame(frame);
      const jpeg = await current.view.canvasThumbJpeg(720);
      if (state.frame !== frame || film !== current.film) throw new Error("Frame changed. Check the playhead and try again.");
      return jpeg;
    },
    refresh: refreshRequestsFromServer,
  },
  onAtLine: async (raw) => {
    const ready = requireReady();
    const entries = library.getEntries().length > 0 ? library.getEntries() : await library.loadEntries();
    const base = noteAt(ready.film, state.frame);
    const stops = stopsFromFilm(ready.film);
    const built = draftFromAtLine(raw, entries, base.t, base.frame, stops, base.where, base.active);
    if (!built) return;
    if (built.needsPoint && built.entry) {
      if (state.playing) {
        await pausePlayback();
      }
      dropView.startPointPick(built.draft, built.entry, { commitOnCancel: true });
      return "picking";
    }
    await createDraft(built.draft);
    await refreshRequestsFromServer();
  },
  onSubmit: async () => {
    await submitRequests();
    await refreshRequestsFromServer();
  },
  onUndo: async (stepId) => {
    try {
      const res = await undoStep(stepId);
      ownChain = null; // undo restores the exact bytes, so an old film's versions would match again
      switches?.clearReleases();
      await Promise.all([refreshHistoryFromServer(), refreshRequestsFromServer()]);
      return { ok: true, note: res.note };
    } catch (err) {
      if (err instanceof ApiV1Error && err.status === 409) {
        await refreshHistoryFromServer();
        return { ok: false, message: err.message };
      }
      throw err;
    }
  },
});

/** The timeline block an agent's seek names, or null when this film has no such block (a draft block is built from its request). */
const segmentFor = (ref: EntryRef | { draftId: number }): Segment | null => {
  if ("draftId" in ref) {
    const r = requests.find((x) => x.kind === "draft" && x.id === `d${ref.draftId}`);
    return r ? { t0: r.t, t1: r.t, label: r.item?.name ?? "draft", draftId: ref.draftId } : null;
  }
  if (!film) return null;
  for (const row of film.timeline.rows) {
    if (row.kind !== "segments") continue;
    for (const seg of row.segments) {
      const r = seg.ref;
      if (!r || r.list !== ref.list || !("index" in r) || !("index" in ref) || r.index !== ref.index) continue;
      if (r.list === "GFX" && ref.list === "GFX" && r.name !== ref.name) continue;
      return seg;
    }
  }
  return null;
};

/** The agent asked the window to jump: move the playhead and highlight the block it named. */
const applySeekEvent = async (ev: Extract<ChangeEvent, { type: "seek" }>): Promise<void> => {
  if (!state.ready || !film) return;
  const fps = film.timeline.fps > 0 ? film.timeline.fps : 30;
  if (state.playing) await pausePlayback();
  await seekTo(Math.round(ev.t * fps));
  const seg = ev.highlight ? segmentFor(ev.highlight) : null;
  timeline.setSelected(seg);
  dropView.selectDraft(seg && seg.draftId !== undefined && seg.draftId >= 0 ? seg.draftId : null);
  showInspector(seg);
  dropView.updateMarkers(switches?.film ?? film, state.frame, currentSize());
  if (ev.highlight && !seg) agentBar.setStatus("The agent pointed at a block this film does not have.", "note");
};

/** The agent asked for a still: draw the frame at `t` (the playhead when null) and send the live canvas back as a JPEG. */
const answerStillEvent = async (ev: Extract<ChangeEvent, { type: "still" }>): Promise<void> => {
  const reply = async (answer: Parameters<typeof answerStill>[1]): Promise<void> => {
    try {
      await answerStill(ev.id, answer);
    } catch (err) {
      // 404: the server gave up on this still already. Anything else is told to the server so the agent hears why.
      if (err instanceof ApiV1Error && err.status === 404) return;
      if ("error" in answer) return;
      try {
        await answerStill(ev.id, { error: `the still could not be sent: ${oneLineError(err)}` });
      } catch {
        // the server cannot be reached; it will time the still out
      }
    }
  };
  try {
    if (!state.ready || !film || !view || fatalError !== null) throw new Error("the preview is not ready yet; wait for it to load");
    await view.complete?.();
    const fps = film.timeline.fps > 0 ? film.timeline.fps : 30;
    const before = state.frame;
    const maxFrame = Math.max(0, film.track.frames.length - 1);
    const frame = ev.t === null ? before : Math.max(0, Math.min(maxFrame, Math.round(ev.t * fps)));
    if (frame !== before) {
      if (state.playing) await pausePlayback();
      await seekTo(frame);
    }
    if (pendingExact) {
      await new Promise<void>((resolve, reject) => {
        pendingExact!.resolvers.push(resolve);
        pendingExact!.rejectors.push(reject);
      });
    }
    const provisional = film.starterScene;
    const url = await view.canvasJpeg();
    const comma = url.indexOf(",");
    if (!url.startsWith("data:image/jpeg") || comma < 0) throw new Error("the preview could not make a JPEG");
    const at = playheadTime(state.frame);
    // The id, not the name: the caption reaches an agent, and a look file can come from someone else.
    const look = switches?.look;
    await reply({ jpeg: url.slice(comma + 1), t: at, ...(look && { look }), ...(provisional && { provisional }) });
    // the page goes back to where the user had it
    if (frame !== before && state.ready) await seekTo(before);
  } catch (err) {
    await reply({ error: oneLineError(err) });
  }
};

let agentPollTimer: number | null = null;
const refreshAgentStatus = async (): Promise<void> => {
  try {
    agentBar.setConnection(await fetchAgentStatus());
  } catch {
    agentBar.setConnection({ connected: false, push: false, offline: true });
  }
};

const handleLibraryDrop = async (_row: string, t: number, data: LibraryDragData): Promise<void> => {
  if (!state.ready || !film || !view || !player) return;
  const entries = library.getEntries().length > 0 ? library.getEntries() : await library.loadEntries();
  const entry = entries.find((e) => e.group === data.group && e.id === data.id);
  if (!entry || (entry.group !== "Effects" && entry.group !== "Graphics")) return;

  const dropEntry: DropLibraryEntry = {
    group: entry.group,
    id: entry.id,
    name: data.mode ? `${entry.name}: ${data.mode}` : entry.name,
    example: data.example ?? entry.example,
    settings: entry.settings,
  };
  const fps = film.timeline.fps > 0 ? film.timeline.fps : 30;
  const maxFrame = Math.max(0, film.track.frames.length - 1);
  const clampedT = Math.max(0, Math.min(film.timeline.durationS, t));
  const frame = Math.max(0, Math.min(maxFrame, Math.round(clampedT * fps)));
  const base = noteAt(film, frame);
  const stops = stopsFromFilm(film);
  const draft = draftFromDrop(dropEntry, clampedT, frame, stops, base.where, base.active);

  if (needsPoint(dropEntry, draft.cue)) {
    if (state.playing) {
      await pausePlayback();
    }
    if (frame !== state.frame) {
      await seekTo(frame);
    }
    dropView.startPointPick(draft, dropEntry);
    return;
  }

  try {
    await commitDrop(draft);
    await refreshRequestsFromServer();
    agentBar.setStatus(`${dropEntry.name} draft added`, "ok");
  } catch (err) {
    agentBar.setStatus(oneLineError(err), "error");
  }
};

// Historical note markers can predate a survey. Attach a world point only after an explicit
// pick against the mounted, current scan. Both landmark and direction picks use this check.
async function pickCurrentPoint(clientX: number, clientY: number): Promise<PickResult | null> {
  const current = requireReady();
  if (switches?.busy || pickingSpot || reloading || swapInFlight || watchError ||
      notesView.isPickArmed() || dropView.isPickArmed()) {
    throw new Error("Finish the current pick or update before marking a place.");
  }
  const rect = current.view.canvas.getBoundingClientRect();
  if (clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom) return null;
  const [w, h] = currentSize();
  const frame = state.frame;
  const hit = await pickSpotAt(frame, (clientX - rect.left) * w / rect.width, (clientY - rect.top) * h / rect.height);
  const [versions, stamps] = await Promise.all([fetchVersions(), fetchScanStamps()]);
  if (Object.keys(mountedStamps).length === 0 ||
      Object.entries(mountedStamps).some(([name, stamp]) => stamps[name] !== stamp)) {
    throw new Error("The scan changed. Reload Review and check the calibration before marking a point.");
  }
  if (film !== current.film || state.frame !== frame || reloading || swapInFlight || watchError ||
      versions["src/scene.json"] !== film.sourceVersions?.["src/scene.json"] ||
      versions["src/blocking.ts"] !== film.sourceVersions?.["src/blocking.ts"]) {
    throw new Error("The view changed. Mark this place again on the updated picture.");
  }
  return hit;
}

bindProgress({
  preview: () => fatalError || watchError ? "failed" : state.ready && view ? "ready" : "loading",
  pick: pickCurrentPoint,
  markPoint: markLandmark,
});

const directionPick = document.createElement("button");
directionPick.className = "btn direction-pick";
directionPick.title = "Attach a visible surface to your direction at the playhead";
directionPick.type = "button";
elAgentBar.querySelector(".agent-bar-at-wrap")?.prepend(directionPick);
const here = elAgentBar.querySelector<HTMLButtonElement>(".direction-here");
function syncDirectionPick(enabled: boolean) {
  if (notesView.isPickArmed() || dropView.isPickArmed() || !enabled) directionPicking = false;
  directionPick.disabled = !!film?.starterScene || !enabled || !switches || notesView.isPickArmed() || dropView.isPickArmed() || pickingSpot;
  const label = directionPicking ? "Cancel pick" : marker?.directionFilm === film && marker?.frame === state.frame ? "Clear pin" : "Pick point";
  if (directionPick.textContent !== label) directionPick.textContent = label;
  directionPick.setAttribute("aria-pressed", String(directionPicking));
}
directionPick.onclick = () => {
  if (marker?.directionFilm === film && marker?.frame === state.frame) {
    marker = null;
    placeMarker(null);
    here?.click();
  } else {
    directionPicking = !directionPicking;
    if (directionPicking && state.playing) void pausePlayback().catch(showError);
    agentBar.setStatus(directionPicking ? "Click the picture to pin this direction." : null);
  }
  syncPickArmedClass();
  syncDirectionPick(state.ready);
};
elStage?.addEventListener("click", async e => {
  if (studioPick) {
    e.stopImmediatePropagation();
    const cb = studioPick;
    try {
      const hit = await pickCurrentPoint(e.clientX,e.clientY);
      if (!hit) throw Error("No surface here. Try a visible subject.");
      if (cb === studioPick) {
        studioPick = undefined;
        syncPickArmedClass();
        cb(hit.world);
      }
    } catch (e) { agentBar.setStatus(oneLineError(e),"error"); }
    return;
  }
  if (!directionPicking || !film) return;
  e.stopImmediatePropagation();
  try {
    const hit = await pickCurrentPoint(e.clientX, e.clientY);
    if (!directionPicking) return;
    if (!hit) throw Error("No surface here. Try another point in the picture.");
    marker = { frame: state.frame, point: { world: hit.world, u:hit.u, v:hit.v, y:hit.y, dist:hit.dist }, directionFilm: film };
    projectMarker();
    directionPicking = false;
    agentBar.setStatus(null);
    here?.click();
  } catch (err) {
    agentBar.setStatus(oneLineError(err), "error");
  } finally {
    syncPickArmedClass();
    syncDirectionPick(state.ready);
  }
}, true);

elStage?.addEventListener("click", (e) => {
  if ((!notesView.isPickArmed() && !dropView.isPickArmed()) || !view || switches?.busy) return;
  const rect = view.canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const [w, h] = currentSize();
  const px = Math.max(0, Math.min(w, ((e.clientX - rect.left) / rect.width) * w));
  const py = Math.max(0, Math.min(h, ((e.clientY - rect.top) / rect.height) * h));
  if (dropView.isPickArmed()) {
    dropView.handleCanvasClick(px, py);
    return;
  }
  notesView.handleCanvasClick(px, py);
});

const hasLibraryDrag = (e: DragEvent): boolean =>
  Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes(LIBRARY_DRAG_MIME));

elStageWrap?.addEventListener("dragover", (e) => {
  if (!state.ready || !film || !hasLibraryDrag(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  elStageWrap.classList.add("stage-drop-active");
});

elStageWrap?.addEventListener("dragleave", (e) => {
  if (e.relatedTarget instanceof Node && elStageWrap.contains(e.relatedTarget)) return;
  elStageWrap.classList.remove("stage-drop-active");
});

elStageWrap?.addEventListener("drop", (e) => {
  elStageWrap.classList.remove("stage-drop-active");
  if (!state.ready || !film || !e.dataTransfer) return;
  const data = parseLibraryDragData(e.dataTransfer.getData(LIBRARY_DRAG_MIME));
  if (!data) return;
  e.preventDefault();
  const row = data.group === "Graphics" ? "graphics" : "effects";
  void handleLibraryDrop(row, playheadTime(state.frame), data).catch((err) => {
    agentBar.setStatus(oneLineError(err), "error");
  });
});

// ---- the inspector: edits the selected block, retimes it, deletes it ----
let filmVersions: Versions | null = null;
let selectedBlock: Segment | null = null;

/** A film file changed only in its bytes (a comment): the film is the same but its sourceVersions moved. Refresh just those. */
const refreshFilmVersions = async (): Promise<void> => {
  try {
    const next = await fetchFilm();
    // Only the same film may take the new versions: if an entry moved, the pending film swap brings them with it.
    if (film && next.sourceVersions && sameFilm(film, next)) {
      film.sourceVersions = next.sourceVersions; // in place: the view holds this object
      ownChain = chainAfterFilm(ownChain, film);
    }
  } catch {
    // the next edit answers 409 and reloads
  }
};

const refreshVersions = async (): Promise<void> => {
  try {
    filmVersions = await fetchVersions();
  } catch {
    // the next edit answers 409 and reloads
  }
};

const draftRequestFor = (seg: Segment): Request | undefined =>
  seg.draftId !== undefined ? requests.find((r) => r.kind === "draft" && r.id === `d${seg.draftId}`) : undefined;

const showInspector = (seg: Segment | null): void => {
  selectedBlock = seg;
  if (!film) return;
  inspector.show(seg, film, library.getEntries(), requests);
};

/** After a film swap the selected block has new numbers: find it again, or let go of it. */
const reselectAfterFilmChange = (nextFilm: FilmDoc): void => {
  const was = selectedBlock;
  if (!was) return;
  if (was.draftId !== undefined) {
    showInspector(was);
    return;
  }
  let found: Segment | null = null;
  for (const row of nextFilm.timeline.rows) {
    if (row.kind !== "segments") continue;
    for (const seg of row.segments) {
      const a = seg.ref;
      const b = was.ref;
      if (!a || !b || a.list !== b.list || seg.fxIndex !== was.fxIndex || seg.label !== was.label) continue;
      if (("index" in a ? a.index : -1) !== ("index" in b ? b.index : -1)) continue;
      found = seg;
    }
  }
  timeline.setSelected(found);
  showInspector(found);
};

/** Hands a refused change to the agent as a draft carrying the user's words (spec section 6.3). */
const sendChangeToAgent = async (text: string, seg: Segment): Promise<void> => {
  const ready = requireReady();
  const fps = ready.film.timeline.fps > 0 ? ready.film.timeline.fps : 30;
  const frame = Math.max(0, Math.min(ready.film.track.frames.length - 1, Math.round(seg.t0 * fps)));
  const base = noteAt(ready.film, frame);
  let item: { group: "Effects" | "Graphics"; id: string; name: string } | null = null;
  const values = ready.film.values;
  const r = seg.ref;
  if (r?.list === "EFFECTS" && values?.effects[r.index]) {
    const kind = String(values.effects[r.index].kind ?? seg.label);
    item = { group: "Effects", id: kind, name: kind };
  } else if (r?.list === "GFX" && values?.graphics[r.index]) {
    const kind = String(values.graphics[r.index].kind ?? seg.label);
    item = { group: "Graphics", id: kind, name: r.name };
  }
  await createDraft({ item, cue: null, text, t: Math.round(seg.t0 * 1000) / 1000, frame, anchor: null, where: base.where, point: null, active: base.active });
  await refreshRequestsFromServer();
};

/** Sends ops to the film's files; reports what happened in the inspector. Returns whether they all landed. */
let ownChain: OwnChain = null;

const writeFilm = async (seg: Segment, ops: EditOp[], words: string, chainable = false): Promise<boolean> => {
  if (ops.length === 0) {
    inspector.setStatus("Nothing to write for this change.", "note");
    return false;
  }
  // The ops were computed from the film on screen, so they are based on the versions that film was built from.
  let planned = planBase(film, filmVersions, ownChain, chainable);
  if (!planned.base) {
    await refreshVersions();
    planned = planBase(film, filmVersions, ownChain, chainable);
  }
  const base = planned.base;
  if (!base) {
    inspector.setStatus("Could not read the film's version; try again.", "error");
    return false;
  }
  const outcome = await runEdits(ops, base, applyFilmEdit);
  if (outcome.kind === "done") {
    filmVersions = outcome.versions;
    ownChain = nextChain(ownChain, planned, outcome.versions, chainable);
    // A note is a notice (a portal check that could not run, say), never a failure: only `check` is.
    const said = outcome.notes.map((n) => (/[.!?]$/.test(n) ? n : n + ".")).join(" ");
    if (typeof outcome.check === "string") {
      inspector.setStatus(`Saved, but the portal check fails: ${outcome.check} ${said ? said + " " : ""}Undo is in the agent bar.`, "error");
    } else if (said) {
      inspector.setStatus(`${said.startsWith("Saved") ? "" : "Saved. "}${said} Undo is in the agent bar.`, "note");
    } else {
      inspector.setStatus("Saved. Undo is in the agent bar.", "ok");
    }
    void refreshHistoryFromServer();
    return true;
  }
  if (outcome.kind === "conflict") {
    inspector.setStatus("The film changed under you; reloading so you can try again.", "error");
    window.setTimeout(saveSessionAndReload, 400);
    return false;
  }
  if (outcome.kind === "refused") {
    inspector.setStatus(outcome.message, "error", words);
    return false;
  }
  inspector.setStatus(outcome.message, "error");
  return false;
};

const changeField = async (seg: Segment, field: Field, value: JsonValue): Promise<boolean> => {
  const words = describeChange(seg, { field, value });
  if (seg.draftId !== undefined) {
    const req = draftRequestFor(seg);
    if (!req || req.stage !== "draft") {
      inspector.setStatus("This draft has gone to the agent; withdraw it to change it.", "note");
      return false;
    }
    try {
      await patchDraft(req.id, { cue: cueWith((req.cue ?? {}) as Record<string, JsonValue>, field, value) });
      await refreshRequestsFromServer();
      inspector.setStatus("Draft updated.", "ok");
      return true;
    } catch (err) {
      inspector.setStatus(oneLineError(err), "error");
      return false;
    }
  }
  if (!film) return false;
  // a plain setting chains on the page's own versions; a field that retimes (a start or end) is a drag in effect
  const base = film, look = switches?.look;
  const ok = await writeFilm(seg, fieldOps(seg, field, value, film), words, !field.retime);
  if (ok && switches && field.live && !field.retime && isLiveValue(value)) {
    const index = fxIndexOfSegment(seg);
    if (index !== undefined && switches.releaseValue(base, ownChain, index, String(field.path.at(-1)), value)
        && (film !== base || look !== switches.look)) liveField(seg, field, value);
  }
  // A refused edit leaves the file as it was: put the dragged value back.
  if (!ok && film && view) view.applyValues((switches?.film ?? film).track.fx?.items ?? []);
  return ok;
};

const retimeBlock = async (seg: Segment, edge: "move" | "start" | "end", t: number): Promise<void> => {
  if (!film) return;
  const stops = stopsFromFilm(film);
  let ops: EditOp[];
  const label = edge === "end" ? "Change the end of" : "Move";
  if (seg.wake && seg.ref && edge !== "end") {
    if (!window.confirm(WAKE_QUESTION)) return;
    ops = fixWakeOps(seg, t, edge);
  } else {
    ops = retimeOps(seg, stops, edge, t);
  }
  if (ops.length === 0) {
    inspector.setStatus(edge === "end" ? "This block's end is not set by a time, so it cannot be dragged." : "This block cannot be moved by dragging.", "note");
    return;
  }
  await writeFilm(seg, ops, describeChange(seg, { retime: label, t }));
};

const deleteBlock = async (seg: Segment): Promise<void> => {
  if (seg.draftId !== undefined) {
    const req = draftRequestFor(seg);
    if (!req || req.stage !== "draft") {
      inspector.setStatus("This draft has gone to the agent; withdraw it to delete it.", "note");
      return;
    }
    try {
      await deleteDraft(req.id);
    } finally {
      await refreshRequestsFromServer();
    }
    timeline.setSelected(null);
    showInspector(null);
    return;
  }
  const ops = deleteOps(seg);
  if (!ops) {
    inspector.setStatus(
      "The writer cannot remove one of a graphic's own effects. Send it to the agent instead.",
      "error",
      describeChange(seg, { remove: true }),
    );
    return;
  }
  const ok = await writeFilm(seg, ops, describeChange(seg, { remove: true }));
  if (ok) {
    timeline.setSelected(null);
    showInspector(null);
  }
};

/** While a live effect field is dragged: move the effect now. The release writes the value (one edit). */
const liveField = (seg: Segment, field: Field, value: JsonValue): void => {
  const index = fxIndexOfSegment(seg);
  if (!view || index === undefined || !isLiveValue(value)) return;
  const shown = film ? shownIndex(film, switches?.look ?? null, index) : index;
  if (shown === undefined) return;
  view.setLiveValue(shown, String(field.path[field.path.length - 1]), value);
  redrawCurrentFrame().catch(showError);
};

const inspector: Inspector = createInspector(elInspector, {
  onChange: (seg, field, value) => changeField(seg, field, value),
  onLive: (seg, field, value) => liveField(seg, field, value),
  onDelete: (seg) => deleteBlock(seg),
  onSendToAgent: (text, seg) => sendChangeToAgent(text, seg),
});

const timeline: TimelineView = createTimeline(elTimeline, {
  onSeek: (frame) => {
    if (!state.ready || !film) return;
    retryBlockedAudio();
    void seekTo(frame).catch((err) => {
      showError(err);
    });
  },
  onLoop: (a, b) => {
    if (!state.ready || !film) return;
    retryBlockedAudio();
    setLoopRange(a, b);
  },
  onPin: (noteId) => {
    if (!state.ready || !film) return;
    const hit = notes.find((n) => n.id === noteId);
    if (!hit) return;
    retryBlockedAudio();
    if (switches) {
      marker = hit.point ? { frame: hit.frame, point: hit.point } : null;
      if (!marker) placeMarker(null);
    }
    notesView.focusNote(hit.id);
    void seekTo(hit.frame).catch((err) => {
      showError(err);
    });
  },
  onDrop: (row, t, data) => {
    void handleLibraryDrop(row, t, data).catch((err) => {
      agentBar.setStatus(oneLineError(err), "error");
    });
  },
  onSelect: (seg: Segment | null) => {
    if (seg && seg.draftId !== undefined && seg.draftId >= 0) {
      dropView.selectDraft(seg.draftId);
    } else {
      dropView.selectDraft(null);
    }
    dropView.updateMarkers(switches?.film ?? film, state.frame, currentSize());
    showInspector(seg);
  },
  onRetime: (seg, edge, t) => {
    void retimeBlock(seg, edge, t);
  },
  onDeleteSelected: (seg) => {
    void deleteBlock(seg);
  },
});

if (elAudio) {
  elAudio.addEventListener("loadedmetadata", () => {
    if (pendingAudioTime !== null) {
      setAudioTime(pendingAudioTime);
    }
  });
}

btnHome?.addEventListener("click", () => {
  if (!state.ready) return;
  void seekTo(0).catch((err) => {
    showError(err);
  });
});

btnBackSec?.addEventListener("click", () => {
  if (!film) return;
  stepFrames(-Math.round(film.timeline.fps));
});

btnBackFrame?.addEventListener("click", () => {
  stepFrames(-1);
});

btnPlay?.addEventListener("click", () => {
  if (!state.ready) return;
  if (state.playing) {
    void pausePlayback().catch((err) => {
      showError(err);
    });
  } else {
    startPlay(true);
  }
});

btnFwdFrame?.addEventListener("click", () => {
  stepFrames(1);
});

btnFwdSec?.addEventListener("click", () => {
  if (!film) return;
  stepFrames(Math.round(film.timeline.fps));
});

btnEnd?.addEventListener("click", () => {
  if (!state.ready || !film) return;
  const maxFrame = Math.max(0, film.track.frames.length - 1);
  void seekTo(maxFrame).catch((err) => {
    showError(err);
  });
});

btnLoopIn?.addEventListener("click", () => {
  if (!state.ready) return;
  setLoopInAtPlayhead();
});

btnLoopOut?.addEventListener("click", () => {
  if (!state.ready) return;
  setLoopOutAtPlayhead();
});

btnLoopClear?.addEventListener("click", () => {
  if (!state.ready) return;
  clearLoopRange();
});

btnMute?.addEventListener("click", () => {
  if (!hasSound || !elAudio) return;
  muted = !muted;
  elAudio.muted = muted;
  if (state.playing && player && (audioBlocked || (!muted && elAudio.paused))) {
    startAudio(player.tick());
  }
  updateSoundUi();
});

window.addEventListener("click", (e) => {
  if (e.target === btnPlay || e.target === btnMute) return;
  retryBlockedAudio();
});

window.addEventListener("keydown", (e) => {
  if (e.key==="Escape" && studioPick) {
    studioPick=undefined;
    syncPickArmedClass();
    return;
  }
  if (renderView.isOpen()) {
    if (e.key === "Escape") {
      e.preventDefault();
      if (!e.repeat) renderView.handleEscape();
    }
    return;
  }
  if (e.target instanceof Element && e.target.closest('#studio,#btn-studio[aria-pressed="true"]')) return;
  if (e.key === "Escape" && !e.repeat && directionPicking) {
    e.preventDefault();
    directionPick.click();
    return;
  }
  if (e.key === "Escape" && !e.repeat && dropView.isPickArmed()) {
    e.preventDefault();
    dropView.cancelPick();
    return;
  }
  if (library.active) return;
  if ((e.key === "Enter" || e.key === " " || e.code === "Space") &&
      e.target instanceof Element && e.target.closest(".view-tabs button, #window-switches button, #timeline-intro button, #flags-strip summary, #walk-progress, #agent-bar button")) return;
  if (isEditableTarget(e.target)) {
    if (!(isColorInput(e.target) && (e.key === "b" || e.key === "B"))) return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (!state.ready || !player || !film) return;

  let handled = true;
  if (e.code === "Space" || e.key === " ") {
    e.preventDefault();
    if (e.repeat) return;
    if (state.playing) {
      void pausePlayback().catch((err) => {
        showError(err);
      });
    } else {
      startPlay(true);
    }
    return;
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    stepFrames(e.shiftKey ? -Math.round(film.timeline.fps) : -1);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    stepFrames(e.shiftKey ? Math.round(film.timeline.fps) : 1);
  } else if (e.key === "Home") {
    e.preventDefault();
    void seekTo(0).catch((err) => {
      showError(err);
    });
  } else if (e.key === "End") {
    e.preventDefault();
    const maxFrame = Math.max(0, film.track.frames.length - 1);
    void seekTo(maxFrame).catch((err) => {
      showError(err);
    });
  } else if (e.key === "i" || e.key === "I") {
    e.preventDefault();
    if (e.repeat) return;
    setLoopInAtPlayhead();
  } else if (e.key === "o" || e.key === "O") {
    e.preventDefault();
    if (e.repeat) return;
    setLoopOutAtPlayhead();
  } else if (e.key === "n" || e.key === "N") {
    e.preventDefault();
    if (e.repeat) return;
    openNoteEditor();
  } else if (e.key === "b" || e.key === "B") {
    e.preventDefault();
    if (e.repeat) return;
    bgView.flip();
  } else if (e.key === "Escape") {
    e.preventDefault();
    if (e.repeat) return;
    if (dropView.cancelPick()) {
      return;
    } else if (dropView.hasSelectedDraft()) {
      dropView.selectDraft(null);
      timeline.setSelected(null);
      dropView.updateMarkers(switches?.film ?? film, state.frame, currentSize());
      return;
    } else if (timeline.cancelDrag()) {
      return;
    } else if (notesView.isPickArmed()) {
      notesView.disarmPick();
    } else if (notesView.isEditorOpen()) {
      notesView.requestCloseEditor();
    } else {
      clearLoopRange();
    }
  } else {
    handled = false;
  }

  if (handled || audioBlocked) {
    retryBlockedAudio();
  }
});

const syncSoundElement = (soundName: string | null, frame: number): void => {
  if (elAudio && soundName) {
    hasSound = true;
    elAudio.src = mediaUrl(soundName);
    elAudio.muted = muted;
    setAudioTime(playheadTime(frame));
    if (state.playing) {
      startAudio(frame);
    }
  } else {
    hasSound = false;
    stopAudio();
    if (elAudio) {
      elAudio.removeAttribute("src");
      elAudio.load();
    }
  }
};

type FilmChangeEvent = Extract<ChangeEvent, { type: "film" }>;
// A view's own draw queue cannot span disposal. Keep render release and
// return from taking the scan out from under a film refresh or remount.
const scanQueue = createResizeQueue();
let swapInFlight = false;
let switchingLook = false;
const tryLook = latestLook(scanQueue, async id => {
  await initPromise;
  const controls = switches;
  if (!film || !view || !state.ready || scanReleasing || reloading) throw Error("The scan is not ready.");
  if (!controls) throw Error("This project's engine cannot preview looks.");
  await controls.idle();
  if (controls.look === id) return;
  shownFilm(film, id); // refuses an unknown or broken look while the picture is still untouched
  switchingLook = swapWaitingForDraw = true;
  syncSwitches();
  try {
    view.cancelPending?.();
    await currentDrawPromise?.catch(() => {});
    await view.idle?.();
    await switchLook(id, {
      select(next) {
        const before = controls.film;
        const after = controls.setLook(next);
        return !view?.swapFx || [before, after].some(doc => doc.track.repaint || doc.track.fx?.items.some(item => item.kind === "morph" || (item.kind === "snow" && item.shelter)));
      },
      swap: () => view!.swapFx!(controls.film),
      background: () => view!.setBackground(drawableBackground(controls.film, controls.look ? controls.film.background : state.background)),
      remount: () => view ? remountPreview(controls.film) : mountScanView(controls.film, state.background, false),
      reload: () => saveSessionAndReload(),
    });
  } finally {
    switchingLook = swapWaitingForDraw = false;
    syncSwitches();
    renderVersion++;
    drainPendingExact();
    if (!reloading) await redrawCurrentFrame();
  }
});
let queuedFilmEvent: FilmChangeEvent | null = null;

const rememberFilmKeys = (doc: FilmDoc, bundleHash: string) => {
  state.engineKey = doc.engineKey;
  state.compileKey = doc.compileKey ?? doc.engineKey;
  state.bundleHash = bundleHash;
  state.viewKey = doc.viewKey;
  state.sceneKey = doc.sceneKey;
  state.fxKey = doc.fxKey;
  state.walkKey = doc.walkKey;
};

const currentFilmEvent = (ev: FilmChangeEvent) =>
  filmEventIsCurrent(ev, switches?.idle(), () => queuedFilmEvent !== null, () => savedShapeKey !== null, fetchState);

const changeFor = (ev: FilmChangeEvent, next?: FilmDoc) => {
  const can = {
    swap: !!(view?.canSwapFx && view.swapFx),
    resize: !!view?.resize,
    remount: !!(view?.canRemount && view.tables),
    hasGraphics: !!view?.hasGraphics,
  };
  // A legacy engine (including Spark) or an old event still uses the compile key.
  const shown = switches?.film ?? film;
  const incoming = next && (switches?.incoming(next) ?? next);
  const version = incoming ? { ...incoming, bundleHash: ev.bundleHash } : ev;
  const legacy = (!can.swap && !can.remount) || !hasFilmKeys(ev);
  const current = switches?.look ? { ...state, fxKey: shown!.fxKey } : state;
  // Removing TODO alone can confirm the neutral transform. Retire any
  // estimated pose even when the saved scene matrix is byte-identical.
  const decision = filmChangeFor(current, version, can, shown?.track.fx?.items, incoming?.track.fx?.items, legacy);
  if (decision !== "reload" && incoming && mountedPose && previewPose(incoming, estimate) !== mountedPose)
    return can.remount ? "remount" : "reload";
  if (decision !== "reload" && incoming && (shown?.track.repaint || incoming.track.repaint ||
      incoming.track.fx?.items.some(item => item.kind === "snow" && item.shelter)) &&
      (shown?.fxKey !== incoming.fxKey || JSON.stringify(shown?.track.repaint) !== JSON.stringify(incoming.track.repaint))) return can.remount ? "remount" : "reload";
  return decision;
};

const applyFilmEvent = async (ev: FilmChangeEvent): Promise<void> => {
  if (deviceStopped) return;
  try {
    if (!await currentFilmEvent(ev)) return;
  } catch (err) {
    showWatchError(oneLineError(err));
    return;
  }
  if (reloading) return;
  // A bundle cannot be replaced by the film JSON. For every in-page change
  // decide again on the actual document, which can already be a later export.
  const announced = changeFor(ev);
  if (announced === "reload" && (ev.bundleHash !== state.bundleHash || !hasFilmKeys(ev))) {
    saveSessionAndReload(ev);
    return;
  }

  if (fatalError !== null || !state.ready || !view || !player || !film) {
    if (renderView.state().scanReleased) {
      timing?.decision(ev, "none");
      try {
        const nextFilm = await fetchFilm();
        if (!film || JSON.stringify(nextFilm) !== JSON.stringify(film)) {
          filmChangedWhileReleased = true;
        }
        film = nextFilm;
        ownChain = chainAfterFilm(ownChain, nextFilm);
        state.stale = { ...nextFilm.stale };
        renderView.setFilm(nextFilm);
        renderFlagsStrip();
      } catch {
        // ignore while scan is released for render
      }
      return;
    }
    saveSessionAndReload(ev);
    return;
  }

  let nextFilm: FilmDoc;
  try {
    nextFilm = await fetchFilm();
  } catch (err) {
    showWatchError(oneLineError(err));
    return;
  }
  if (reloading) return;

  const decision = changeFor(ev, nextFilm);
  if (decision === "reload") {
    saveSessionAndReload(ev);
    return;
  }

  let swapped = false;
  swapWaitingForDraw = true;
  view.cancelPending?.();
  try {
    while (drawInFlight || currentDrawPromise !== null) {
      const activeDraw = currentDrawPromise;
      if (activeDraw) {
        await activeDraw.catch(() => {});
      } else {
        break;
      }
    }
    await view.idle?.();
    if (reloading || fatalError !== null || !view || !player || !film) return;

    const prevSound = film.sound;
    const prevBackground = film.background;
    const wasLook = switches?.look;
    const prevShownBackground = switches?.film.background;
    const preview = switches?.setProject(nextFilm) ?? nextFilm;
    timing?.decision(ev, decision, preview.fxWindows);
    if (decision === "remount") {
      await remountPreview(preview);
      timing?.step("remount-done");
    } else if (decision === "swap") {
      await view.swapFx!(preview);
    } else if (decision === "resize") {
      await view.resize!(currentSize(), preview);
      timing?.step("resize-done");
    } else {
      view.setFilm(preview);
    }
    if (marker?.directionFilm) {
      marker = null;
      placeMarker(null);
    }
    const sceneChanged = nextFilm.starterScene && (!film.starterScene ||
      film.sourceVersions?.["src/scene.json"] !== nextFilm.sourceVersions?.["src/scene.json"] ||
      film.scanStamps["scene.ply"] !== nextFilm.scanStamps["scene.ply"]);
    film = nextFilm;
    if (sceneChanged) requestPreviewFloor();
    ownChain = chainAfterFilm(ownChain, nextFilm);
    void library.refresh();
    state.stale = { ...nextFilm.stale };
    view.applyValues(preview.track.fx?.items ?? []); // a Morph Lab value changed by an edit, the agent or undo
    bgView.setSupportsBackground(nextFilm.supports.background, canDrawSky(nextFilm));

    const prevLiteral = literalOf(prevBackground);
    const nextLiteral = literalOf(nextFilm.background);
    const isOwnSave =
      pendingOwnSave !== null &&
      performance.now() <= pendingOwnSave.expiresAt &&
      nextLiteral === pendingOwnSave.literal;
    if (isOwnSave) {
      pendingOwnSave = null;
    } else if (nextLiteral !== prevLiteral) {
      pendingOwnSave = null;
      bgView.setStatus(null);
      if (
        nextFilm.background !== null &&
        "sky" in nextFilm.background &&
        !canDrawSky(nextFilm)
      ) {
        if (!wasLook) await view.setBackground(null);
        state.background = cloneBackground(nextFilm.background);
      } else {
        if (!wasLook) await view.setBackground(nextFilm.background);
        state.background = cloneBackground(nextFilm.background);
      }
      bgView.reset(state.background);
    } else if (
      state.background !== null &&
      "sky" in state.background &&
      !canDrawSky(nextFilm)
    ) {
      if (!wasLook) await view.setBackground(null);
    }
    if (wasLook) {
      const background = drawableBackground(nextFilm, switches?.look ? preview.background : state.background);
      if (!sameBackground(prevShownBackground ?? null, background) || decision === "remount")
        await view.setBackground(background);
    }
    player.setFrames(nextFilm.track.frames.length);

    const ps = player.state();
    const wasPlaying = state.playing;
    state.frame = ps.frame;
    state.loop = ps.loop;
    state.playing = ps.playing;
    if (wasPlaying && !ps.playing) {
      cancelRaf();
      stopAudio();
    }

    timeline.setFilm(nextFilm);
    updateTimelineIntro(nextFilm);
    timeline.setDrafts(requests, draftPreviews(nextFilm));
    void refreshVersions();
    reselectAfterFilmChange(nextFilm);
    timeline.setPlayhead(state.frame);
    timeline.setLoop(state.loop);
    dropView.setRequests(requests, nextFilm);
    notesView.setFilm(nextFilm, nextFilm.engineKey === savedShapeKey);
    savedShapeKey = null;
    renderView.setFilm(nextFilm);
    void refreshHistoryFromServer();
    if (nextFilm.sound !== prevSound) {
      syncSoundElement(nextFilm.sound, state.frame);
    }
    renderFlagsStrip();
    clearWatchError();
    rememberFilmKeys(nextFilm, ev.bundleHash);
    state.updates += 1;
    showUpdateToast(ev.ms);

    renderVersion += 1;
    canvasFrame = -1;
    requestedLiveFrame = -1;
    requestedLiveVersion = -1;
    swapped = true;
  } finally {
    swapWaitingForDraw = false;
    if (!swapped) {
      drainPendingExact();
    }
  }

  if (state.playing) {
    updateHud();
    scheduleRaf();
  } else {
    drawingExact = true;
    state.exact = "live";
    updateHud();
    void requestExact(state.frame).catch((err) => {
      showError(err);
    });
  }
};

const enqueueFilmEvent = (ev: FilmChangeEvent): void => {
  if (swapInFlight) {
    queuedFilmEvent = ev;
    return;
  }
  swapInFlight = true;
  void (async () => {
    let cur: FilmChangeEvent | null = ev;
    try {
      while (cur && !reloading) {
        const event = cur;
        await runFilmEvent(initPromise, () => scanQueue.run(() => applyFilmEvent(event)), () => saveSessionAndReload(event));
        cur = queuedFilmEvent;
        queuedFilmEvent = null;
      }
    } finally {
      swapInFlight = false;
      syncSwitches();
    }
  })();
};

const refreshNotesFromServer = (): void => {
  const seq = ++notesFetchSeq;
  void fetchNotes()
    .then((nextNotes) => {
      if (seq !== notesFetchSeq) return;
      syncNotes(nextNotes);
    })
    .catch(() => {
      // keep existing notes if a transient fetch fails
    });
};

const handleReconnectState = async (): Promise<void> => {
  try {
    const s = await fetchState();
    if (reloading) return;
    refreshNotesFromServer();
    void refreshRequestsFromServer();
    void refreshHistoryFromServer();
    void refreshAgentStatus();
    if (s.error) {
      showWatchError(s.error);
      return;
    }
    if (s.engineKey && s.bundleHash) {
      const event: FilmChangeEvent = { ...s, type: "film", ms: 0 };
      timing?.event(event, (switches?.film ?? film)?.fxWindows ?? []);
      enqueueFilmEvent(event);
    }
  } catch {
    // ignore transient reconnect state errors
  }
};

const connectEvents = (): void => {
  if (eventSourceStarted || typeof EventSource === "undefined") return;
  eventSourceStarted = true;
  const es = new EventSource("api/events?page=1");
  let everOpened = false;
  let wasDisconnected = false;

  es.onopen = () => {
    if (wasDisconnected) {
      wasDisconnected = false;
      void handleReconnectState();
    }
    void renderView.syncFromServer();
    everOpened = true;
  };

  es.onerror = () => {
    if (everOpened) {
      wasDisconnected = true;
    }
  };

  es.onmessage = (ev) => {
    let parsed: ChangeEvent;
    try {
      parsed = JSON.parse(ev.data) as ChangeEvent;
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || !("type" in parsed)) return;
    recordEvent(parsed);
    if (parsed.type === "film") {
      timing?.event(parsed, (switches?.film ?? film)?.fxWindows ?? []);
      pendingWatchError = null;
      enqueueFilmEvent(parsed);
    } else if (parsed.type === "error") {
      if (state.ready && fatalError === null) {
        showWatchError(parsed.message);
      } else if (fatalError === null) {
        pendingWatchError = oneLineError(parsed.message);
      } else {
        showError(parsed.message);
      }
    } else if (parsed.type === "air") {
      void scanQueue.run(async () => {
        const shown = switches?.film ?? film;
        if (shown?.track.fx?.items.some(item => item.kind === "snow" && item.shelter) && view)
          await remountWithoutCopy(view);
        else await view?.refreshAir?.();
      }).catch(err => showWatchError(oneLineError(err)));
    } else if (parsed.type === "notes") {
      refreshNotesFromServer();
      void refreshRequestsFromServer();
    } else if (parsed.type === "requests") {
      void refreshRequestsFromServer();
    } else if (parsed.type === "versions") {
      void refreshFilmVersions();
    } else if (parsed.type === "history") {
      void refreshHistoryFromServer();
    } else if (parsed.type === "agent") {
      void refreshAgentStatus();
    } else if (parsed.type === "seek") {
      void applySeekEvent(parsed).catch((err) => showError(err));
    } else if (parsed.type === "still") {
      void answerStillEvent(parsed);
    } else if (parsed.type === "render") {
      renderView.applyServerState(parsed.state);
    }
  };
};

let canReloadViewInPlace = true;
let filmChangedWhileReleased = false;
let releasedTables: ScanTables | undefined;
const elRenderPanel = document.createElement("div");
elRenderPanel.id = "render-panel";
elRenderPanel.className = "render-panel";
elRenderPanel.hidden = true;
document.body.appendChild(elRenderPanel);

const renderEngineNotices = (notices: string[]): void => {
  if (!elEngineNotices) return;
  elEngineNotices.textContent = "";
  for (const text of notices) {
    const lineEl = document.createElement("div");
    lineEl.className = "software-notice";
    lineEl.textContent = text;
    elEngineNotices.appendChild(lineEl);
  }
  elEngineNotices.hidden = notices.length === 0;
};

const mountAtCurrentSize = async (activeFilm: FilmDoc, initialBg: Background | null, fromSaved: boolean, options?: ViewOptions): Promise<void> => {
  if (!elStage) throw new Error("page is missing the #stage element");
  const { search } = window.location;
  const project = scanCacheKey ? await import("@project/plyStream.ts") : undefined;
  scanCache = project && createScanCache(project, { scanCacheKey, scanCache: savedCopyBroken ? {} : activeFilm.scanCache }, search);
  const baseFirst = Boolean(project && scanCache && wantsBaseFirst(search, project));
  mountedStamps = { ...activeFilm.scanStamps };
  mountedPose = previewPose(activeFilm, estimate);
  try {
    view = await createView(elStage, switches?.film ?? activeFilm, currentSize(), () => state.playing,
      { ...options, previewPose: mountedPose, scanWorkers, scanCache, onNotices: renderEngineNotices, ...(baseFirst && { baseFirst }),
        ...(measuring && { measure: measuring.backend ? { backend: measuring.backend } : {} }) });
  } catch (error) {
    scanCache?.dispose();
    throw error;
  }
  timing?.loaded((switches?.film ?? activeFilm).fxWindows ?? []);
  canReloadViewInPlace = view.canReloadInPlace;
  state.gl = view.gl;
  softwareRenderer = isSoftwareRenderer(view);
  if (elSoftwareNotice) {
    if (softwareRenderer) {
      elSoftwareNotice.textContent =
        view.enginePath === "radix" && view.gl
          ? `Drawn by a software renderer (${view.gl}): colors and speed differ from a render`
          : DEFAULT_SOFTWARE_NOTICE;
      elSoftwareNotice.hidden = false;
    } else {
      elSoftwareNotice.hidden = true;
    }
  }
  renderEngineNotices(view.notices);
  renderFlagsStrip();

  bgView.setSupportsBackground(activeFilm.supports.background, canDrawSky(activeFilm));
  if (switches?.look) {
    await view.setBackground(drawableBackground(activeFilm, switches.film.background));
  } else if (initialBg !== null && "sky" in initialBg && !canDrawSky(activeFilm)) {
    await view.setBackground(null);
    state.background = cloneBackground(initialBg);
    bgView.reset(state.background);
  } else {
    await view.setBackground(initialBg);
    state.background = cloneBackground(initialBg);
    if (fromSaved && !sameBackground(activeFilm.background, initialBg)) {
      bgView.reset(activeFilm.background);
      bgView.setBackground(state.background, "choose");
    } else {
      bgView.reset(state.background);
    }
  }
  bgView.setLook(lookMode);

  const initDrawVer = renderVersion;
  // A 4K mount must validate its first allocation even when the Library hides the picture.
  const checkSize = switches?.size === "4K";
  const exact = library.active && !checkSize ? "live"
    : resolvedExactStatus(await view.drawExact(state.frame, currentMode(), checkSize));
  // Read one pixel to force shader compilation and pipeline flush during startup (Spark/WebGL only).
  if (!library.active && view.enginePath === "spark") {
    const gl = view.canvas.getContext("webgl2") ?? view.canvas.getContext("webgl");
    gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  }

  canvasFrame = exact === "live" ? -1 : state.frame;
  canvasRenderVersion = initDrawVer;
  requestedLiveFrame = -1;
  requestedLiveVersion = -1;
  state.exact = exact;
};

// The first picture showed base color only. Load the rest behind it, then draw again.
const finishScan = async (mounted: View): Promise<void> => {
  try {
    await mounted.sharpen!();
  } catch (error) {
    if (view !== mounted || reloading) return;
    console.warn("[review] The saved scan could not be read to the end. Loading the scan itself.", error);
    // This page reads no saved copy again, so this happens at most once. The decoded scan is saved over the bad copy.
    savedCopyBroken = true;
    await scanQueue.run(() => remountWithoutCopy(mounted));
    return;
  }
  if (view !== mounted || reloading) return;
  renderVersion += 1;
  // Closing the Library draws the frame again.
  if (library.active) canvasFrame = -1;
  else await redrawCurrentFrame();
};

const remountWithoutCopy = async (mounted: View): Promise<void> => {
  await switches?.idle(); // A size or shape change can own the view, or have replaced it.
  if (view !== mounted || reloading || !film) return;
  swapWaitingForDraw = true;
  try {
    mounted.cancelPending?.();
    await currentDrawPromise?.catch(() => {});
    await mounted.idle?.();
    await remountPreview(switches?.film ?? film);
    updateHud();
  } finally {
    swapWaitingForDraw = false;
    if (state.playing) scheduleRaf();
    else drainPendingExact();
  }
};

const mountScanView = async (doc: FilmDoc, background: Background | null, fromSaved: boolean, options?: ViewOptions): Promise<void> => {
  const attempt = async () => {
    let loss: Error | undefined;
    let mounted: View | null = null;
    const onLoss = () => {
      loss = Error(graphicsStopped);
      if (mounted && mounted === view) showError(graphicsStopped);
    };
    try {
      await mountAtCurrentSize(doc, background, fromSaved, { ...options, onLoss });
      if (loss) throw loss;
      mounted = view;
    } catch (error) {
      const failed = view;
      view = null;
      await failed?.dispose();
      throw loss ?? error;
    }
    if (deviceStopped) {
      deviceStopped = false;
      elError?.classList.remove("device-stopped");
      if (elStage) elStage.hidden = false;
      clearError();
    }
    state.ready = true;
    if (state.exact !== "live") reportFirstFrame();
    if (mounted?.sharpening && !measuring?.holdRest) void finishScan(mounted).catch(showError);
  };
  if (!switches) return attempt();
  await switches.mount(attempt, () => {
    renderEngineNotices([...(view?.notices ?? []), "The window could not draw at 4K. It opened at 1080p."]);
  });
};

const remountPreview = async (preview: FilmDoc): Promise<void> => {
  if (!view) throw new Error("The scan is not ready.");
  const outgoing = view;
  view = null;
  state.ready = false;
  const tables = await releaseTables(outgoing);
  await mountScanView(preview, state.background, false, tables && await freshMountOptions(tables, fetchScanStamps, scanUrl));
  if (!view) throw new Error("The scan did not mount.");
};

const releaseScanForRender = async (): Promise<void> => {
  scanReleasing = true;
  syncSwitches();
  await switches?.idle();
  filmChangedWhileReleased = false;
  cancelRaf();
  view?.cancelPending?.();
  requestedLiveFrame = -1;
  requestedLiveVersion = -1;
  stopAudio();
  if (player) player.pause();
  state.playing = false;
  drawingExact = false;
  cancelPendingExact();
  while (drawInFlight || currentDrawPromise !== null) {
    const activeDraw = currentDrawPromise;
    if (activeDraw) {
      await activeDraw.catch(() => {});
    } else {
      break;
    }
  }
  await view?.idle?.();
  const activeView = view;
  view = null;
  state.ready = false;
  canvasFrame = -1;
  releasedTables = activeView ? await releaseTables(activeView) : undefined;
  updateHud();
};

const reloadScanAfterRender = async (): Promise<void> => {
  const tables = releasedTables;
  releasedTables = undefined;
  if (tables && film && canReloadViewInPlace && !filmChangedWhileReleased) {
    try {
      const fresh = await fetchFilm();
      if (!sameFilmKeys(film, fresh)) filmChangedWhileReleased = true;
      else {
        film = fresh;
        switches?.setProject(fresh);
      }
    } catch {
      saveSessionAndReload();
      return;
    }
  }
  if (!film || !canReloadViewInPlace || filmChangedWhileReleased) {
    filmChangedWhileReleased = false;
    saveSessionAndReload();
    return;
  }
  try {
    await mountScanView(film, state.background, false, tables && await freshMountOptions(tables, fetchScanStamps, scanUrl));
    rememberFilmKeys(film, state.bundleHash);
  } catch {
    saveSessionAndReload();
    return;
  }
  scanReleasing = false;
  clearError();
  updateHud();
};

const renderView: RenderView = createRenderView({
  button: document.getElementById("btn-render") as HTMLButtonElement | null,
  panel: elRenderPanel,
  onReleaseScan: () => scanQueue.run(releaseScanForRender),
  onReloadScan: () => scanQueue.run(reloadScanAfterRender),
  onStateChange: () => {
    state.render = renderView.state();
    syncSwitches();
  },
});

function requestPreviewFloor() {
  if (film?.starterScene) {
    // Never await the worker on the startup path. Use the first mount if it
    // wins the race, otherwise reuse the mounted scan tables after startup.
    void fetch("api/preview-floor", { cache: "no-store", signal: AbortSignal.timeout(22000) })
      .then(res => res.ok ? res.json() : null).catch(() => null)
      .then(async result => {
        if (!film || !previewPose(film, result)) return;
        estimate = result;
        await initPromise;
        await scanQueue.run(async () => {
          if (!film || !view || fatalError || reloading || mountedPose || !previewPose(film, estimate)) return;
          await remountWithoutCopy(view);
        });
      }).catch(showError);
  }
}

const init = async (): Promise<void> => {
  const saved = loadSavedSession();
  if (saved) {
    muted = saved.muted;
    lookMode = saved.look;
  }
  bgView.setLook(lookMode);

  renderFlagsStrip();
  updateHud();
  if (!elStage) {
    throw new Error("page is missing the #stage element");
  }
  const stageParent = elStage.parentElement;
  fitStage = (): void => {
    const [w, h] = currentSize();
    if (!elStage || !stageParent) return;
    const cs = window.getComputedStyle(stageParent);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const availW = Math.max(0, stageParent.clientWidth - padX);
    const availH = Math.max(0, stageParent.clientHeight - padY);
    const aspect = w / h;
    let fitW = availW;
    let fitH = fitW / aspect;
    if (fitH > availH) {
      fitH = availH;
      fitW = fitH * aspect;
    }
    elStage.style.width = `${Math.max(0, Math.floor(fitW))}px`;
    elStage.style.height = `${Math.max(0, Math.floor(fitH))}px`;
  };
  if (stageParent && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(fitStage).observe(stageParent);
  }
  window.addEventListener("resize", fitStage);
  fitStage();

  const serverState = await fetchState();
  timing?.open("state");
  if (new URLSearchParams(window.location.search).get("cache") !== "0") scanCacheKey = serverState.scanCacheKey;
  scanWorkers = scanWorkerOptions({
    scanWorkerHash: serverState.scanWorkerHash, search: window.location.search, hardwareConcurrency: navigator.hardwareConcurrency,
  });
  state.engineKey = serverState.engineKey;
  state.compileKey = serverState.compileKey ?? serverState.engineKey;
  state.bundleHash = serverState.bundleHash;
  connectEvents();

  let initialWatchError: string | null = null;
  if (serverState.error) {
    if (!serverState.engineKey) {
      throw new Error(serverState.error);
    }
    initialWatchError = serverState.error;
  }

  film = await fetchFilm();
  requestPreviewFloor();
  const multi = film.track.film;
  if (cfg.engineKind === "radix" && multi?.look && multi.portals.length === 1 && !multi.portals[0].morphOnly &&
      multi.places.length === 2 && !film.track.fx?.items.length && !film.values?.graphics.length) {
    const link = document.createElement("a");
    link.href = "doorway";
    link.target = "_top";
    link.className = "btn";
    link.textContent = "Doorway";
    document.querySelector(".view-tabs")?.append(link);
  }
  timing?.open("film");
  mountWindowSwitches(film);
  rememberFilmKeys(film, serverState.bundleHash);
  state.stale = { ...film.stale };
  document.title = `${film.project.name} - review`;

  player = createPlayer({
    fps: film.timeline.fps,
    frames: film.track.frames.length,
    now: () => performance.now(),
  });

  if (saved) {
    const maxFrame = Math.max(0, film.track.frames.length - 1);
    const restoredFrame = Math.max(0, Math.min(maxFrame, saved.frame));
    player.seek(restoredFrame);
    if (saved.loop && film.track.frames.length > 0 && saved.loop[0] <= maxFrame) {
      player.setLoop(saved.loop[0], saved.loop[1]);
    }
  }
  const initialPlayerState = player.state();
  state.frame = initialPlayerState.frame;
  state.loop = initialPlayerState.loop;

  timeline.setFilm(film);
  updateTimelineIntro(film);
  if (saved) {
    timeline.setView(saved.zoom, saved.offsetS);
  }
  timeline.setPlayhead(state.frame);
  timeline.setLoop(state.loop);
  notesView.setFilm(film);
  renderView.setFilm(film);
  try {
    syncNotes(await fetchNotes());
  } catch {
    syncNotes([]);
  }
  await Promise.all([refreshRequestsFromServer(), refreshHistoryFromServer(), refreshAgentStatus(), refreshVersions()]);
  if (agentPollTimer === null) {
    // a check-in that stopped arriving, and a request left waiting, only show when this runs again
    agentPollTimer = window.setInterval(() => void refreshAgentStatus(), 5000);
  }
  void library.loadEntries().catch(() => {});
  renderFlagsStrip();
  fitStage();

  syncSoundElement(film.sound, state.frame);
  updateHud();

  const renderRunningOnLoad = await renderView.syncOnLoad();
  if (renderRunningOnLoad) {
    dropKeptTables(window);
    const deferredWatchError = pendingWatchError ?? initialWatchError;
    pendingWatchError = null;
    if (deferredWatchError) {
      showWatchError(deferredWatchError);
    }
    updateHud();
    return;
  }

  const hasScan = await checkScan("scene.ply");
  if (!hasScan) {
    throw new Error("public/scene.ply is missing: the scan is a hard link made by new_scan.py");
  }
  if (film.track.film) {
    for (const place of film.track.film.places) {
      for (const file of place.files) {
        if (file === "scene.ply") continue;
        const ok = await checkScan(file);
        if (!ok) {
          throw new Error(`public/${file} is missing: add the capture file to public/`);
        }
      }
    }
  }

  const initialBg = saved && saved.hasBackground ? saved.background : film.background;
  const fromSaved = Boolean(saved && saved.hasBackground);
  const options = await takeKeptTables(window, fetchScanStamps, scanUrl);
  hasKeeper = options !== undefined;
  if (timing && hasKeeper) console.log(`[timing] open:kept ${options?.preloaded?.size ?? 0}`);
  try {
    await mountScanView(film, initialBg, fromSaved, options);
  } catch (error) {
    if (!options?.preloaded?.size) throw error;
    options.preloaded.clear();
    await mountScanView(film, initialBg, fromSaved);
  }
  clearError();
  const deferredWatchError = pendingWatchError ?? initialWatchError;
  pendingWatchError = null;
  if (deferredWatchError) {
    showWatchError(deferredWatchError);
  }
  if (saved?.wasPlaying) {
    elReloadNotice.hidden = false;
  }
  updateHud();
};

let resumeAfterLibrary = false;
const library = createLibraryView((open, time) => {
  if (open) {
    resumeAfterLibrary = state.playing;
    cancelPendingExact();
    if (state.ready && !fatalError) void pausePlayback().catch(showError);
    return;
  }
  const resume = resumeAfterLibrary && time === undefined;
  void initPromise.then(async () => {
    if (!state.ready || fatalError || library.active || !film) return;
    if (time !== undefined) await seekTo(Math.round(time * film.timeline.fps));
    else if (resume) startPlay(false);
    else await pausePlayback();
  }).catch(showError);
});

updateStudio = bindStudio({
  film:()=>film!, frame:()=>state.frame, size:currentSize, mode:currentMode,
  seek:f=>{void seekTo(f).catch(err=>agentBar.setStatus(oneLineError(err),"error"));},
  loop:(lo,hi)=>{setLoopRange(lo,hi); void seekTo(lo).catch(err=>agentBar.setStatus(oneLineError(err),"error"));},
  selection:()=>({loop:state.loop,point:marker?.directionFilm===film && marker?.frame===state.frame ? marker.point.world : null}),
  pick:cb=>{
    directionPicking=false;
    studioPick=cb;
    if (state.playing) void pausePlayback().catch(showError);
    syncPickArmedClass();
  },
  cancelPick:()=>{studioPick=undefined;syncPickArmedClass();},
});
const initPromise: Promise<void> = init().catch((err) => {
  dropKeptTables(window);
  connectEvents();
  showError(err);
});

const readCanvas = async (read: (view: View) => Promise<string>): Promise<string> => {
  await initPromise;
  if (fatalError) {
    throw new Error(fatalError);
  }
  if (!view) {
    throw new Error("review view is not ready");
  }
  if (pendingExact) {
    await new Promise<void>((resolve, reject) => {
      pendingExact!.resolvers.push(resolve);
      pendingExact!.rejectors.push(reject);
    });
  }
  return read(view);
};

W.__review = {
  tryLook,
  state: (): ReviewState => ({
    ...state,
    look: switches?.look ?? null,
    fpsLive: getFpsLive(),
    loop: state.loop ? [state.loop[0], state.loop[1]] : null,
    stale: { ...state.stale },
    background: cloneBackground(state.background),
    render: renderView.state(),
  }),
  seek: async (frame: number): Promise<void> => {
    await initPromise;
    await seekTo(frame);
  },
  canvasPng: () => readCanvas(v => v.canvasPng()),
  still: () => readCanvas(v => v.canvasJpeg()),
  thumbnail: () => readCanvas(v => v.canvasThumbJpeg(320)),
  /** Time drawing, sorting and settled frames back to back (no playback clock). Pauses first. */
  bench: async (from = 0, count = 30, step = 10): Promise<BenchResult> => {
    await initPromise;
    await pausePlayback();
    if (!view || !film) throw new Error("review view is not ready");
    const last =
      view.enginePath === "radix"
        ? Math.max(0, film.track.frames.length - 1)
        : Math.max(0, film.track.frames.length - 2);
    const frames = Array.from({ length: count }, (_, i) => Math.min(last, from + i * step));
    return view.bench(frames, currentMode());
  },
  play: async (): Promise<void> => {
    if (!state.ready && !fatalError) {
      await initPromise;
    }
    startPlay(false);
  },
  pause: async (): Promise<void> => {
    await initPromise;
    await pausePlayback();
  },
  setLoop: (a: number, b: number): void => {
    setLoopRange(a, b);
  },
  clearLoop: (): void => {
    clearLoopRange();
  },
  timings: (): LiveTimings => getTimings(),
  timeline: (): TimelineInfo => timeline.info(),
  dragRuler: (t0: number, t1: number): void => {
    requireReady();
    timeline.dragRuler(t0, t1);
  },
  addNote: async (text: string, pixel?: [number, number]): Promise<Note> => {
    await initPromise;
    const ready = requireReady();
    if (state.playing) {
      await pausePlayback();
    }
    if (pendingExact) {
      await new Promise<void>((resolve, reject) => {
        pendingExact!.resolvers.push(resolve);
        pendingExact!.rejectors.push(reject);
      });
    }
    const frame = state.frame;
    let point: NotePoint | null = null;
    if (pixel !== undefined) {
      if (
        !Array.isArray(pixel) ||
        pixel.length !== 2 ||
        !Number.isFinite(pixel[0]) ||
        !Number.isFinite(pixel[1])
      ) {
        throw new Error(`invalid pixel: ${String(pixel)}`);
      }
      const hit = await ready.view.pick(frame, pixel[0], pixel[1]);
      if (hit) {
        point = { u: hit.u, v: hit.v, y: hit.y, world: hit.world, dist: hit.dist };
      }
    }
    return saveNoteAtFrame(frame, text, point);
  },
  pick: async (px: number, py: number): Promise<PickResult | null> => {
    await initPromise;
    const ready = requireReady();
    if (!Number.isFinite(px) || !Number.isFinite(py)) {
      throw new Error(`invalid pixel: [${String(px)}, ${String(py)}]`);
    }
    if (pendingExact) {
      await new Promise<void>((resolve, reject) => {
        pendingExact!.resolvers.push(resolve);
        pendingExact!.rejectors.push(reject);
      });
    }
    return ready.view.pick(state.frame, px, py);
  },
  events: (): ChangeEvent[] => eventHistory.map((ev) => ({ ...ev })),
  setBackground: async (bg: Background | null): Promise<void> => {
    await initPromise;
    await applyBackground(bg, "choose");
  },
  render: renderView.api,
};

if (measuring) {
  W.__review.measure = async spec => {
    await initPromise;
    await pausePlayback();
    if (!view?.measure) throw new Error("This project's engine cannot be measured.");
    return view.measure(spec);
  };
}
if (new URLSearchParams(window.location.search).get("scancheck") === "1") {
  W.__review.scanCheck = async (name = "scene.ply") => {
    await initPromise;
    const url = new URL(scanUrl(name), document.baseURI).href;
    const project = await import("@project/plyStream.ts");
    const cacheUrl = scanCache && scanCacheUrl(name, await fetchState());
    return runScanCheck(project, url, scanWorkers, cacheUrl);
  };
}
