import { useSyncExternalStore } from "react";
import { fetchApi } from "../lib/api-core";
import { createSharedPoller } from "../lib/sharedPoller";

interface KeyStatusEntry {
  configured: boolean;
  source: string;
  valid: boolean;
  maskedKey: string | null;
}

export type KeyStatus = Record<"openai" | "xai" | "gemini" | "atlascloud" | "minimax" | "nai" | "vertex", KeyStatusEntry> & {
  geminiAuthMode?: "apikey" | "vertex";
};

const KEY_POLL_MS = 30_000;

// One poller for every component that shows the key status; a failed read keeps the last status and waits longer each time.
const keyStatus = createSharedPoller<KeyStatus>({
  read: async () => {
    const res = await fetchApi("/api/keys/status");
    if (!res.ok) throw new Error(`Key status failed: ${res.status}`);
    return await res.json() as KeyStatus;
  },
  after: () => KEY_POLL_MS,
  retryBase: KEY_POLL_MS,
});

export function useKeyStatus() {
  const { data, error } = useSyncExternalStore(keyStatus.subscribe, keyStatus.getSnapshot, keyStatus.getSnapshot);
  return { data, error, mutate: keyStatus.refresh };
}
