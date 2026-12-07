export type Scale = {
  durationS: number;
  widthPx: number;
  zoom: number;
  offsetS: number;
};

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 64;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export const clampOffset = (s: Scale, offsetS: number): number => {
  if (!Number.isFinite(s.durationS) || s.durationS <= 0) return 0;
  const zoom = clamp(Number.isFinite(s.zoom) ? s.zoom : MIN_ZOOM, MIN_ZOOM, MAX_ZOOM);
  const visibleS = s.durationS / zoom;
  const maxOffset = Math.max(0, s.durationS - visibleS);
  if (!Number.isFinite(offsetS)) return 0;
  return clamp(offsetS, 0, maxOffset);
};

export const xOf = (s: Scale, t: number): number => {
  if (!Number.isFinite(s.durationS) || s.durationS <= 0) return 0;
  if (!Number.isFinite(s.widthPx) || s.widthPx <= 0) return 0;
  if (!Number.isFinite(s.zoom) || s.zoom <= 0) return 0;
  const visibleS = s.durationS / s.zoom;
  return ((t - s.offsetS) / visibleS) * s.widthPx;
};

export const tOf = (s: Scale, x: number): number => {
  if (!Number.isFinite(s.durationS) || s.durationS <= 0) return 0;
  if (!Number.isFinite(s.widthPx) || s.widthPx <= 0) return 0;
  if (!Number.isFinite(s.zoom) || s.zoom <= 0) return 0;
  const visibleS = s.durationS / s.zoom;
  return s.offsetS + (x / s.widthPx) * visibleS;
};

export const zoomAt = (s: Scale, x: number, factor: number): Scale => {
  const curZoom = clamp(Number.isFinite(s.zoom) ? s.zoom : MIN_ZOOM, MIN_ZOOM, MAX_ZOOM);
  const nextZoom =
    Number.isFinite(factor) && factor > 0 ? clamp(curZoom * factor, MIN_ZOOM, MAX_ZOOM) : curZoom;
  if (
    !Number.isFinite(s.durationS) ||
    s.durationS <= 0 ||
    !Number.isFinite(s.widthPx) ||
    s.widthPx <= 0
  ) {
    return { ...s, zoom: nextZoom, offsetS: 0 };
  }
  const anchorT = tOf({ ...s, zoom: curZoom }, x);
  const nextVisible = s.durationS / nextZoom;
  const rawOffset = anchorT - (x / s.widthPx) * nextVisible;
  const maxOffset = Math.max(0, s.durationS - nextVisible);
  const offsetS = clamp(rawOffset, 0, maxOffset);
  return { durationS: s.durationS, widthPx: s.widthPx, zoom: nextZoom, offsetS };
};

export const frameAt = (s: Scale, x: number, fps: number, frames: number): number => {
  if (!Number.isFinite(frames) || frames <= 0) return 0;
  const maxFrame = Math.max(0, Math.floor(frames) - 1);
  if (!Number.isFinite(fps) || fps <= 0) return 0;
  const raw = Math.round(tOf(s, x) * fps);
  if (!Number.isFinite(raw)) return 0;
  return clamp(raw, 0, maxFrame);
};
