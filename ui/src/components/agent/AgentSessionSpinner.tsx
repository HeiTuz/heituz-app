import { useI18n } from "../../i18n";
import { PhosphorIcon, type PhosphorName } from "../icons/PhosphorIcon";
import type { AgentSessionRunSummary } from "./agentTypes";

type Props = {
  summary?: AgentSessionRunSummary;
};

/** The conversation's run state as a shape: turning arrows while it runs, a clock while it waits, a warning when it failed. */
const ICON_OF: Readonly<Record<Exclude<AgentSessionRunSummary["status"], "idle">, PhosphorName>> = {
  running: "arrow-clockwise",
  queued: "clock-counter-clockwise",
  error: "warning",
};

export function AgentSessionSpinner({ summary }: Props) {
  const { t } = useI18n();
  if (!summary || summary.status === "idle") return null;
  const label = summary.status === "running"
    ? t("agent.sessionRunning")
    : summary.status === "queued"
      ? t("agent.sessionQueued", { count: summary.queuedCount })
      : t("agent.sessionError");

  return (
    <span
      className={`agent-session-spinner agent-session-spinner--${summary.status}`}
      data-motion-essential
      role="img"
      aria-label={label}
      title={label}
    >
      <PhosphorIcon name={ICON_OF[summary.status]} size={14} />
      {summary.queuedCount > 0 ? <em>{summary.queuedCount}</em> : null}
    </span>
  );
}
