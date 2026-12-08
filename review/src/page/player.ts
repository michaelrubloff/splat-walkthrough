export type PlayerState = {
  frame: number;
  playing: boolean;
  loop: [number, number] | null;
};

export type PlayerOptions = {
  fps: number;
  frames: number;
  now: () => number;
};

export type Player = {
  state: () => PlayerState;
  play: () => void;
  pause: () => void;
  seek: (frame: number) => void;
  setLoop: (a: number, b: number) => void;
  clearLoop: () => void;
  setFrames: (frames: number) => void;
  tick: () => number;
};

export const createPlayer = (o: PlayerOptions): Player => {
  const fps = Number.isFinite(o.fps) && o.fps > 0 ? o.fps : 30;
  let totalFrames = Number.isFinite(o.frames) ? Math.max(0, Math.floor(o.frames)) : 0;
  let frame = 0;
  let playing = false;
  let loop: [number, number] | null = null;
  let anchorFrame = 0;
  let anchorTime = o.now();

  const maxFrame = (): number => Math.max(0, totalFrames - 1);

  const clampFrame = (f: number): number => {
    if (totalFrames <= 0) return 0;
    return Math.max(0, Math.min(maxFrame(), Math.round(f)));
  };

  const tick = (): number => {
    if (!playing) return frame;
    if (totalFrames <= 0) {
      frame = 0;
      playing = false;
      return 0;
    }
    const elapsedMs = Math.max(0, o.now() - anchorTime);
    const steps = Math.floor((elapsedMs * fps) / 1000 + 1e-9);
    if (loop) {
      const [a, b] = loop;
      const len = b - a + 1;
      const startOffset = anchorFrame >= a && anchorFrame <= b ? anchorFrame - a : 0;
      frame = a + ((startOffset + steps) % len);
      return frame;
    }
    const next = anchorFrame + steps;
    const last = maxFrame();
    if (next >= last) {
      frame = last;
      playing = false;
      return frame;
    }
    frame = next;
    return frame;
  };

  return {
    state: (): PlayerState => ({
      frame,
      playing,
      loop: loop ? [loop[0], loop[1]] : null,
    }),

    play: (): void => {
      if (totalFrames <= 0) {
        frame = 0;
        playing = false;
        return;
      }
      if (playing) tick();
      if (loop && (frame < loop[0] || frame > loop[1])) {
        frame = loop[0];
      }
      playing = true;
      anchorFrame = frame;
      anchorTime = o.now();
    },

    pause: (): void => {
      if (playing) tick();
      playing = false;
      anchorFrame = frame;
      anchorTime = o.now();
    },

    seek: (target: number): void => {
      if (!Number.isFinite(target)) return;
      frame = clampFrame(target);
      anchorFrame = frame;
      anchorTime = o.now();
    },

    setLoop: (a: number, b: number): void => {
      if (!Number.isFinite(a) || !Number.isFinite(b)) return;
      if (playing) tick();
      const lo = Math.min(Math.round(a), Math.round(b));
      const hi = Math.max(Math.round(a), Math.round(b));
      const last = maxFrame();
      if (totalFrames <= 0 || hi < 0 || lo > last) return;
      loop = [Math.max(0, lo), Math.min(last, hi)];
      if (playing) {
        if (frame < loop[0] || frame > loop[1]) {
          frame = loop[0];
        }
        anchorFrame = frame;
        anchorTime = o.now();
      }
    },

    clearLoop: (): void => {
      if (playing) tick();
      loop = null;
      if (playing) {
        anchorFrame = frame;
        anchorTime = o.now();
      }
    },

    setFrames: (frames: number): void => {
      if (!Number.isFinite(frames)) return;
      if (playing) tick();
      totalFrames = Math.max(0, Math.floor(frames));
      const last = maxFrame();
      frame = clampFrame(frame);
      if (loop) {
        if (totalFrames <= 0 || loop[0] > last) {
          loop = null;
        } else {
          loop = [loop[0], Math.min(loop[1], last)];
        }
      }
      if (totalFrames <= 0) {
        playing = false;
      }
      anchorFrame = frame;
      anchorTime = o.now();
    },

    tick,
  };
};
