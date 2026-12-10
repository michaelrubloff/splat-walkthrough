/**
 * Piece lights and the film's light budget: plain numbers, no three.js and no scene, so scripts/export-gfx.mts can
 * budget the planned lights as the render does. src/fitShade.ts draws them (at most 8 a film) and re-exports these.
 *
 * How a piece lights the scan ([spill]). A surface the scan shows is its albedo times the light where it stands, so a
 * piece light adds to that light: in linear light the surface becomes its color times 1 + E, where E is the piece's
 * irradiance there over the place's own (src/fxlib.ts spillOnCapture; spillGain below is its twin). A light's power
 * is E on a surface facing it squarely 1 m away: a face lit from within, `glow` times as bright as the local white
 * (src/fitLight.ts) and `area` square meters, has the power glow * area * 0.85 / pi (lightPower). The place's light
 * cancels out, so a sign lights a dim station and a sunny street by the same share, as its face is drawn against the
 * same white in both. E falls with the square of the distance (softened over SPILL_SOFT for the source's own size);
 * a long piece (a neon word, a ticker, a box's face) is a line light along `span`, which near it falls only with the
 * distance. The light ends at `radius` (lightReach: where it has fallen to 2 % of the place's light), smoothly. The
 * pieces' contact and cast shadows on the scan (src/fitShade.ts) dim the place's light, not the pieces' own (spillShade).
 */
import type { RGB, V3 } from "./gfxPlan.ts";

export type PieceLight = {
  at: V3; color: RGB; radius: number; power(t: number): number; name?: string;
  colorAt?: (t: number) => RGB; // a color that changes with film time; it replaces `color` when present
  span?: V3; // half the light's length: a line light from at - span to at + span (a point light without one)
};

/** meters: how far the spill softens the inverse square round a light (its source has a size; a blade lightbox lights
 * its own wall from 0.2 m off it, where more would take a third of its light). */
export const SPILL_SOFT = 0.1;
/**
 * How much of a surface's lighting ignores its normal. A splat's normal is its shortest axis, and a scan's are rough:
 * beside the lit pieces of the Chambers and Queensboro scans they meet the surface's own normal (fitted to the splats
 * within 0.15 m) at a mean |cos| of 0.66 to 0.68, where random ones would give 0.5, and the flattest splats do little
 * better. With the shortest axes, the spill equals what the surfaces' own normals give (at 0.3) when this share is 0.72
 * on the walls beside both blades and 0.57 beside a neon; round a callout's column, whose flanks face away, at 0.33.
 * Walls beside lit pieces are what must look lit, so 0.7: a wall gets its light, a column's flanks somewhat too much,
 * and a splat whose shortest axis points away from the light still takes 0.4 of what one facing it takes.
 */
export const SPILL_WRAP = 0.7;
/** The most the spill multiplies a surface by (1 + SPILL_MAX). */
export const SPILL_MAX = 4;
/** The share of the place's light at which a light's reach ends (lightReach). */
export const SPILL_FLOOR = 0.02;

/** A face lit from within: its power (the share of the place's light it adds 1 m in front) from its area and glow. */
export const lightPower = (area: number, glow: number) => Math.max(0, area) * Math.max(0, glow) * 0.85 / Math.PI;

/** The distance a light of this power reaches: where a point of that power falls to SPILL_FLOOR, 0.6 to 6 m. */
export const lightReach = (power: number) => Math.min(6, Math.max(0.6, Math.sqrt(Math.max(0, power) / SPILL_FLOOR)));

const decode = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

/** Relative power of an RGB lamp, before spillTint normalizes its hue. */
export const lampLuminance = (color: RGB) =>
  0.2126 * decode(color[0]) + 0.7152 * decode(color[1]) + 0.0722 * decode(color[2]);

/**
 * A light's color as the spill multiplies a surface by: the color (stored values, as a piece's colors are) in linear
 * light, scaled to a luminance of 1, so a power of E brightens a gray surface by E in luminance. A deep color keeps
 * at most 4 on any channel.
 */
export function spillTint(color: RGB): V3 {
  const lin = [0, 1, 2].map(i => decode(Math.max(0, color[i] ?? 0)));
  const luma = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  const scale = 1 / Math.max(luma, Math.max(...lin) / 4, 1e-6);
  return lin.map(v => v * scale) as V3;
}

const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: readonly number[]) => Math.hypot(a[0], a[1], a[2]);

/** The point of a light (its segment, or its point) nearest p. */
export function nearestOnLight(light: Pick<PieceLight, "at" | "span">, p: V3): V3 {
  const span = light.span ?? [0, 0, 0], L = len(span);
  if (L < 1e-6) return [...light.at] as V3;
  const k = Math.max(-1, Math.min(1, dot(sub(p, light.at), span) / (L * L)));
  return [light.at[0] + k * span[0], light.at[1] + k * span[1], light.at[2] + k * span[2]];
}

/**
 * The irradiance of a light of power 1 on a surface at p whose (unit) normal is n, over the place's light:
 * a point's softened inverse square, or the closed form of a uniform line light, cosine-weighted, part of it facing
 * the light whatever the normal (SPILL_WRAP), zero behind, and fading to zero at the light's radius.
 */
export function spillIrradiance(light: Pick<PieceLight, "at" | "span" | "radius">, p: V3, n: V3): number {
  const near = nearestOnLight(light, p);
  const dc = len(sub(near, p));
  if (dc >= light.radius) return 0;
  const toward = dc > 1e-6 ? sub(near, p).map(v => v / dc) as V3 : n;
  const span = light.span ?? [0, 0, 0], L = len(span);
  let facing: (m: V3) => number;
  if (L < 1e-3) {
    const v = sub(light.at, p), r = Math.sqrt(dot(v, v) + SPILL_SOFT * SPILL_SOFT);
    facing = m => dot(m, v) / (r * r * r);
  } else {
    const u = span.map(v => v / L) as V3;
    const a = sub(light.at, span), b: V3 = [light.at[0] + span[0], light.at[1] + span[1], light.at[2] + span[2]];
    const sa = dot(sub(a, p), u), sb = dot(sub(b, p), u);
    const h = sub(sub(a, p), u.map(v => v * sa)); // from p to the line, square to it
    const hs2 = dot(h, h) + SPILL_SOFT * SPILL_SOFT;
    const ra = Math.sqrt(hs2 + sa * sa), rb = Math.sqrt(hs2 + sb * sb);
    const across = (sb / rb - sa / ra) / hs2, along = 1 / ra - 1 / rb;
    facing = m => (dot(m, h) * across + dot(m, u) * along) / (2 * L);
  }
  const e = Math.max(0, (1 - SPILL_WRAP) * facing(n) + SPILL_WRAP * facing(toward));
  const fade = Math.max(0, 1 - (dc / light.radius) ** 4) ** 2;
  return e * fade;
}

/**
 * A stored (sRGB-encoded) color lit by a gain on each channel, as src/fxlib.ts spillColorNode draws it: in linear light
 * times 1 + the gain (held to SPILL_MAX); a channel at or below zero stays as stored, and so does a color no light reaches.
 */
export function spillColor(stored: readonly number[], gain: readonly number[]): V3 {
  if (!(Math.max(gain[0], gain[1], gain[2]) > 0)) return [stored[0], stored[1], stored[2]];
  return [0, 1, 2].map(i => {
    const c = stored[i];
    if (c <= 0) return c;
    const linear = c >= 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92;
    const lit = linear * (Math.min(SPILL_MAX, gain[i]) + 1);
    return lit >= 0.0031308 ? 1.055 * Math.max(lit, 1e-9) ** (1 / 2.4) - 0.055 : lit * 12.92;
  }) as V3;
}

/**
 * The pieces' shade on the scan (src/fitShade.ts: their contact and cast shadows, 1 where there are none) where piece
 * lights reach, on each channel, as src/fxlib.ts spillShadeNode draws it. A shadow keeps the place's light off a
 * surface, not the pieces' own light: a surface the spill draws 1 + gain times as bright (spillColor, in linear light),
 * in a shade s, ends s + gain times as bright, so the shade on it is (s + gain) / (1 + gain), the gain held to
 * SPILL_MAX as spillColor holds it. Where no light reaches (gain 0) or nothing shades (s = 1), it is s itself.
 */
export function spillShade(shade: number, gain: readonly number[]): V3 {
  return [0, 1, 2].map(i => {
    const g = Math.min(SPILL_MAX, gain[i]);
    return (shade + g) / (g + 1);
  }) as V3;
}

/** The spill's gain on a gray surface at p facing n (the luminance it adds, as a share of its own), at time t. */
export function spillGain(lights: readonly PieceLight[], p: V3, n: V3, t: number): number {
  let gain = 0;
  for (const light of lights) {
    const tint = spillTint(light.colorAt?.(t) ?? light.color);
    const luma = 0.2126 * tint[0] + 0.7152 * tint[1] + 0.0722 * tint[2];
    gain += Math.max(0, light.power(t)) * luma * spillIrradiance(light, p, n);
  }
  return Math.min(SPILL_MAX, gain);
}

const lightName = (light: PieceLight) => light.name ?? `at [${light.at}]`;
const colorOf = (light: PieceLight, t: number) => light.colorAt?.(t) ?? light.color;
const powerOf = (light: PieceLight, t: number) => Math.max(0, light.power(t));

/** The least distance between two lights (their points, or the nearest points of their lines). */
export function lightGap(a: Pick<PieceLight, "at" | "span">, b: Pick<PieceLight, "at" | "span">): number {
  // alternate between the two (each a convex set): the pair of nearest points
  let p: V3 = [a.at[0], a.at[1], a.at[2]], q = nearestOnLight(b, p);
  for (let k = 0; k < 16; k++) { p = nearestOnLight(a, q); q = nearestOnLight(b, p); }
  return len(sub(p, q));
}

/**
 * Two lights as one. Within the reach of each other: a line light from the far end of the one to the far end of the
 * other (so each piece keeps a light as near as its own), their radii, their summed power and its weighted color. Farther
 * apart, a line would light the space between them, which neither piece does: the one that reaches further keeps its
 * own light and the other throws none (it still glows). That is the cost of a film's ninth light, paid by the closest pair.
 */
function mergeLights(a: PieceLight, b: PieceLight): PieceLight {
  const name = `${lightName(a)}+${lightName(b)}`;
  if (lightGap(a, b) > Math.max(a.radius, b.radius)) {
    const keep = b.radius > a.radius ? b : a;
    return { name, get at() { return keep.at; }, get span() { return keep.span; }, get radius() { return keep.radius; },
      color: keep.color, power: t => powerOf(keep, t), colorAt: t => colorOf(keep, t) };
  }
  const ends = () => {
    const sa = a.span ?? [0, 0, 0], sb = b.span ?? [0, 0, 0];
    const gap = sub(b.at, a.at), g = len(gap);
    const dir = g > 1e-6 ? gap.map(v => v / g) : len(sa) >= len(sb) ? sa.map(v => v / (len(sa) || 1)) : sb.map(v => v / (len(sb) || 1));
    const reach = (s: readonly number[]) => Math.abs(dot(s, dir));
    const from = a.at.map((v, i) => v - dir[i] * reach(sa)), to = b.at.map((v, i) => v + dir[i] * reach(sb));
    return { from, to };
  };
  return {
    name,
    // Read at each frame, so a merged light follows a part that a builder moves (an arrow's tube).
    get at(): V3 { const { from, to } = ends(); return [0, 1, 2].map(i => (from[i] + to[i]) / 2) as V3; },
    get span(): V3 { const { from, to } = ends(); return [0, 1, 2].map(i => (to[i] - from[i]) / 2) as V3; },
    get radius() { return Math.max(a.radius, b.radius); },
    color: a.color.map((v, i) => (v + b.color[i]) / 2),
    power: t => powerOf(a, t) + powerOf(b, t),
    colorAt: t => {
      const pa = powerOf(a, t), pb = powerOf(b, t), ca = colorOf(a, t), cb = colorOf(b, t);
      const wa = pa + pb > 0 ? pa / (pa + pb) : 0.5;
      return ca.map((v, i) => v * wa + cb[i] * (1 - wa));
    },
  };
}

/**
 * At most `cap` lights: while over it, the closest pair merges (equal distances: the pair whose names come first),
 * the merged light taking the first one's place. `merged` lists the original names in each merged light.
 */
export function budgetLights(lights: PieceLight[], cap = 8): { lights: PieceLight[]; merged: string[][] } {
  const out = lights.map(light => ({ light, names: [lightName(light)] }));
  while (out.length > cap) {
    let best: { i: number; j: number; d: number; key: string } | undefined;
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
      const a = out[i].light.at, b = out[j].light.at;
      const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      const key = [lightName(out[i].light), lightName(out[j].light)].sort().join("\n");
      if (!best || d < best.d || (d === best.d && key < best.key)) best = { i, j, d, key };
    }
    const { i, j } = best!;
    out[i] = { light: mergeLights(out[i].light, out[j].light), names: [...out[i].names, ...out[j].names] };
    out.splice(j, 1);
  }
  return { lights: out.map(o => o.light), merged: out.filter(o => o.names.length > 1).map(o => o.names) };
}

/** The report line of a budget that merged lights: "lights: 8 (merged: a+b, c+d)". */
export function lightsLine({ lights, merged }: ReturnType<typeof budgetLights>): string | undefined {
  if (!merged.length) return undefined;
  return `lights: ${lights.length} (merged: ${merged.map(names => names.join("+")).join(", ")})`;
}

/** The render log's line for a light: where it is, how long and how far it reaches ("gfx-light-spill ..."). */
export function lightLine(light: PieceLight): string {
  const f = (v: readonly number[]) => `[${v.map(x => x.toFixed(3)).join(", ")}]`;
  return `gfx-light-spill "${lightName(light)}" at ${f(light.at)} span ${f(light.span ?? [0, 0, 0])} radius ${light.radius.toFixed(2)} m`;
}
