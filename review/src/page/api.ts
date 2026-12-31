import type { Shape } from "../../../core/src/shape.ts";
import type { Background, FilmDoc } from "../film-types.ts";
import type { NewNote, Note } from "../notes.mts";
import { filmForLaunch } from "./earlyTimeline.ts";

// Keep the film keys and optional build timings in sync with the SSE producer.
export type { ChangeEvent } from "../watch.mts";

export type ServerState = {
  engineKey: string;
  compileKey?: string;
  viewKey?: string;
  sceneKey?: string;
  fxKey?: string;
  walkKey?: string;
  bundleHash: string;
  scanWorkerHash?: string;
  scanCacheKey?: string;
  scanCache?: FilmDoc["scanCache"];
  error: string | null;
};

export function scanWorkerOptions({ scanWorkerHash, search, hardwareConcurrency }: {
  scanWorkerHash?: string; search: string; hardwareConcurrency?: number;
}) {
  if (!scanWorkerHash) return;
  const value = new URLSearchParams(search).get("workers");
  if (value === "0") return;
  const override = value && /^\d+$/.test(value) ? Number(value) : 0;
  const count = override >= 1 && override <= 32 ? override : Math.min(16, Math.max(1, (hardwareConcurrency ?? 4) - 2));
  return { url: `/scan-worker.js?v=${scanWorkerHash}`, count };
}

export const scanUrl = (name: string): string => `scan/${encodeURIComponent(name)}`;
export const mediaUrl = (name: string): string => `media/${encodeURIComponent(name)}`;
export const thumbUrl = (id: number): string => `thumbs/${id}.jpg`;

const readError = async (res: Response, fallback: string): Promise<string> => {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data.error === "string" && data.error) return data.error;
  } catch {
    // ignore non-JSON body
  }
  return `${fallback} (HTTP ${res.status})`;
};

export const checkScan = async (name: string): Promise<boolean> => {
  const res = await fetch(scanUrl(name), { method: "HEAD" });
  return res.ok;
};

export const fetchFilm = async (): Promise<FilmDoc> => {
  const res = await fetch("api/film", { cache: "no-store" });
  if (!res.ok) throw new Error(await readError(res, "could not load film"));
  return filmForLaunch(await res.json(), window.location.search);
};

export const fetchScanStamps = async (): Promise<FilmDoc["scanStamps"]> => {
  const res = await fetch("api/scan-stamps", { cache: "no-store" });
  if (!res.ok) throw new Error(await readError(res, "could not check scan files"));
  return res.json();
};

export const fetchState = async (): Promise<ServerState> => {
  const res = await fetch("api/state", { cache: "no-store" });
  if (!res.ok) throw new Error(await readError(res, "could not load server state"));
  return (await res.json()) as ServerState;
};

export const fetchNotes = async (): Promise<Note[]> => {
  const res = await fetch("api/notes", { cache: "no-store" });
  if (!res.ok) throw new Error(await readError(res, "could not load notes"));
  const data = (await res.json()) as { notes: Note[] };
  return data.notes;
};

export const createNote = async (note: NewNote, thumb?: string): Promise<Note> => {
  const res = await fetch("api/notes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(thumb !== undefined ? { note, thumb } : { note }),
  });
  if (!res.ok) throw new Error(await readError(res, "could not save note"));
  return (await res.json()) as Note;
};

export const patchNote = async (
  id: number,
  patch: Partial<Pick<Note, "text" | "status" | "reply">>,
): Promise<Note> => {
  const res = await fetch(`api/notes/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(await readError(res, "could not update note"));
  return (await res.json()) as Note;
};

export const removeNote = async (id: number): Promise<void> => {
  const res = await fetch(`api/notes/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await readError(res, "could not delete note"));
};

export const saveBackground = async (background: Background | null): Promise<void> => {
  const res = await fetch("api/background", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ background }),
  });
  if (!res.ok) throw new Error(await readError(res, "could not save background"));
};

export const saveShape = async (shape: Shape): Promise<FilmDoc> => {
  const res = await fetch("api/shape", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ shape }),
  });
  if (!res.ok) throw new Error(await readError(res, "Could not save the shape."));
  return filmForLaunch(await res.json(), window.location.search);
};
