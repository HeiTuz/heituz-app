import { useI18n } from "../../i18n";
import { nodeText } from "../../i18n/uiNode";
import { openAccountSettings } from "../../lib/settingsFocus";
import { Button } from "../ui";

/**
 * The one fix a blocked node offers on the spot, by what blocks it: a failed run is tried again (a node waiting on a credit check says so), a lapsed sign-in
 * opens the settings' connections (through the leave guard, like every way into the settings), and a refused input says what to change.
 */
export function NodeFooterFix({ action, busy, creditPending, onRetry }: {
  readonly action: string | null; readonly busy: boolean; readonly creditPending: boolean; readonly onRetry: () => void;
}) {
  const { t, locale } = useI18n();
  if (action === "fix-input") return <span className="image-node__error-cta">{t("node.errorFixCta")}</span>;
  if (action === "auth") {
    return (
      <span className="image-node__error-cta">
        {t("node.errorAuthCta")}
        <Button variant="secondary" size="sm" className="image-node__auth-cta" onClick={() => openAccountSettings("connections")}>{nodeText(locale, "connectAccount")}</Button>
      </span>
    );
  }
  if (action !== "retry") return null;
  return (
    <Button variant="secondary" size="sm" className="image-node__retry" onClick={onRetry} disabled={busy} title={t(creditPending ? "workflow.creditCheck" : "node.retryTitle")}>
      {t(creditPending ? "workflow.creditCheck" : "node.retry")}
    </Button>
  );
}
