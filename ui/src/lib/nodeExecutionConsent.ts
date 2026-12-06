import { askConfirm } from './confirmQueue';
import { nodeAnewDialogModel, type AnewDialogModel, type ExecuteDialogModel } from './runPlanDialogModel';
import type { AppState, GraphNode } from '../store/storeTypes';
import { nodeHasImage } from './nodeBatch';
import { isTextSaveNode, promptNodeKind } from './workflowPrompt';
import { isDirectRunNode } from './splitNodeKind';
import { settingsRowsOf } from './formFieldLabel';
import { t } from '../i18n';

const PROMPT_LIMIT = 120;

export function executionTargets(nodes: GraphNode[], missingOnly: boolean): GraphNode[] {
  return nodes.filter(node => node.type !== 'elementReferenceNode' && node.type !== 'imageSaveNode' && !isTextSaveNode(node) && !isDirectRunNode(node) && !promptNodeKind(node)
    && (!missingOnly || !nodeHasImage(node)));
}

/**
 * What the app's dialog is asked to show before an explicit run on the canvas: for each node, the lane, model and size it
 * will use, how many references it carries itself, and the start of its prompt. Plain data; the dialog turns it into words.
 */
export function executeDialogModel(nodes: GraphNode[], state: AppState): ExecuteDialogModel {
  return {
    variant: 'execute', count: nodes.reduce((sum, node) => sum + (state.videoModelSelected ? 1 : node.data.n ?? 1), 0), quality: state.quality,
    rows: nodes.map(node => {
      const provider = state.videoModelSelected ? state.provider : node.data.provider || state.provider;
      const model = state.videoModelSelected || node.data.model || state.imageModel;
      const size = state.videoModelSelected ? `${state.videoAspectRatio} / ${state.videoResolution}` : node.data.size || state.getResolvedSize();
      return { nodeId: node.id, provider, model, size, refs: (node.data.referenceImages ?? []).length, prompt: node.data.prompt.slice(0, PROMPT_LIMIT) };
    }),
  };
}

/**
 * Called by explicit UI actions only; recovery and tracking never invoke this. The answer comes from the app's dialog (a
 * Promise), and with no dialog to answer it is no.
 */
export async function confirmNodeExecutionAsync(nodes: GraphNode[], state: AppState,
  ask: (model: ExecuteDialogModel) => Promise<boolean> = askConfirm): Promise<boolean> {
  return nodes.length > 0 && await ask(executeDialogModel(nodes, state));
}

/**
 * The explicit decision to generate again on a node whose earlier attempt may have been billed: it names that one attempt, says
 * the earlier work may already have been billed, and lists what will be sent. Called only by the "generate anew" button.
 */
export function nodeAnewModel(node: GraphNode, attemptId: string, state: AppState): AnewDialogModel {
  const row = executeDialogModel([node], state).rows[0]!;
  // Image bytes are only counted: the table says how many references go with the node, not what they are.
  const settings = settingsRowsOf(t, { prompt: row.prompt, provider: row.provider, model: row.model, size: row.size, quality: state.quality, references: new Array<string>(row.refs).fill('') });
  return nodeAnewDialogModel(attemptId, row.prompt, row.provider, row.model, settings);
}
