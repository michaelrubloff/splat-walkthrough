/** What the viewer page of a pack knows, apart from the browser: its files, its address, its words and its looks. */
import type { Background, FilmDoc, FilmLook } from "../../film-types.ts";
import { latestLook, lookPreview, switchLook } from "../lookPreview.ts";
import { createResizeQueue } from "../resizeQueue.ts";
import type { View } from "../view.ts";

/** film.json of a pack. src/pack.mts builds it field by field: nothing else of the film leaves the project. */
export type StandFilm = {
  format: "splat-walkthrough-stand"; version: 1;
  move: FilmDoc["move"]; track: FilmDoc["track"]; background: Background | null; supports: FilmDoc["supports"];
  fxKey: string; fxWindows?: [number, number][]; durationS: number;
  looks: (Pick<FilmLook, "id" | "name" | "note" | "fx" | "fxWindows" | "background" | "fxKey">)[];
};
export type Pack = {
  title: string; credit: string; license: string; scan: { file: string; splats: number }; download: number;
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function readStandFilm(raw: unknown): StandFilm {
  if (!isObject(raw) || raw.format !== "splat-walkthrough-stand" || raw.version !== 1 || !isObject(raw.track) || !Array.isArray(raw.looks)) {
    throw Error("film.json is not this viewer's film");
  }
  if (!Array.isArray(raw.track.frames) || !raw.track.frames.length) throw Error("the film has no frames");
  return raw as StandFilm;
}

/** The viewer's film as the view reads one. What the pack left out is empty, and only the review window uses it. */
export const filmOf = (film: StandFilm): FilmDoc => ({
  ...film,
  looks: film.looks.map(look => ({ ...look, problem: null, cues: [], report: [], repaintKey: null })),
  timeline: { fps: film.track.fps, frames: film.track.frames.length, durationS: film.durationS, rows: [] },
  room: { C: [0, 0], A: [1, 0], N: [0, 1] }, perFrame: [], scanStamps: {},
}) as unknown as FilmDoc;

const SCAN_FILE = /^[\w-]+\.(?:ply|spz)$/;
export function readPack(raw: unknown): Pack {
  const text = (v: unknown): v is string => typeof v === "string";
  if (isObject(raw) && raw.format === "splat-walkthrough-pack" && raw.version === 1 && isObject(raw.scan) && isObject(raw.files) &&
    text(raw.title) && text(raw.credit) && text(raw.license)) {
    const { file, splats } = raw.scan;
    const sizes = Object.entries(raw.files).filter(([name]) => name.startsWith("scan/") || name === "film.json")
      .map(([, f]) => isObject(f) ? Number(f.bytes) : NaN);
    const download = sizes.reduce((a, b) => a + b, 0);
    if (text(file) && SCAN_FILE.test(file) && Number.isFinite(splats) && Number.isFinite(download)) {
      return { title: raw.title, credit: raw.credit, license: raw.license, scan: { file, splats: Number(splats) }, download };
    }
  }
  throw Error("pack.json cannot be read");
}

/** 96 bytes a splat with full color detail, and room for the picture itself. */
export function loadText({ download, scan }: Pack): string {
  const size = download >= 1e9 ? (download / 1e9).toFixed(1) + " GB" : Math.max(1, Math.round(download / 1e6)) + " MB";
  return `This page downloads ${size} and needs a graphics card with about ${(scan.splats * 96 / 1e9 + 0.4).toFixed(1)} GB of free memory.`;
}

export function parseAddress(search: string, film: FilmDoc): { look: string | null; frame: number } {
  const params = new URLSearchParams(search);
  const look = film.looks?.find(l => l.id === params.get("look"))?.id ?? null;
  const t = Number(params.get("t")), last = film.track.frames.length - 1;
  return { look, frame: Number.isFinite(t) && t > 0 ? Math.min(last, Math.round(t * film.track.fps)) : 0 };
}
export function addressOf(look: string | null, frame: number, fps: number): string {
  const params = new URLSearchParams();
  if (look !== null) params.set("look", look);
  if (frame > 0) params.set("t", String(Number((frame / fps).toFixed(3))));
  return "?" + params;
}

export const lookButtons = (film: FilmDoc): { id: string | null; name: string; note: string }[] => [
  { id: null, name: "As scanned", note: "" },
  ...(film.looks ?? []).map(({ id, name, note }) => ({ id, name, note: note ?? "" })),
];
export function nextLook(film: FilmDoc, id: string | null): string | null {
  const ids = lookButtons(film).map(b => b.id);
  return ids[(ids.indexOf(id) + 1) % ids.length];
}

export const NO_WEBGPU = "This browser has no WebGPU, so the picture is drawn a slower way. Playing may skip pictures.";
export const DEVICE_LOST = "The graphics card stopped drawing this page. Reload the page to start again.";
/** One sentence for the person. The error itself goes to the console. */
export function failureText(error: unknown): string {
  const { name = "", message = String(error) } = error instanceof Error ? error : {};
  if (name === "GPUOutOfMemoryError" || /out[- ]of[- ]memory|exceeds the available GPU memory|WebGL error 1285\b|allocation failed/i.test(message)) {
    return "The graphics card ran out of memory. Close other tabs and games, then reload the page.";
  }
  if (/device (?:is |was )?lost|context lost/i.test(message)) return DEVICE_LOST;
  if (/pack\.json|film\.json|viewer's film|no frames/.test(message)) return "This folder is not complete. Make the pack again.";
  if (/plyStream|spz|\.ply\b|failed to fetch|HTTP \d|scan file/i.test(message)) return "The scan file could not be read. Check that the folder is complete, then reload the page.";
  return "The picture could not be drawn. Reload the page, or try another browser.";
}

type Switchable = { swapFx: NonNullable<View["swapFx"]>; setBackground: View["setBackground"] };
/** One look at a time. Of several clicks only the last is drawn. A look that fails gives the film back. */
export function lookSwitcher(film: FilmDoc, view: Switchable, shown: (film: FilmDoc) => void | Promise<void>, reload: () => void) {
  const preview = lookPreview(), queue = createResizeQueue();
  let current = film;
  const show = latestLook(queue, async id => {
    try {
      await switchLook(id, {
        select: next => { current = preview.select(film, next); return false; },
        swap: () => view.swapFx(current),
        background: () => view.setBackground(current.background),
        remount: async () => {},
        reload,
      });
    } finally {
      await shown(current);
    }
  });
  return { show, run: queue.run, get id() { return preview.id; }, get film() { return current; } };
}
