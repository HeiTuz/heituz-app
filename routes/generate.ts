import type { Express } from "express";
import { runGeneratePipeline } from "../lib/generatePipeline.js";
import { requireRuntimeContext, type RouteRuntimeContext } from "../lib/runtimeContext.js";
import { normalizePresetIds } from "../lib/presetIds.js";
import { resumeKieJob, resumeKieJobs } from '../lib/kie/recovery.js';
import { logError } from '../lib/logger.js';
import { kieTaskMeta } from '../lib/kie/recoveryStore.js';
import { getRunCore, ledgerRecoveryDone } from '../lib/engine/service.js';
import { resumeFalJobs } from '../lib/fal/lookup.js';
import { lookAgainAtFal } from '../lib/fal/lookAgain.js';
import { registerRetryFailedRoute } from './retryFailed.js';

export function registerGenerateRoutes(app: Express, ctxRaw: RouteRuntimeContext) {
  const ctx = requireRuntimeContext(ctxRaw);
  registerRetryFailedRoute(app, ctx);
  // The run ledger settles what the previous process left in flight first; KIE resume then only looks tasks up.
  void ledgerRecoveryDone().then(() => resumeKieJobs(ctx)).catch(error => logError('kie', 'recovery:error', error));
  // fal looks up with GETs only too, and only what the user did not stop waiting for.
  void ledgerRecoveryDone().then(() => resumeFalJobs(ctx, getRunCore()));
  app.post('/api/inflight/:requestId/resume', async (req, res) => {
    try {
      const requestId = String(req.params.requestId);
      // A request the ledger holds as a fal attempt (a layer decomposition) is asked about at fal and waited for; every other request is KIE's.
      const fal = await lookAgainAtFal(ctx, getRunCore(), requestId);
      if (fal) return res.status(fal.status).json(fal.body);
      await resumeKieJob(ctx, requestId);
      const kie = await kieTaskMeta(requestId);
      if (kie?.state === 'unknown') return res.status(409).json({ code: 'KIE_SUBMISSION_UNKNOWN', requestId, kie });
      return res.json({ ok: true, requestId, kie });
    }
    catch (error) { const code = (error as { code?: string }).code ?? 'KIE_RECOVERY_FAILED';
      return res.status(code === 'KIE_NOT_CONFIGURED' ? 401 : code === 'KIE_TASK_NOT_FOUND' ? 404 : 409).json({ code, error: code }); }
  });
  app.post("/api/generate", (req, res) => {
    req.body = { ...req.body, presetIds: normalizePresetIds(req.body?.presetIds) };
    return runGeneratePipeline(req, res, ctx);
  });
}
