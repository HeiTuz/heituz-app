import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useDirtyPreviewStore } from "../../store/dirtyPreviewStore";
import { nodeHasImage } from "../../lib/nodeBatch";
import { isVideoNode } from "../../lib/videoNodeKind";
import type { RunPlanView } from "../../lib/api-runs";
import { executionTargets } from "../../lib/nodeExecutionConsent";
import { currentConfirm } from "../../lib/confirmQueue";
import { ownRunNotice, ownRunSkips, splitBlockedTargets, type OwnRunNotice } from "../../lib/splitNodeRunGuard";
import { t } from "../../i18n";

export type NodeRunPolicy = "needed" | "missing-only" | "regenerate-all" | "dirty";
export type NodeRunScope = "selected" | "all";

/** Freeze target IDs before the plan request. The store then uses one snapshot for dry-run, confirmation and submit. */
export function scopedRunTargets(nodes: ReturnType<typeof useAppStore.getState>["graphNodes"], scope: NodeRunScope, policy: NodeRunPolicy): string[] {
  const chosen = scope === "selected" ? nodes.filter(node => node.selected) : nodes;
  const executable = executionTargets(chosen, false);
  return (policy === "missing-only" ? executable.filter(node => !node.data.imageUrl) : executable).map(node => node.id);
}

/** The targets that can be planned, and how many were left out because they read a split node that has no result yet. */
export function runnableTargets(nodes: ReturnType<typeof useAppStore.getState>["graphNodes"], edges: ReturnType<typeof useAppStore.getState>["graphEdges"], ids: readonly string[]): { ids: string[]; skipped: number } {
  const blocked = new Set(splitBlockedTargets(nodes, edges, ids));
  return { ids: ids.filter((id) => !blocked.has(id)), skipped: blocked.size };
}

/** How a policy of the run bar goes to the run: the mode, and whether an earlier result may stand in for the target and for what it reads. */
export function policyRun(policy: NodeRunPolicy): { mode: "upstream" | "dirty"; reuse: "never" | "if-same-input"; upstreamReuse: "never" | "if-same-input" } {
  return { mode: policy === "dirty" ? "dirty" : "upstream",
    reuse: policy === "regenerate-all" || policy === "missing-only" ? "never" : "if-same-input",
    upstreamReuse: policy === "regenerate-all" ? "never" : "if-same-input" };
}

/** The shared run contract takes one to eight targets, and "only what changed" only one. */
export const MAX_RUN_TARGETS = 8;

/**
 * Why a run cannot start, said before anyone presses it. `noSelection`: the target is the selection and nothing is chosen. `unrunnable`: something is chosen but
 * nothing in it is made by a batch (video nodes have their own button). A run that is left with nothing because the nodes it reads wait for a
 * split result is not blocked here: pressing it says which (`splitNode.toast.runSkipped`), and the run bar's "run all" keeps saying why when it has nothing to make.
 */
export type RunBlock = "noSelection" | "tooMany" | "dirtyNeedsOne" | "unrunnable";
export interface RunAvailability { readonly ids: string[]; readonly block: RunBlock | null }

/** What pressing Run with this target and policy would plan, and the reason it cannot when it cannot. Nothing here starts a run. */
export function runAvailability(state: Pick<ReturnType<typeof useAppStore.getState>, "graphNodes" | "graphEdges">, scope: NodeRunScope, policy: NodeRunPolicy): RunAvailability {
  const { ids, skipped } = runnableTargets(state.graphNodes, state.graphEdges, scopedRunTargets(state.graphNodes, scope, policy));
  if (scope === "selected" && !state.graphNodes.some((node) => node.selected)) return { ids, block: "noSelection" };
  // Only video nodes chosen: each has its own button, so the batch is shut and the bar says so. A choice that holds a pick or split node is left to the press, which
  // names the reason (a pick node's choice is made on the node and the run after it plans once it is bound: tests/node-pick).
  const chosen = state.graphNodes.filter((node) => node.selected);
  if (ids.length === 0 && skipped === 0 && scope === "selected" && chosen.length > 0 && chosen.every(isVideoNode)) return { ids, block: "unrunnable" };
  if (ids.length > MAX_RUN_TARGETS) return { ids, block: "tooMany" };
  if (policy === "dirty" && ids.length > 1) return { ids, block: "dirtyNeedsOne" };
  return { ids, block: null };
}

/** The expected size of a run, as far as it may be stated: what the user's own accounts make and what credits it would take (a provisional price is a start, never a ceiling). */
export type RunEstimate =
  | { readonly kind: "idle" }
  | { readonly kind: "estimate"; readonly images: number; readonly credits: number; readonly provisional: boolean };

export function estimateOfPlan(plan: RunPlanView): RunEstimate {
  const { byUnit, unavailableSteps, provisionalSteps } = plan.summary.estimate;
  // A step the server cannot price is a step this line cannot state: it says nothing instead of a total that leaves it out.
  if (unavailableSteps > 0) return { kind: "idle" };
  const images = byUnit.images ?? 0, credits = byUnit.credits ?? 0;
  return images + credits > 0 ? { kind: "estimate", images, credits, provisional: (provisionalSteps ?? 0) > 0 } : { kind: "idle" };
}

/** Asks the server's dry run for these targets (`planForEstimate` of the run plan store, handed in so this file does not load the run engine). Null: the graph is not ready to ask. */
export type EstimateAsk = (get: typeof useAppStore.getState, ids: readonly string[], mode: "upstream" | "dirty", reuse: "never" | "if-same-input", upstreamReuse: "never" | "if-same-input") => Promise<RunPlanView> | null;

/** How long the choices must sit still before the server is asked. */
export const RUN_ESTIMATE_DEBOUNCE_MS = 400;

/**
 * The expected size of the run the Run button would start now. It asks the server's dry run (the same read-only call the run's own plan
 * starts with: no ledger, no hold, no session write, no run) when the choices have sat still for a moment, and shows only the answer to
 * the latest question. Any failure (a product build that cannot price a credit model, a graph not saved yet) is no line, never a stop.
 */
export function useRunEstimate(ids: readonly string[], policy: NodeRunPolicy, enabled: boolean, ask: EstimateAsk): RunEstimate {
  // A graph whose nodes all hold their results has nothing to run unless something changed (the "changed" marks), so there is nothing to ask the server about.
  const marks = useDirtyPreviewStore((state) => state.marks);
  const worthAsking = useAppStore((state) => policy === "regenerate-all" || ids.some((id) => {
    const node = state.graphNodes.find((entry) => entry.id === id);
    return node !== undefined && (!nodeHasImage(node) || (policy !== "missing-only" && marks[id] !== undefined));
  }));
  // What the price depends on (the lane, the model and the options) and what the question is asked against (the session and its graph version).
  const values = useAppStore((state) => JSON.stringify([state.provider, state.imageModel, state.quality, state.format, state.moderation, state.getResolvedSize()]));
  const graph = useAppStore((state) => JSON.stringify([state.activeSessionId, state.activeSessionGraphVersion]));
  // What the question is about (which nodes, with which reuse).
  const shape = enabled && worthAsking && ids.length > 0 ? JSON.stringify([ids, policy]) : null;
  const key = shape === null ? null : JSON.stringify([graph, values, shape]);
  const [answer, setAnswer] = useState<{ readonly shape: string; readonly values: string; readonly estimate: RunEstimate } | null>(null);
  useEffect(() => {
    if (key === null || shape === null) return;
    let current = true;
    const timer = setTimeout(() => {
      const { mode, reuse, upstreamReuse } = policyRun(policy);
      const asked = ask(useAppStore.getState, ids, mode, reuse, upstreamReuse);
      // The graph is not ready to ask: the answer of an earlier question is not this one's, so the line says nothing.
      if (asked === null) { if (current) setAnswer({ shape, values, estimate: { kind: "idle" } }); return; }
      void asked.then((plan) => estimateOfPlan(plan), (): RunEstimate => ({ kind: "idle" }))
        .then((estimate) => { if (current) setAnswer({ shape, values, estimate }); });
    }, RUN_ESTIMATE_DEBOUNCE_MS);
    return () => { current = false; clearTimeout(timer); };
    // `ids`, `policy` and `values` are read through `key`: the same question is asked once.
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  // A newer question about the same nodes with the same lane, model and options keeps the line it had until its answer comes (a save moves the graph version, and
  // nothing about the price changed); a question about other nodes, or with another model or option, shows nothing until it is answered: the old line is not its price.
  return shape !== null && answer?.shape === shape && answer.values === values ? answer.estimate : { kind: "idle" };
}

/** The words for a node kind a batch leaves out (the toast of a press and the reason of a shut button). */
export const ownRunNoticeText = (notice: OwnRunNotice): string => notice.kind === "skipped" ? t("nodeBatch.ownRunSkipped", { count: notice.count })
  : notice.kind === "onlyVideo" ? t("videoNode.toast.batchOnlyVideo") : notice.kind === "onlySplit" ? t("splitNode.toast.ownButton") : t("pickNode.toast.noRun");

export function useConfirmedNodeBatchRun(selectionOnly = false) {
  const asking = useRef(false);
  return (policy: NodeRunPolicy, scope: NodeRunScope = selectionOnly ? "selected" : "all") => {
    if (asking.current || currentConfirm()) return;
    const state = useAppStore.getState();
    if (state.nodeBatchRunning || state.nodeRunPlan) return;
    const wanted = scopedRunTargets(state.graphNodes, scope, policy);
    const { ids, skipped } = runnableTargets(state.graphNodes, state.graphEdges, wanted);
    // Video, split and pick nodes are not part of an image batch; the ones the user chose are counted so a batch never looks as if it ran them.
    const chosen = scope === "selected" ? state.graphNodes.filter(node => node.selected) : state.graphNodes;
    const own = ownRunNotice(ownRunSkips(chosen), wanted.length > 0);
    if (skipped > 0) state.showToast(t("splitNode.toast.runSkipped", { count: skipped }), true);
    else if (own && wanted.length > 0) state.showToast(ownRunNoticeText(own), true);
    if (!ids.length) {
      if (skipped > 0) return;
      state.showToast(own ? ownRunNoticeText(own) : t("nodeBatch.nothingToRun"), true);
      return;
    }
    // The shared run contract accepts one to eight targets, and dirty mode only one.
    if (ids.length > MAX_RUN_TARGETS || (policy === "dirty" && ids.length !== 1)) {
      state.showToast(t("nodeRunScope.tooMany"), true);
      return;
    }
    asking.current = true;
    const { mode, reuse, upstreamReuse } = policyRun(policy);
    void state.runNodeScoped(ids, mode, reuse, upstreamReuse).finally(() => { asking.current = false; });
  };
}
