import type { Express, Request, Response } from "express";
import { readAboutNotices } from "../lib/aboutNotices.js";
import { requireRuntimeContext, type RouteRuntimeContext } from "../lib/runtimeContext.js";

/** Read-only: the open-source notices file shipped next to the server (THIRD_PARTY_NOTICES.md), split into sections. */
export function registerAboutRoutes(app: Express, ctxRaw: RouteRuntimeContext) {
  const ctx = requireRuntimeContext(ctxRaw);
  app.get("/api/about/notices", async (_req: Request, res: Response) => {
    res.json({ ok: true, data: await readAboutNotices(ctx.rootDir) });
  });
}

