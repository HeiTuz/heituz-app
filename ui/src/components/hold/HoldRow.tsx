import { useI18n } from "../../i18n";
import { isCheckingHold, type ClassicHold } from "../../lib/classicHold";
import { holdModelLabel, holdTimeLabel } from "../../lib/holdDisplay";
import { holdGuidance } from "../../lib/holdGuidance";
import { holdReasonText } from "../../lib/holdReason";
import { openAccountSettings } from "../../lib/settingsFocus";
import { uiFeedbackHoldViewCredits, uiFeedbackText } from "../../i18n/uiFeedback";
import { StatusMark } from "../ui";

/**
 * One request whose outcome is in doubt, as every screen shows it. "compact" is the status and the two verbs (a node footer,
 * a card); "full" adds what the status means, which request it was and why it is in doubt. The verbs are the only two there
 * are: "check again" reads, "generate anew" asks first. There is no retry, and a row whose replacement is already under way
 * offers nothing to press.
 */

/**
 * What a row needs to know about a request in doubt. A classic hold has all of it; a node held by the ledger has no time of its
 * own (`createdAt` is null), and its prompt is the node's.
 */
export type HoldRowSubject = Pick<ClassicHold, "attemptId" | "state" | "reconcilable" | "checking" | "reasonCode" | "prompt" | "provider" | "model"> & {
  readonly createdAt: number | null;
  /** What the request is paid with: it decides what the next step says (where to see whether it was billed). */
  readonly billing?: string | undefined;
  readonly surface?: ClassicHold["surface"];
  readonly canRerun?: boolean;
};

export interface HoldRowProps {
  readonly hold: HoldRowSubject;
  readonly variant: "compact" | "full";
  /** Whether the row names the request by its prompt. A node footer already shows the prompt above it. */
  readonly showPrompt?: boolean;
  /** The class of the two buttons, where a screen has its own button style (the node footer). */
  readonly actionClassName?: string;
  /** A "generate anew" over this request is under way: only the fact is shown. */
  readonly anewRunning?: boolean;
  readonly onRecheck: (attemptId: string) => void;
  readonly onAnew: (attemptId: string) => void;
  /** "Remove from the list": the user decides this request no longer needs an answer. Absent where the row is only a summary (the home card). */
  readonly onDismiss?: ((attemptId: string) => void) | undefined;
}

export function HoldRow({ hold, variant, showPrompt = true, actionClassName = "hold-row__action", anewRunning = false, onRecheck, onAnew, onDismiss }: HoldRowProps) {
  const { t, locale } = useI18n();
  const busy = hold.checking === true;
  const checking = busy || isCheckingHold(hold);
  const canRerun = hold.canRerun ?? true;
  const rerunHint = hold.surface === "edit" ? t("hold.classic.editNote") : t("hold.classic.noMemory");
  const prompt = (hold.prompt ?? "").trim().replace(/\s+/g, " ");
  const full = variant === "full";
  const guidance = holdGuidance(t, hold, locale);
  return (
    <li className={`hold-row hold-row--${variant}`} data-state={checking ? "checking" : "unknown"}>
      {showPrompt ? (
        <span className="hold-row__prompt" title={prompt || undefined}>
          {prompt ? (prompt.length > 60 ? `${prompt.slice(0, 60)}...` : prompt) : t("hold.noPrompt")}
        </span>
      ) : null}
      <StatusMark tone={checking ? "progress" : "warning"} label={t(checking ? "hold.checking" : "hold.unknown")} live="polite" className="hold-row__status" />
      {full ? <p className="hold-row__explain">{t("hold.explain")}</p> : null}
      {full ? (
        <p className="hold-row__meta">
          {hold.createdAt === null
            ? t("hold.metaNoTime", { model: holdModelLabel(hold.provider, hold.model), count: 1 })
            : t("hold.meta", { model: holdModelLabel(hold.provider, hold.model), time: holdTimeLabel(hold.createdAt, locale), count: 1 })}
        </p>
      ) : null}
      {full && hold.reasonCode ? (
        <details className="hold-row__reason">
          <summary>{t("hold.reasonToggle")}</summary>
          <p>{holdReasonText(t, hold.reasonCode)}</p>
        </details>
      ) : null}
      {full && !hold.reconcilable ? (
        <div className="hold-row__guide">
          <p className="hold-row__why">{guidance.why}</p>
          <p className="hold-row__next">{guidance.next}</p>
          {hold.billing === "credits" ? (
            <button type="button" className={actionClassName} data-hold-credits onClick={() => openAccountSettings("plan")}>{uiFeedbackText(uiFeedbackHoldViewCredits, locale)}</button>
          ) : null}
        </div>
      ) : null}
      {anewRunning ? (
        <span className="hold-row__note">{t("hold.anewRunning")}</span>
      ) : (
        <span className="hold-row__actions">
          {hold.reconcilable || busy ? (
            <button type="button" className={actionClassName} disabled={busy}
              title={t("hold.recheckHelp")} onClick={() => onRecheck(hold.attemptId)}>
              {t("hold.recheck")}
            </button>
          ) : null}
          <button type="button" className={actionClassName} disabled={busy} title={canRerun ? undefined : rerunHint} onClick={() => onAnew(hold.attemptId)}>
            {t("hold.generateAnew")}
          </button>
          {onDismiss ? (
            <button type="button" className={`${actionClassName} hold-row__dismiss`} disabled={busy} title={t("hold.dismiss.actionHelp")} onClick={() => onDismiss(hold.attemptId)}>
              {t(full ? "hold.dismiss.action" : "hold.dismiss.actionShort")}
            </button>
          ) : null}
          {hold.reconcilable || full ? null : <span className="hold-row__note">{t("hold.notReconcilable")}</span>}
          {canRerun ? null : <span className="hold-row__note">{rerunHint}</span>}
        </span>
      )}
    </li>
  );
}
