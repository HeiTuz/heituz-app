import { useSyncExternalStore } from "react";
import { fetchApi } from "../lib/api-core";
import { createSharedPoller } from "../lib/sharedPoller";
import { OAUTH_CHANGED_EVENT } from "./useOAuthStatus";
import type { ProviderAuthStatus } from "../types";

export interface GrokStatus {
  status: "ready" | "no_image_model" | "error" | "offline";
  models?: string[];
  reason?: string;
  /** The stored session's own verdict (signed out, healthy, refused), beside the live probe. Absent when the request itself failed. */
  auth?: ProviderAuthStatus;
}

const NOT_READY_POLL_MS = 10_000;
/** A connected account is looked at again now and then, as the ChatGPT one is (see useOAuthStatus). */
const READY_RECHECK_MS = 5 * 60 * 1000;

// One poller for every component that shows the Grok status. A ready status is read again every five minutes (a login change reads it
// at once); anything else is read again every ten seconds, and a failed read waits longer each time. One dropped request is not a verdict: the chip
// shows "offline" and recovers when the server does.
const grokStatus = createSharedPoller<GrokStatus>({
  read: async () => {
    const res = await fetchApi("/api/grok/status");
    if (!res.ok) throw new Error(`Grok status failed: ${res.status}`);
    return await res.json() as GrokStatus;
  },
  after: (data) => (data.status === "ready" ? READY_RECHECK_MS : NOT_READY_POLL_MS),
  retryBase: NOT_READY_POLL_MS,
  onError: () => ({ status: "offline" }),
  refreshOn: [OAUTH_CHANGED_EVENT],
});

export function useGrokStatus(): GrokStatus | null {
  return useSyncExternalStore(grokStatus.subscribe, grokStatus.getSnapshot, grokStatus.getSnapshot).data;
}
