import { randomBytes } from "node:crypto";

/** How long after its last check-in an agent still counts as connected. */
export const CONNECTED_MS = 45_000;
/** How long a still waits for the page to answer. */
export const STILL_TIMEOUT_MS = 15_000;

export const NO_PAGE = "no page open: open the window in a browser";
export const STILL_LATE = "the page did not answer in time: check the window is open and visible, then try again";

export type AgentLinkOptions = {
  /** Clock in ms; tests pass a fake one. */
  now?: () => number;
  connectedMs?: number;
  stillTimeoutMs?: number;
};

export type AgentStatus = { connected: boolean; push: boolean };

/** What a still asked of the page comes to: a JPEG at `t`, or why there is none (with the HTTP status to answer). */
export type StillResult = { ok: true; jpeg: string; t: number } | { ok: false; status: number; error: string };

type Pending = { resolve: (r: StillResult) => void; timer: NodeJS.Timeout };

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim().slice(0, 300) || "the page could not make a still";

/** The window's side of the agent link: who has checked in, and the stills the page owes. */
export function createAgentLink(o: AgentLinkOptions = {}) {
  const now = o.now ?? Date.now;
  const connectedMs = o.connectedMs ?? CONNECTED_MS;
  const stillMs = o.stillTimeoutMs ?? STILL_TIMEOUT_MS;
  const callers = new Map<string, { at: number; push: boolean }>();
  // Check-ins live in memory only: after a window restart every caller is unseen until it checks in again.
  const startedAt = now();
  const pending = new Map<string, Pending>();
  const answered = new Set<string>();
  let stillSeq = 0;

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
    return { connected, push };
  };

  return {
    status,
    /** Whether `caller` checked in within the last 45 s. */
    isConnected(caller: string): boolean {
      const c = callers.get(caller);
      return c !== undefined && now() - c.at < connectedMs;
    },
    /**
     * Whether `caller`'s session has ended: 45 s without a check-in (live agents check in every 15 s). A caller this
     * window has not heard from (it restarted since, or the caller never checked in) counts as gone only once the
     * window itself has been up 45 s, so a live agent has time to check in again with its id. A request a gone caller
     * holds is handed to the next caller that takes or closes it (see requests.mts).
     */
    isGone(caller: string): boolean {
      const t = now();
      const c = callers.get(caller);
      return t - (c ? c.at : startedAt) >= connectedMs;
    },
    /** Records a check-in; `changed` says whether what the window shows (connected, push) moved. */
    checkin(caller: string | undefined, push: boolean): { caller: string; changed: boolean } {
      const before = status();
      const id = caller ?? `agent-${randomBytes(3).toString("hex")}`;
      callers.set(id, { at: now(), push });
      const after = status();
      return { caller: id, changed: before.connected !== after.connected || before.push !== after.push };
    },
    /**
     * Asks the page for a still: `ask` sends the event with the new id. Resolves when the page answers, or with
     * a 504 once the timeout passes. Without a page listening the caller never gets here (see `pages`).
     */
    askStill(ask: (id: string) => void): Promise<StillResult> {
      const id = `s${++stillSeq}`;
      return new Promise<StillResult>((resolve) => {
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
    answerStill(id: string, answer: { jpeg: string; t: number } | { error: string }): "ok" | "again" | "unknown" {
      const p = pending.get(id);
      if (!p) return answered.has(id) ? "again" : "unknown";
      clearTimeout(p.timer);
      pending.delete(id);
      answered.add(id);
      if (answered.size > 200) answered.delete(answered.values().next().value as string);
      p.resolve("error" in answer ? { ok: false, status: 503, error: oneLine(answer.error) } : { ok: true, ...answer });
      return "ok";
    },
    /** Ends every wait (the window is closing). */
    close(): void {
      for (const [id, p] of pending) {
        clearTimeout(p.timer);
        pending.delete(id);
        p.resolve({ ok: false, status: 503, error: "the window is closing: start it again and retry" });
      }
    },
  };
}

export type AgentLink = ReturnType<typeof createAgentLink>;
