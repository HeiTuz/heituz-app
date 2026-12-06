import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import express from "express";
import type { Harness } from "./_multiRunHarness.ts";

/**
 * The node and run routes of a harness's engine on a server of their own, with the health probe and the stored
 * results the CLI reads: what `heituz --server <url>` talks to. The provider and the ledger are the harness's.
 */
export async function startNodeApp(h: Harness) {
  const { registerNodeRoutes } = await import("../routes/nodes.ts");
  const { registerRunRoutes } = await import("../routes/runs.ts");
  const app = express();
  app.use(express.json({ limit: "16mb" }));
  app.get("/api/health", (_req, res) => res.json({ ok: true, app: "imggen2" }));
  app.use("/generated", express.static(join(h.dir, "generated")));
  registerNodeRoutes(app, h.ctx);
  registerRunRoutes(app, h.ctx);
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    post: (body: Record<string, unknown>) => fetch(`${base}/api/node/generate`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quality: "low", size: "1024x1024", format: "png", moderation: "low", provider: "oauth", model: "gpt-6-luna", async: true, ...body }) }),
    get: async (path: string) => (await fetch(`${base}${path}`)).json() as Promise<any>,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
