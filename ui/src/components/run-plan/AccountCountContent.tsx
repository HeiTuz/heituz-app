import { useI18n } from "../../i18n";
import type { AccountCountModel } from "../../lib/accountCountConsent";
import { AccountCountText } from "../form/AccountCountText";
import { DialogActions } from "./DialogActions";

export function AccountCountContent({ model, onSettle }: { readonly model: AccountCountModel; readonly onSettle: (ok: boolean) => void }) {
  const { t } = useI18n();
  return <>
    <div id="run-plan-body" className="run-plan__body">
      <AccountCountText model={model} />
      <p className="run-plan__prompt">{model.prompt}</p>
      {model.batch ? <p className="run-plan__warning">{t("imageLane.batchUnknown", { n: model.count })}</p> : null}
      {model.firstAlone ? <p className="option-help">{t("imageLane.firstAlone")}</p> : null}
    </div>
    <DialogActions onCancel={() => onSettle(false)} confirm={{ label: t("imageLane.confirmRun", { n: model.count }), onClick: () => onSettle(true) }} />
  </>;
}
