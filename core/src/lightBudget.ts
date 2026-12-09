/**
 * Piece lights and the film's light budget: plain numbers, no three.js and no scene, so scripts/export-gfx.mts can
 * budget the planned lights as the render does. src/fitShade.ts draws them (at most 8 a film) and re-exports these.
 */
import type { RGB, V3 } from "./gfxPlan.ts";

export type PieceLight = {
  at: V3; color: RGB; radius: number; power(t: number): number; name?: string;
  colorAt?: (t: number) => RGB; // a color that changes with film time; it replaces `color` when present
};

const lightName = (light: PieceLight) => light.name ?? `at [${light.at}]`;
const colorOf = (light: PieceLight, t: number) => light.colorAt?.(t) ?? light.color;
const powerOf = (light: PieceLight, t: number) => Math.max(0, light.power(t));

/** Two lights as one: their mean position, a radius reaching both, their summed power and its weighted color. */
function mergeLights(a: PieceLight, b: PieceLight): PieceLight {
  const gap = () => Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]);
  return {
    name: `${lightName(a)}+${lightName(b)}`,
    // Read at each frame, so a merged light follows a part that a builder moves (an arrow's tube).
    get at(): V3 { return [0, 1, 2].map(i => (a.at[i] + b.at[i]) / 2) as V3; },
    get radius() { return Math.max(a.radius, b.radius) + gap() / 2; },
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
