/** Draws a formation's figure in the browser, as the mask its points are taken from (src/formation.ts). */
import { figureKey, layoutLines, maskSize, shapeMask } from "./formation.ts";
import type { Raster } from "./formationDraw.ts";
import type { Figure } from "./gfxPlan.ts";

const MEASURE_PX = 200;

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("this browser has no 2D canvas to draw its figure on");
  return ctx;
}
/** The pixels more than half covered. */
function covered(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const { data } = ctx.getImageData(0, 0, w, h);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) if (data[4 * i + 3] > 127) mask[i] = 1;
  return mask;
}

/** `head`: the heading font as src/gfx.ts writes it, `$` standing for the size. Logos are loaded first, so drawing never waits. */
export async function figureRaster(pieces: { name: string; figure: Figure }[], head: string, fileUrl?: (file: string) => string): Promise<Raster> {
  const logos = new Map<string, HTMLImageElement>();
  for (const { name, figure } of pieces) {
    if (!("logo" in figure)) continue;
    if (!fileUrl) throw new Error(`graphic "${name}" needs the engine's file URLs for its logo (EngineOptions.fileUrl)`);
    const image = new Image();
    image.src = fileUrl(`logos/${figure.logo}`);
    try { await image.decode(); } catch { throw new Error(`graphic "${name}": public/logos/${figure.logo} is missing or is not a picture`); }
    logos.set(figureKey(figure), image);
  }
  return (figure, w, h) => {
    const [pw, ph] = maskSize(w, h);
    if ("shape" in figure) return { mask: shapeMask(figure.shape, pw, ph), w: pw, h: ph };
    const ctx = canvas(pw, ph);
    if ("logo" in figure) {
      const image = logos.get(figureKey(figure));
      if (!image) throw new Error(`public/logos/${figure.logo} is not loaded`);
      const [iw, ih] = [image.naturalWidth || pw, image.naturalHeight || ph], k = Math.min(pw / iw, ph / ih);
      ctx.drawImage(image, (pw - iw * k) / 2, (ph - ih * k) / 2, iw * k, ih * k); // whole, never stretched
      const mask = covered(ctx, pw, ph);
      const x0 = Math.ceil((pw - iw * k) / 2), y0 = Math.ceil((ph - ih * k) / 2);
      const [x1, y1] = [Math.floor(pw - x0) - 1, Math.floor(ph - y0) - 1];
      // the picture's own corners and edges: a logo on a filled background would gather as a plain rectangle
      if ([[x0, y0], [x1, y0], [x0, y1], [x1, y1]].every(([x, y]) => mask[y * pw + x])) {
        throw new Error(`public/logos/${figure.logo} has a filled background: use a picture of the logo on a transparent one`);
      }
      return { mask, w: pw, h: ph };
    }
    const font = (px: number) => head.replace("$", String(px));
    ctx.font = font(MEASURE_PX);
    const { scale, at } = layoutLines(figure.lines, line => {
      const m = ctx.measureText(line);
      return { left: m.actualBoundingBoxLeft, right: m.actualBoundingBoxRight, ascent: m.actualBoundingBoxAscent, descent: m.actualBoundingBoxDescent };
    }, ctx.measureText("H").actualBoundingBoxAscent, pw, ph);
    ctx.font = font(MEASURE_PX * scale);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#fff";
    figure.lines.forEach((line, k) => ctx.fillText(line, ...at[k]));
    return { mask: covered(ctx, pw, ph), w: pw, h: ph };
  };
}
