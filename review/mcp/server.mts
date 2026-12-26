// The review window's MCP server (stdio). Start: node review/mcp/server.mts --project <path> [--channel]
import { readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { channelParams, watchSubmissions } from "./channel.mts";
import { registerTools, type ToolOptions } from "./tools.mts";
import { startCheckin, type Checkin } from "./windowClient.mts";

export type ReviewServerOptions = {
  projectDir: string;
  /** Claude Code's live push (research preview): declares the channel capability and tells the window push is on. */
  channel?: boolean;
  /** How close_request waits out another session's hold (tools.mts CLOSE_RETRY); tests make it short. */
  closeRetry?: ToolOptions["closeRetry"];
};

/**
 * How long the program stays after its check-out, for the last output to leave. A client may kill it about 1.5 s after
 * closing its input: this and CHECKOUT_MS together stay under that.
 */
export const EXIT_DELAY_MS = 200;

export function createReviewServer(o: ReviewServerOptions): { server: McpServer; checkin: Checkin } {
  const projectDir = resolve(o.projectDir);
  const instructions = readFileSync(join(import.meta.dirname, "instructions.md"), "utf8");
  const server = new McpServer(
    { name: "splat-walkthrough-review", version: "1.0.0" },
    { instructions, ...(o.channel ? { capabilities: { experimental: { "claude/channel": {} } } } : {}) },
  );
  const checkin = startCheckin(projectDir, o.channel === true);
  registerTools(server, projectDir, checkin, { closeRetry: o.closeRetry });
  const stopWatching = o.channel
    ? watchSubmissions(projectDir, (ids) =>
        // A custom method outside the SDK's notification union: the capability check lets it through.
        server.server.notification({ method: "notifications/claude/channel", params: channelParams(ids) } as never),
      )
    : () => {};
  server.server.onclose = () => {
    checkin.stop();
    stopWatching();
  };
  return { server, checkin };
}

/**
 * What the program does when its client goes away: it checks out, closes, and calls `exit` after EXIT_DELAY_MS. Only the
 * first call counts. The check-out hands a request this session holds to the next one at once. A client may kill this
 * process about 1.5 s after closing its input, so the check-out is capped (CHECKOUT_MS). Killed outright, the 45 s rule
 * applies.
 */
export function createLeave(server: McpServer, checkin: Checkin, exit: () => void): () => void {
  let leaving = false;
  return () => {
    if (leaving) return;
    leaving = true;
    void checkin
      .checkout()
      .then(() => server.close())
      .catch(() => {})
      .finally(() => setTimeout(exit, EXIT_DELAY_MS).unref());
  };
}

/** The file's real path (links and junctions resolved), compared without case on Windows. */
const realName = (path: string): string => {
  let real = resolve(path);
  try {
    real = realpathSync.native(real);
  } catch {
    // a path that cannot be resolved is compared as it is
  }
  return process.platform === "win32" ? real.toLowerCase() : real;
};

// Started as a program, also through a symlink or junction to the skill folder (Node loads this file by its real path).
const isMain = process.argv[1] !== undefined && realName(process.argv[1]) === realName(fileURLToPath(import.meta.url));

if (isMain) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--project");
  const project = at >= 0 ? args[at + 1] : undefined;
  if (!project) {
    console.error("usage: node review/mcp/server.mts --project <path> [--channel]");
    process.exit(1);
  }
  const { server, checkin } = createReviewServer({ projectDir: project, channel: args.includes("--channel") });
  // The SDK's stdio transport does not watch for its input ending, so a client that goes away would leave this server
  // checking in ("Agent connected") and listening for pushes forever.
  const leave = createLeave(server, checkin, () => process.exit(0));
  process.stdin.once("end", leave);
  process.stdin.once("close", leave);
  // Ctrl+C on a non-interactive run reaches the whole process group, and some clients stop their servers by signal; an
  // answer written to a client that has gone fails (EPIPE). Each would end this server with no check-out, and the
  // request it holds would wait out the 45 s rule. A second signal ends it at once (the listeners run once).
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, leave);
  process.stdout.on("error", leave);
  await server.connect(new StdioServerTransport());
}
