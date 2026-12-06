import type { Request, Response } from "express";
import type { KieRecovery } from "./kie/taskStore.js";
import type { RuntimeContext } from "./runtimeContext.js";
import { type NodeGenerateBody, wantsSse, writeNodeError } from "./nodeHelpers.js";
import { publishRefusalJobEvent } from "./ssePublish.js";
import { normalizeBodyRequestId } from "./generationInputValidation.js";
import { getRunCore } from "./engine/service.js";
import { holdRejection, submitNodeRun } from "./engine/submit.js";
import { launchNodeRun } from "./engine/launch.js";
import { resumeKieNodeRun } from "./engine/kieResume.js";
import { reportPreparationError } from "./engine/nodeRun.js";
import { replayBody } from "./engine/runView.js";

/**
 * POST /api/node/generate. The route keeps its request and response contract (JSON, SSE
 * stream, or 202 plus events) but no longer executes anything itself: the request becomes a
 * `direct` run in the execution ledger (lib/engine) and is driven from there. A graph-bound
 * run with a plan against the saved session is POST /api/runs.
 */
export async function runNodeGeneration(req: Request, res: Response, ctx: RuntimeContext, internal: { kieRecovery?: KieRecovery } = {}) {
  const body = (req.body ?? {}) as NodeGenerateBody;
  const asyncMode = body.async === true;
  const mode = { async: asyncMode, stream: !asyncMode && wantsSse(req) };
  const requestId = normalizeBodyRequestId(body.requestId, req.id);
  const startedAt = Date.now();
  const core = getRunCore();
  const parentNodeId = typeof body.parentNodeId === "string" ? body.parentNodeId : null;
  // Whether a job under the id is this request's: recovery restored it before resuming, and launch admits it (or refuses itself).
  let owned = Boolean(internal.kieRecovery);
  try {
    if (internal.kieRecovery) {
      await resumeKieNodeRun({ ctx, core, body, requestId, kieRecovery: internal.kieRecovery, res, mode, startedAt });
      return;
    }
    const outcome = await submitNodeRun({ ctx, core, body, requestId, graph: null,
      ...(typeof body.supersedesAttemptId === "string" ? { supersedesAttemptId: body.supersedesAttemptId } : {}) });
    if (outcome.kind === "rejected") {
      res.status(outcome.rejection.status).json(outcome.rejection.body);
      return;
    }
    if (outcome.kind === "busy" || outcome.kind === "uncertain") {
      const held = holdRejection(outcome);
      res.status(held.status).json({ ...held.body, parentNodeId, status: held.status });
      return;
    }
    if (outcome.kind === "duplicate") {
      // The same request again (a command run twice): it is the same run, and asking never sends anything.
      if (!outcome.sameRequest) {
        writeNodeError(res, 409, "REQUEST_ID_CONFLICT", "This request id belongs to a different run", parentNodeId, {}, requestId, publishRefusalJobEvent);
        return;
      }
      res.status(200).json(replayBody(core.db, outcome.run));
      return;
    }
    if (outcome.kind !== "created" || !outcome.attempt) {
      writeNodeError(res, 409, "REQUEST_ID_IN_USE", "Request ID already in use", parentNodeId, {}, requestId, publishRefusalJobEvent);
      return;
    }
    owned = true;
    await launchNodeRun({ ctx, core, run: outcome.run, attempt: outcome.attempt, step: outcome.step, rawPrompt: body.prompt, res, mode,
      startedAt, accepted: { requestId } });
  } catch (error) {
    // Before launch this request owns nothing under its id: a job active there is another request's, and must not get this error.
    reportPreparationError(res, requestId, parentNodeId, error, owned ? undefined : publishRefusalJobEvent);
  }
}
