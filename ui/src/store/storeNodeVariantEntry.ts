import { runGenerateNodeInPlaceImpl } from "./storeNodeGenImpl";
import { runNodePlanImpl } from "./storeNodeRunPlan";
import { saveInFlight } from "./storeHelpers";
import type { StoreSet, StoreGet } from "./storeTypes";
import type { ClientNodeId } from "../lib/graph";

export async function runNodeVariantEntry(clientId: ClientNodeId, options: Parameters<typeof runGenerateNodeInPlaceImpl>[1], set: StoreSet, get: StoreGet): Promise<string | null> {
  if ((get().graphNodes.find(node => node.id === clientId)?.data.n ?? 1) <= 1 || get().videoModelSelected) {
    return runGenerateNodeInPlaceImpl(clientId, options, set, get, saveInFlight);
  }
  const sessionId = get().activeSessionId;
  await runNodePlanImpl(clientId, "upstream", set, get, undefined, { ...options, insideBatch: true });
  const node = get().activeSessionId === sessionId ? get().graphNodes.find(item => item.id === clientId) : null;
  return node?.data.status === "ready" ? node.data.serverNodeId : null;
}
