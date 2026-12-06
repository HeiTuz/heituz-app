import { getHistory } from "./api-history";
import { mapHistoryItem } from "../store/storeHelpers";
import type { GenerateItem } from "../types";
import { styleCandidates } from "./styleCandidateKey";
export { styleCandidates, styleInputPrefix } from "./styleCandidateKey";

/** Walk the existing paged generation history so older candidates survive a reload as well. */
export async function loadStyleCandidates(prefix: string): Promise<GenerateItem[]> {
  const matches: GenerateItem[] = [];
  let cursor: Awaited<ReturnType<typeof getHistory>>["nextCursor"] = null;
  do {
    const page = await getHistory({ limit: 200, ...(cursor ? { cursor } : {}) });
    matches.push(...page.items.filter((item) => item.requestId?.startsWith(prefix)).map(mapHistoryItem));
    cursor = page.nextCursor;
  } while (cursor);
  return styleCandidates(matches, prefix);
}
