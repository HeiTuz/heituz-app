import { fetchApi } from "./api-core";
import { getHistory } from "./api-history";
import { mapHistoryItem } from "../store/storeHelpers";
import type { GenerateItem } from "../types";

/**
 * Looks a request up again after its answer was lost: asks the server to look the request fal accepted up again (GET only, never a second request),
 * then reads what is stored under the request. Empty while nothing is stored yet.
 */
export async function lookAgainForLayers(requestId: string): Promise<GenerateItem[]> {
  await fetchApi(`/api/inflight/${encodeURIComponent(requestId)}/resume`, { method: "POST" }).catch(() => undefined);
  const page = await getHistory({ requestId, limit: 200 });
  return page.items.map(mapHistoryItem).sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0));
}
