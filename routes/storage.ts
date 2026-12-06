import type { Express, Request, Response } from "express";
import { inspectGeneratedStorage } from "../lib/storageMigration.js";
import { openDirectory } from "../lib/openDirectory.js";
import { requireRuntimeContext, type RouteRuntimeContext } from "../lib/runtimeContext.js";

type StorageStatus = Awaited<ReturnType<typeof inspectGeneratedStorage>>;

/** Read-only status. The offline preview mounts only this; the folder-opening route stays unregistered there. */
export function registerStorageStatusRoute(app: Express, ctxRaw: RouteRuntimeContext) {
  const ctx = requireRuntimeContext(ctxRaw);
  app.get("/api/storage/status", async (_req: Request, res: Response) => {
    const status = await inspectGeneratedStorage(ctx);
    res.json({
      ok: true,
      data: toPublicStorageStatus(status),
    });
  });
}

export function registerStorageRoutes(app: Express, ctxRaw: RouteRuntimeContext) {
  const ctx = requireRuntimeContext(ctxRaw);
  registerStorageStatusRoute(app, ctx);
  app.post("/api/storage/open-generated-dir", async (_req: Request, res: Response) => {
    const result = (await openDirectory(ctx.config.storage.generatedDir)) as {
      ok: boolean;
      error?: string;
      code?: string;
    };
    if (result.ok) return res.json({ ok: true });
    return res.status(500).json({
      ok: false,
      error: {
        code: result.code || "OPEN_GENERATED_DIR_FAILED",
        message: result.error || "Could not open generated image folder.",
      },
    });
  });
}

function toPublicStorageStatus(status: StorageStatus) {
  return {
    generatedDirLabel: status.generatedDirLabel,
    targetExists: status.targetExists,
    generatedCount: status.targetFileCount,
    state: status.state,
    doctorCommand: status.doctorCommand,
    overrides: status.overrides,
  };
}
