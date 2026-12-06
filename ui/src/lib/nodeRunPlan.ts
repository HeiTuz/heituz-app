import type { AttemptView, RunView, StepView } from "../../../shared/run/view";
import { getImageParentEdges } from "./nodeGraph";
import { isTextSaveNode, promptNodeKind } from "./workflowPrompt";
import { isDerivedImageNode, isDirectRunNode } from "./splitNodeKind";
import type { GraphEdge, GraphNode } from "../store/storeTypes";

/**
 * Helpers of the "run up to this node" and "run what changed" actions. Pure functions: what a run needs
 * from the canvas, and how a multi-step run is read back node by node.
 */

const isExecutable = (node: GraphNode | undefined): node is GraphNode =>
  node !== undefined && node.type !== "elementReferenceNode" && node.type !== "imageSaveNode" && !isTextSaveNode(node) && !isDirectRunNode(node) && !promptNodeKind(node);

let upstreamCache: { nodes: GraphNode[]; edges: GraphEdge[]; targets: Set<string> } | null = null;

/**
 * True when something upstream would run before this node: an image edge from another generation node, or a prompt edge
 * from a text or MPW node (a plain text-to-image chain has no image edge at all, and "run up to here" is still its whole
 * point). Every node asks this on every store update, so the answer for the whole graph is computed once per graph
 * (the same arrays) and each node only looks itself up.
 */
export function hasUpstreamNodes(nodes: GraphNode[], edges: GraphEdge[], nodeId: string): boolean {
  if (!upstreamCache || upstreamCache.nodes !== nodes || upstreamCache.edges !== edges) {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const fromImage = getImageParentEdges(nodes, edges).filter((edge) => isExecutable(byId.get(edge.source)));
    const fromPrompt = edges.filter((edge) => edge.targetHandle === "prompt-in" && promptNodeKind(byId.get(edge.source) ?? {}) !== null);
    upstreamCache = { nodes, edges, targets: new Set([...fromImage, ...fromPrompt].map((edge) => edge.target)) };
  }
  return upstreamCache.targets.has(nodeId);
}

/**
 * The generation nodes the target depends on, directly or not. Sorted, the target not in it. A split node or a pick node is the edge of the
 * walk, as it is for the server (`imageAncestors` only follows generation nodes): what feeds one is not run for what reads it, because
 * the node shows a result of its own.
 */
export function upstreamNodeIds(nodes: GraphNode[], edges: GraphEdge[], target: string): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const queue = [target];
  while (queue.length) {
    const current = queue.pop()!;
    for (const edge of edges.filter(item => item.target === current)) {
      if (edge.source === target || seen.has(edge.source) || !byId.has(edge.source)) continue;
      seen.add(edge.source);
      if (!isDerivedImageNode(byId.get(edge.source))) queue.push(edge.source);
    }
  }
  return [...seen].filter(id => isExecutable(byId.get(id))).sort();
}

/**
 * What a step's state means for the node it belongs to. `dismissed` is a step whose outcome was never known and that the user chose to
 * stop treating as in doubt ("목록에서 지우기"): the ledger still says unknown, but nothing holds the node, so it is neither "doubt" (which blocks)
 * nor "failed" (which says the provider certainly made nothing - it may have been billed).
 */
export type StepOutcome = "working" | "done" | "failed" | "skipped" | "doubt" | "dismissed" | "canceled";

const WORKING = new Set(["planned", "submitting", "accepted", "awaiting_user"]);

/** The user dismissed the step's latest attempt from the list of things to check. */
export const stepDismissed = (step: StepView): boolean => typeof step.attempts.at(-1)?.dismissedAt === "number";

/** 실행 계획의 단계가 크레딧 동의가 없어 거절됐는가. 서버 엔진이 단계를 돌리면 403 코드는 attempt 의 reasonCode 와 step 의 reasonCode 에 함께 남는다. */
export const runNeedsCloudConsent = (run: RunView): boolean =>
  run.steps.some((step) => step.state === "failed" && step.attempts.at(-1)?.reasonCode === "CLOUD_CONSENT_REQUIRED");

export function stepOutcome(step: StepView): StepOutcome {
  if (step.state === "succeeded") return "done";
  if (step.state === "unknown") return stepDismissed(step) ? "dismissed" : "doubt";
  if (step.state === "skipped") return "skipped";
  if (step.state === "failed") return "failed";
  if (step.state === "canceled") return "canceled";
  if (WORKING.has(step.state)) {
    // Accepted and parked for a lookup, or a result received and waiting to be stored: in doubt, not working.
    const attempt = step.attempts.at(-1);
    const parked = attempt?.stage === "resume-pending" || attempt?.stage === "commit-failed";
    return parked ? (stepDismissed(step) ? "dismissed" : "doubt") : "working";
  }
  return "working";
}

/**
 * One step of a run read as the single-step run the node views understand (`applyLedgerRun`, the hold of an
 * attempt in doubt). A node of a multi-step run is found by the job id it waits on.
 */
export function stepAsRun(run: RunView, jobRequestId: string): RunView {
  const step = run.steps.find((entry) => entry.requestId === jobRequestId) ?? run.steps[0];
  if (!step || run.steps.length < 2) return run;
  const outcome = stepOutcome(step);
  const state: RunView["state"] = outcome === "done" ? "succeeded" : outcome === "doubt" ? "unknown" : outcome === "canceled" || outcome === "dismissed" ? "canceled"
    : outcome === "working" ? "running" : "failed";
  const skippedAttempt = (attempt: AttemptView): AttemptView => ({ ...attempt, reasonCode: step.reasonCode ?? attempt.reasonCode, reason: step.reason ?? attempt.reason });
  return { ...run, requestId: step.requestId ?? run.requestId, state,
    steps: [{ ...step, attempts: outcome === "skipped" ? step.attempts.map(skippedAttempt) : step.attempts }] };
}

/** True while some step of the run is actually being worked on. A run whose remaining steps are all settled or in doubt is not moving, whatever its own state says. */
export function runIsMoving(run: RunView): boolean {
  return run.steps.some((step) => stepOutcome(step) === "working");
}
