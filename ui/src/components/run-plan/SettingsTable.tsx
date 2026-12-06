import { useI18n } from "../../i18n";
import type { PlanSettingsRow } from "../../lib/runPlanDialogModel";

/**
 * "Settings to send": the values a decision will send, one row per setting. The plan, "generate anew" and the questions that
 * hand a request back to the form all list them the same way. Folded by default; `open` shows it unfolded.
 */
export function SettingsTable({ rows, open = false }: { rows: readonly PlanSettingsRow[]; open?: boolean }) {
  const { t } = useI18n();
  if (rows.length === 0) return null;
  return (
    <details className="run-plan__details" open={open}>
      <summary>{t("runPlan.settingsToSend")}</summary>
      <dl>{rows.map((row) => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>
    </details>
  );
}
