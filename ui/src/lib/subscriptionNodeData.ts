import type { AppState, ImageNodeData } from '../store/storeTypes';
import { reconcileCoreSelection } from './coreSelection';
import { newNodeWorkflowDraft } from './imageOptionSupport';
import { GROK_ACCOUNT_MODEL, GROK_NODE_TIER } from './imageModels';

/** A subscription node never becomes a fal node (U8): with the panel on fal it starts on the Grok account lane instead. */
export function subscriptionNodeData(state: AppState): Partial<ImageNodeData> {
  const accountSize = `grok:${state.grokAspectRatio || '1:1'}:${GROK_NODE_TIER}`;
  if (state.provider !== 'fal') {
    const workflowDraft = newNodeWorkflowDraft(state);
    if (!workflowDraft) return {};
    return state.provider === 'grok' ? { model: GROK_ACCOUNT_MODEL, size: accountSize, workflowDraft } : { workflowDraft };
  }
  const provider = 'grok';
  const { imageModel } = reconcileCoreSelection({ provider, imageModel: state.imageModel });
  const workflowDraft = newNodeWorkflowDraft({ ...state, videoModelSelected: false }, provider);
  return { provider, model: imageModel, size: accountSize, ...(workflowDraft ? { workflowDraft } : {}) };
}
