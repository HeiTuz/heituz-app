import { useState } from "react";
import { MiniMap, Panel } from "@xyflow/react";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import "../../styles/node-finish.css";

export function NodeMinimap() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const count = useAppStore((state) => state.graphNodes.length);
  if (count === 0) return null;
  return <>
    <Panel position="bottom-right" className="node-minimap-toggle">
      <button type="button" className="action-btn" aria-pressed={open} onClick={() => setOpen((value) => !value)}>{t("nodeStudio.minimap")}</button>
    </Panel>
    {open ? <MiniMap pannable zoomable maskColor="var(--minimap-mask)" nodeColor="var(--minimap-node-fill)" nodeStrokeColor="var(--minimap-node-stroke)"
      style={{ background: "var(--minimap-bg)", border: "1px solid var(--minimap-border)" }} /> : null}
  </>;
}
