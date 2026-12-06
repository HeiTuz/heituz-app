import type { Express } from "express";
import type { RuntimeContext } from "../lib/runtimeContext.js";
import { getRunCore } from "../lib/engine/service.js";
import { failedClassicAttempts, RetryFailedError } from "../lib/engine/classic/retryFailed.js";
import { runGeneratePipeline } from "../lib/generatePipeline.js";

export function registerRetryFailedRoute(app: Express, ctx: RuntimeContext): void {
  app.post("/api/runs/:runId/retry-failed", async (req, res) => {
    try {
      const runId = String(req.params.runId);
      const { failed } = failedClassicAttempts(getRunCore().db, runId);
      req.body = { ...req.body, retryFailedRunId: runId, n: failed.length };
      await runGeneratePipeline(req, res, ctx);
    } catch (error) {
      if (!(error instanceof RetryFailedError)) throw error;
      res.status(error.status).json({ code: error.code, error: error.message });
    }
  });
}
