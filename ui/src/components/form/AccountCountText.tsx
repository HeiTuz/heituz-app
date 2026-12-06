import { useI18n } from "../../i18n";
import type { AccountCountModel } from "../../lib/accountCountConsent";

export function AccountCountText({ model }: { readonly model: AccountCountModel }) {
  const { t } = useI18n();
  return <>
    <p>{model.planner ? t("imageLane.estimatePlanner", { n: model.count }) : t("imageLane.estimate", { n: model.count })}</p>
    {model.ticks === null ? null : <p>{t("imageLane.estimateTicks", { ticks: model.ticks })}</p>}
  </>;
}
