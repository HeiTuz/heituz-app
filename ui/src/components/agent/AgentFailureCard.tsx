import { useI18n } from "../../i18n";
import { agentFailureCopy } from "../../lib/agentQueueError";
import { openAccountSettings } from "../../lib/settingsFocus";
import { Button, StatusNote } from "../ui";
import type { AgentQueueItem } from "./agentTypes";

type Props = {
  /** The failed request, when the queue still knows it; null leaves only what the failed turn said. */
  item: AgentQueueItem | null;
  /** The failed turn's own words, as the server wrote them. */
  text: string;
  /** Runs the request again. Absent for a failure that is no longer the latest request. */
  onRetry?: (() => void) | undefined;
};

/** The server's sentence and code, for the "details" fold: what a report of the failure needs, never the first thing read. */
function rawDetail(item: AgentQueueItem | null, text: string): string {
  const code = item?.errorRawCode ?? item?.errorCode ?? "";
  const message = text.trim() || item?.errorMessage?.trim() || "";
  return code && !message.includes(code) ? `${message} [${code}]`.trim() : message;
}

/** A failure in the conversation: what happened in the user's language, what to do about it, and the raw error folded away. */
export function AgentFailureCard({ item, text, onRetry }: Props) {
  const { t } = useI18n();
  const copy = agentFailureCopy(item, t);
  const detail = rawDetail(item, text);
  // Only the latest failed request offers a way on; an older failure is a record of what happened.
  const actionable = onRetry !== undefined;
  const showRetry = actionable && copy.canRetry;
  const accountAction = actionable ? copy.accountAction : null;
  return (
    <article className="agent-failure-card">
      {/* An entry of the conversation's log, which announces what is added to it: the status does not announce a second time. */}
      <StatusNote tone="error" live="off" title={copy.title}>
        {item ? <p className="agent-failure-card__body">{copy.body}</p> : null}
        {showRetry || accountAction ? (
          <div className="agent-failure-card__actions">
            {accountAction ? <Button variant="primary" size="sm" onClick={() => openAccountSettings("connections")}>{accountAction}</Button> : null}
            {showRetry ? <Button size="sm" onClick={onRetry}>{t("agent.retryQueue")}</Button> : null}
          </div>
        ) : null}
        {detail ? (
          <details className="agent-failure-card__details">
            <summary>{t("agent.failure.details")}</summary>
            <code>{detail}</code>
          </details>
        ) : null}
      </StatusNote>
    </article>
  );
}
