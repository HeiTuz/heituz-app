import type { Express } from "express";
import { userCliStatuses } from "../lib/userCli/index.js";

/**
 * GET /api/cli/status: where the user-installed agent CLIs are and whether each can be used
 * (lib/userCli). Image generation does not go through any CLI; this is for the features that run
 * the user's own Codex or Claude Code. `?refresh=1` asks again instead of using the last answer.
 */
export function registerCliRoutes(app: Express) {
  app.get("/api/cli/status", async (req, res) => {
    const statuses = await userCliStatuses({ refresh: req.query.refresh === "1" });
    res.json({ cli: Object.fromEntries(statuses.map((status) => [status.cli, status])) });
  });
}
