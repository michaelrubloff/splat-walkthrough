// A thin client of the review window's /api/v1 routes. The state file is re-read and hello confirmed on every call,
// so a window that was closed, restarted or crashed is noticed at once and never talked to on a dead port.
import { resolve } from "node:path";
import { readLiveState } from "../src/stateFile.mts";

/** How to start the window, as this server's own copy of review.mts (absolute, forward slashes, quoted if it has a space). */
const REVIEW_CLI = resolve(import.meta.dirname, "..", "review.mts").replaceAll("\\", "/");
export const START_COMMAND = `node ${REVIEW_CLI.includes(" ") ? `"${REVIEW_CLI}"` : REVIEW_CLI} timeline <project>`;
export const START_HINT = `window not running: start it with ${START_COMMAND}`;
const CALL_TIMEOUT_MS = 25_000;
export const CHECKIN_MS = 15_000;

export class WindowClosedError extends Error {
  constructor() {
    super(START_HINT);
    this.name = "WindowClosedError";
  }
}

/** The window answered with an error status; `message` is its one-line `error` text. */
export class WindowError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.name = "WindowError";
    this.status = status;
    this.body = body;
  }
}

type Tap = (method: string, path: string, status: number, body: unknown) => void;
let tap: Tap | null = null;
/** For tests: sees every answer the window gave. */
export const setAnswerTap = (fn: Tap | null): void => {
  tap = fn;
};

export async function callWindow<T>(projectDir: string, method: string, path: string, body?: unknown): Promise<T> {
  const state = await readLiveState(projectDir);
  if (!state) throw new WindowClosedError();
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${state.port}${path}`, {
      method,
      headers: method === "GET" || method === "DELETE" ? undefined : { "content-type": "application/json" },
      body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (err) {
    if ((err as Error).name === "TimeoutError") throw new Error(`the window did not answer ${method} ${path} in time: try again`);
    throw new WindowClosedError();
  }
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  tap?.(method, path, res.status, parsed);
  if (!res.ok) {
    const line = parsed && typeof parsed === "object" && typeof (parsed as { error?: unknown }).error === "string"
      ? (parsed as { error: string }).error
      : `the window answered ${res.status} to ${method} ${path}`;
    throw new WindowError(res.status, line, parsed);
  }
  return parsed as T;
}

export type Checkin = {
  /** The caller id the window gave this server (checks in first if there is none yet); undefined when the window is closed. */
  caller(): Promise<string | undefined>;
  /** Stops checking in; a check-in already on its way no longer sets anything that would be sent again. */
  stop(): void;
  /**
   * Stops checking in and tells the window this caller has left, so a request it holds goes to the next session at
   * once rather than after 45 s. It first waits for a check-in already on its way (it must not land after the
   * check-out). Never throws, and gives up after `ms`.
   */
  checkout(ms?: number): Promise<void>;
};

/** How long a check-out may hold up this server's exit. */
export const CHECKOUT_MS = 500;

/** Checks in now and every 15 s while the window is up, so the window shows an agent connected. */
export function startCheckin(projectDir: string, push: boolean): Checkin {
  let id: string | undefined;
  let stopped = false;
  let onTheWay: Promise<string | undefined> | null = null;
  const beat = (): Promise<string | undefined> => {
    if (stopped) return Promise.resolve(id);
    if (onTheWay) return onTheWay;
    onTheWay = (async () => {
      try {
        const got = await callWindow<{ caller: string }>(projectDir, "POST", "/api/v1/agent/checkin", { ...(id ? { caller: id } : {}), push });
        id = got.caller;
      } catch {
        // window closed or busy: try again at the next beat
      } finally {
        onTheWay = null;
      }
      return id;
    })();
    return onTheWay;
  };
  void beat();
  const timer = setInterval(() => void beat(), CHECKIN_MS);
  timer.unref();
  const stop = (): void => {
    stopped = true;
    clearInterval(timer);
  };
  return {
    caller: () => (id ? Promise.resolve(id) : beat()),
    stop,
    checkout: async (ms = CHECKOUT_MS) => {
      stop();
      let late: NodeJS.Timeout | undefined;
      const cap = new Promise<void>((r) => {
        late = setTimeout(r, ms);
        late.unref();
      });
      const out = (async () => {
        if (onTheWay) await onTheWay; // the window must see this check-in before the check-out, never after
        if (!id) return;
        await callWindow(projectDir, "POST", "/api/v1/agent/checkout", { caller: id }).catch(() => {});
      })();
      await Promise.race([out, cap]);
      clearTimeout(late);
    },
  };
}
