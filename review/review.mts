import { existsSync } from "node:fs";
import { resolve } from "node:path";

const origEmitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]): void => {
  const second = rest[0];
  const code =
    typeof second === "object" && second !== null && "code" in second
      ? (second as { code?: unknown }).code
      : typeof rest[1] === "string"
        ? rest[1]
        : typeof warning === "object" && warning !== null && "code" in warning
          ? (warning as { code?: unknown }).code
          : undefined;
  if (code === "MODULE_TYPELESS_PACKAGE_JSON") return;
  (origEmitWarning as (w: string | Error, ...r: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

const reviewDir = import.meta.dirname;
const args = process.argv.slice(2);
const cmd = args[0];

const usage = (): never => {
  console.error(
    [
      "usage:",
      "  node review/review.mts [serve] [project] [--port <n>] [--res 720p|1080p|4k|preview] [--no-open] [--no-scan-cache]",
      "  node review/review.mts compare [project] [--port <n>] [--no-open]",
      "  node review/review.mts export [project] [--out <file>]",
      '  node review/review.mts pack [project] --out <new folder> --credit "<text>" --license "<text>" [--scan <.spz|.ply>] [--looks a,b] [--title "<text>"]',
      "  node review/review.mts check-draft [project] --cue <json | - (read stdin)>",
      "  node review/review.mts notes [project] [--all] [--json]",
      '  node review/review.mts notes [project] --done <id> "<reply>"',
      "  node review/review.mts notes [project] --reopen <id>",
    ].join("\n"),
  );
  process.exit(1);
};

if (args.includes("-h") || args.includes("--help")) {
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

/** Would the project's engine take this effect cue? Prints {"ok":true} or {"ok":false,"reason":"..."}. */
const CHECK_DRAFT_MARK = "@@check-draft@@ ";

// Preload only review's code. Each job imports its own project's files once,
// after dispatch, and exits so no project module can survive into another job.
const runStandby = async () => {
  if (!process.send) throw new Error("standby requires an IPC channel");
  process.once("disconnect", () => process.exit(0));
  const { writeFilm, checkDraftCue } = await import("./src/film.mts");
  type Job = { type: "export"; root: string } | { type: "check"; root: string; cue: Record<string, unknown> };
  const incoming = new Promise<Job>(resolve => process.once("message", resolve));
  process.send({ type: "ready" });
  const job = await incoming;
  let answer;
  try {
    if (job.type === "export") {
      await writeFilm(job.root);
      answer = { type: "export" };
    } else {
      answer = { type: "check", result: await checkDraftCue(job.root, job.cue) };
    }
  } catch (error) {
    answer = { type: "error", message: error instanceof Error ? error.stack ?? error.message : String(error) };
  }
  process.send(answer, () => process.exit(0));
};

const runCheckDraft = async (rest: string[]): Promise<void> => {
  let projectDir: string | undefined;
  let cueText: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--cue") {
      cueText = rest[++i];
    } else if (a.startsWith("-")) {
      console.error(`check-draft: unknown option ${a}`);
      process.exit(1);
    } else if (projectDir === undefined) {
      projectDir = a;
    } else {
      console.error(`check-draft: unexpected argument ${a}`);
      process.exit(1);
    }
  }
  if (cueText === "-") {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(Buffer.from(c));
    cueText = Buffer.concat(chunks).toString("utf8");
  }
  let cue: unknown;
  try {
    cue = JSON.parse(cueText ?? "");
  } catch {
    console.error("check-draft: --cue requires a JSON object");
    process.exit(1);
  }
  if (typeof cue !== "object" || cue === null || Array.isArray(cue)) {
    console.error("check-draft: --cue requires a JSON object");
    process.exit(1);
  }
  const { checkDraftCue } = await import("./src/film.mts");
  const result = await checkDraftCue(resolve(projectDir ?? process.cwd()), cue as Record<string, unknown>);
  // the project's own modules may print while they load: the answer is the one marked line
  console.log(`\n${CHECK_DRAFT_MARK}${JSON.stringify(result)}`);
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
    // A note an agent took starts a new round, as the page's Reopen does (notes.mts updateNote).
    const { lastIssuedStepId } = await import("./src/history.mts");
    const updated = updateNote(target, reopenId, { status: "open" }, () => lastIssuedStepId(target));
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

const runServe = async (rest: string[]): Promise<void> => {
  let projectDir: string | undefined;
  let port: number | undefined;
  let res: import("./src/server.mts").ServerOptions["res"];
  let open = true;
  let scanCache = true;

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--port") {
      const raw = rest[++i];
      if (!raw || !/^\d+$/.test(raw)) {
        console.error("serve: --port requires a port number");
        process.exit(1);
      }
      const n = Number(raw);
      if (n < 0 || n > 65535) {
        console.error(`serve: port out of range: ${raw}`);
        process.exit(1);
      }
      port = n;
    } else if (a === "--res") {
      const raw = rest[++i]?.toLowerCase();
      if (raw !== "preview" && raw !== "720p" && raw !== "1080p" && raw !== "4k") {
        console.error("Choose 720p, 1080p, 4k, or preview for --res.");
        process.exit(1);
      }
      res = raw;
    } else if (a === "--no-open") {
      open = false;
    } else if (a === "--no-scan-cache") {
      scanCache = false;
    } else if (a.startsWith("-")) {
      console.error(`serve: unknown option ${a}`);
      process.exit(1);
    } else if (projectDir === undefined) {
      projectDir = a;
    } else {
      console.error(`serve: unexpected argument ${a}`);
      process.exit(1);
    }
  }

  const target = resolve(projectDir ?? process.cwd());
  if (!existsSync(target) || !existsSync(resolve(target, "src", "motion.ts"))) {
    console.error(`serve: ${target} is not a film project`);
    process.exit(1);
  }

  const { startServer, openBrowser } = await import("./src/server.mts");
  const compare = cmd === "compare";
  if (compare) {
    const { readLiveState } = await import("./src/stateFile.mts");
    const live = await readLiveState(target);
    if (live) {
      const url = `http://127.0.0.1:${live.port}/compare`;
      const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(30_000) });
      if (!response.ok) {
        console.error("Restart the review window to use compare.");
        process.exitCode = 1;
        return;
      }
      if (open) openBrowser(url);
      console.log(url);
      return;
    }
  }
  const server = await startServer({ projectDir: target, port, res, open: open && !compare, scanCache });
  if (compare && open) openBrowser(server.url + "/compare");
  console.log(server.url + (compare ? "/compare" : ""));

  let closing = false;
  const shutdown = (exitCode: number): void => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(exitCode), 10_000).unref();
    void server.close().finally(() => process.exit(exitCode));
  };
  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));
  process.on("SIGHUP", () => shutdown(0));
  process.on("uncaughtException", (err) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    shutdown(1);
  });
  process.on("unhandledRejection", (reason) => {
    console.error(reason instanceof Error ? (reason.stack ?? reason.message) : String(reason));
    shutdown(1);
  });
};

try {
  if (cmd === "standby") {
    await runStandby();
  } else if (cmd === "export") {
    await runExport(args.slice(1));
  } else if (cmd === "pack") {
    await (await import("./src/pack.mts")).runPack(args.slice(1));
  } else if (cmd === "check-draft") {
    await runCheckDraft(args.slice(1));
  } else if (cmd === "notes") {
    await runNotes(args.slice(1));
  } else if (cmd === "serve" || cmd === "compare") {
    await runServe(args.slice(1));
  } else {
    await runServe(args);
  }
} catch (err) {
  if (cmd === "notes" || cmd === "pack") {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${cmd}: ${msg.split(/\r?\n/)[0]}`);
  } else if (["EADDRINUSE", "WINDOW_OPEN"].includes((err as NodeJS.ErrnoException | null)?.code ?? "")) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(msg.split(/\r?\n/)[0]);
  } else {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  }
  process.exit(1);
}
