/** The start command (tutorial/start.mjs calls it once the Node version is known to be right). */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { levelState, readLevels, REPO, type Level, type Tutorial } from "./levels.mts";
import { checkFolder, checkScan, existingProject, makeProject, Refusal } from "./project.mts";

const REVIEW = resolve(REPO, "review");

/** What the command does outside its own files. The tests pass their own. */
export type Tools = {
  tutorial: Tutorial;
  installed: () => boolean;
  install: () => number;
  open: (args: string[]) => Promise<number>;
  say: (line: string) => void;
};
const real = (): Tools => ({
  tutorial: readLevels(),
  installed: () => existsSync(resolve(REVIEW, "node_modules/three/package.json")),
  // npm is a .cmd file on Windows, which needs a shell. The command is fixed text: no path of the person's is in it.
  install: () => spawnSync("npm ci --no-audit --no-fund", { cwd: REVIEW, shell: true, stdio: "inherit" }).status ?? 1,
  open: args => new Promise((done, failed) => {
    const child = spawn(process.execPath, [resolve(REVIEW, "review.mts"), ...args], { stdio: "inherit" });
    // Ctrl+C reaches the window's server too. Wait for it to close.
    const wait = () => {};
    process.on("SIGINT", wait);
    child.on("error", failed);
    child.on("exit", code => { process.off("SIGINT", wait); done(code ?? 0); });
  }),
  say: line => console.log(line),
});

const USAGE = "Use: node tutorial/start.mjs --scan <the downloaded .ply> [--folder <where>] [--level <id>] [--port <n>] [--no-open], or --list";

function parse(args: string[]) {
  const values: Record<string, string> = {}, flags = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === "--list" || key === "--no-open") flags.add(key);
    else if (["--scan", "--folder", "--level", "--port"].includes(key)) {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Refusal(`${key} needs a value. ${USAGE}`);
      values[key] = value;
    } else throw new Refusal(`Unknown option ${JSON.stringify(key)}. ${USAGE}`);
  }
  const port = values["--port"];
  if (port !== undefined && (!/^\d{1,5}$/.test(port) || Number(port) > 65535)) throw new Refusal("--port needs a number from 0 to 65535.");
  return { scan: values["--scan"], folder: values["--folder"], level: values["--level"], port, flags };
}

function stateLine(level: Level): string {
  const state = levelState(level);
  if (state === "held") return `not open yet. ${level.held}`;
  return state === "ready" ? "ready" : level.page ? "needs a newer version" : "not built yet";
}
const pageOf = (level: Level) => resolve(REPO, "tutorial", level.page!);

/** Returns the exit code: 0, 1 when a step failed, 2 when something has to be given or put right first. */
export async function start(args: string[], tools: Tools = real()): Promise<number> {
  const { say, tutorial: { scan, levels } } = tools;
  try {
    const o = parse(args);
    if (o.flags.has("--list")) {
      const width = Math.max(...levels.map(l => l.id.length));
      for (const l of levels) say(`${l.id.padEnd(width)}  ${l.title} (${l.teaches}): ${stateLine(l)}`);
      return 0;
    }
    const level = levels.find(l => l.id === (o.level ?? "start"));
    if (!level) throw new Refusal(`Unknown level ${JSON.stringify(o.level)}. Choose ${levels.map(l => l.id).join(", ")}.`);
    if (levelState(level) !== "ready") throw new Refusal(`${level.title}: ${stateLine(level)}`);
    if (!o.scan) {
      say(`The tutorial uses one scan, ${scan.name}. Download it once:`);
      say(`  1. Open ${scan.page}`);
      say(`  2. Get ${scan.file}`);
      say(`  3. Run this again: node tutorial/start.mjs --scan <the downloaded file>`);
      say(`License: ${scan.license}. Credit: ${scan.credit}.`);
      return 2;
    }
    const file = resolve(o.scan), folder = o.folder === undefined ? dirname(file) : resolve(o.folder);
    checkScan(file, scan);
    let project = existingProject(folder);
    if (!project) checkFolder(file, folder);
    if (!tools.installed()) {
      say("Installing the review window's packages, about 120 MB, once.");
      if (tools.install() !== 0) {
        say(`The packages were not installed. Check the network, then run "npm ci" in ${REVIEW}.`);
        return 1;
      }
    }
    if (project) say(`Opening your tutorial film: ${project}`);
    else {
      project = makeProject({ scan: file, folder });
      say(`Made your tutorial film: ${project}`);
    }
    say(`The scan is ${scan.license}. Credit: ${scan.credit}.`);
    say(`Read this page: ${pageOf(level)}`);
    say(`The film to edit: ${resolve(project, "src/blocking.ts")}`);
    say("The window opens now. Press Ctrl+C here to close it.");
    return await tools.open(["serve", project, "--res", "1080p", ...(o.port === undefined ? [] : ["--port", o.port]),
      ...(o.flags.has("--no-open") ? ["--no-open"] : [])]);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    say(error.message);
    return 2;
  }
}
