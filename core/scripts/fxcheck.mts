// Run with: node scripts/fxcheck.mts
// The film's effects (src/blocking.ts EFFECTS), checked against the walk before anything is rendered: each one's
// numbers are sane, it starts inside the film, its anchor is somewhere the lens can see it from, and nothing it needs
// is missing (a far plane beyond the stars, a backdrop for a night with no sky). Prints when each is at work.
// Exit code 1 on a FAIL. A film with no effects passes with one line.
import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { timelineForTools } from "../src/motion.ts";
import { PLACES } from "../src/places.ts";
import { fxFor } from "../src/fxState.ts";
import { checkFx } from "./fxRules.mts";

// Match snowbuild.walk_key without reading the splat payload or relying on an old timeline export.
function checkSnowWalk(path: string) {
  const header = Buffer.alloc(256);
  const fd = openSync(path, "r");
  try {
    readSync(fd, header);
  } finally {
    closeSync(fd);
  }
  const saved = /^comment snow_walk ([a-f0-9]{64})$/m.exec(header.toString("ascii"))?.[1];
  if (!saved) return; // Older files have no route record.
  const { perFrame, steps } = timelineForTools();
  const mm = Buffer.alloc(4 * (perFrame.length * 3 + steps.length * 2));
  let offset = 0;
  const add = (m: number) => { offset = mm.writeInt32LE(Math.floor(m * 1000 + .5), offset); };
  for (const p of perFrame) { add(p.x); add(p.y); add(p.z); }
  for (const p of steps) { add(p.x); add(p.z); }
  const current = createHash("sha256").update(`${perFrame.length},${steps.length}:`).update(mm).digest("hex");
  if (saved !== current) console.log("WARN  public/snow.ply was built for a different walk. Run node scripts/export-timeline.mts and rebuild with tools/snowbuild.py --install.");
}

if (PLACES.length === 1 && PLACES[0].added?.includes("snow.ply")) {
  const path = resolve(import.meta.dirname, "../public/snow.ply");
  if (statSync(path, { throwIfNoEntry: false })?.isFile()) {
    checkSnowWalk(path);
    const { checkSnowPaint } = await import("./snowPaint.mts");
    await checkSnowPaint(path);
  }
}
const film = fxFor();
const bad = checkFx(film, (status, msg) => console.log(`${status.padEnd(5)} ${msg}`));
if (bad && film.fx) console.log(`FAIL  ${bad} problem(s)`);
process.exitCode = bad ? 1 : 0;
