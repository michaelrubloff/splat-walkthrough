// node scripts/export-look.mts <id|file> --out <file> [--held | --at <s|name> [--until <s>]] [--moment name=s] [--exposure <file>]
import { resolve } from "node:path";
import { lookFromArgs, writeLookOutput } from "./lookFiles.mts";

try {
  const [source, ...args] = process.argv.slice(2);
  if (!source || source.startsWith("--") || !args.includes("--out")) {
    throw new Error("Usage: node scripts/export-look.mts <id|file> --out <file>");
  }
  const look = lookFromArgs(source, args);
  writeLookOutput(resolve(args[args.indexOf("--out") + 1]), look, source);
  for (const line of look.report) console.log(line);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
