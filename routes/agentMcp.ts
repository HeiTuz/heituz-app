import type { Express, Request, Response } from "express";
import { AGENT_CLIS, agentMcpStatus, registerAgentMcp, unregisterAgentMcp, type AgentCliName, type AgentMcpStatus } from "../lib/agentMcp.js";

/**
 * Settings > Desktop app > "Connect an agent": whether this app's MCP server is registered with the user's Claude Code and Codex,
 * and the buttons that register or remove it (lib/agentMcp.ts). Running another tool's commands is for the person at this
 * computer only: a caller from the network (the phone's LAN access) is refused, whatever its token.
 */

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function localOnly(req: Request, res: Response): boolean {
  if (LOOPBACK.has(req.socket.remoteAddress ?? "")) return true;
  res.status(403).json({ error: { code: "AGENT_MCP_LOCAL_ONLY", message: "Agents can be connected only on the computer that runs HeiTuz" } });
  return false;
}

function cliOf(req: Request, res: Response): AgentCliName | null {
  const cli = String(req.params.cli);
  if ((AGENT_CLIS as readonly string[]).includes(cli)) return cli as AgentCliName;
  res.status(404).json({ error: { code: "AGENT_CLI_UNKNOWN", message: `No agent named ${cli}` } });
  return null;
}

async function statusOf(cli: AgentCliName): Promise<AgentMcpStatus> {
  try { return await agentMcpStatus(cli); }
  catch { return { cli, state: "check_failed" }; }
}

export function registerAgentMcpRoutes(app: Express) {
  app.get("/api/agents/mcp", async (req, res) => {
    if (!localOnly(req, res)) return;
    res.json({ agents: await Promise.all(AGENT_CLIS.map((cli) => statusOf(cli))) });
  });
  for (const [path, change] of [["connect", registerAgentMcp], ["disconnect", unregisterAgentMcp]] as const) {
    app.post(`/api/agents/:cli/mcp/${path}`, async (req, res) => {
      if (!localOnly(req, res)) return;
      const cli = cliOf(req, res);
      if (!cli) return;
      try {
        const result = await change(cli);
        if (result.ok === false) { res.status(409).json({ error: { code: result.code, message: result.code, reason: result.reason }, status: result.status }); return; }
        res.json({ status: result.status });
      } catch {
        res.status(409).json({ error: { code: "AGENT_MCP_CHANGE_FAILED", message: "AGENT_MCP_CHANGE_FAILED" }, status: { cli, state: "check_failed" } });
      }
    });
  }
}
