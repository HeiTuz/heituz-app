import { jsonFetch } from "../lib/api-core";
import { withRequestedSize } from '../../../lib/sizeNudge';
import { validFinalPrompt } from '../../../lib/mpw/service';
import { promptChain, promptSignature, resolveWorkflowPrompt } from "../lib/workflowPrompt";
import { useMpwStore } from "./mpwStore";
import { mpwErrorMessage } from "../lib/mpwErrorMessage";
import { t } from "../i18n";
import type { AppState, ImageNodeData, StoreGet } from "./storeTypes";
import type {MpwPreferences} from '../lib/mpwPreferences';
import { workflowMpwReferences } from '../lib/mpwReferences';

const preparations = new Map<string, { controller: AbortController; nodes: string[] }>();
export function cancelWorkflowPrompt(nodeId: string): void {
  for (const entry of preparations.values()) if (entry.nodes.includes(nodeId)) entry.controller.abort();
}

export async function prepareWorkflowPrompt(target: string, set: (patch: Partial<AppState>) => void, get: StoreGet,
  frozen?:{state:AppState;prefs:MpwPreferences;outputSize?:string}): Promise<string | null> {
  const controller = new AbortController(), initial = frozen?.state??get(), prefs = frozen?.prefs??useMpwStore.getState();
  preparations.get(target)?.controller.abort();
  let signature: string;
  const patch = (id: string, data: Partial<ImageNodeData>) => {
    if (controller.signal.aborted || preparations.get(target)?.controller !== controller) return;
    if (data.workflowPhase === 'ready' && promptSignature(get().graphNodes, get().graphEdges, target) !== signature) return;
    if (get().activeSessionId === initial.activeSessionId) set({ graphNodes: get().graphNodes.map(node => node.id === id ? { ...node, data: { ...node.data, ...data } } : node) });
  };
  try {
    signature = promptSignature(initial.graphNodes, initial.graphEdges, target);
    const selection = JSON.stringify([prefs.engine, prefs.models]);
    const chain = promptChain(initial.graphNodes, initial.graphEdges, target);
    preparations.set(target, { controller, nodes: [target, ...chain.map(n => n.id)] });
    const references = chain.some(n => n.data.nodeType === 'mpw' && (n.data.authModelNode || n.data.mpwEnabled !== false))
      ? await workflowMpwReferences(initial.graphNodes, initial.graphEdges, target, controller.signal) : undefined;
    if (controller.signal.aborted || get().activeSessionId !== initial.activeSessionId || promptSignature(get().graphNodes, get().graphEdges, target) !== signature) throw new DOMException('Canceled', 'AbortError');
    const targetNode = initial.graphNodes.find(n => n.id === target);
    const targetProvider = targetNode?.data.provider || initial.provider, targetModel = targetNode?.data.model || initial.imageModel;
    const prompt = await resolveWorkflowPrompt(initial.graphNodes, initial.graphEdges, target, {
      ...(targetProvider && targetModel ? { target: { provider: targetProvider, model: targetModel } } : {}),
      signal: controller.signal, references, describeError: mpwErrorMessage, defaults: { engine: prefs.engine, model: prefs.models[prefs.engine], models: prefs.models }, onState: patch,
      enhance: async ({ signal, ...input }) => {
        const response = await jsonFetch<{finalPrompt:string}>("/api/mpw/prepare", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({...input,input:withRequestedSize(input.input,frozen?.outputSize)}), signal });
        return {finalPrompt:validFinalPrompt(withRequestedSize(validFinalPrompt(response.finalPrompt),frozen?.outputSize))};
      },
    });
    if (selection !== JSON.stringify([useMpwStore.getState().engine, useMpwStore.getState().models]) || controller.signal.aborted || get().activeSessionId !== initial.activeSessionId || promptSignature(get().graphNodes, get().graphEdges, target) !== signature) throw new Error("Workflow changed");
    return prompt;
  } catch (error) {
    const message = mpwErrorMessage(error);
    if (preparations.get(target)?.controller !== controller) return null;
    for (const id of preparations.get(target)?.nodes ?? []) {
      if (get().activeSessionId === initial.activeSessionId && get().graphNodes.find(n => n.id === id)?.data.nodeType === "mpw") set({ graphNodes: get().graphNodes.map(node => node.id === id ? { ...node, data: { ...node.data, workflowOutput: '', workflowOutputs: undefined, workflowPhase: controller.signal.aborted ? 'canceled' : 'error', workflowError: controller.signal.aborted ? '' : message } } : node) });
    }
    get().showToast(controller.signal.aborted ? t("workflow.prepareCanceled") : message, !controller.signal.aborted);
    return null;
  } finally { if (preparations.get(target)?.controller === controller) preparations.delete(target); }
}
