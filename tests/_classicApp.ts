import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import express from "express";
import type { Harness } from "./_multiRunHarness.ts";

/**
 * The classic routes (generate, edit, multimode), the run API and the in-flight routes of a harness's engine on a server of
 * their own, with the stored results served as the app serves them. The provider and the ledger are the harness's.
 */
export async function startClassicApp(h: Harness) {
  const { registerGenerateRoutes } = await import("../routes/generate.ts");
  const { registerEditRoutes } = await import("../routes/edit.ts");
  const { registerMultimodeRoutes } = await import("../routes/multimode.ts");
  const { registerRunRoutes } = await import("../routes/runs.ts");
  const { registerHealthRoutes } = await import("../routes/health.ts");
  const app = express();
  app.use(express.json({ limit: "16mb" }));
  app.use("/generated", express.static(join(h.dir, "generated")));
  // What the CLI's model resolution reads: one ready core lane with one model.
  app.get("/api/health", (_req, res) => res.json({ ok: true, app: "imggen2" }));
  app.get("/api/models", (_req, res) => res.json({ lanes: { oauth: { status: "ready", defaults: { image: "gpt-6-luna" },
    models: { image: [{ id: "gpt-6-luna", capabilities: { inputRoles: ["text", "image_references"] } }], video: [] } } } }));
  registerGenerateRoutes(app, h.ctx);
  registerEditRoutes(app, h.ctx);
  registerMultimodeRoutes(app, h.ctx);
  registerRunRoutes(app, h.ctx);
  registerHealthRoutes(app, h.ctx);
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const json = (path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const BASE = { quality: "low", size: "1024x1024", format: "png", moderation: "low", provider: "oauth", model: "gpt-6-luna" };
  return {
    base,
    /** POST /api/generate, asynchronous like the app's own calls (202, then events). */
    generate: (body: Record<string, unknown>, headers: Record<string, string> = {}) => json("/api/generate", { ...BASE, async: true, ...body }, headers),
    /** POST /api/generate, synchronous (the answer is the result). */
    generateSync: (body: Record<string, unknown>, headers: Record<string, string> = {}) => json("/api/generate", { ...BASE, ...body }, headers),
    edit: (body: Record<string, unknown>, headers: Record<string, string> = {}) => json("/api/edit", { ...BASE, ...body }, headers),
    multimode: (body: Record<string, unknown>) => json("/api/generate/multimode", { ...BASE, async: true, ...body }),
    get: async (path: string) => (await fetch(`${base}${path}`)).json() as Promise<any>,
    del: async (path: string) => (await fetch(`${base}${path}`, { method: "DELETE" })).json() as Promise<any>,
    post: json,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
