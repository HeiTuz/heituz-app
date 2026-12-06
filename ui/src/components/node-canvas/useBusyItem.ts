import { useCallback, useState } from "react";

/**
 * Which item of a result list the user clicked while its action is under way (a cut-out being copied into the library). The list marks that one item busy, so the
 * wait is told where the click was; the node's own line ("Copying…") says what is happening, this says which. The mark ends with the action, whatever its outcome,
 * and a click that is dropped ends it at once: nothing stays marked.
 */
export function useBusyItem<K extends string | number>(): readonly [K | null, (key: K, action: () => Promise<void> | void) => Promise<void>] {
  const [busy, setBusy] = useState<K | null>(null);
  const run = useCallback(async (key: K, action: () => Promise<void> | void) => {
    setBusy(key);
    try { await action(); } finally { setBusy(null); }
  }, []);
  return [busy, run];
}
