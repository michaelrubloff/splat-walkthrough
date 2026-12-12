/** Opt-in elapsed timings: synchronous build/update, or wall time for an asynchronous lighting probe. */
export class GfxProfile {
  private samples = new Map<string, { count: number; firstMs: number; totalMs: number; maxMs: number; warmTotalMs: number; warmMaxMs: number }>();
  private now: () => number;
  private emit: (value: unknown) => void;
  constructor(now = () => Performance.prototype.now.call(performance),
    emit = (value: unknown) => console.log("gfx-profile " + JSON.stringify(value))) {
    this.now = now;
    this.emit = emit;
  }

  start(): number { return this.now(); }

  end(stage: string, piece: string, started: number): void {
    const ms = Math.max(0, this.now() - started);
    const key = JSON.stringify([stage, piece]);
    const s = this.samples.get(key) ?? { count: 0, firstMs: ms, totalMs: 0, maxMs: 0, warmTotalMs: 0, warmMaxMs: 0 };
    s.count++;
    s.totalMs += ms;
    s.maxMs = Math.max(s.maxMs, ms);
    if (s.count > 1) {
      s.warmTotalMs += ms;
      s.warmMaxMs = Math.max(s.warmMaxMs, ms);
    }
    this.samples.set(key, s);
    // Emit an aggregate each sample only in opt-in profiling. The final record includes short runs and tails.
    this.emit({ stage, piece, ...s, meanMs: s.totalMs / s.count,
      warmMeanMs: s.count > 1 ? s.warmTotalMs / (s.count - 1) : null,
      cpuOnly: stage !== "probe", timing: stage === "probe" ? "wall (includes GPU/waits)" : "main-thread elapsed" });
  }
}
