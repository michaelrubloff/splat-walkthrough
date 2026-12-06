import { existsSync } from "node:fs";
import { resolve } from "node:path";

const reviewDir = import.meta.dirname;
const args = process.argv.slice(2);
const cmd = args[0];

const usage = (): never => {
  console.error("usage: node review/review.mts export [project] [--out <file>]");
  process.exit(1);
};

if (!cmd || cmd === "-h" || cmd === "--help") {
  usage();
}

if (!existsSync(resolve(reviewDir, "node_modules"))) {
  console.error(`the review window is not installed: run npm ci in ${reviewDir}`);
  process.exit(1);
}

const runExport = async (rest: string[]): Promise<void> => {
  let projectDir: string | undefined;
  let outFile: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--out") {
      const next = rest[++i];
      if (!next) {
        console.error("export: --out requires a file path");
        process.exit(1);
      }
      outFile = next;
    } else if (a.startsWith("-")) {
      console.error(`export: unknown option ${a}`);
      process.exit(1);
    } else if (projectDir === undefined) {
      projectDir = a;
    } else {
      console.error(`export: unexpected argument ${a}`);
      process.exit(1);
    }
  }

  const target = resolve(projectDir ?? process.cwd());
  const { writeFilm } = await import("./src/film.mts");
  const { file, ms, film } = await writeFilm(target, outFile ? resolve(outFile) : undefined);
  console.log(
    `film: ${film.timeline.frames} frames (${film.timeline.durationS.toFixed(2)} s), ${film.move}, ${film.timeline.rows.length} rows, written to ${file} in ${ms} ms`,
  );
};

try {
  if (cmd === "export") {
    await runExport(args.slice(1));
  } else {
    console.error(`unknown command: ${cmd}`);
    usage();
  }
} catch (err) {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
}
