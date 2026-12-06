import { useCallback, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { nodeWordsOf } from "../../i18n/uiWorkflow";
import { copyTextToClipboard } from "../../lib/clipboard";
import { IS_DEV_UI } from "../../lib/devMode";
import { nodeDisplayName } from "../../lib/nodeDisplayName";
import { useAppStore } from "../../store/useAppStore";
import { DirtyBadge } from "./DirtyBadge";
import { PhosphorIcon } from "../icons/PhosphorIcon";

type Props = {
  nodeId: string;
  /** The node's model, in words. It is a second, quieter line of the heading: the name says which node this is, this says what it makes with. */
  title?: string | null;
  /** Something small after the name (a node's price chip). The heading draws it as given. */
  badge?: ReactNode;
};

/**
 * The node's heading above its preview. The text is plain and stays draggable, because this strip is where users grab the node.
 * It names the node the way the plan and the output review do (`nodeDisplayName`), never by its id. Only a development build shows
 * the id and the nodrag icon that copies it, so dragging from the icon never moves the node. Long text is truncated.
 */
export function NodeIdentityHeader({ nodeId, title, badge }: Props) {
  const { t } = useI18n();
  const showToast = useAppStore((s) => s.showToast);
  const name = useAppStore((s) => nodeDisplayName({ nodes: s.graphNodes, edges: s.graphEdges }, nodeId, nodeWordsOf(s.locale)));
  const copyId = useCallback(async () => {
    try {
      await copyTextToClipboard(nodeId);
      showToast(t("toast.metadataCopied"));
    } catch {
      showToast(t("toast.copyFailed"), true);
    }
  }, [nodeId, showToast, t]);
  return (
    <div className="image-node__id" title={IS_DEV_UI ? nodeId : name}>
      <span className="image-node__id-text">{name || nodeId}</span>
      {title ? <span className="image-node__id-model">{title}</span> : null}
      {badge}
      <DirtyBadge nodeId={nodeId} />
      {IS_DEV_UI ? (
        <button
          type="button"
          className="image-node__id-copy nodrag"
          onClick={(event) => { event.stopPropagation(); void copyId(); }}
          title={t("node.copyId")}
          aria-label={t("node.copyId")}
        >
          <PhosphorIcon name="copy" size={11} />
        </button>
      ) : null}
    </div>
  );
}
