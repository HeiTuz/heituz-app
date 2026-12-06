import { getRunByRequestId, type RunView } from "../lib/api-runs";
import type { NodeGenerateResponse } from "../lib/nodeApi";
import type { NodeRunSnapshot } from "../lib/nodeExecutionSnapshot";
import { mpwErrorMessage } from "../lib/mpwErrorMessage";
import { stepWasReused } from "../lib/runStepsModel";
import type { AppState, GraphNode } from "./storeTypes";

type StoreSet = (p: Partial<AppState>) => void;
type StoreGet = () => AppState;

/**
 * What a run says about its results, for the places that used to know it because they had built the request: the snapshot of
 * what a node's result was made with (the engine builds it with the request), and the text the prompt steps wrote.
 */

const isPromptStep = (step: RunView["steps"][number]): boolean => step.nodeType === "mpw.enhance";

/** The engine's snapshot for the step that carries `requestId`; a minimal one from the answer when the ledger cannot be read. */
export async function executionOf(requestId: string, res: NodeGenerateResponse, fallbackPrompt: string): Promise<NodeRunSnapshot> {
  const run = await getRunByRequestId(requestId).catch(() => null);
  const step = run?.steps.find((entry) => entry.requestId === requestId && !isPromptStep(entry)) ?? run?.steps.find((entry) => !isPromptStep(entry));
  const snapshot = step?.clientSnapshot as Partial<NodeRunSnapshot> | null | undefined;
  if (snapshot?.request) return { ...snapshot, referenceDigests: snapshot.referenceDigests ?? [], mpw: snapshot.mpw ?? [] } as NodeRunSnapshot;
  return { request: { parentNodeId: res.parentNodeId ?? null, prompt: res.actualPrompt ?? fallbackPrompt, provider: res.provider, ...(res.model ? { model: res.model } : {}),
    ...(res.size ? { size: res.size } : {}), ...(res.quality ? { quality: res.quality } : {}), ...(res.format ? { format: res.format } : {}) }, referenceDigests: [], mpw: [] };
}

/** Each prompt node of the run shows the text its step wrote, or why it did not. */
export function patchPromptNodes(set: StoreSet, get: StoreGet, run: RunView): void {
  const steps = run.steps.filter(isPromptStep);
  if (steps.length === 0) return;
  const patch = (node: GraphNode): GraphNode => {
    const own = steps.filter((entry) => entry.nodeId === node.id).sort((a, b) => a.ordinal - b.ordinal);
    // A writer has a step per image node it feeds, and with a spread one per image (U3c): the node shows the first text, and keeps
    // the list when the texts differ.
    const step = own.find((entry) => entry.state !== "succeeded") ?? own[0];
    if (!step) return node;
    const { workflowOutputs: _previous, ...rest } = node.data;
    if (step.state === "succeeded") {
      const texts = own.map((entry) => entry.resultText ?? "");
      return { ...node, data: { ...rest, workflowPhase: "ready", workflowOutput: texts[0] ?? "", ...(new Set(texts).size > 1 ? { workflowOutputs: texts } : {}),
        workflowOrigin: own.every(stepWasReused) ? "reused" : "run", workflowError: "" } };
    }
    if (step.state === "failed" || step.state === "unknown" || step.state === "skipped") {
      const reasonCode = step.attempts.at(-1)?.reasonCode ?? step.reasonCode ?? undefined;
      return { ...node, data: { ...rest, workflowPhase: "error", workflowOutput: "", workflowOrigin: undefined, workflowError: mpwErrorMessage({ code: reasonCode }) } };
    }
    if (step.state === "canceled") return { ...node, data: { ...rest, workflowPhase: "canceled", workflowOutput: "", workflowOrigin: undefined, workflowError: "" } };
    return { ...node, data: { ...rest, workflowPhase: "preparing", workflowOutput: "", workflowOrigin: undefined, workflowError: "" } };
  };
  set({ graphNodes: get().graphNodes.map(patch) });
}

/** After a run of one node: show what its prompt steps wrote. Reads only; nothing here can send anything. */
export async function showPromptSteps(set: StoreSet, get: StoreGet, sessionId: string, requestId: string): Promise<void> {
  if (get().activeSessionId !== sessionId) return;
  const run = await getRunByRequestId(requestId).catch(() => null);
  if (run && get().activeSessionId === sessionId) patchPromptNodes(set, get, run);
}
