// Claude Code's live push (research preview). Listens to the window's event stream and tells the caller which
// submitted requests are new, once each. A push is only a nudge: on every connect or reconnect the submitted requests
// are listed again, because the stream does not replay what was missed, and ids already pushed are skipped.
import { readLiveState } from "../src/stateFile.mts";
import { callWindow } from "./windowClient.mts";

export type WatchOptions = {
  /** First wait before reconnecting; doubles up to `maxRetryMs`. */
  retryMs?: number;
  maxRetryMs?: number;
};

/** The notification's params: `meta.request_ids` is a comma-separated string, as channel meta must be strings. */
export const channelParams = (ids: string[]): { content: string; meta: { request_ids: string } } => ({
  content: `${ids.length} request(s) submitted in the review window. Call take_request.`,
  meta: { request_ids: ids.join(",") },
});

type Listed = { requests?: { id?: unknown }[] };

/**
 * Watches the window for submitted requests. `onNew` gets only ids it has not been given before (the set lives as long
 * as the watcher); if it throws, those ids stay unpushed and are offered again at the next sync. Returns a stop function.
 */
export function watchSubmissions(
  projectDir: string,
  onNew: (ids: string[]) => void | Promise<void>,
  opts: WatchOptions = {},
): () => void {
  const pushed = new Set<string>();
  const minWait = opts.retryMs ?? 400;
  const maxWait = opts.maxRetryMs ?? 5_000;
  const stop = new AbortController();

  const sync = async (): Promise<void> => {
    let listed: Listed;
    try {
      listed = await callWindow<Listed>(projectDir, "GET", "/api/v1/requests?stage=submitted");
    } catch {
      return; // window gone or busy: the next event or reconnect lists again
    }
    const submitted = (listed.requests ?? []).map((r) => r.id).filter((id): id is string => typeof id === "string");
    // An id that left `submitted` (withdrawn, taken) is forgotten: submitting it again is a new event.
    const now = new Set(submitted);
    for (const id of pushed) if (!now.has(id)) pushed.delete(id);
    const ids = submitted.filter((id) => !pushed.has(id));
    if (ids.length === 0) return;
    try {
      await onNew(ids);
    } catch {
      return;
    }
    for (const id of ids) pushed.add(id);
  };

  // One sync at a time; an event that arrives mid-sync asks for one more.
  let syncing: Promise<void> | null = null;
  let again = false;
  const requestSync = (): Promise<void> => {
    if (syncing) {
      again = true;
      return syncing;
    }
    syncing = (async () => {
      do {
        again = false;
        await sync();
      } while (again && !stop.signal.aborted);
    })().finally(() => {
      syncing = null;
    });
    return syncing;
  };

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      stop.signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
    });

  /** Reads one connection until it ends; true when it was up. */
  const listen = async (port: number): Promise<boolean> => {
    const res = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: stop.signal, headers: { accept: "text/event-stream" } });
    if (!res.ok || !res.body) {
      void res.body?.cancel().catch(() => {});
      return false;
    }
    // Connected: list now (covers requests submitted while the stream was down), then on every `requests` event.
    void requestSync();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buf.search(/\r?\n\r?\n/)) >= 0) {
          const block = buf.slice(0, end);
          buf = buf.slice(end).replace(/^\r?\n\r?\n/, "");
          for (const line of block.split(/\r?\n/)) {
            if (!line.startsWith("data:")) continue;
            try {
              if ((JSON.parse(line.slice(5)) as { type?: unknown }).type === "requests") void requestSync();
            } catch {
              // not JSON: ignore
            }
          }
        }
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    return true;
  };

  void (async () => {
    let wait = minWait;
    while (!stop.signal.aborted) {
      let up = false;
      try {
        const state = await readLiveState(projectDir);
        if (state) up = await listen(state.port);
      } catch {
        // dropped or refused: reconnect below
      }
      if (stop.signal.aborted) break;
      wait = up ? minWait : Math.min(wait * 2, maxWait);
      await sleep(wait);
    }
  })();

  return () => stop.abort();
}
