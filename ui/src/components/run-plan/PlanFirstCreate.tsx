import { useI18n } from "../../i18n";
import { uiFirstRunPlanChange, uiFirstRunPlanLead } from "../../i18n/uiFirstRun";
import { formFieldLabel } from "../../lib/formFieldLabel";
import type { PlanDialogModel } from "../../lib/runPlanDialogModel";
import { requestWorkSettings, workDefaultsSeen } from "../../store/workSettingsRequest";
import { Button } from "../ui";

/**
 * The first create: the work defaults at the top of the plan dialog (plan v2 O1). Someone who has never confirmed a plan sees the model and
 * the prompt refining this run will use (the plan's own settings rows, which are the defaults the form carries), and can go and change
 * them. Confirming the plan is what marks the defaults seen (store/storeFormPlan.ts); [change settings] sends nothing: it answers the dialog
 * "no" like cancel and asks the shell to open the work defaults, a dialog of its own after this one has closed, never over it. Only a form
 * run shows it (a run of nodes has no settings table), and only until the defaults are seen.
 */
export function PlanFirstCreate({ model, onSettle, mode }: {
  readonly model: PlanDialogModel;
  readonly onSettle: (ok: boolean) => void;
  readonly mode?: "continue";
}) {
  const { t, locale } = useI18n();
  if (mode === "continue" || model.settings.length === 0 || workDefaultsSeen()) return null;
  const shown = (["model", "mpwEnabled", "mpwModel"] as const).map((key) => formFieldLabel(t, key));
  const rows = model.settings.filter((row) => shown.includes(row.label));
  const change = () => {
    onSettle(false);
    requestWorkSettings();
  };
  return (
    <section className="run-plan__section" aria-labelledby="plan-first-create-title" data-testid="plan-first-create">
      <h3 id="plan-first-create-title" className="run-plan__heading">{t("workSettings.title")}</h3>
      <p className="run-plan__lead">{uiFirstRunPlanLead[locale]}</p>
      {rows.length > 0 ? (
        <div className="run-plan__details">
          <dl>{rows.map((row) => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>
        </div>
      ) : null}
      <div className="run-plan__exits">
        <Button variant="secondary" size="md" onClick={change}>{uiFirstRunPlanChange[locale]}</Button>
      </div>
    </section>
  );
}
