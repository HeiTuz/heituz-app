import { useState } from "react";
import { useI18n } from "../../i18n";
import { stalePicksOf } from "../../lib/pickRebind";
import { useAppStore } from "../../store/useAppStore";

/**
 * On a split node: one button that chooses again, on the item each was set to, every pick node reading this node whose choice the new result no longer matches.
 * A single such pick has its own button on the pick node, so this one is offered from two (the case it is for: a run of the split node leaves each pick to be
 * chosen again by hand). It is watched as a count, so dragging another node does not draw the split node again.
 */
export function ReusePicksButton({ upstreamId }: { readonly upstreamId: string }) {
  const { t } = useI18n();
  const count = useAppStore((state) => stalePicksOf(state.graphNodes, state.graphEdges, upstreamId).length);
  const rebind = useAppStore((state) => state.rebindStalePicks);
  const [working, setWorking] = useState(false);
  if (count < 2) return null;
  return <div className="video-node__actions">
    <button className="btn nodrag" type="button" data-testid="split-node-reuse-picks" disabled={working}
      onClick={() => { setWorking(true); void rebind(upstreamId).finally(() => setWorking(false)); }}>{t("splitNode.reusePicks", { count })}</button>
  </div>;
}
