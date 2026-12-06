import { useI18n } from "../../i18n";
import { IS_DEV_UI } from "../../lib/devMode";
import { StatusMark } from "../ui";
import { AgentResultCard, type AgentResultCardActions } from "./AgentResultCard";
import { AgentToolGroup } from "./AgentToolGroup";
import { runGroupView } from "./agentRunGroupView";
import type { AgentImageHandle, AgentTurn } from "./agentTypes";

type Props = {
  /** The turns of one reply. A failed turn is not among them: it is drawn as a failure card of its own. */
  turns: AgentTurn[];
  imagesById: Record<string, AgentImageHandle>;
  viewedImageId: string | null;
  editTargetId: string | null;
  onImageView: (imageId: string) => void;
  /** The buttons under a result, where the screen has no result area for them. */
  resultActions?: AgentResultCardActions | null | undefined;
};

export function AgentRunGroup({ turns, imagesById, viewedImageId, editTargetId, onImageView, resultActions = null }: Props) {
  const { t } = useI18n();
  const { toolTurns, assistantTurns, isStreaming, hasError } = runGroupView(turns, IS_DEV_UI);
  const stateClass = isStreaming ? " is-streaming" : hasError ? " is-error" : "";
  const roleLabel = hasError ? t("agent.errorRole") : t("agent.assistant");
  // A run that so far only has tool turns would otherwise show as an empty reply bubble.
  if (toolTurns.length === 0 && assistantTurns.length === 0) return null;

  return (
    <article className={`agent-message agent-message--assistant-run${stateClass}`} aria-busy={isStreaming ? "true" : undefined}>
      <div className="agent-run__header">
        {/* The reply's state is an icon and a word beside who said it (an error takes the name's place), never its colour. */}
        <div className="agent-message__role">
          {hasError ? <StatusMark tone="error" label={roleLabel} /> : roleLabel}
          {isStreaming ? <StatusMark tone="progress" /> : null}
        </div>
        {toolTurns.length > 0 ? (
          <div className="agent-run__header-tool">
            <AgentToolGroup turns={toolTurns} imagesById={imagesById} currentImageId={viewedImageId} onImageSelect={onImageView} />
          </div>
        ) : null}
      </div>
      {assistantTurns.length > 0 ? (
        <ol className="agent-run__steps" aria-label={roleLabel}>
          {assistantTurns.map((turn) => (
            <li key={turn.id} className={`agent-run__step${turn.status === "streaming" ? " is-streaming" : ""}`}>
              <span className="agent-run__step-marker" aria-hidden="true" />
              <div className="agent-run__step-body">
                {turn.text.trim().length > 0 ? <p>{turn.text}</p> : null}
                <AgentResultCard imageIds={turn.imageIds ?? []} imagesById={imagesById} viewedImageId={viewedImageId} editTargetId={editTargetId} onImageView={onImageView} actions={resultActions} />
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </article>
  );
}
