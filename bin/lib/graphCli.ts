import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { errInfo } from "../../lib/errInfo.js";
import { validateAgentWorkflow } from "../../shared/workflow/parameters.js";
import { WorkflowSchema, type Workflow } from "../../shared/workflow/schema.js";
import { workflowToCanvasGraph } from "../../shared/workflow/toCanvas.js";
import type { RunAccountReadiness } from "../../shared/run/accounts.js";
import { request } from "./client.js";
import { workflowTargets, MAX_WORKFLOW_TARGETS, type SessionGraph } from "./workflowGraph.js";

export class GraphCliError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
    readonly exitCode = 2,
  ) { super(message); }
}

interface GraphSession {
  readonly graphVersion?: number;
  readonly nodes?: SessionGraph["nodes"];
  readonly edges?: SessionGraph["edges"];
  readonly graph?: SessionGraph & { readonly version?: number };
}

export async function readGraphDocument(file: string): Promise<unknown> {
  if (file === "-" && process.stdin.isTTY) {
    throw new GraphCliError("INVALID_ARGUMENT", "pipe workflow JSON to stdin when using -");
  }
  let raw: string;
  if (file === "-") {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    raw = Buffer.concat(chunks).toString("utf8");
  } else {
    raw = await readFile(file, "utf8");
  }
  try { return JSON.parse(raw); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new GraphCliError("INVALID_ARGUMENT", "workflow input is not valid JSON");
  }
}

export function checkedWorkflow(doc: unknown): Workflow {
  const validation = validateAgentWorkflow(doc);
  if (!validation.ok) {
    throw new GraphCliError("WORKFLOW_INVALID", "workflow validation failed", { issues: validation.issues });
  }
  return WorkflowSchema.parse(doc);
}

export async function loadGraphSession(base: string, sessionId: string) {
  const reply = await request<{ session: GraphSession | null } | null>(
    base, `/api/sessions/${encodeURIComponent(sessionId)}`,
  );
  const session = reply?.session;
  if (!session) throw new GraphCliError("SESSION_NOT_FOUND", "session not found", {}, 1);
  const graphVersion = session.graph?.version ?? session.graphVersion ?? 0;
  const graph = session.graph ?? (session.nodes ? { nodes: session.nodes, edges: session.edges ?? [] } : null);
  return { sessionId, graphVersion, graph };
}

export async function savedGraphSession(base: string, sessionId: string) {
  const saved = await loadGraphSession(base, sessionId);
  if (!saved.graph) throw new GraphCliError("GRAPH_NOT_FOUND", "no graph for session", {}, 1);
  return { ...saved, graph: saved.graph };
}

export async function saveGraphWorkflow(base: string, workflow: Workflow, sessionId?: string, title?: string) {
  const graph = workflowToCanvasGraph(workflow);
  const created = sessionId === undefined;
  const id = sessionId ?? (await request<{ session: { id: string } }>(base, "/api/sessions", {
    method: "POST", body: { title: title ?? "Agent workflow" },
  })).session.id;
  try {
    const current = await loadGraphSession(base, id);
    const saved = await request<{ graphVersion: number }>(base, `/api/sessions/${encodeURIComponent(id)}/graph`, {
      method: "PUT", body: graph, headers: { "If-Match": `"${current.graphVersion}"` },
    });
    return { sessionId: id, graphVersion: saved.graphVersion, nodes: graph.nodes.length, edges: graph.edges.length };
  } catch (error) {
    if (!created) throw error;
    try {
      await request(base, `/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    } catch (cleanupError) {
      const info = errInfo(error);
      throw new GraphCliError(info.code ?? "REQUEST_FAILED", info.message,
        { sessionId: id, cleanupError: errInfo(cleanupError).message }, 1);
    }
    throw error;
  }
}

interface PlanReply {
  readonly requestId: string;
  readonly planHash: string;
  readonly steps: readonly { readonly nodeId: string; readonly nodeType?: string;
    readonly disposition: string; readonly lane: { readonly billing: string } }[];
  readonly accounts?: readonly RunAccountReadiness[];
  readonly summary?: { readonly estimate?: { readonly spend?: number } } | null;
}

export async function planGraphSession(base: string, sessionId: string, selected?: string) {
  const { graph, graphVersion } = await savedGraphSession(base, sessionId);
  const targets = selected === undefined ? workflowTargets(graph) : selected.split(",").map((id) => id.trim());
  if (targets.length === 0 || targets.length > MAX_WORKFLOW_TARGETS || targets.some((id) => !id)
    || new Set(targets).size !== targets.length) {
    throw new GraphCliError("WORKFLOW_TARGET_UNCLEAR", `name 1..${MAX_WORKFLOW_TARGETS} distinct image targets; Grok video nodes use heituz workflow video`);
  }
  const plan = await request<PlanReply>(base, "/api/runs", {
    method: "POST", body: { sessionId, graphVersion, targets, mode: "upstream", requestId: `wf_${randomUUID()}`, dryRun: true },
  });
  return { sessionId, graphVersion, targets, requestId: plan.requestId, planHash: plan.planHash,
    steps: plan.steps, accounts: plan.accounts ?? [], summary: plan.summary ?? null };
}

export function graphErrorExtra(error: unknown): Record<string, unknown> {
  if (error instanceof GraphCliError) return error.extra;
  if (!error || typeof error !== "object" || !("body" in error)) return {};
  const body = error.body;
  if (!body || typeof body !== "object") return {};
  const nested = "error" in body && body.error && typeof body.error === "object" ? body.error : body;
  return { ...("details" in nested ? { details: nested.details } : {}),
    ...("currentVersion" in nested ? { currentVersion: nested.currentVersion } : {}),
    ...(nested !== body && "currentVersion" in body ? { currentVersion: body.currentVersion } : {}) };
}
