import { useI18n } from "../../i18n";
import { isManagedProvider } from "../../lib/customerDisplay";
import { summarySize } from "../../lib/generationSummary";
import { holdModelLabel } from "../../lib/holdDisplay";
import type { ExecuteDialogModel, ExecuteDialogRow } from "../../lib/runPlanDialogModel";
import { DialogActions } from "./DialogActions";

/**
 * The execute variant: what a canvas run without a server plan will send, node by node. The app does not know what it costs,
 * and says so rather than leaving a blank that reads as free. Focus starts on "cancel", so a habitual Enter never runs it.
 */

export interface ExecuteContentProps {
  readonly model: ExecuteDialogModel;
  readonly onSettle: (ok: boolean) => void;
}

const laneText = (row: ExecuteDialogRow): string => (isManagedProvider(row.provider) ? holdModelLabel(row.provider, row.model) : `${row.provider} · ${row.model}`);
const sizeText = (row: ExecuteDialogRow): string => (isManagedProvider(row.provider) ? summarySize(row.size) : row.size);

export function ExecuteContent({ model, onSettle }: ExecuteContentProps) {
  const { t } = useI18n();
  return (
    <>
      <div id="run-plan-body" className="run-plan__body">
        <p id="run-plan-counts" className="run-plan__counts">{t("executionConsent.targets", { n: model.count })}</p>
        <ul className="run-plan__nodes" aria-labelledby="run-plan-counts">
          {model.rows.map((row) => (
            <li key={row.nodeId} className="run-plan__node" data-node-id={row.nodeId}>
              <span className="run-plan__node-lane">{laneText(row)} · {sizeText(row)}</span>
              <span className="run-plan__node-settings">{t("executionConsent.settings", { quality: model.quality, refs: row.refs })}</span>
              <span className="run-plan__node-prompt">{row.prompt || t("hold.noPrompt")}</span>
            </li>
          ))}
        </ul>
        <p className="run-plan__warning">{t("executionConsent.costUnknown")}</p>
        <p className="run-plan__note">{t("executionConsent.preserve")}</p>
      </div>
      <DialogActions onCancel={() => onSettle(false)} confirm={{ label: t("runPlan.run", { n: model.count }), onClick: () => onSettle(true) }} />
    </>
  );
}
