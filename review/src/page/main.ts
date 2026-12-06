import type { Mode } from "@project/phone.ts";
import type { FilmDoc } from "../film-types.ts";
import type { NewNote, Note } from "../notesFormat.ts";
import {
  checkScan,
  createNote,
  fetchFilm,
  fetchNotes,
  fetchState,
  mediaUrl,
  patchNote,
  removeNote,
} from "./api.ts";
import { noteAt } from "./noteData.ts";
import { createNotesView, type NotePoint, type NotesView } from "./notesView.ts";
import { createPlayer, type Player } from "./player.ts";
import { createTimeline, type TimelineInfo, type TimelineView } from "./timelineView.ts";
import { createView, type PickResult, type View } from "./view.ts";

type ReviewConfig = {
  res: "preview" | "1080p";
  size: [number, number];
};

type ExactStatus = "exact" | "close" | "live" | "unsettled";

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
  ready: boolean;
  frame: number;
  exact: ExactStatus;
  playing: boolean;
  fpsLive: number;
  loop: [number, number] | null;
  engineKey: string;
  bundleHash: string;
  error: string | null;
  reloads: number;
  gl: string;
};

type ReviewHook = {
  state: () => ReviewState;
  seek: (frame: number) => Promise<void>;
  canvasPng: () => Promise<string>;
  play: () => Promise<void>;
  pause: () => Promise<void>;
  setLoop: (a: number, b: number) => void;
  clearLoop: () => void;
  timings: () => LiveTimings;
  timeline: () => TimelineInfo;
  dragRuler: (t0: number, t1: number) => void;
  addNote: (text: string, pixel?: [number, number]) => Promise<Note>;
  pick: (px: number, py: number) => Promise<PickResult | null>;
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

const W = window as unknown as ReviewWindow;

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
const mode: Mode = "meter";

const state: ReviewState = {
  ready: false,
  frame: 0,
  exact: "live",
  playing: false,
  fpsLive: 0,
  loop: null,
  engineKey: "",
  bundleHash: "",
  error: null,
  reloads: countReloads(),
  gl: "",
};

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
const elError = document.getElementById("error-banner");
const elSoftwareNotice = document.getElementById("software-notice");
const elAudio = document.getElementById("film-audio") as HTMLAudioElement | null;
const elSoundHint = document.getElementById("sound-hint");
const elTransport = document.querySelector<HTMLElement>("footer.transport");
const elTimeline = document.createElement("section");
elTimeline.id = "timeline-panel";
elTimeline.className = "timeline-panel";
if (elTransport) {
  elTransport.insertAdjacentElement("afterend", elTimeline);
} else {
  document.body.appendChild(elTimeline);
}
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
let player: Player | null = null;
let notes: Note[] = [];
let softwareRenderer = false;

let canvasFrame = -1;
let drawInFlight = false;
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

const resolvedExactStatus = (raw: "exact" | "unsettled"): ExactStatus =>
  raw === "exact" && softwareRenderer ? "close" : raw;

const oneLineError = (err: unknown): string => {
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
      btnMute.disabled = !state.ready || state.error !== null;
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

const updateHud = (): void => {
  const fpsNow = getFpsLive();
  state.fpsLive = fpsNow;

  if (elName && film) elName.textContent = film.project.name;
  if (elMove && film) elMove.textContent = film.move;
  if (elRes) elRes.textContent = `${cfg.size[0]} x ${cfg.size[1]} (${cfg.res})`;
  if (elTime) {
    const curS = playheadTime(state.frame);
    const durS = film ? film.timeline.durationS : 0;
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
    const sortsNow = view ? view.sortsPerSecond() : 0;
    elSorts.textContent = `${sortsNow} sorts/s`;
  }
  if (elLoop) {
    elLoop.textContent = state.loop ? `loop ${state.loop[0]}-${state.loop[1]}` : "";
  }
  if (elExact) {
    if (state.error) {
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
  }
  const controlsReady = state.ready && state.error === null;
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
  updateSoundUi();
};

const showError = (err: unknown): string => {
  const msg = oneLineError(err);
  state.error = msg;
  state.ready = false;
  state.playing = false;
  drawingExact = false;
  cancelRaf();
  stopAudio();
  failPendingExact(msg);
  if (elError) {
    elError.textContent = msg;
    elError.hidden = false;
  }
  updateHud();
  console.error("[review]", err);
  return msg;
};

const clearError = (): void => {
  state.error = null;
  if (elError) {
    elError.textContent = "";
    elError.hidden = true;
  }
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
  if (drawInFlight || !pendingExact || state.playing || !view || state.error) return;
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
    const err = new Error(state.error ?? "review view is not ready");
    for (const reject of rejectors) reject(err);
    return;
  }
  drawInFlight = true;
  try {
    const exact = resolvedExactStatus(await view.drawExact(target, mode));
    canvasFrame = target;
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
    drainPendingExact();
  }
};

const requestExact = (target: number): Promise<void> => {
  if (drawInFlight) {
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
    void runExactDraw(target, [resolve], [reject]);
  });
};

const runLiveDraw = async (target: number): Promise<void> => {
  if (!view) return;
  drawInFlight = true;
  const t0 = performance.now();
  try {
    await view.drawLive(target, mode);
    const t1 = performance.now();
    liveDraws.push({ at: t1, totalMs: t1 - t0 });
    pruneLiveDraws(t1);
    canvasFrame = target;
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
    drainPendingExact();
  }
};

const scheduleRaf = (): void => {
  if (rafId !== null) return;
  rafId = window.requestAnimationFrame(onAnimationFrame);
};

const onAnimationFrame = (): void => {
  rafId = null;
  if (!state.ready || state.error || !player || !view || !film || !state.playing) {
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

  if (!drawInFlight && f !== canvasFrame) {
    void runLiveDraw(f);
  }
  scheduleRaf();
};

const requireReady = (): { film: FilmDoc; view: View; player: Player } => {
  if (state.error) {
    throw new Error(state.error);
  }
  if (!state.ready || !film || !view || !player) {
    throw new Error("review view is not ready");
  }
  return { film, view, player };
};

const startPlay = (rewindIfEnded: boolean): void => {
  const ready = requireReady();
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
  ready.player.pause();
  const ps = ready.player.state();
  state.playing = false;
  state.frame = ps.frame;
  state.loop = ps.loop;
  stopAudio();
  updateHud();
  scheduleFpsReset();
  const settledStatus: ExactStatus = softwareRenderer ? "close" : "exact";
  if (!drawInFlight && !pendingExact && canvasFrame === ps.frame && state.exact === settledStatus) {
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
  if (canvasFrame !== targetFrame) {
    await seekTo(targetFrame);
  }
};

const saveNoteAtFrame = async (
  frame: number,
  text: string,
  point: NotePoint | null,
): Promise<Note> => {
  const ready = requireReady();
  await ensureExactFrame(frame);
  const settledFrame = state.frame;
  const base = noteAt(ready.film, settledFrame);
  const validPoint = base.frame === frame ? point : null;
  const newNote: NewNote = {
    ...base,
    text,
    point: validPoint,
    background: null,
  };
  const dataUrl = await ready.view.canvasThumbJpeg(320);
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

const notesView: NotesView = createNotesView(elNotes, {
  onRequestOpen: () => {
    openNoteEditor();
  },
  onSeek: (frame) => {
    if (!state.ready || !film) return;
    retryBlockedAudio();
    void seekTo(frame).catch((err) => {
      showError(err);
    });
  },
  onPick: async (frame, px, py) => {
    const ready = requireReady();
    await ensureExactFrame(frame);
    return ready.view.pick(state.frame, px, py);
  },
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
    elStage?.classList.toggle("stage-pick-armed", armed);
  },
  onSpotMarkerChange: (pixel) => {
    if (!pixel) {
      elSpotMarker.hidden = true;
      return;
    }
    const [w, h] = cfg.size;
    elSpotMarker.style.left = `${(pixel[0] / Math.max(1, w)) * 100}%`;
    elSpotMarker.style.top = `${(pixel[1] / Math.max(1, h)) * 100}%`;
    elSpotMarker.hidden = false;
  },
});

elStage?.addEventListener("click", (e) => {
  if (!notesView.isPickArmed() || !view) return;
  const rect = view.canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const [w, h] = cfg.size;
  const px = Math.max(0, Math.min(w, ((e.clientX - rect.left) / rect.width) * w));
  const py = Math.max(0, Math.min(h, ((e.clientY - rect.top) / rect.height) * h));
  notesView.handleCanvasClick(px, py);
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
    notesView.focusNote(hit.id);
    void seekTo(hit.frame).catch((err) => {
      showError(err);
    });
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
  if (isEditableTarget(e.target)) return;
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
  } else if (e.key === "Escape") {
    e.preventDefault();
    if (e.repeat) return;
    if (timeline.cancelDrag()) {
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

const init = async (): Promise<void> => {
  updateHud();
  if (!elStage) {
    throw new Error("page is missing the #stage element");
  }
  const [w, h] = cfg.size;
  const elStageWrap = elStage.parentElement;
  const fitStage = (): void => {
    if (!elStage || !elStageWrap) return;
    const cs = window.getComputedStyle(elStageWrap);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const availW = Math.max(0, elStageWrap.clientWidth - padX);
    const availH = Math.max(0, elStageWrap.clientHeight - padY);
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
  if (elStageWrap && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(fitStage).observe(elStageWrap);
  }
  window.addEventListener("resize", fitStage);
  fitStage();

  const serverState = await fetchState();
  state.engineKey = serverState.engineKey;
  state.bundleHash = serverState.bundleHash;
  if (serverState.error) {
    throw new Error(serverState.error);
  }

  film = await fetchFilm();
  state.engineKey = film.engineKey;
  document.title = `${film.project.name} - review`;

  player = createPlayer({
    fps: film.timeline.fps,
    frames: film.track.frames.length,
    now: () => performance.now(),
  });

  timeline.setFilm(film);
  timeline.setPlayhead(0);
  timeline.setLoop(null);
  notesView.setFilm(film);
  try {
    syncNotes(await fetchNotes());
  } catch {
    syncNotes([]);
  }
  fitStage();

  if (elAudio && film.sound) {
    hasSound = true;
    elAudio.src = mediaUrl(film.sound);
    elAudio.muted = muted;
  } else {
    hasSound = false;
    if (elAudio) {
      elAudio.removeAttribute("src");
      elAudio.load();
    }
  }
  updateHud();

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

  view = await createView(elStage, film, cfg.size);
  state.gl = view.gl;
  softwareRenderer = isSoftwareRenderer(view);
  if (elSoftwareNotice) {
    elSoftwareNotice.hidden = !softwareRenderer;
  }

  const exact = resolvedExactStatus(await view.drawExact(0, mode));
  // Read one pixel to force shader compilation and pipeline flush during startup.
  const gl = view.canvas.getContext("webgl2") ?? view.canvas.getContext("webgl");
  gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));

  canvasFrame = 0;
  state.frame = 0;
  state.exact = exact;
  state.playing = false;
  state.loop = null;
  state.ready = true;
  clearError();
  updateHud();
};

const initPromise: Promise<void> = init().catch((err) => {
  showError(err);
});

W.__review = {
  state: (): ReviewState => ({
    ...state,
    fpsLive: getFpsLive(),
    loop: state.loop ? [state.loop[0], state.loop[1]] : null,
  }),
  seek: async (frame: number): Promise<void> => {
    await initPromise;
    await seekTo(frame);
  },
  canvasPng: async (): Promise<string> => {
    await initPromise;
    if (state.error) {
      throw new Error(state.error);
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
    return view.canvasPng();
  },
  play: async (): Promise<void> => {
    if (!state.ready && !state.error) {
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
};
