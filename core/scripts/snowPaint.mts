import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { Vector3 } from "three";
import { builtSnowAt } from "../src/fxMath.ts";
import { FX, FX_WINDOWS, RESOLVED_GFX } from "../src/fxState.ts";
import { paintGridSampler, paintLayout } from "../src/gfxPlan.ts";
import { DURATION_S } from "../src/motion.ts";
import { PLACES } from "../src/places.ts";
import { worldToRoom } from "../src/room.ts";
import { paintBurialWeight, snowBins } from "../src/snowDepth.ts";
import { readLayout } from "./plyRows.mts";

/** A new trial build can replace the report without changing the installed snow. */
function dryAreas(path: string): number[][] {
  try {
    const built = statSync(new URL("../tools/out/snow/snow.ply", import.meta.url), { bigint: true, throwIfNoEntry: false });
    if (built) {
      const installed = statSync(path, { bigint: true });
      if (built.dev !== installed.dev || built.ino !== installed.ino) return [];
    }
    const report = JSON.parse(readFileSync(new URL("../tools/out/snow/report.json", import.meta.url), "utf8"));
    return report.options.dry.map(([[a, b], [c, d]]: number[][]) => [a, b, c, d]);
  } catch { return []; }
}

export async function checkSnowPaint(path: string) {
  const cue = FX_WINDOWS.find(w => w.kind === "builtSnow");
  const snow = FX?.items.find(it => it.kind === "builtSnow");
  const pending = RESOLVED_GFX.items.flatMap(it => {
    if (it.kind !== "paint") return [];
    const from = Math.max(it.t0, cue?.from ?? 0), to = Math.min(it.until ?? DURATION_S, cue?.to ?? DURATION_S);
    if (from >= to) return [];
    // The least cover during the overlap is at one of its ends.
    const weight = snow ? Math.min(builtSnowAt(snow, from, 1).weight, builtSnowAt(snow, to, 1).weight) : 1;
    const { width, height } = paintLayout(it);
    const len = Math.hypot(it.along.u, it.along.v);
    return [{ it, width, height, du: it.along.u / len, dv: it.along.v / len, weight }];
  });
  if (!pending.length) return;
  const warn = (name: string) => console.log(`WARN  graphic "${name}": paint under snow shows as a dark patch; keep the area dry`);
  const dry = dryAreas(path);
  const dryAt = (u: number, v: number) => dry.some(([a, b, c, d]) => a <= u && u < c && b <= v && v < d);
  // The installed layer also accounts for shelter and range cuts, and travels with copies that lack the report.
  const layout = await readLayout(path).catch(() => undefined);
  if (!layout) {
    for (const { it } of pending) if (!dryAt(it.at.u, it.at.v)) warn(it.name);
    return;
  }
  const { at, body, count, stride } = layout;
  const bins = snowBins(layout.lines.map(line => line.replace(/^comment /, "")), count);
  let mm = 0, next = bins?.[0] ?? count;
  const [x, y, z, opacity] = ["x", "y", "z", "opacity"].map(k => at.get(k)! * 4);
  const block = Buffer.alloc(Math.min(count, 16384) * stride), point = new Vector3(), end = body + count * stride;
  const fd = openSync(path, "r");
  try {
    for (let pos = body; pos < end && pending.length;) {
      const bytes = readSync(fd, block, 0, Math.min(block.length, end - pos), pos);
      if (bytes < stride) break;
      for (let i = 0; i + stride <= bytes && pending.length; i += stride) {
        const row = (pos + i - body) / stride;
        while (bins && row >= next) next += bins[++mm];
        point.set(block.readFloatLE(i + x), block.readFloatLE(i + y), block.readFloatLE(i + z)).applyMatrix4(PLACES[0].matrix);
        const [u, v] = worldToRoom(point.x, point.z);
        for (let j = pending.length - 1; j >= 0; j--) {
          const { it, width, height, du, dv, weight } = pending[j];
          const a = u - it.at.u, b = v - it.at.v;
          if (Math.abs(a * du + b * dv) > width / 2 || Math.abs(b * du - a * dv) > height / 2) continue;
          const depth = point.y - paintGridSampler(it.ground, u, v)(it.ground.hTop);
          if (depth <= 0 || depth > .6 || dryAt(u, v)) continue; // snowbuild caps the rise at 60 cm.
          if (bins) {
            // Allow for the highest paint shoulder (7.4 mm), opacity packing and the last triangle to hide.
            const alpha = 1 / (1 + Math.exp(-block.readFloatLE(i + opacity)));
            const threshold = paintBurialWeight(depth - .008, mm / 1000, alpha - .005);
            if (depth - mm / 1000 <= .08 && threshold !== undefined && weight > threshold) continue;
          }
          warn(it.name);
          pending.splice(j, 1);
        }
      }
      pos += bytes - bytes % stride;
    }
  } finally { closeSync(fd); }
}
