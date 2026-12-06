import type { Stale } from "./film-types.ts";
import type { TimeEstimate } from "./render-types.ts";

export const UNKNOWN_ENGINE_REASON = "This project's render engine could not be detected.";

export const formatMiB = (mib: number | null): string => {
  if (mib === null) return "unknown";
  if (mib >= 1024) {
    const gb = mib / 1024;
    if (gb >= 10) return `${Math.round(gb)} GB`;
    const rounded = Number(gb.toFixed(1));
    return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} GB`;
  }
  return `${Math.round(mib)} MB`;
};

export const formatDuration = (seconds: number): string => {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return m > 0 ? `${h} h ${m} min` : `${h} h`;
  }
  return rem > 0 ? `${m} min ${rem} s` : `${m} min`;
};

const formatApproxUnit = (seconds: number): { text: string; unit: "s" | "min" | "h"; value: number } => {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) {
    return { text: `${s} s`, unit: "s", value: s };
  }
  if (s < 3600) {
    const mins = Math.max(1, Math.round(s / 60));
    return { text: `${mins} min`, unit: "min", value: mins };
  }
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  if (m === 60) {
    return { text: `${h + 1} h`, unit: "h", value: h + 1 };
  }
  return {
    text: m > 0 ? `${h} h ${m} min` : `${h} h`,
    unit: "h",
    value: h + m / 60,
  };
};

/**
 * Format an estimated time range in plain words, such as:
 *   "about 2 min, between 1 and 5 min"
 *   "about 45 s, between 23 and 90 s"
 *   "about 1 h 10 min, between 35 min and 3 h 30 min"
 */
export const formatReadableTimeRange = (time: TimeEstimate): string => {
  const exp = formatApproxUnit(time.expectedSeconds);
  const lo = formatApproxUnit(time.minSeconds);
  const hi = formatApproxUnit(time.maxSeconds);

  if (lo.text === hi.text) {
    return `about ${exp.text}`;
  }
  if (lo.unit === hi.unit && (lo.unit === "s" || lo.unit === "min")) {
    return `about ${exp.text}, between ${lo.value} and ${hi.value} ${hi.unit}`;
  }
  return `about ${exp.text}, between ${lo.text} and ${hi.text}`;
};

export const staleWarningLines = (stale: Stale | null): string[] => {
  if (!stale) return [];
  const lines: string[] = [];
  if (stale.sound !== null) {
    lines.push("Sound: built for an earlier walk (run the sound tools again)");
  }
  if (stale.focus !== null) {
    lines.push(`Focus: ${stale.focus}`);
  }
  if (stale.exposure !== null) {
    lines.push(`Exposure: ${stale.exposure}`);
  }
  return lines;
};
