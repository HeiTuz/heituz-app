import type { ReactNode } from "react";
import type { ImageNodeData } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { nodeText } from "../../i18n/uiNode";
import { HoldRow } from "../hold/HoldRow";
import { PhosphorIcon } from "../icons/PhosphorIcon";
import { Button, Menu, MoreMenu, StatusMark } from "../ui";
import "../../styles/ui-node.css";
import { nodeBranchEntries, nodeMoreEntries } from "./imageNodeMenu";
import { nodeStatusTone } from "./imageNodeStatus";
import { NodeFooterFix } from "./NodeFooterFix";
import { NodeMenuScope } from "./NodeMenuScope";
import { useImageNodeFooter } from "./useImageNodeFooter";

interface Props {
  readonly id: string;
  readonly data: ImageNodeData;
  readonly managed: boolean;
  readonly statusLabel: string;
  /** The save-prompt button with its popover: it stays in ImageNode, which owns that popover's open state. */
  readonly saveControl: ReactNode;
}

/**
 * The node's footer: what it is doing (one status, told by an icon and its words), the fix a blocked node offers on the spot, and the actions.
 * A node has one main action, "Generate" (a finished node: "Regenerate"); what is made from a result is one "Branch" menu and the rest is the
 * "..." menu. A node held by the ledger shows HoldRow instead and offers no run: the earlier work may have been billed.
 */
export function ImageNodeFooter({ id, data: d, managed, statusLabel, saveControl }: Props) {
  const { t, locale } = useI18n();
  const { actions, flags, holdRow, errorAction, onGenerate, onRegenerateInPlace } = useImageNodeFooter(id, d);
  const tone = nodeStatusTone(d.status);
  const creditPending = Boolean(d.pendingExecution?.credit);
  const generateName = t(creditPending ? "workflow.creditCheck" : "node.generateTitle");
  return (
    <div className="image-node__footer nodrag">
      {holdRow ? (
        <ul className="image-node__hold">
          <HoldRow hold={holdRow.subject} variant="compact" showPrompt={false} actionClassName="image-node__retry" onRecheck={holdRow.onRecheck} onAnew={holdRow.onGenerateAnew} onDismiss={holdRow.onDismiss} />
        </ul>
      ) : (
        <span className="image-node__status" title={!managed && d.errorInfo?.code ? `${statusLabel} [${d.errorInfo.code}]` : statusLabel}>
          {tone ? <StatusMark tone={tone} label={statusLabel} /> : statusLabel}
        </span>
      )}
      <NodeFooterFix action={errorAction} busy={flags.busy} creditPending={creditPending} onRetry={onRegenerateInPlace} />
      <div className="image-node__actions">
        {saveControl}
        {flags.ready ? (
          <Button variant="secondary" size="sm" className="image-node__regenerate" label={t("node.regenerateTitle")} onClick={onRegenerateInPlace} disabled={flags.busy} title={t("node.regenerateTitle")}>
            {t("node.regenerate")}
          </Button>
        ) : holdRow ? null : (
          <Button variant="primary" size="sm" className="image-node__generate" onClick={onGenerate} disabled={flags.busy} label={generateName} title={generateName}>
            {t(creditPending ? "workflow.creditCheck" : "node.generate")}
          </Button>
        )}
        {flags.ready ? (
          <NodeMenuScope>
            <Menu
              label={nodeText(locale, "branch")} items={nodeBranchEntries(t, flags, actions)} menuWidth={240}
              renderTrigger={(props) => (
                <Button {...props} variant="ghost" size="sm" className="image-node__branch" label={nodeText(locale, "branch")} endContent={<PhosphorIcon name="caret-down" size={12} />}>
                  {nodeText(locale, "branch")}
                </Button>
              )}
            />
          </NodeMenuScope>
        ) : null}
        <NodeMenuScope>
          <MoreMenu label={nodeText(locale, "moreActions")} className="image-node__more" size="sm" items={nodeMoreEntries(t, flags, actions)} menuWidth={260} />
        </NodeMenuScope>
      </div>
    </div>
  );
}
