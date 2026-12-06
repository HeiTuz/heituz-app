import { useShallow } from "zustand/react/shallow";
import { useAppStore, type ImageNodeData } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { shownInputCount } from "../../../../shared/workflow/imageInputSlots";
import { nodeMaxImageInputs } from "../../lib/imageInputSlots";
import { setNodeInputCount } from "../../lib/nodeInputCount";

/**
 * The "input count" picker (U7): how many `img1`..`imgK` sockets the node draws. The displayed value and the option range
 * follow the same shown count as the sockets, so a connected slot never becomes unselectable.
 */
export function NodeInputCount({ id, data }: { id: string; data: ImageNodeData }) {
  const { t } = useI18n();
  const slotState = useAppStore(useShallow(s => ({ modelCapabilities: s.modelCapabilities, provider: s.provider, imageModel: s.imageModel, imageToolModel: s.imageToolModel, referenceLimit: s.referenceLimit })));
  const graphEdges = useAppStore(s => s.graphEdges);
  const running = useAppStore(s => s.nodeRunPlan !== null || s.nodeBatchRunning);
  if (data.video) return null;
  const max = nodeMaxImageInputs(slotState, data);
  const count = shownInputCount(data.inputCount, graphEdges, id, max);
  const disabled = running || data.status === "pending" || data.status === "reconciling";
  return <div className="node-image-options node-input-count nodrag nokey" onKeyDown={event => { if (!["Escape", "Tab"].includes(event.key)) event.stopPropagation(); }}>
    <label>{t("node.inputCountLabel")}<select data-testid="node-input-count" value={count} disabled={disabled}
      onChange={event => void setNodeInputCount(id, Number(event.target.value))}>
      {Array.from({ length: max }, (_, i) => i + 1).map(value => <option key={value} value={value}>{value}</option>)}
    </select></label>
  </div>;
}
