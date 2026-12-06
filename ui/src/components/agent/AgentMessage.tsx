import { useI18n } from "../../i18n";
import { Button } from "../ui";
import { AgentResultCard } from "./AgentResultCard";
import type { AgentRequestNote } from "./agentThread";
import type { AgentImageHandle, AgentTurn } from "./agentTypes";

type Props = {
  /** One of the user's own messages. */
  turn: AgentTurn;
  imagesById: Record<string, AgentImageHandle>;
  viewedImageId: string | null;
  editTargetId: string | null;
  /** What the queue says about this request while it has no reply: it waits behind another, or it was stopped. */
  note?: AgentRequestNote | null;
  onImageView: (imageId: string) => void;
  onCancelItem: (itemId: string) => void;
  onRetryItem: (itemId: string) => void;
};

/** The user's message, with the photos sent with it and, while it waits or after it was stopped, the one thing to do about it. */
export function AgentMessage({ turn, imagesById, viewedImageId, editTargetId, note = null, onImageView, onCancelItem, onRetryItem }: Props) {
  const { t } = useI18n();
  const waitingId = note?.kind === "waiting" ? note.itemId : null;
  const retryId = note?.kind === "stopped" ? note.retryItemId : null;
  return (
    <article className={`agent-message agent-message--user${note ? ` is-${note.kind}` : ""}`}>
      <div className="agent-message__role">{t("agent.user")}</div>
      <p>{turn.text}</p>
      <AgentResultCard imageIds={turn.imageIds ?? []} imagesById={imagesById} viewedImageId={viewedImageId} editTargetId={editTargetId} onImageView={onImageView} />
      {note ? (
        <p className="agent-message__note">
          <span>{t(note.kind === "waiting" ? "agent.waitingNote" : "agent.stoppedNote")}</span>
          {waitingId ? <Button size="sm" onClick={() => onCancelItem(waitingId)}>{t("common.cancel")}</Button> : null}
          {retryId ? <Button size="sm" onClick={() => onRetryItem(retryId)}>{t("agent.retryQueue")}</Button> : null}
        </p>
      ) : null}
    </article>
  );
}
