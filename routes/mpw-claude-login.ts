import type { Express, Request, Response } from "express";
import { createClaudeAccountLogin, type ClaudeAccountLogin } from "../lib/mpw/claude-login.js";

const PATH = "/api/mpw/accounts/claude/login";
const SESSION_ID = /^[a-zA-Z0-9-]{1,80}$/;

function sameOrigin(req: Request): boolean {
  if (req.get("sec-fetch-site") === "cross-site") return false;
  const origin = req.get("origin");
  if (!origin) return true;
  try { return new URL(origin).host === req.get("host"); } catch { return false; }
}

export function registerClaudeLoginRoutes(app: Express, login: ClaudeAccountLogin = createClaudeAccountLogin()) {
  const reply = (res: Response, status: number, body: unknown) => res.status(status).set("Cache-Control", "no-store").json(body);
  app.post(PATH, (req, res) => {
    if (!sameOrigin(req)) return reply(res, 403, { code: "CLAUDE_LOGIN_FORBIDDEN" });
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || body.explicitRequest !== true || Object.keys(body).length !== 1) return reply(res, 400, { code: "CLAUDE_LOGIN_REQUEST_REQUIRED" });
    const result = login.start({ explicitRequest: true });
    return reply(res, result.status === "error" ? 503 : 202, result);
  });
  app.get(`${PATH}/:id`, (req, res) => {
    const id = String(req.params.id);
    return SESSION_ID.test(id) ? reply(res, 200, login.status(id)) : reply(res, 400, { code: "CLAUDE_LOGIN_SESSION_REQUIRED" });
  });
  app.delete(`${PATH}/:id`, (req, res) => {
    if (!sameOrigin(req)) return reply(res, 403, { code: "CLAUDE_LOGIN_FORBIDDEN" });
    const id = String(req.params.id);
    return SESSION_ID.test(id) ? reply(res, 200, login.cancel(id)) : reply(res, 400, { code: "CLAUDE_LOGIN_SESSION_REQUIRED" });
  });
}
