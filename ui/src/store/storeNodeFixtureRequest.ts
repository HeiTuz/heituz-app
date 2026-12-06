import { withRequestedSize } from "../../../lib/sizeNudge";
import type { NodeGenerateRequest } from "../lib/nodeApi";
import { snapshotNodeRequest, type NodeRunSnapshot } from "../lib/nodeExecutionSnapshot";
import { prepareWorkflowPrompt } from "./prepareWorkflowPrompt";
import { generatedSourceFilename } from "../lib/generatedSource";
import { incomingPromptEdge } from "../lib/workflowPrompt";
import { imageRequestOptions, captureImageOptions } from "../lib/imageOptionSupport";
import { getIncomingImageEdges } from "../lib/nodeGraph";
import { effectiveReferenceLimit } from "../lib/referenceLimits";
import { naiPayloadFields } from "../lib/naiPayload";
import { stripDataUrlPrefix } from "./storeHelpers";
import { t } from "../i18n";
import type { AppState } from "./storeTypes";
import type { MpwPreferences } from "../lib/mpwPreferences";

/**
 * The generation request of one node as the credit fixture needs it. The fixture (a mock of the paid path that keeps its
 * evidence in the node itself) is the only caller that still builds a request in the app: everything else is a run request the
 * engine builds from the saved graph. The fixture takes text-only requests, so there are no elements and no prompt steps here
 * (the caller refuses nodes that have them); P6 moves the paid path to the server and this goes with it.
 */

type StoreSet = (p: Partial<AppState>) => void;
type StoreGet = () => AppState;

export interface BuiltNodeRequest {
  readonly request: NodeGenerateRequest;
  readonly execution: NodeRunSnapshot;
}

export type RequestOutcome =
  | { readonly ok: true; readonly built: BuiltNodeRequest }
  | { readonly ok: false; readonly reason: "prompt" | "canceled" | "parent" | "missing" };

function mergeReferences(nodeRefs: string[], elementRefs: string[], limit: number): string[] {
  const merged: string[] = [];
  for (const ref of [...nodeRefs, ...elementRefs]) {
    if (!merged.includes(ref)) merged.push(ref);
    if (merged.length >= limit) break;
  }
  return merged;
}

/**
 * `clicked` is the state at the moment the user pressed the button (nodes and edges copied), so the
 * requests of all nodes of a run are resolved from the same canvas.
 * `parentFromRun`: a parent image of this node is made by an earlier step of the same run; it does not exist yet.
 */
export async function buildFixtureRequest(
  clientId: string, clicked: AppState, prefs: MpwPreferences, set: StoreSet, get: StoreGet, options: { parentFromRun: boolean },
): Promise<RequestOutcome> {
  const node = clicked.graphNodes.find((candidate) => candidate.id === clientId);
  if (!node) return { ok: false, reason: "missing" };
  const provider = (typeof node.data.provider === "string" && node.data.provider ? node.data.provider : clicked.provider) as AppState["provider"];
  const model = (typeof node.data.model === "string" && node.data.model ? node.data.model : clicked.imageModel) as AppState["imageModel"];
  const size = typeof node.data.size === "string" && node.data.size ? node.data.size : clicked.getResolvedSize();
  const generationOptions = imageRequestOptions(provider, model, { ...(node.data.workflowDraft?.requestOptions ?? captureImageOptions(clicked)), size });
  const outputSize = provider === "oauth" ? generationOptions.size : undefined;
  const prepared = incomingPromptEdge(clicked.graphEdges, clientId)
    ? await prepareWorkflowPrompt(clientId, set, get, { state: clicked, prefs, outputSize }) : node.data.prompt;
  if (prepared === null) return { ok: false, reason: "canceled" };
  const prompt = withRequestedSize(prepared, outputSize);
  if (!prompt.trim()) return { ok: false, reason: "prompt" };

  const limit = effectiveReferenceLimit({ provider, serverLimit: clicked.referenceLimit, videoModelSelected: Boolean(clicked.videoModelSelected) });
  const references = mergeReferences(node.data.referenceImages ?? [], [], limit);
  const parent = node.data.parentServerNodeId;
  const extraParents = (node.data.extraParentServerNodeIds ?? []).filter((id) => id && id !== parent);
  const incoming = getIncomingImageEdges(clicked.graphNodes, clicked.graphEdges, clientId);
  const externalSrc = !parent && incoming.length === 1 ? generatedSourceFilename(clicked.graphNodes.find((candidate) => candidate.id === incoming[0]!.source)?.data.imageUrl) : null;
  if (incoming.length > 0 && !parent && !externalSrc && !options.parentFromRun) return { ok: false, reason: "parent" };

  const mpw: NodeRunSnapshot["mpw"] = [];
  const request: NodeGenerateRequest = {
    parentNodeId: parent,
    ...(externalSrc ? { externalSrc } : {}),
    ...(extraParents.length ? { extraParentNodeIds: extraParents } : {}),
    prompt,
    ...(node.data.workflowDraft ? { mode: node.data.workflowDraft.promptMode } : {}),
    ...generationOptions,
    storyboard: clicked.storyboardActive || undefined,
    sessionId: clicked.activeSessionId,
    clientNodeId: clientId,
    contextMode: "parent-plus-refs",
    searchMode: generationOptions.webSearchEnabled ? "on" : "off",
    ...naiPayloadFields(clicked, { provider, imageModel: model }),
    ...(references.length ? { references: references.map(stripDataUrlPrefix) } : {}),
  };
  return { ok: true, built: { request, execution: await snapshotNodeRequest(request, mpw) } };
}

/** The toast for a request that could not be resolved; the action stops there and nothing is sent. */
export function requestFailureMessage(outcome: Extract<RequestOutcome, { ok: false }>): string | null {
  if (outcome.reason === "prompt") return t("toast.promptRequired");
  if (outcome.reason === "parent") return t("node.parentImageRequired");
  return null;
}
