import type { ScanStage } from "../../../core/src/scanStage.ts";

/** What the badge says of the picture. While its scan is still loading it is neither exact, close nor light live playback. */
export const exactStatus = (raw: "exact" | "live" | "unsettled", software: boolean, sharpening: boolean) =>
  raw === "unsettled" ? raw : sharpening ? "sharpening" as const : raw === "exact" && software ? "close" as const : raw;

/**
 * Finish a scan that was drawn from its base color first. The slices go through the view's own queue, one at a time, so
 * a draw or a seek gets in between. Never wait for run or complete from inside that queue: the slices need it.
 */
export function createSharpener(o: {
  stage: Pick<ScanStage, "loaded" | "done" | "step"> | undefined;
  enqueue: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Draw the picture on the canvas again. Runs inside the queue. */
  redraw: () => Promise<void>;
  /** Give the page a turn between two slices. */
  pause: () => Promise<void>;
}) {
  const { stage } = o;
  let lacking = false; // the picture on the canvas was drawn without view-dependent color
  let stopped = false;
  let settle!: () => void, refuse!: (error: Error) => void;
  const finished = new Promise<void>((resolve, reject) => { settle = resolve; refuse = reject; });
  finished.catch(() => {});
  const stop = () => {
    stopped = true;
    refuse(new Error("The scan is reloading. Try again."));
  };
  return {
    get sharpening() { return stage !== undefined && (lacking || !stage.done); },
    /** Call after every draw, inside the queue. */
    drawn() { lacking = stage !== undefined && !stage.done; },
    /** Call once the first picture is up. Resolves when the last slice is, or when the view is closed. */
    async run() {
      if (!stage) return;
      try {
        await stage.loaded;
        for (let last = false; !last && !stopped;) {
          last = await o.enqueue(async () => stopped || stage.step());
          if (!last) await o.pause();
        }
      } catch (error) {
        if (stopped) return;
        stop();
        throw error;
      }
      settle();
    },
    /** Read the canvas once it holds the full picture. */
    async complete<T>(read: () => Promise<T>): Promise<T> {
      if (!stage) return o.enqueue(read);
      await finished;
      return o.enqueue(async () => {
        if (lacking) {
          await o.redraw();
          lacking = false;
        }
        return read();
      });
    },
    stop,
  };
}
