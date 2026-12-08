export type FrameRunner<T> = {
  /** Request a draw. While one is running, newer requests replace any queued one. Resolves true if drawn, false if dropped. */
  tick: (req: T) => Promise<boolean>;
  /** True while a draw is running or another request is queued behind it. */
  isBusy: () => boolean;
  /** Resolves after the active draw and any queued draw finish. */
  idle: () => Promise<void>;
  /** Drop any queued request that has not started yet. */
  cancelPending: () => void;
};

type Queued<T> = {
  req: T;
  resolve: (drawn: boolean) => void;
  reject: (err: unknown) => void;
};

/**
 * Single-flight frame runner for engines whose renderFrame awaits a full GPU frame.
 * At most one draw runs at a time. Ticks arriving while a draw is pending drop to the
 * newest request, which starts as soon as the current draw resolves.
 */
export const createFrameRunner = <T>(draw: (req: T) => Promise<void>): FrameRunner<T> => {
  let active: Promise<void> | null = null;
  let pending: Queued<T> | null = null;

  const start = (entry: Queued<T>): void => {
    let raw: Promise<void>;
    try {
      raw = Promise.resolve(draw(entry.req));
    } catch (err) {
      raw = Promise.reject(err);
    }
    const advance = (): void => {
      if (active !== run) return;
      const next = pending;
      pending = null;
      if (next) {
        start(next);
      } else {
        active = null;
      }
    };
    const run = raw.then(
      () => {
        advance();
        entry.resolve(true);
      },
      (err: unknown) => {
        advance();
        entry.reject(err);
      },
    );
    active = run;
  };

  const tick = (req: T): Promise<boolean> =>
    new Promise<boolean>((resolve, reject) => {
      const entry: Queued<T> = { req, resolve, reject };
      if (active === null) {
        start(entry);
        return;
      }
      if (pending !== null) {
        const dropped = pending;
        pending = entry;
        dropped.resolve(false);
        return;
      }
      pending = entry;
    });

  const isBusy = (): boolean => active !== null || pending !== null;

  const idle = async (): Promise<void> => {
    while (active !== null) {
      await active;
    }
  };

  const cancelPending = (): void => {
    if (pending === null) return;
    const dropped = pending;
    pending = null;
    dropped.resolve(false);
  };

  return { tick, isBusy, idle, cancelPending };
};
