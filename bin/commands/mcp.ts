import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { MCP_CONTRACT_VERSION, MCP_TOOLS, callTool, type CliRunner, type ToolName } from "../lib/mcpServerTools.js";
import { withStructuredContent } from "../lib/mcpStructured.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HELP = `
  heituz mcp [--check]

  Run a stdio MCP server for Codex, Claude Code, Cursor and Grok clients. It uses the CLI server discovery
  (advertised server, IMGGEN2_SERVER). Start HeiTuz before tools that need its server.
  Stdout carries only MCP protocol messages. --check prints local status, contract and tool count, then exits without stdio.
`;

const INSTRUCTIONS = `Start with heituz_status (login, server, contract) and heituz_models (lanes, ready, reasons). Pick the easiest path that fits:
1. One image: heituz_generate with async:true (no outDir), then heituz_run_status (id=requestId) until done; without async it waits and returns the paths. heituz_edit changes an existing file (synchronous). Video: heituz_video_generate.
2. Saved template: heituz_workflows -> heituz_workflow_plan -> heituz_workflow_run -> heituz_run_status. A videoOnly plan skips workflow_run; call heituz_workflow_video without runId. Grok video of an image run: heituz_workflow_video with runId=requestId.
3. New graph: heituz_node_catalog -> heituz_graph_validate -> heituz_graph_save -> heituz_graph_plan -> heituz_workflow_run -> heituz_run_status.
Billing: account lanes use their own subscription limits. Credit lanes need credit readiness and a spendCap the user approved (never pick it yourself) when the plan says spendCapRequired; generate and edit on a credit lane (heituz_models billing:credits) are refused without a user-approved spendCap. Review the plan's accounts and spend before workflow_run, and pass its sessionId, graphVersion, targets, requestId and planHash unchanged. ready:false does not always mean login (heituz login, headless: heituz login --device; heituz grok login); read the reason.
Waiting: use heituz_run_status only (wait in seconds, thumbnails:true for small previews). Results are absolute paths on the server machine; heituz_result_files returns original bytes (8 files, 8 MiB each, 16 MiB total).
Retries: identical generate/edit inputs reuse their request and workflow_run on the same plan is idempotent, so a repeat is safe. new:true bills again and supersede needs the user's explicit OK for each uncertain attempt; check the earlier run first. A stale plan must be planned again; workflow_plan opens a new session each time.
Cancel: heituz_cancel scope:run (requestId or runId) or scope:job. Provider work already sent may still finish or bill. Cancelling an MCP request stops only its CLI child.
Use structuredContent for JSON results and error code/message/exitCode/retry (safe | in-doubt | fix-input | fix-setup: whether sending again is fine, may bill, needs a changed call, or needs the user to fix login/server); content[0].text is the legacy response. After an update at the same executable path, reconnect the MCP client; after moving the executable, register the new path.`;

/** Runs `heituz <args>` with this same runtime (Node, or the app's Electron with ELECTRON_RUN_AS_NODE). */
export const runSelf: CliRunner = (args, options) => new Promise((resolve, reject) => {
  options?.signal?.throwIfAborted();
  const child = spawn(process.execPath, [join(ROOT, "bin", "imggen2.js"), ...args], {
    env: { ...process.env, NO_COLOR: "1" }, stdio: [options?.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    child.kill("SIGTERM");
    killTimer = setTimeout(() => { child.kill("SIGKILL"); }, 1000);
    killTimer.unref();
  };
  options?.signal?.addEventListener("abort", stop, { once: true });
  let stdout = "", stderr = "";
  child.stdout?.on("data", (chunk) => { stdout += chunk; });
  child.stderr?.on("data", (chunk) => { stderr += chunk; });
  child.stdin?.on("error", reject);
  child.stdin?.end(options?.stdin);
  child.on("error", reject);
  child.on("close", (code) => {
    options?.signal?.removeEventListener("abort", stop);
    clearTimeout(killTimer);
    resolve({ code: code ?? 1, stdout, stderr });
  });
});

export function createImggen2McpServer(run: CliRunner = runSelf) {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8")) as { version: string };
  const server = new McpServer({ name: "heituz", version: pkg.version }, { instructions: INSTRUCTIONS });
  // Include SDK-created validation/handler errors without replacing the SDK's input checks or error text.
  const setRequestHandler = server.server.setRequestHandler.bind(server.server);
  server.server.setRequestHandler = (schema, handler) => setRequestHandler(schema, async (request, extra) => {
    const result = await handler(request, extra);
    return request.method === "tools/call" ? withStructuredContent(CallToolResultSchema.parse(result)) : result;
  });
  const lifetime = new AbortController();
  server.server.onclose = () => lifetime.abort();
  for (const [name, tool] of Object.entries(MCP_TOOLS)) {
    server.registerTool(name, { description: tool.description, inputSchema: z.object(tool.shape).strict() },
      (input: Record<string, unknown>, extra) => callTool(run, name as ToolName, input, AbortSignal.any([extra.signal, lifetime.signal])));
  }
  return server;
}

export default async function mcpCmd(argv: string[]) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stderr.write(HELP);
    return;
  }
  if (argv.some((arg) => arg !== "--check") || argv.length > 1) {
    process.stderr.write("usage: heituz mcp [--check]\n");
    process.exitCode = 2;
    return;
  }
  if (argv.includes("--check")) {
    process.stdout.write(JSON.stringify({ status: "ok", contract: MCP_CONTRACT_VERSION, toolCount: Object.keys(MCP_TOOLS).length }) + "\n");
    return;
  }
  const server = createImggen2McpServer();
  const close = () => { void server.close(); };
  const cleanup = () => {
    process.stdin.off("end", close);
    process.off("SIGINT", close);
    process.off("SIGTERM", close);
  };
  const onclose = server.server.onclose;
  server.server.onclose = () => { onclose?.(); cleanup(); };
  process.stdin.once("end", close);
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  try { await server.connect(new StdioServerTransport()); }
  catch (error) { cleanup(); throw error; }
}
