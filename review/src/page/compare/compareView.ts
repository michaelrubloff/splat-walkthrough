import type { View } from "../view.ts";
import { createFrameRunner } from "../frameRunner.ts";
import type { Selection } from "./compareState.ts";

export type CompareState = Selection & {
  playing: boolean; fps: number; frames: number; size: [number, number];
  backend: View["backend"]; error: string | null;
};

export type CompareHook = {
  ready: Promise<void>;
  state(): CompareState;
  seek(frame: number): Promise<void>;
  setCut(at: number): Promise<void>;
  setVersions(a: string, b: string): Promise<void>;
  only(id: string): Promise<void>;
  png(): Promise<string>;
  stats(): { draws: number; pictures: number; heapBytes: number | null; gpuBytes: number | null };
  bench(frames: number[]): Promise<number[]>;
};

declare global {
  interface Window { __compare: CompareHook }
}

// Coalesce whole requests. A drag arriving during a seek must still include the
// new frame if its original request is dropped.
export function pictureRunner(view: Pick<NonNullable<View["compare"]>, "draw" | "recut">) {
  let shown = -1, revision = 0, drawn = -1, pictures = 0;
  const runner = createFrameRunner(async ({ frame, at }: { frame: number; at: number }) => {
    const cut = { kind: "swipe" as const, at };
    const current = revision;
    if (shown === frame && drawn === current) return view.recut(cut);
    await view.draw(frame, "final", cut);
    shown = frame;
    drawn = current;
    pictures++;
  });
  // Invalidate before enqueuing a set. Neither a dropped tick nor the
  // completion of an older draw can mark the new pair as already drawn.
  const invalidate = () => { revision++; };
  const request = (frame: number, at: number, force = false) => {
    if (force) invalidate();
    return runner.tick({ frame, at });
  };
  return Object.assign(request, { invalidate, pictures: () => pictures });
}
