// Paused draft: not registered or exposed in UI; functional export tests are pending.
import type { Express } from "express";
import { createLocalLanczosExport } from "../lib/localLanczosExport.js";
import { safeGeneratedFilePath } from "../lib/videoFrameExtract.js";
import { requireRuntimeContext, type RouteRuntimeContext } from "../lib/runtimeContext.js";

export function registerLocalUpscaleRoutes(app: Express, ctxRaw: RouteRuntimeContext) {
  const ctx = requireRuntimeContext(ctxRaw);
  app.post("/api/local-upscale", async (req, res) => {
    try {
      const result = await createLocalLanczosExport(ctx.config.storage.generatedDir, req.body?.filename, req.body?.factor);
      res.status(201).json(result);
    } catch (error) {
      const known = error as { status?: number; code?: string };
      const code = known.code?.startsWith("LOCAL_EXPORT_") ? known.code : "LOCAL_EXPORT_FAILED";
      res.status(known.status ?? 500).json({ error: { code, message: code } });
    }
  });
  app.get("/api/local-upscale/exports/:filename", async (req, res) => {
    if (!/^local-[a-f0-9]{64}-[24]x\.png$/.test(String(req.params.filename))) {
      res.status(400).json({ error: "LOCAL_EXPORT_INVALID_FILE" }); return;
    }
    try {
      const path = await safeGeneratedFilePath(ctx.config.storage.generatedDir, `.local-exports/${String(req.params.filename)}`);
      res.download(path);
    } catch { res.status(404).json({ error: "LOCAL_EXPORT_NOT_FOUND" }); }
  });
}
