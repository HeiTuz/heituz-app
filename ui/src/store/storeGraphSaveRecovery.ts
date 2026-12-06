import { getHistory } from "../lib/api";
import type { KieTracking } from "../lib/kieTracking";
import type { GenerateItem, GenerateItemVideo } from "../types";
import { HISTORY_LIMIT } from "./storeHelpers";
import { lookupLedgerRuns } from "./storeLedgerRuns";
import { isDerivedImageNode } from "../lib/splitNodeKind";
import { recoverCreditGraphNodes } from "./storeNodeCreditRecovery";
import type { AppState } from "./storeTypes";

type GraphRecoveryItem = {
  url: string;
  createdAt: number;
  size?: string | null;
  elapsed?: number | null;
  reasoningEffort?: string | null;
  sessionId?: string | null;
  nodeId?: string | null;
  clientNodeId?: string | null;
  requestId?: string | null;
  kie?: KieTracking;
  provider?: string|null;model?:string|null;quality?:string|null;format?:string|null;actualPrompt?:string|null;
  imageToolModel?: GenerateItem["imageToolModel"];
  video?: GenerateItemVideo | null;
};

export type GraphRecovery = {
  readonly sid: string;
  readonly items: GraphRecoveryItem[];
  readonly ledgerRuns: Awaited<ReturnType<typeof lookupLedgerRuns>>;
};

export async function loadGraphRecovery(
  get: () => AppState,
  set: (patch: Partial<AppState>) => void,
): Promise<GraphRecovery | null> {
  const sid = get().activeSessionId;
  if (!sid) return null;
  await recoverCreditGraphNodes(get,set);
  // A split node keeps its own request and results in `data.split`; the image-node recovery must never read it as a node that lost one.
  // A pick node with no output is not one either: its output is derived, and history would fill it with another node's picture.
  const candidates = get().graphNodes.filter(
    (n) => !isDerivedImageNode(n) && !n.data.pendingExecution?.credit && (!!(n.data.pendingRequestId ?? n.data.recoveryRequestId ?? n.data.ledgerHold?.requestId) || (!n.data.imageUrl && !n.data.serverNodeId)),
  );
  if (candidates.length === 0) return null;
  const ledgerRuns = await lookupLedgerRuns(candidates.flatMap((n) => {
    const key = n.data.pendingRequestId ?? n.data.recoveryRequestId ?? n.data.ledgerHold?.requestId;
    return key ? [key] : [];
  }));

  let items: GraphRecoveryItem[] = [];
  try {
    const res = await getHistory({ sessionId: sid, limit: HISTORY_LIMIT });
    items = res.items;
  } catch {
    // History is only the fallback for requests the ledger has no record of.
    if (ledgerRuns.size === 0) return null;
  }
  return { sid, items, ledgerRuns };
}
