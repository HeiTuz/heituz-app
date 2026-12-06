import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { Button, Spinner, StatusNote } from "../ui";
import { formatElapsed, progressStageKey, type AgentRunProgress } from "./agentRunProgress";

type Props = {
  progress: AgentRunProgress | null;
  /** Stops the request being made. Absent while the request has not reached the server: there is nothing to stop yet. */
  onCancel?: (() => void) | undefined;
};

/**
 * Stands where the reply will be while it is being made: what stage the work is at (a progress status: its icon, its word and the stage in words,
 * with a turning ring that has no live region of its own), how long it has run, and the way to stop it. The card is an entry of the conversation's
 * log, which announces what is added to it, so the status does not announce a second time.
 */
export function AgentProgressCard({ progress, onCancel }: Props) {
  const { t } = useI18n();
  const startedAt = progress?.startedAt ?? null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const elapsed = formatElapsed(startedAt, now);
  const job = progress?.jobKind
    ? t("agent.progressJob", { kind: t(`agent.mediaKind.${progress.jobKind}`), count: progress.variantCount ?? 1 })
    : null;
  const stage = t(progressStageKey(progress));

  return (
    <article className="agent-progress-card" aria-label={t("agent.progressCard")} aria-busy="true">
      <StatusNote tone="progress" live="off" className="agent-progress-card__status" title={stage}>{job}</StatusNote>
      <Spinner size="sm" aria-label={stage} />
      {/* The clock changes every second; read aloud it would talk over the conversation. */}
      {elapsed ? <time className="agent-progress-card__elapsed" aria-hidden="true">{elapsed}</time> : null}
      {onCancel ? <Button className="agent-progress-card__stop" size="sm" onClick={onCancel}>{t("agent.stopRun")}</Button> : null}
    </article>
  );
}
