import {
  canvasGraphToWorkflow, canonicalJson, instantiateTemplate, isGraphSubmission, TemplateBindingError, BASIC_IMAGE_NODES,
  type NodeInput, type ReferenceInput, type RunMode, type RunProvenance, type RunSettings, type RunSubmission, type Workflow,
} from "../../../shared/index.js";
import type Database from "better-sqlite3";
import type { RuntimeContext } from "../../runtimeContext.js";
import { getSession } from "../../sessionStore.js";
import { checkRunGraph, checkWorkflowForRun } from "../graphCheck.js";
import { hashCanonical, sha256Base64 } from "../hash.js";
import { RequestBuildError, resolveClientReferences, stripDataUrlPrefix } from "../request/references.js";
import type { Rejection } from "../nodeStepPrepare.js";
import type { SessionNode } from "./types.js";

/**
 * Where a run's workflow comes from: a saved graph at a version (the canvas), or a built-in template with the user's values
 * (the form). Either way the planner gets a validated workflow, the app's context for it, and the record of where it came
 * from.
 */

export interface RunSource {
  readonly kind: "graph" | "template";
  readonly workflow: Workflow;
  readonly sessionId: string | null;
  readonly graphVersion: number | null;
  /** The primary target: the first of `targets`, whose step keeps the submission's own job id. */
  readonly target: string;
  /** Every target of the run (one, or several in upstream mode), primary first. */
  readonly targets: readonly string[];
  readonly mode: RunMode;
  /** The saved nodes (their results and parent links). Empty for a template instance. */
  readonly nodes: readonly SessionNode[];
  readonly settings: RunSettings;
  /** What the app holds per node, references already read to base64. */
  readonly inputs: ReadonlyMap<string, ResolvedNodeInput>;
  readonly provenance: RunProvenance;
}

export interface ResolvedNodeInput {
  readonly references: readonly string[];
  readonly size?: string | undefined;
  readonly parentNodeId?: string | null | undefined;
}

export type SourceResult = { readonly ok: true; readonly source: RunSource } | { readonly ok: false; readonly rejection: Rejection };

const reject = (status: number, code: string, message: string, details?: Record<string, unknown>): SourceResult =>
  ({ ok: false, rejection: { status, body: { error: { code, message, ...(details ? { details } : {}) } } } });

/** The canonical content of a workflow: what its nodes are and how they are wired, not where they are drawn. */
export function workflowHashOf(workflow: Workflow): string {
  const nodes = [...workflow.nodes].sort((a, b) => (a.id < b.id ? -1 : 1)).map((node) => ({ id: node.id, type: node.type, version: node.typeVersion, params: node.params }));
  const edges = workflow.edges.map((edge) => ({ from: edge.from, to: edge.to, index: edge.index }))
    .sort((a, b) => (canonicalJson(a) < canonicalJson(b) ? -1 : 1));
  return hashCanonical({ nodes, edges });
}

async function resolveInputs(
  ctx: RuntimeContext, db: Database.Database, raw: Readonly<Record<string, NodeInput>>,
): Promise<Map<string, ResolvedNodeInput>> {
  const out = new Map<string, ResolvedNodeInput>();
  for (const [nodeId, input] of Object.entries(raw)) {
    out.set(nodeId, { references: await resolveClientReferences(ctx, db, input.references, nodeId),
      ...(input.size === undefined ? {} : { size: input.size }), ...(input.parentNodeId === undefined ? {} : { parentNodeId: input.parentNodeId }) });
  }
  return out;
}

/** The bindings as they are recorded: image bytes become digests, so a record never holds a picture. */
export function describeBindings(bindings: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(bindings)) {
    out[key] = key === "references" && Array.isArray(value)
      ? (value as ReferenceInput[]).map((ref) => (typeof ref === "string" ? { sha256: sha256Base64(stripDataUrlPrefix(ref)), bytes: Buffer.from(stripDataUrlPrefix(ref), "base64").length } : { result: ref.result }))
      : value;
  }
  return out;
}

async function graphSource(ctx: RuntimeContext, db: Database.Database, submission: RunSubmission & { sessionId: string; graphVersion: number; targets: string[]; mode: RunMode }): Promise<SourceResult> {
  const checked = checkRunGraph(ctx, submission);
  if (checked.ok === false) { const { status, code, message, details } = checked.error; return reject(status, code, message, details); }
  const session = getSession(submission.sessionId)!;
  try {
    return { ok: true, source: { kind: "graph", workflow: checked.workflow, sessionId: submission.sessionId, graphVersion: submission.graphVersion,
      target: submission.targets[0]!, targets: submission.targets, mode: submission.mode, nodes: session.nodes.map((node) => ({ id: node.id, data: node.data as Record<string, unknown> })),
      settings: submission.settings ?? {}, inputs: await resolveInputs(ctx, db, submission.nodeInputs ?? {}),
      provenance: { workflowHash: workflowHashOf(checked.workflow), template: null, bindings: null } } };
  } catch (error) {
    if (error instanceof RequestBuildError) return reject(error.status, error.code, error.message, error.nodeId ? { nodeId: error.nodeId } : undefined);
    throw error;
  }
}

async function templateSource(ctx: RuntimeContext, db: Database.Database, submission: RunSubmission): Promise<SourceResult> {
  const ref = submission.template!;
  let instance: ReturnType<typeof instantiateTemplate>;
  try {
    instance = instantiateTemplate(ref.id, ref.version, ref.bindings);
  } catch (error) {
    if (error instanceof TemplateBindingError) {
      return reject(error.code === "TEMPLATE_NOT_FOUND" ? 404 : 422, error.code, error.message, error.key ? { key: error.key } : undefined);
    }
    throw error;
  }
  const checked = checkWorkflowForRun(ctx, instance.workflow, [BASIC_IMAGE_NODES.image]);
  if (checked.ok === false) { const { status, code, message, details } = checked.error; return reject(status, code, message, details); }
  try {
    const inputs = await resolveInputs(ctx, db, { ...(submission.nodeInputs ?? {}),
      [BASIC_IMAGE_NODES.image]: { ...(submission.nodeInputs?.[BASIC_IMAGE_NODES.image] ?? {}), ...(instance.references.length ? { references: [...instance.references] } : {}) } });
    return { ok: true, source: { kind: "template", workflow: checked.workflow, sessionId: null, graphVersion: null, target: BASIC_IMAGE_NODES.image, targets: [BASIC_IMAGE_NODES.image], mode: "upstream",
      nodes: [], settings: submission.settings ?? {}, inputs,
      provenance: { workflowHash: workflowHashOf(checked.workflow), template: { id: instance.template.id, version: instance.template.version }, bindings: describeBindings(instance.bindings) } } };
  } catch (error) {
    if (error instanceof RequestBuildError) return reject(error.status, error.code, error.message, error.nodeId ? { nodeId: error.nodeId } : undefined);
    throw error;
  }
}

export async function resolveRunSource(ctx: RuntimeContext, db: Database.Database, submission: RunSubmission): Promise<SourceResult> {
  return isGraphSubmission(submission) ? graphSource(ctx, db, submission) : templateSource(ctx, db, submission);
}

export { canvasGraphToWorkflow };
