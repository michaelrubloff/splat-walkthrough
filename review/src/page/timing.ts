import type { FilmChange } from "./liveValues.ts";

/**
 * base-read, base-uploaded: what the first picture needs is in page memory, then on the GPU. rest-read: a scan shown from
 * its base color is whole in page memory. first-frame: the first picture, labeled or not. exact-frame: the first full one.
 */
export type OpenStep = "state" | "film" | "mount-start" | "base-read" | "base-uploaded" | "engine-ready" | "first-frame"
  | "rest-read" | "exact-frame";
type Windows = [number, number][];
type Chain = { arrival: number; start: number; previous: Windows };
const key = "splat-review-timing";

export function createTiming(
  storage: Pick<Storage, "getItem" | "removeItem" | "setItem"> | null,
  now = () => performance.timeOrigin + performance.now(),
  log = (line: string) => console.log(line),
) {
  let post: number | undefined;
  const opened = new Set<string>();
  const pending = new WeakMap<object, Chain>();
  let restored: Chain | undefined;
  let active: Chain | undefined;
  let added: Windows = [];
  try {
    const raw = storage?.getItem(key);
    storage?.removeItem(key);
    if (raw) {
      const saved = JSON.parse(raw);
      if (Number.isFinite(saved?.start) && Array.isArray(saved.previous)) restored = saved;
    }
  } catch { /* Storage can be unavailable. */ }

  const step = (name: string, chain = active, at = now()) => {
    if (chain) log(`[timing] ${name} ${Math.round(at - chain.start)}`);
  };
  const watch = (windows: Windows) => {
    const previous = active?.previous ?? [];
    added = windows.filter(([a, b]) => !previous.some(([x, y]) => a === x && b === y));
  };
  return {
    open(name: OpenStep, at = performance.now()) {
      if (opened.has(name)) return;
      opened.add(name);
      log(`[timing] open:${name} ${Math.round(at)}`);
    },
    step,
    post() {
      const start = post = now();
      return () => { if (post === start) post = undefined; };
    },
    event(ev: object, previous: Windows) {
      const arrival = now();
      const chain = { arrival, start: post ?? arrival, previous };
      post = undefined;
      pending.set(ev, chain);
      step("event", chain, arrival);
    },
    decision(ev: object, kind: FilmChange, windows: Windows = []) {
      restored = undefined;
      active = pending.get(ev);
      step(`decision:${kind}`);
      watch(windows);
    },
    reload() {
      if (!active) return;
      try { storage?.setItem(key, JSON.stringify(active)); } catch { /* best effort */ }
      step("reload-start");
    },
    loaded(windows: Windows) {
      if (!restored) return;
      active = restored;
      restored = undefined;
      step("scan-loaded");
      watch(windows);
    },
    draw(seconds: number) {
      if (added.some(([a, b]) => seconds > a && seconds < b)) {
        step("frame-in-window");
        added = [];
      }
    },
  };
}

/** scripts/measure-speed.mts opens the window with ?measure=1. Without it the other two parameters mean nothing. */
export function measureOptions(search: string) {
  const params = new URLSearchParams(search);
  if (params.get("measure") !== "1") return;
  return {
    /** Never upload the view-dependent color, so the first picture stays. */
    holdRest: params.get("rest") === "hold",
    ...(params.get("backend") === "webgl2" && { backend: "webgl2" as const }),
  };
}

function pageTiming() {
  if (typeof window === "undefined" || new URLSearchParams(window.location.search).get("timing") !== "1") return;
  try { return createTiming(window.sessionStorage); } catch { return createTiming(null); }
}

export const timing = pageTiming();
