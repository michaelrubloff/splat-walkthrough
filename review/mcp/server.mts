// The review window's MCP server (stdio). Start: node review/mcp/server.mts --project <path> [--channel]
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { channelParams, watchSubmissions } from "./channel.mts";
import { registerTools } from "./tools.mts";
import { startCheckin, type Checkin } from "./windowClient.mts";

export type ReviewServerOptions = {
  projectDir: string;
  /** Claude Code's live push (research preview): declares the channel capability and tells the window push is on. */
  channel?: boolean;
};

export function createReviewServer(o: ReviewServerOptions): { server: McpServer; checkin: Checkin } {
  const projectDir = resolve(o.projectDir);
  const instructions = readFileSync(join(import.meta.dirname, "instructions.md"), "utf8");
  const server = new McpServer(
    { name: "splat-walkthrough-review", version: "1.0.0" },
    { instructions, ...(o.channel ? { capabilities: { experimental: { "claude/channel": {} } } } : {}) },
  );
  const checkin = startCheckin(projectDir, o.channel === true);
  registerTools(server, projectDir, checkin);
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

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isMain) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--project");
  const project = at >= 0 ? args[at + 1] : undefined;
  if (!project) {
    console.error("usage: node review/mcp/server.mts --project <path> [--channel]");
    process.exit(1);
  }
  const { server } = createReviewServer({ projectDir: project, channel: args.includes("--channel") });
  await server.connect(new StdioServerTransport());
}
