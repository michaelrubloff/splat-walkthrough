/**
 * Start the tutorial. One install is needed first: Node.
 *
 *   node tutorial/start.mjs --scan <the downloaded .ply> [--folder <where>] [--level <id>] [--port <n>] [--no-open]
 *   node tutorial/start.mjs --list
 *
 * This file is plain JavaScript, so an older Node can read it far enough to say what is wrong.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** @param {string} version */
export function okNode(version) {
  const [major, minor] = version.split(".").map(Number);
  return major === 22 ? minor >= 18 : major >= 24;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (okNode(process.versions.node)) {
    const { start } = await import("./lib/start.mts");
    process.exitCode = await start(process.argv.slice(2));
  } else {
    console.error(`This needs Node 22.18 or newer in the 22 line, or Node 24 or newer. You have ${process.versions.node}. Get it from https://nodejs.org`);
    process.exitCode = 2;
  }
}
