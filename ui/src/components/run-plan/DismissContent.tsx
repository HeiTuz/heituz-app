import { useI18n } from "../../i18n";
import { holdModelLabel, holdTimeLabel } from "../../lib/holdDisplay";
import type { DismissCost, DismissDialogModel } from "../../lib/holdDismissDialogModel";
import { DialogActions } from "./DialogActions";

/**
 * The confirmation before a request that may have been billed is removed from the list of things to check. It says what removing does
 * not do (give anything back, cancel anything, put a late result on the screen) and what it allows (the same request sent again is a
 * new call, which can cost again). Focus starts on "cancel". One literal key per case so the dictionary contract sees every key.
 */

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function dismissTitle(t: Translate, model: DismissDialogModel): string {
  return model.requested > 1 ? t("hold.dismiss.titleMany", { n: model.count }) : t("hold.dismiss.titleOne");
}

function costText(t: Translate, cost: DismissCost): string {
  switch (cost) {
    case "subscription": return t("hold.dismiss.cost.subscription");
    case "credits": return t("hold.dismiss.cost.credits");
    case "mixed": return t("hold.dismiss.cost.mixed");
    case "unknown": return t("hold.dismiss.cost.unknown");
  }
}

export function DismissContent({ model, onSettle }: { model: DismissDialogModel; onSettle: (ok: boolean) => void }) {
  const { t, locale } = useI18n();
  const extra = model.siblings + model.earlier;
  return (
    <>
      <div id="run-plan-body" className="run-plan__body">
        <p className="run-plan__prompt">{model.prompt || t("hold.noPrompt")}</p>
        <p className="run-plan__meta">
          {model.createdAt === null
            ? t("hold.metaNoTime", { model: holdModelLabel(model.provider, model.model), count: model.count })
            : t("hold.meta", { model: holdModelLabel(model.provider, model.model), time: holdTimeLabel(model.createdAt, locale), count: model.count })}
        </p>
        <ul className="run-plan__facts">
          <li className="run-plan__warning">{costText(t, model.cost)}</li>
          <li>{t("hold.dismiss.lateResult")}</li>
          <li>{t("hold.dismiss.resend")}</li>
          <li>{t("hold.dismiss.record")}</li>
        </ul>
        {extra > 0 ? <p className="run-plan__count">{t("hold.dismiss.alsoCovered", { siblings: model.siblings, earlier: model.earlier })}</p> : null}
        {model.reconcilable > 0 ? <p className="run-plan__count">{t("hold.dismiss.recheckFirst", { n: model.reconcilable })}</p> : null}
        {model.busy > 0 ? <p className="run-plan__count">{t("hold.dismiss.busy", { n: model.busy })}</p> : null}
        {model.skipped > 0 ? <p className="run-plan__count">{t("hold.dismiss.skipped", { n: model.skipped })}</p> : null}
        {model.otherHolds > 0 ? <p className="run-plan__count">{t("hold.dismiss.otherHolds", { n: model.otherHolds })}</p> : null}
      </div>
      <DialogActions onCancel={() => onSettle(false)} confirm={{ label: t("hold.dismiss.confirm"), onClick: () => onSettle(true) }} />
    </>
  );
}
