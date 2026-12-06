import type { Mode } from "@project/phone.ts";
import type { FilmDoc } from "../film-types.ts";
import { checkScan, fetchFilm, fetchState, mediaUrl } from "./api.ts";
import { createPlayer, type Player } from "./player.ts";
import { createView, type View } from "./view.ts";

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
  play: () => void;
  pause: () => Promise<void>;
  setLoop: (a: number, b: number) => void;
  clearLoop: () => void;
  timings: () => LiveTimings;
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
const elLoop = document.getElementById("loop-readout");
const elExact = document.getElementById("exact-badge");
const elRes = document.getElementById("res-badge");
const elStage = document.getElementById("stage");
const elError = document.getElementById("error-banner");
const elSoftwareNotice = document.getElementById("software-notice");
const elAudio = document.getElementById("film-audio") as HTMLAudioElement | null;
const elSoundHint = document.getElementById("sound-hint");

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
let softwareRenderer = false;

let canvasFrame = -1;
let drawInFlight = false;
let pendingExact: PendingExact | null = null;
let rafId: number | null = null;
let fpsResetTimer: number | null = null;

const liveDraws: { at: number; totalMs: number }[] = [];

let hasSound = false;
let muted = false;
let audioBlocked = false;
let pendingAudioTime: number | null = null;
let lastAudioFrame: number | null = null;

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
  if (frames === 0) {
    return { sortMs: 0, splatMs: 0, sensorMs: 0, imageMs: 0, totalMs: 0, frames: 0 };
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

const updateSoundUi = (): void => {
  if (btnMute) {
    if (!hasSound) {
      btnMute.disabled = true;
      btnMute.textContent = "no sound file";
      btnMute.setAttribute("aria-pressed", "false");
    } else {
      btnMute.disabled = !state.ready || state.error !== null;
      btnMute.textContent = muted ? "Unmute" : "Mute";
      btnMute.setAttribute("aria-pressed", String(muted));
    }
  }
  if (elSoundHint) {
    elSoundHint.hidden = !(hasSound && audioBlocked && state.playing);
  }
};

const startAudio = (frame: number): void => {
  if (!hasSound || !elAudio) return;
  elAudio.muted = muted;
  const target = playheadTime(frame);
  if (Number.isFinite(elAudio.duration) && elAudio.duration > 0 && target >= elAudio.duration) {
    setAudioTime(elAudio.duration);
    elAudio.pause();
    audioBlocked = false;
    updateSoundUi();
    return;
  }
  setAudioTime(target);
  try {
    const playResult = elAudio.play();
    if (playResult && typeof playResult.then === "function") {
      void playResult.then(
        () => {
          audioBlocked = false;
          updateSoundUi();
        },
        () => {
          audioBlocked = true;
          updateSoundUi();
        },
      );
    } else {
      audioBlocked = false;
      updateSoundUi();
    }
  } catch {
    audioBlocked = true;
    updateSoundUi();
  }
};

const stopAudio = (): void => {
  if (elAudio && !elAudio.paused) {
    elAudio.pause();
  }
  lastAudioFrame = null;
  audioBlocked = false;
  updateSoundUi();
};

const syncAudioDuringPlay = (frame: number, loop: [number, number] | null): void => {
  if (!hasSound || !elAudio) return;
  const target = playheadTime(frame);
  const wrapped = loop !== null && lastAudioFrame !== null && frame < lastAudioFrame;
  lastAudioFrame = frame;

  if (wrapped) {
    setAudioTime(target);
    if (elAudio.paused && !audioBlocked) {
      startAudio(frame);
    }
    return;
  }

  if (audioBlocked || elAudio.paused) return;
  if (Number.isFinite(elAudio.duration) && elAudio.duration > 0 && target >= elAudio.duration - 0.05) {
    return;
  }
  if (Math.abs(elAudio.currentTime - target) > AUDIO_DRIFT_LIMIT_S) {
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
  if (elLoop) {
    elLoop.textContent = state.loop ? `loop ${state.loop[0]}-${state.loop[1]}` : "";
  }
  if (elExact) {
    const status = state.error ? "error" : state.ready ? state.exact : "loading";
    elExact.textContent = state.error ? "error" : state.ready ? exactLabel(state.exact) : "loading";
    elExact.dataset.status = status;
  }
  const controlsReady = state.ready && state.error === null;
  for (const btn of transportButtons) {
    if (btn) btn.disabled = !controlsReady;
  }
  if (btnPlay) {
    btnPlay.textContent = state.playing ? "Pause" : "Play";
  }
  if (btnLoopClear) {
    btnLoopClear.disabled = !controlsReady || state.loop === null;
  }
  updateSoundUi();
};

const showError = (err: unknown): string => {
  const msg = oneLineError(err);
  state.error = msg;
  state.ready = false;
  state.playing = false;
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
  const f = player.tick();
  const ps = player.state();
  if (!ps.playing) {
    state.playing = false;
    state.frame = f;
    state.loop = ps.loop;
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
    return;
  }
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
  if (hasSound) {
    setAudioTime(playheadTime(ps.frame));
  }
  updateHud();
  if (!state.playing) {
    await requestExact(ps.frame);
  }
};

const setLoopRange = (a: number, b: number): void => {
  const ready = requireReady();
  const prevFrame = ready.player.state().frame;
  ready.player.setLoop(a, b);
  const ps = ready.player.state();
  state.loop = ps.loop;
  state.frame = ps.frame;
  if (state.playing && ps.frame !== prevFrame && hasSound) {
    lastAudioFrame = ps.frame;
    setAudioTime(playheadTime(ps.frame));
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
    setLoopInAtPlayhead();
  } else if (e.key === "o" || e.key === "O") {
    e.preventDefault();
    setLoopOutAtPlayhead();
  } else if (e.key === "Escape") {
    e.preventDefault();
    clearLoopRange();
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
  elStage.style.aspectRatio = `${w} / ${h}`;
  elStage.style.width = `min(100%, calc((100vh - 132px) * ${w / h}))`;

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
  play: (): void => {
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
};
