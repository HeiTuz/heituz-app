import type { NodeInputBody, RunSettingsBody } from "../lib/nodeApi";
import type { MpwPreferences } from "../lib/mpwPreferences";
import type { AppState, GraphNode } from "./storeTypes";
import { pickedReasoningEffort } from "../lib/reasoning";

/**
 * What the app hands the engine with a run, besides the graph it already saved: the panel values (they stand in for a node
 * that does not carry its own provider, model or size) and the images the app holds for the nodes (reference images are kept in
 * the browser, not in the saved graph). Nothing here is a provider request: the engine builds those from the graph.
 */

export function runSettingsOf(
  state: AppState, prefs: Pick<MpwPreferences, "engine" | "models">, resolvedSize: string, target?: GraphNode,
): RunSettingsBody {
  const nai = { ...state.naiOptionOverrides, ...(state.negativePrompt.trim() ? { negativePrompt: state.negativePrompt } : {}) };
  return {
    provider: state.provider, model: target?.data.model?.trim() || state.imageModel, size: resolvedSize, quality: state.quality, format: state.format, moderation: state.moderation,
    imageToolModel: state.imageToolModel ?? null, reasoningEffort: pickedReasoningEffort(state), webSearchEnabled: state.webSearchEnabled,
    ...(state.storyboardActive ? { storyboard: true } : {}),
    ...(Object.keys(nai).length ? { nai } : {}),
    mpw: { engine: prefs.engine, models: { ...prefs.models } },
  };
}

/** The reference images held for these nodes, and the other-size / parent choices of the action that started the run. */
export function nodeInputsOf(
  nodes: readonly GraphNode[], ids: readonly string[], overrides: Readonly<Record<string, { size?: string | undefined; parentNodeId?: string | null | undefined }>> = {},
): Record<string, NodeInputBody> {
  const inputs: Record<string, NodeInputBody> = {};
  for (const id of ids) {
    const refs = nodes.find((node) => node.id === id)?.data.referenceImages ?? [];
    const own = overrides[id] ?? {};
    const entry: NodeInputBody = {
      ...(refs.length ? { references: [...refs] } : {}),
      ...(own.size === undefined ? {} : { size: own.size }),
      ...(own.parentNodeId === undefined ? {} : { parentNodeId: own.parentNodeId }),
    };
    if (Object.keys(entry).length) inputs[id] = entry;
  }
  return inputs;
}
