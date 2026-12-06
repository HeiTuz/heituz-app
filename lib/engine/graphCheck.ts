import {
  canvasGraphToWorkflow, capabilityKeyFromParams, referenceLimitCheck, validateWorkflow, isWorkflowNodeType,
  type Workflow, type WorkflowIssue,
} from "../../shared/index.js";
import type { RuntimeContext } from "../runtimeContext.js";
import { getSession } from "../sessionStore.js";
import { resolveCapability } from "./lanePin.js";

export interface GraphCheckError {
  readonly status: number;
  readonly code: "SESSION_NOT_FOUND" | "GRAPH_VERSION_MISMATCH" | "WORKFLOW_INVALID" | "RUN_TARGET_INVALID";
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

export type GraphCheck =
  | { readonly ok: true; readonly workflow: Workflow }
  | { readonly ok: false; readonly error: GraphCheckError };

const MAX_REPORTED_ISSUES = 20;

function fail(status: number, code: GraphCheckError["code"], message: string, details?: Record<string, unknown>): GraphCheck {
  return { ok: false, error: { status, code, message, ...(details ? { details } : {}) } };
}

function summarize(issues: readonly WorkflowIssue[]) {
  return issues.slice(0, MAX_REPORTED_ISSUES).map(({ code, message, node, edge }) => ({
    code, message, ...(node === undefined ? {} : { node }), ...(edge === undefined ? {} : { edge }),
  }));
}

/**
 * Plan-time check of the saved graph a run is built from. A session saved by an older version
 * can break rules the editor now enforces (two edges into a single-input port, a cycle, ...);
 * P3 deliberately let those load and save, so this is where they stop a run, with a message
 * that names the violation instead of an unexplained provider error later.
 */
export function checkRunGraph(
  ctx: Pick<RuntimeContext, "config">, request: { sessionId: string; graphVersion: number; targets: readonly string[] },
): GraphCheck {
  const session = getSession(request.sessionId);
  if (!session) return fail(404, "SESSION_NOT_FOUND", `Session not found: ${request.sessionId}`);
  if (session.graphVersion !== request.graphVersion) {
    return fail(409, "GRAPH_VERSION_MISMATCH", "The saved graph changed since this run was requested",
      { expectedVersion: request.graphVersion, currentVersion: session.graphVersion });
  }
  return checkWorkflowForRun(ctx, canvasGraphToWorkflow(session), request.targets);
}

/** The same checks for a workflow that does not come from a saved session (a template instance). */
export function checkWorkflowForRun(ctx: Pick<RuntimeContext, "config">, workflow: Workflow, targets: readonly string[]): GraphCheck {
  const resolve = (node: Workflow["nodes"][number]) => {
    const key = capabilityKeyFromParams(node.params, "oauth");
    return key ? resolveCapability(ctx, { provider: key.lane, model: key.model, imageToolModel: key.renderer }) : undefined;
  };
  const result = validateWorkflow(workflow, { capabilityCheck: referenceLimitCheck(resolve) });
  if (result.ok === false) {
    return fail(422, "WORKFLOW_INVALID", `The saved graph breaks ${result.issues.length} workflow rule(s); fix them before running`,
      { issues: summarize(result.issues), issueCount: result.issues.length });
  }
  for (const target of targets) {
    const node = workflow.nodes.find((candidate) => candidate.id === target);
    if (!node || !isWorkflowNodeType(node.type) || node.type !== "image.generate") {
      return fail(422, "RUN_TARGET_INVALID", `Node ${target} is not an image.generate node of this graph`, { target });
    }
  }
  return { ok: true, workflow };
}
