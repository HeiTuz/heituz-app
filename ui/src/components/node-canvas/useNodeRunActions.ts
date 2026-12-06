import { useCallback, useRef } from "react";
import { useAppStore } from "../../store/useAppStore";
import { confirmNodeExecutionAsync } from "../../lib/nodeExecutionConsent";
import type { GraphNode } from "../../store/storeTypes";

/**
 * The node's own "generate", "regenerate in place" and "new variation": each asks the app's dialog first (the first generation
 * of an empty node too), and sends nothing unless the answer is yes. One question at a time per node: a second press while the
 * dialog is open does nothing, so a double click cannot start two runs. Generate and regenerate on a node waiting on a credit
 * check were already confirmed where the credit was quoted and skip the dialog; a new variation always asks.
 */
export function useNodeRunActions(id: string): { onGenerate: () => void; onRegenerateInPlace: () => void; onNewVariation: () => void } {
  const generateNode = useAppStore((s) => s.generateNode);
  const generateNodeInPlace = useAppStore((s) => s.generateNodeInPlace);
  const generateNodeVariation = useAppStore((s) => s.generateNodeVariation);
  const asking = useRef(false);

  const confirmed = useCallback(async (node: GraphNode | undefined, creditSkips: boolean): Promise<boolean> => {
    if (!node) return false;
    if (creditSkips && node.data.pendingExecution?.credit) return true;
    if (asking.current) return false;
    asking.current = true;
    try {
      return await confirmNodeExecutionAsync([node], useAppStore.getState());
    } finally {
      asking.current = false;
    }
  }, []);
  const nodeNow = useCallback(() => useAppStore.getState().graphNodes.find((node) => node.id === id), [id]);

  const onGenerate = useCallback(() => { if ((nodeNow()?.data.n ?? 1) > 1) { void generateNode(id); return; } void confirmed(nodeNow(), true).then((ok) => { if (ok) void generateNode(id); }); }, [id, confirmed, nodeNow, generateNode]);
  const onRegenerateInPlace = useCallback(() => { if ((nodeNow()?.data.n ?? 1) > 1) { void generateNodeInPlace(id); return; } void confirmed(nodeNow(), true).then((ok) => { if (ok) void generateNodeInPlace(id); }); }, [id, confirmed, nodeNow, generateNodeInPlace]);
  const onNewVariation = useCallback(() => { void confirmed(nodeNow(), false).then((ok) => { if (ok) void generateNodeVariation(id); }); }, [id, confirmed, nodeNow, generateNodeVariation]);
  return { onGenerate, onRegenerateInPlace, onNewVariation };
}
