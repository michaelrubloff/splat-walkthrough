// node scripts/export-look.mts <id|file> --out <file> [--held | --at <s|name> [--until <s>]] [--moment name=s] [--exposure <file>]
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import * as motion from "../src/motion.ts";
import { PLACES } from "../src/places.ts";
import { FILM_AT } from "../src/portalState.ts";
import { frameInputs, PHONE } from "../src/track.ts";
import { lookFromArgs, writeLookOutput, type ResolvedLook } from "./lookFiles.mts";

// Hash the sampled walk, independent of the authored or previewed effect list and exposure.
function meterKey(look: ResolvedLook) {
  const hash = createHash("sha256");
  const scans = PLACES.flatMap(p => p.files).map(file => {
    const s = statSync(resolve("public", file), { bigint: true, throwIfNoEntry: false });
    return [file, String(s?.size), String(s?.mtimeNs)];
  });
  // The metering pass leaves the effects out, except for a night sky's day colors (daySky in src/phone.ts).
  const daySkies = look.fx?.items.map(it => it.kind === "night" && it.sky ? [it.place, it.sky.day, it.sky.dayFlat] : null).filter(Boolean);
  hash.update(readFileSync("src/scene.json"));
  if (look.repaintKey) hash.update(look.repaintKey);
  hash.update(JSON.stringify([scans, look.background, daySkies, PHONE, motion.FRAME_SIZE, motion.FRAME_HFOV, motion.FPS]));
  for (let i = 0; i < motion.DURATION_IN_FRAMES; i++) {
    hash.update(JSON.stringify(frameInputs(i, motion, PHONE, undefined, FILM_AT)));
  }
  return hash.digest("hex");
}

try {
  const [source, ...args] = process.argv.slice(2);
  const inspect = args[0] === "--inspect";
  if (!source || source.startsWith("--") || inspect === args.includes("--out")) {
    throw new Error("Usage: node scripts/export-look.mts <id|file> (--out <file> | --inspect)");
  }
  const look = lookFromArgs(source, inspect ? args.slice(1) : args);
  if (inspect) {
    console.log(JSON.stringify({ look, key: look.needsMetering ? meterKey(look) : null }));
  } else {
    writeLookOutput(resolve(args[args.indexOf("--out") + 1]), look, source);
    for (const line of look.report) console.log(line);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
