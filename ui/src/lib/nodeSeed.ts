import { useAppStore } from '../store/useAppStore';
import { nodeImageOptionView } from './nodeImageOptions';

export const nodeTakesSeed = (provider: string, spec: { seed?: boolean } | null | undefined): boolean => provider === 'fal' && spec?.seed === true;

export function updateNodeSeed(id: string, seed: number | undefined): boolean {
  const state = useAppStore.getState(), node = state.graphNodes.find(entry => entry.id === id);
  if (!node || node.data.status === 'pending' || node.data.status === 'reconciling') return false;
  const { support, values } = nodeImageOptionView(node.data, state);
  if (!nodeTakesSeed(node.data.provider || state.provider, support.spec) || (seed !== undefined && (!Number.isSafeInteger(seed) || seed < 0))) return false;
  const requestOptions = { ...values };
  if (seed === undefined) delete requestOptions.seed;
  else requestOptions.seed = seed;
  const workflowDraft = { ...(node.data.workflowDraft ?? { version: 1 as const, presetIds: [], insertedPrompts: [], promptMode: state.promptMode }), requestOptions };
  state.recordGraphHistory('node-seed');
  useAppStore.setState({ graphNodes: state.graphNodes.map(entry => entry.id === id ? { ...entry, data: { ...entry.data, workflowDraft } } : entry) });
  useAppStore.getState().scheduleGraphSave();
  return true;
}
