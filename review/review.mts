import { existsSync } from "node:fs";
import { resolve } from "node:path";

const reviewDir = import.meta.dirname;
const args = process.argv.slice(2);
const cmd = args[0];

const usage = (): never => {
  console.error(
    [
      "usage:",
      "  node review/review.mts export [project] [--out <file>]",
      "  node review/review.mts notes [project] [--all] [--json]",
      '  node review/review.mts notes [project] --done <id> "<reply>"',
      "  node review/review.mts notes [project] --reopen <id>",
    ].join("\n"),
  );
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

const parseNoteId = (raw: string | undefined, flag: string): number => {
  if (!raw || !/^\d+$/.test(raw) || Number(raw) < 1) {
    console.error(`notes: ${flag} requires a positive note id`);
    process.exit(1);
  }
  return Number(raw);
};

const runNotes = async (rest: string[]): Promise<void> => {
  let projectDir: string | undefined;
  let all = false;
  let asJson = false;
  let doneId: number | undefined;
  let doneReply: string | undefined;
  let reopenId: number | undefined;

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--all") {
      all = true;
    } else if (a === "--json") {
      asJson = true;
    } else if (a === "--done") {
      doneId = parseNoteId(rest[++i], "--done");
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        doneReply = rest[++i];
      }
    } else if (a === "--reopen") {
      reopenId = parseNoteId(rest[++i], "--reopen");
    } else if (a.startsWith("-")) {
      console.error(`notes: unknown option ${a}`);
      process.exit(1);
    } else if (projectDir === undefined) {
      projectDir = a;
    } else {
      console.error(`notes: unexpected argument ${a}`);
      process.exit(1);
    }
  }

  if (doneId !== undefined && reopenId !== undefined) {
    console.error("notes: use either --done or --reopen, not both");
    process.exit(1);
  }

  const target = resolve(projectDir ?? process.cwd());
  if (!existsSync(target) || !existsSync(resolve(target, "src", "motion.ts"))) {
    console.error(`notes: ${target} is not a film project`);
    process.exit(1);
  }
  const { formatNotes, loadNotes, updateNote } = await import("./src/notes.mts");

  if (doneId !== undefined) {
    const patch =
      doneReply !== undefined
        ? { status: "done" as const, reply: doneReply.length > 0 ? doneReply : null }
        : { status: "done" as const };
    const updated = updateNote(target, doneId, patch);
    if (asJson) {
      console.log(JSON.stringify(updated, null, 2));
    } else {
      console.log(`note #${updated.id} marked done${updated.reply ? `: ${updated.reply}` : ""}`);
    }
    return;
  }

  if (reopenId !== undefined) {
    const updated = updateNote(target, reopenId, { status: "open" });
    if (asJson) {
      console.log(JSON.stringify(updated, null, 2));
    } else {
      console.log(`note #${updated.id} reopened`);
    }
    return;
  }

  const notes = loadNotes(target);
  if (asJson) {
    const shown = all ? notes : notes.filter((n) => n.status === "open");
    console.log(JSON.stringify(shown, null, 2));
    return;
  }

  let filmInfo: { durationS: number; frames: number } | null = null;
  try {
    const { buildFilm } = await import("./src/film.mts");
    const film = await buildFilm(target);
    filmInfo = film.timeline;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const firstLine = msg.split(/\r?\n/)[0] || "unknown error";
    console.error(`the film does not build, so its length is not known: ${firstLine}`);
  }
  console.log(formatNotes(notes, filmInfo, { all }));
};

try {
  if (cmd === "export") {
    await runExport(args.slice(1));
  } else if (cmd === "notes") {
    await runNotes(args.slice(1));
  } else {
    console.error(`unknown command: ${cmd}`);
    usage();
  }
} catch (err) {
  if (cmd === "notes") {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`notes: ${msg.split(/\r?\n/)[0]}`);
  } else {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  }
  process.exit(1);
}
