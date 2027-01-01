import { randomBytes } from "node:crypto";

/** How long after its last check-in an agent still counts as connected. */
export const CONNECTED_MS = 45_000;
/** How long a still waits for the page to answer. */
export const STILL_TIMEOUT_MS = 15_000;

export const NO_PAGE = "no page open: open the window in a browser";
export const STILL_LATE = "the page did not answer in time: check the window is open and visible, then try again";

export type AgentLinkOptions = {
  /**
   * Clock in ms; tests pass a fake one. The link only compares its own times with each other, so the default is a
   * monotonic clock: a change of the system clock neither ends a live caller nor keeps a gone one.
   */
  now?: () => number;
  connectedMs?: number;
  stillTimeoutMs?: number;
};

export type AgentStatus = { connected: boolean; push: boolean };

/** What a still asked of the page comes to: a JPEG at `t`, or why there is none (with the HTTP status to answer). */
export type Still = { jpeg: string; t: number; look?: string; provisional?: boolean };
export type StillResult = (Still & { ok: true }) | { ok: false; status: number; error: string };

type Pending = { resolve: (r: StillResult) => void; timer: NodeJS.Timeout };

/** How many checked-out callers the link remembers. */
const MAX_LEFT = 1000;
/** Past this many callers heard from, a sign of life also drops the ones gone by the time rule. */
const MAX_HEARD = 1000;

const CLOSING = "the window is closing: start it again and retry";

const oneLine = (s: unknown): string => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || "the page could not make a still";

/** The window's side of the agent link: who has checked in, and the stills the page owes. */
export function createAgentLink(o: AgentLinkOptions = {}) {
  const now = o.now ?? (() => performance.now());
  const connectedMs = o.connectedMs ?? CONNECTED_MS;
  const stillMs = o.stillTimeoutMs ?? STILL_TIMEOUT_MS;
  /** Check-ins: what the window shows (connected, push). */
  const callers = new Map<string, { at: number; push: boolean }>();
  /** The last sign of life of each caller: a check-in, or its own take, close or edit. */
  const heard = new Map<string, number>();
  /** Callers that checked out (their session ended): gone at once, until they check in again. */
  const left = new Set<string>();
  // All of this lives in memory only: after a window restart every caller is unseen until it checks in again.
  const startedAt = now();
  const pending = new Map<string, Pending>();
  const answered = new Set<string>();
  let stillSeq = 0;
  let closed = false;

  // A caller last heard from 45 s ago is gone by the time rule alone (its time is never before the start).
  const pruneHeard = (t: number): void => {
    for (const [id, at] of heard) if (t - at >= connectedMs) heard.delete(id);
  };

  const status = (): AgentStatus => {
    let connected = false;
    let push = false;
    const t = now();
    for (const [id, c] of callers) {
      if (t - c.at >= connectedMs) {
        callers.delete(id);
        continue;
      }
      connected = true;
      if (c.push) push = true;
    }
    pruneHeard(t);
    return { connected, push };
  };
  const shown = (change: () => void): boolean => {
    const before = status();
    change();
    const after = status();
    return before.connected !== after.connected || before.push !== after.push;
  };

  return {
    status,
    /** Whether the window heard from `caller` (a check-in, or its own take, close or edit) within the last 45 s. */
    isConnected(caller: string): boolean {
      const at = heard.get(caller);
      return !left.has(caller) && at !== undefined && now() - at < connectedMs;
    },
    /**
     * Whether `caller`'s session has ended: it checked out, or 45 s passed without a sign of life (live agents check in
     * every 15 s). A caller this window has not heard from (it restarted since, or the caller never checked in)
     * counts as gone only once the window itself has been up 45 s, so a live agent has time to check in again with
     * its id. A request a gone caller holds is handed to the next caller that takes or closes it (see requests.mts).
     */
    isGone(caller: string): boolean {
      if (left.has(caller)) return true;
      return now() - (heard.get(caller) ?? startedAt) >= connectedMs;
    },
    /** Records a check-in; `changed` says whether what the window shows (connected, push) moved. */
    checkin(caller: string | undefined, push: boolean): { caller: string; changed: boolean } {
      const id = caller ?? `agent-${randomBytes(3).toString("hex")}`;
      const changed = shown(() => {
        const t = now();
        left.delete(id);
        callers.set(id, { at: t, push });
        heard.set(id, t);
      });
      return { caller: id, changed };
    },
    /**
     * Records that `caller`'s session has ended (its MCP server checks out as it exits): it is gone at once, also in
     * the window's first 45 s, until it checks in again. `changed` as for a check-in.
     */
    checkout(caller: string): { changed: boolean } {
      return {
        changed: shown(() => {
          callers.delete(caller);
          heard.delete(caller);
          left.add(caller);
          // ids are never reused; the oldest marks go first (such a caller is gone by the time rule anyway)
          if (left.size > MAX_LEFT) left.delete(left.values().next().value as string);
        }),
      };
    },
    /**
     * A caller's own take, close or edit: a sign of life for `isGone`, so a client that does not check in keeps its
     * request for 45 s after its last call. What the window shows (check-ins) does not change; a caller that checked
     * out stays gone until it checks in again.
     */
    touch(caller: string): void {
      if (left.has(caller)) return;
      const t = now();
      // Only `status` pruned before, and nothing calls it per tool call: a client with a new id on every call grew this.
      if (heard.size >= MAX_HEARD) pruneHeard(t);
      heard.set(caller, t);
    },
    /** How many callers the link remembers hearing from (it stays bounded; for tests). */
    heardCount(): number {
      return heard.size;
    },
    /**
     * Asks the page for a still: `ask` sends the event with the new id. Resolves when the page answers, or with
     * a 504 once the timeout passes. Without a page listening the caller never gets here (see `pages`).
     */
    askStill(ask: (id: string) => void): Promise<StillResult> {
      const id = `s${++stillSeq}`;
      return new Promise<StillResult>((resolve) => {
        // After close no page will answer, and a 15 s timer would hold the closing process up.
        if (closed) return resolve({ ok: false, status: 503, error: CLOSING });
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ ok: false, status: 504, error: STILL_LATE });
        }, stillMs);
        pending.set(id, { resolve, timer });
        try {
          ask(id);
        } catch (err) {
          clearTimeout(timer);
          pending.delete(id);
          resolve({ ok: false, status: 503, error: oneLine(err instanceof Error ? err.message : String(err)) });
        }
      });
    },
    /** The page's answer to still `id`. "unknown" when no such request is waiting (late, or never asked). */
    answerStill(id: string, answer: Still | { error: string }): "ok" | "again" | "unknown" {
      const p = pending.get(id);
      if (!p) return answered.has(id) ? "again" : "unknown";
      // Built before the wait is cleared: should it throw, the still still times out instead of hanging.
      const result: StillResult = "error" in answer ? { ok: false, status: 503, error: oneLine(answer.error) } : { ok: true, ...answer };
      clearTimeout(p.timer);
      pending.delete(id);
      answered.add(id);
      if (answered.size > 200) answered.delete(answered.values().next().value as string);
      p.resolve(result);
      return "ok";
    },
    /** Ends every wait and refuses new ones (the window is closing). */
    close(): void {
      closed = true;
      for (const [id, p] of pending) {
        clearTimeout(p.timer);
        pending.delete(id);
        p.resolve({ ok: false, status: 503, error: CLOSING });
      }
    },
  };
}

export type AgentLink = ReturnType<typeof createAgentLink>;
