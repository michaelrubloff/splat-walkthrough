const WINDOW_MS = 1000;

export type SortLoop = {
  kick: () => boolean;
  idle: () => Promise<void>;
  perSecond: (now?: number) => number;
  repeatedError: () => string | null;
};

export const createSortLoop = (
  update: () => Promise<unknown>,
  now: () => number = () => performance.now(),
): SortLoop => {
  let inFlight: Promise<void> | null = null;
  const completedAt: number[] = [];
  let consecutiveErrors = 0;
  let lastError: string | null = null;

  const prune = (t: number): void => {
    while (completedAt.length > 0 && t - completedAt[0] > WINDOW_MS) {
      completedAt.shift();
    }
  };

  const kick = (): boolean => {
    if (inFlight !== null) return false;
    let raw: Promise<unknown>;
    try {
      raw = Promise.resolve(update());
    } catch (err) {
      raw = Promise.reject(err);
    }
    const run = raw
      .then(
        () => {
          const t = now();
          completedAt.push(t);
          prune(t);
          consecutiveErrors = 0;
          lastError = null;
        },
        (err: unknown) => {
          consecutiveErrors += 1;
          lastError = err instanceof Error ? err.message : String(err);
        },
      )
      .finally(() => {
        if (inFlight === run) {
          inFlight = null;
        }
      });
    inFlight = run;
    return true;
  };

  const idle = async (): Promise<void> => {
    while (inFlight !== null) {
      await inFlight;
    }
  };

  const perSecond = (t = now()): number => {
    prune(t);
    return completedAt.length;
  };

  const repeatedError = (): string | null => (consecutiveErrors >= 2 ? lastError : null);

  return { kick, idle, perSecond, repeatedError };
};
