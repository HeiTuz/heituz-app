import type { Express } from "express";
import type { RouteRuntimeContext } from "../lib/runtimeContext.js";
import { grokLiveStatus } from "../lib/grokStatus.js";
import { grokAuthStatus } from "../lib/authStatus.js";
import { loadGrokCredentials } from "../lib/xaiAuth.js";

export function registerGrokRoutes(app: Express, ctx: RouteRuntimeContext) {
  app.get("/api/grok/status", async (_req, res) => {
    const live = await grokLiveStatus(ctx);
    // The session verdict from the stored credentials (lib/authStatus.ts), beside the live probe: "no session" and "a session the
    // account no longer accepts" are different instructions for the user, and the probe alone cannot tell them apart.
    res.json({ ...live, auth: grokAuthStatus(loadGrokCredentials(ctx.grokAuthConfigDir)) });
  });
}
