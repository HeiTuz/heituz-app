import { Panel } from "@xyflow/react";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";

export function NodeSelectionToggle() {
  const { t } = useI18n();
  const active = useAppStore((state) => state.nodeSelectionMode);
  const toggle = useAppStore((state) => state.toggleNodeSelectionMode);
  return <Panel position="bottom-left" className="node-selection-toggle">
    <button type="button" className="action-btn" aria-pressed={active} onClick={toggle}>{active ? t("nodeBatch.selectionOn") : t("nodeBatch.hand")}</button>
  </Panel>;
}
