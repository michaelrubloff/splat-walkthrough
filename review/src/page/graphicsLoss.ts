export const graphicsStopped = "The graphics device stopped. Reload the page to bring the window back.";

export function isGraphicsLoss(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message === graphicsStopped ||
    /external Instance reference no longer exists|(?:device|context) (?:was |is |has been )?lost|lost (?:the )?(?:graphics |gpu )?(?:device|context)/i.test(message);
}

// Listen while idle as well as while drawing. A disposed view must never
// report the intentional destruction of its device to its replacement.
export function watchGraphics(canvas: HTMLCanvasElement, context: unknown, stopped: () => void) {
  let live = true;
  const lost = () => {
    if (!live) return;
    live = false;
    stopped();
  };
  const gpu = context as { getConfiguration?(): {device?: {lost?: Promise<unknown>}} | null; isContextLost?(): boolean };
  if (gpu.isContextLost?.()) lost();
  void gpu.getConfiguration?.()?.device?.lost?.then(lost);
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("contextlost", lost);
  return () => {
    live = false;
    canvas.removeEventListener("webglcontextlost", lost);
    canvas.removeEventListener("contextlost", lost);
  };
}
