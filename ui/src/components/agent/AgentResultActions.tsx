import { useMemo } from "react";
import { useI18n } from "../../i18n";
import { agentText } from "../../i18n/uiAgent";
import { agentErrorText } from "../../lib/agentApi";
import { useResultActions, type ShownActionView } from "../../hooks/useResultActions";
import type { ResultActionId } from "../../lib/resultActions/catalog";
import { useAppStore } from "../../store/useAppStore";
import { PhosphorIcon } from "../icons/PhosphorIcon";
import { Button, MoreMenu, type MenuItem } from "../ui";
import { useReasonNote, type ReasonNote } from "../result/ActionReasons";
import { resultHandlers } from "./agentResultMoves";
import type { AgentImageHandle } from "./agentTypes";
import { useAgentResultItem } from "./useAgentResultItem";

type Props = {
  /** The result the row is for. */
  image: AgentImageHandle;
  /** It is already the picture the assistant edits next. */
  isEditTarget: boolean;
  onEditThis: (imageId: string) => void;
  /** The result went to the trash: the conversation stops showing it. */
  onRemoved?: ((image: AgentImageHandle) => void) | undefined;
  /** Under a result card in the conversation, where the row is as wide as the card. The things to do are the same. */
  compact?: boolean;
};

type EditTargetProps = Pick<Props, "image" | "isEditTarget" | "onEditThis">;

/**
 * "Edit this picture" is about the conversation, not about the result: it makes this result the one the assistant changes with the next message
 * (looking at a result never does). It stands apart from the row of things to do with a result, which are the same on every screen.
 */
function EditTarget({ image, isEditTarget, onEditThis }: EditTargetProps) {
  const { t, locale } = useI18n();
  return (
    <Button
      className="agent-edit-target"
      variant="ghost"
      size="sm"
      disabled={isEditTarget}
      title={agentText(locale, "editTargetHint")}
      onClick={() => onEditThis(image.id)}
    >
      {t(isEditTarget ? "agent.editingThis" : "agent.editThis")}
    </Button>
  );
}

/** A dictionary action as a button: its name, why it cannot run when it cannot (the hint), and busy while it runs. The menu's items carry the icons. */
function ActionButton({ action, variant, onRun, why }: { action: ShownActionView; variant: "primary" | "secondary"; onRun: (id: ResultActionId) => void; why: ReasonNote }) {
  return (
    <Button
      className={`agent-result-actions__action agent-result-actions__action--${action.id}`}
      variant={variant}
      disabled={!action.available}
      isLoading={action.busy}
      title={action.reason ?? undefined}
      aria-describedby={why.describedBy(action)}
      onClick={() => onRun(action.id)}
    >
      {action.label}
    </Button>
  );
}

/** What the row's "more" menu lists: the actions behind it, in the dictionary's order, the ones that cannot run now greyed with their reason. */
function moreItems(actions: readonly ShownActionView[], onRun: (id: ResultActionId) => void): MenuItem[] {
  return actions.map((action) => ({
    id: action.id,
    label: action.label,
    icon: <PhosphorIcon name={action.icon} size={16} />,
    description: action.reason ?? undefined,
    disabled: !action.available || action.busy,
    destructive: action.id === "trash",
    onSelect: () => onRun(action.id),
  }));
}

/**
 * The row of things to do with a result, from the result action dictionary (hooks/useResultActions, surface "agent"): the main ones, save beside
 * them, the rest behind "more". Its names and order are the other screens'. "Edit this picture" is separate, since it is the conversation's.
 */
export function AgentResultActions({ image, isEditTarget, onEditThis, onRemoved, compact = false }: Props) {
  const { t, locale } = useI18n();
  const item = useAgentResultItem(image);
  const handlers = useMemo(() => resultHandlers(image, onRemoved), [image, onRemoved]);
  const { groups, run } = useResultActions(item, "agent", { handlers });
  const press = (id: ResultActionId) => {
    run(id).catch((error: unknown) => useAppStore.getState().showToast(t("agent.workspaceActionFailed", { reason: agentErrorText(error, t) }), true));
  };
  const why = useReasonNote([...groups.primary, ...groups.secondary], "agent-result-actions__why");
  return (
    <div className={`agent-result-bar${compact ? " agent-result-bar--compact" : ""}`}>
      <div className="agent-result-actions" role="group" aria-label={agentText(locale, "resultActionsLabel")}>
        {groups.primary.map((action) => <ActionButton key={action.id} action={action} variant="primary" onRun={press} why={why} />)}
        {groups.secondary.map((action) => <ActionButton key={action.id} action={action} variant="secondary" onRun={press} why={why} />)}
        {groups.more.length > 0 ? <MoreMenu className="agent-result-actions__more" label={t("result.more")} items={moreItems(groups.more, press)} /> : null}
        {why.note}
      </div>
      <div className="agent-result-bar__conversation">
        <EditTarget image={image} isEditTarget={isEditTarget} onEditThis={onEditThis} />
      </div>
    </div>
  );
}
