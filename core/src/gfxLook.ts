/**
 * A physical look for graphics that stand inside a capture (src/gfx.ts), so a plate reads as an object in the place
 * and not as a flat vector shape laid over it. Nothing here knows the scene. Everything is seeded, so a texture is
 * the same on every frame and in every render ([pure-time]).
 *
 *  - plate(): a painted metal plate: uneven shading down the face, low-frequency blotches, fine grain, a few rain
 *    streaks, a lit top edge and a shaded bottom edge, screws in the corners
 *  - grain(): the grain alone, to multiply over lettering so paint and plate wear together
 *  - wear(): multiplies a grain map over a drawing and puts the drawing's own alpha back ([gfx-cutout])
 *  - soften(): a hair of blur, so text is no sharper than the splats around it
 *  - stipple(): a contact shadow as an opaque dither (the graphics are opaque and cut out by alphaTest: no blending)
 *  - matched(): a color pulled toward the light of the place (exposure and white balance of the surroundings)
 */

/** A piece's lamp color in the same stored RGB units as the scan. */
export function lampColor(it: { name: string; kind: string; color?: string }, fallback: readonly number[]) {
  const color = it.color;
  if (color === undefined) return fallback;
  if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) {
    throw new Error(`graphic "${it.name}" (${it.kind}): color ${JSON.stringify(it.color)} is not #rrggbb`);
  }
  return [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255);
}

export const rng = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};

const mk = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return { c, x: c.getContext("2d")! };
};

/** A gray map to multiply over a face: blotches (low frequency), streaks running down, and fine grain. 1 = no change. */
export const grain = (W: number, H: number, seed: number, o: { fine?: number; blotch?: number; streaks?: number } = {}) => {
  const { fine = 0.1, blotch = 0.16, streaks = 10 } = o;
  const r = rng(seed);
  const { c, x } = mk(W, H);
  x.fillStyle = "#fff";
  x.fillRect(0, 0, W, H);
  // blotches: a few random grays, scaled up smoothly, twice at different sizes
  for (const cell of [Math.max(W, H) / 5, Math.max(W, H) / 14]) {
    const sw = Math.max(2, Math.ceil(W / cell) + 1);
    const sh = Math.max(2, Math.ceil(H / cell) + 1);
    const s = mk(sw, sh);
    const id = s.x.createImageData(sw, sh);
    for (let i = 0; i < sw * sh; i++) {
      const v = Math.round(255 * (1 - blotch * r()));
      id.data[4 * i] = id.data[4 * i + 1] = id.data[4 * i + 2] = v;
      id.data[4 * i + 3] = 255;
    }
    s.x.putImageData(id, 0, 0);
    x.globalCompositeOperation = "multiply";
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = "high";
    x.drawImage(s.c, 0, 0, sw, sh, -cell / 2, -cell / 2, sw * cell, sh * cell);
  }
  // streaks: thin darker runs from the top edge, as rain leaves on a sign
  x.globalCompositeOperation = "multiply";
  for (let i = 0; i < streaks; i++) {
    const sx = r() * W;
    const len = H * (0.25 + 0.7 * r());
    const wd = 1.5 + r() * (W / 260);
    const g = x.createLinearGradient(0, 0, 0, len);
    const a = 0.05 + 0.1 * r();
    g.addColorStop(0, `rgba(0,0,0,${a})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    x.fillStyle = g;
    x.fillRect(sx, 0, wd, len);
  }
  // fine grain
  const n = mk(W, H);
  const id = n.x.createImageData(n.c.width, n.c.height);
  for (let i = 0; i < id.data.length; i += 4) {
    const v = Math.round(255 * (1 - fine * r()));
    id.data[i] = id.data[i + 1] = id.data[i + 2] = v;
    id.data[i + 3] = 255;
  }
  n.x.putImageData(id, 0, 0);
  x.drawImage(n.c, 0, 0);
  x.globalCompositeOperation = "source-over";
  return c;
};

/**
 * Multiply a grain map over what is already drawn, only where something is drawn (cut-out letters keep their holes
 * and stay fully opaque elsewhere: the multiply is done over everything, then the drawing's own alpha is put back).
 */
export const wear = (ctx: CanvasRenderingContext2D, g: HTMLCanvasElement) => {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const mask = mk(W, H);
  mask.x.drawImage(ctx.canvas, 0, 0);
  const t = mk(W, H);
  t.x.drawImage(ctx.canvas, 0, 0);
  t.x.globalCompositeOperation = "multiply";
  t.x.drawImage(g, 0, 0, W, H);
  // opaque wherever the drawing was at least half there, clear elsewhere (alphaTest cuts at one half)
  const id = mask.x.getImageData(0, 0, W, H);
  for (let k = 3; k < id.data.length; k += 4) id.data[k] = id.data[k] >= 128 ? 255 : 0;
  mask.x.putImageData(id, 0, 0);
  t.x.globalCompositeOperation = "destination-in";
  t.x.drawImage(mask.c, 0, 0);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "copy";
  ctx.drawImage(t.c, 0, 0);
  ctx.restore();
};

const cssOf = (rgb: readonly number[], k = 1) => `rgb(${rgb.map((v) => Math.round(Math.min(1, Math.max(0, v * k)) * 255)).join(",")})`;

/**
 * A painted plate, drawn once: lighter toward the top (the sky's side), darker toward the bottom, a lit top edge, a
 * shaded bottom edge, screws in the corners. Lettering goes on top, then wear() with the plate's own grain.
 */
export const plate = (W: number, H: number, base: readonly number[], seed: number, o: { screws?: boolean; edge?: number } = {}) => {
  const { screws = true, edge = Math.max(3, Math.round(H * 0.012)) } = o;
  const { c, x } = mk(W, H);
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, cssOf(base, 1.55));
  g.addColorStop(0.45, cssOf(base, 1.0));
  g.addColorStop(1, cssOf(base, 0.7));
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  // the folded edge: lit on top and on the left, shaded below and on the right
  x.fillStyle = "rgba(255,255,255,0.16)";
  x.fillRect(0, 0, W, edge);
  x.fillRect(0, 0, edge, H);
  x.fillStyle = "rgba(0,0,0,0.38)";
  x.fillRect(0, H - edge, W, edge);
  x.fillRect(W - edge, 0, edge, H);
  if (screws) {
    const rad = Math.max(4, H * 0.022);
    const m = rad * 3.2;
    for (const [sx, sy] of [
      [m, m],
      [W - m, m],
      [m, H - m],
      [W - m, H - m],
    ]) {
      x.fillStyle = "rgba(0,0,0,0.5)";
      x.beginPath();
      x.arc(sx + rad * 0.25, sy + rad * 0.3, rad * 1.15, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = cssOf([0.42, 0.43, 0.44]);
      x.beginPath();
      x.arc(sx, sy, rad, 0, Math.PI * 2);
      x.fill();
      x.strokeStyle = "rgba(0,0,0,0.55)";
      x.lineWidth = Math.max(1, rad * 0.28);
      x.beginPath();
      x.moveTo(sx - rad * 0.6, sy - rad * 0.35);
      x.lineTo(sx + rad * 0.6, sy + rad * 0.35);
      x.stroke();
    }
  }
  x.globalCompositeOperation = "multiply";
  x.drawImage(grain(W, H, seed), 0, 0);
  x.globalCompositeOperation = "source-over";
  return c;
};

/** A hair of blur over the whole face: `px` canvas pixels. */
export const soften = (ctx: CanvasRenderingContext2D, px: number) => {
  if (px <= 0) return;
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const t = mk(W, H);
  t.x.drawImage(ctx.canvas, 0, 0);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.filter = `blur(${px}px)`;
  ctx.drawImage(t.c, 0, 0);
  ctx.filter = "none";
  ctx.restore();
};

/**
 * A contact shadow as a dither: black dots, densest in the middle, thinning to nothing at the edge. Use it with
 * alphaTest on a plane laid just above the ground under an object (dark color, about 2 cm of lift).
 */
export const stipple = (W: number, H: number, seed: number, strength = 0.8) => {
  const r = rng(seed);
  const { c, x } = mk(W, H);
  const id = x.createImageData(c.width, c.height);
  for (let j = 0; j < c.height; j++) {
    for (let i = 0; i < c.width; i++) {
      const dx = (i + 0.5) / c.width - 0.5;
      const dy = (j + 0.5) / c.height - 0.5;
      const d = Math.min(1, 2 * Math.hypot(dx, dy));
      const p = strength * Math.pow(1 - d, 1.6);
      const k = 4 * (j * c.width + i);
      id.data[k + 3] = r() < p ? 255 : 0;
    }
  }
  x.putImageData(id, 0, 0);
  return c;
};

/** A color as it would look in the light of the place: `exposure` scales it, `wb` tints it (r, g, b gains). */
export const matched = (rgb: readonly number[] | number, light: { exposure: number; wb: readonly number[] }) => {
  const c = typeof rgb === "number" ? [rgb, rgb, rgb] : rgb;
  return c.map((v, i) => Math.min(1, v * light.exposure * light.wb[i])) as [number, number, number];
};

/** A black body's color at `kelvin`, scaled so its largest channel is 1 (Tanner Helland's fit, good from 1000 to 40000 K). */
export function kelvinColor(kelvin: number): [number, number, number] {
  const t = Math.min(400, Math.max(10, kelvin / 100));
  const red = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const green = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const blue = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = [red, green, blue].map(v => Math.min(255, Math.max(0, v)) / 255);
  const top = Math.max(...c);
  return c.map(v => v / top) as [number, number, number];
}
