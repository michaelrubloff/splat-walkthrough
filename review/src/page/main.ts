import type { Mode } from "@project/phone.ts";
import type { FilmDoc } from "../film-types.ts";
import { checkScan, fetchFilm, fetchState } from "./api.ts";
import { createView, type View } from "./view.ts";

type ReviewConfig = {
  res: "preview" | "1080p";
  size: [number, number];
};

type ExactStatus = "exact" | "close" | "live" | "unsettled";

export type ReviewState = {
  ready: boolean;
  frame: number;
  exact: ExactStatus;
  engineKey: string;
  bundleHash: string;
  error: string | null;
  reloads: number;
  gl: string;
};

type ReviewHook = {
  state: () => ReviewState;
  seek: (frame: number) => Promise<void>;
  canvasPng: () => string;
};

type ReviewWindow = Window & {
  __REVIEW__?: ReviewConfig;
  __review?: ReviewHook;
};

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
  engineKey: "",
  bundleHash: "",
  error: null,
  reloads: countReloads(),
  gl: "",
};

const elName = document.getElementById("project-name");
const elMove = document.getElementById("move-badge");
const elFrame = document.getElementById("frame-readout");
const elExact = document.getElementById("exact-badge");
const elRes = document.getElementById("res-badge");
const elStage = document.getElementById("stage");
const elError = document.getElementById("error-banner");

let film: FilmDoc | null = null;
let view: View | null = null;

const updateHud = (): void => {
  if (elName && film) elName.textContent = film.project.name;
  if (elMove && film) elMove.textContent = film.move;
  if (elRes) elRes.textContent = `${cfg.size[0]} x ${cfg.size[1]} (${cfg.res})`;
  if (elFrame) {
    const total = film ? film.timeline.frames : 0;
    elFrame.textContent = total > 0 ? `frame ${state.frame} / ${total}` : `frame ${state.frame}`;
  }
  if (elExact) {
    const label = state.error ? "error" : state.ready ? state.exact : "loading";
    elExact.textContent = label;
    elExact.dataset.status = label;
  }
};

const showError = (err: unknown): string => {
  const msg = err instanceof Error ? err.message : String(err);
  state.error = msg;
  state.ready = false;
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

const init = async (): Promise<void> => {
  updateHud();
  if (!elStage) {
    throw new Error("page is missing the #stage element");
  }
  const [w, h] = cfg.size;
  elStage.style.aspectRatio = `${w} / ${h}`;
  elStage.style.width = `min(100%, calc((100vh - 76px) * ${w / h}))`;

  const serverState = await fetchState();
  state.engineKey = serverState.engineKey;
  state.bundleHash = serverState.bundleHash;
  if (serverState.error) {
    throw new Error(serverState.error);
  }

  film = await fetchFilm();
  state.engineKey = film.engineKey;
  document.title = `${film.project.name} - review`;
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

  const exact = await view.drawExact(0, mode);
  // Read one pixel to force shader compilation and pipeline flush during startup.
  const gl = view.canvas.getContext("webgl2") ?? view.canvas.getContext("webgl");
  gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));

  state.frame = 0;
  state.exact = exact;
  state.ready = true;
  clearError();
  updateHud();
};

const initPromise: Promise<void> = init().catch((err) => {
  showError(err);
});

W.__review = {
  state: (): ReviewState => ({ ...state }),
  seek: async (frame: number): Promise<void> => {
    await initPromise;
    if (state.error) {
      throw new Error(state.error);
    }
    if (!view || !film) {
      throw new Error("review view is not ready");
    }
    if (!Number.isFinite(frame)) {
      throw new Error(`invalid frame: ${String(frame)}`);
    }
    const maxFrame = Math.max(0, film.track.frames.length - 1);
    const target = Math.max(0, Math.min(maxFrame, Math.round(frame)));
    try {
      const exact = await view.drawExact(target, mode);
      state.frame = target;
      state.exact = exact;
      updateHud();
    } catch (err) {
      const msg = showError(err);
      throw new Error(msg);
    }
  },
  canvasPng: (): string => {
    if (!view) {
      throw new Error(state.error ?? "review view is not ready");
    }
    return view.canvas.toDataURL("image/png");
  },
};
