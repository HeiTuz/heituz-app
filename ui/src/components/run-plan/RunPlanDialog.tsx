import { useI18n } from "../../i18n";
import { billingFactLabel } from "../../lib/capabilityFacts";
import { holdModelLabel, holdTimeLabel } from "../../lib/holdDisplay";
import type { Locale } from "../../i18n/locale";
import type { AnewDialogModel, ConfirmDialogModel, DialogOutcome, NoticeDialogModel, PlanDialogModel } from "../../lib/runPlanDialogModel";
import { presentationOf } from "../../lib/runPlanPresentation";
import { uiCreditText } from "../../i18n/uiCredit";
import { Modal, type ModalSize } from "../ui";
import { DialogActions } from "./DialogActions";
import { DismissContent, dismissTitle } from "./DismissContent";
import { ExecuteContent } from "./ExecuteContent";
import { AccountCountContent } from "./AccountCountContent";
import { ManageContent, manageTitle } from "./ManageContent";
import { PlanContent } from "./PlanContent";
import { ReviewContent, reviewTitle } from "./ReviewContent";
import { SettingsTable } from "./SettingsTable";

/**
 * The app's confirmation before something that can cost, on the `Modal` primitive. Focus starts on "cancel", so a habitual Enter never spends;
 * Escape and "cancel" answer no and send nothing (a press on the scrim does not close a form dialog). Variants: "generate anew", the run plan (PlanContent), the
 * list of what a canvas run without a server plan will send (ExecuteContent), a notice about the user's own input, the questions
 * about a session or template (ManageContent), and the two answers to a review step (ReviewContent).
 */

export interface RunPlanDialogProps {
  readonly model: ConfirmDialogModel;
  /** The answer; a yes to a plan also carries what the user set in it (the spend ceiling, "don't ask again"). */
  readonly onSettle: (ok: boolean, outcome?: DialogOutcome) => void;
  readonly onOpenHolds?: (() => void) | undefined;
}

function AnewBody({ model }: { model: AnewDialogModel }) {
  const { t, locale } = useI18n();
  return (
    <>
      <p className="run-plan__warning">{t("hold.anewWarning")}</p>
      <p className="run-plan__prompt">{model.prompt || t("hold.noPrompt")}</p>
      <p className="run-plan__meta">
        {model.createdAt === null
          ? t("hold.metaNoTime", { model: holdModelLabel(model.provider, model.model), count: model.count })
          : t("hold.meta", { model: holdModelLabel(model.provider, model.model), time: holdTimeLabel(model.createdAt, locale), count: model.count })}
      </p>
      <p className="run-plan__count">{t("runPlan.anewCount", { n: model.count })}</p>
      {model.billing ? <span className="capability-chip" data-billing={model.billing}>{billingFactLabel(t, model.billing)}</span> : null}
      {model.billing === "credits" ? <p className="run-plan__credits" role="note">{t("form.creditsHint")}</p> : null}
      {model.billing === "credits" ? <p className="run-plan__credits" role="note">{t("credits.policyNotice")}</p> : null}
      <SettingsTable rows={model.settings ?? []} open />
    </>
  );
}

function AnewContent({ model, onSettle }: { model: AnewDialogModel; onSettle: (ok: boolean) => void }) {
  const { t } = useI18n();
  return (
    <>
      <div id="run-plan-body" className="run-plan__body">
        <AnewBody model={model} />
      </div>
      <DialogActions onCancel={() => onSettle(false)} confirm={{ label: t("runPlan.runAnew"), onClick: () => onSettle(true) }} />
    </>
  );
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** One literal key per kind, so the dictionary contract can see every key this uses. */
function noticeCopy(t: Translate, model: NoticeDialogModel): { title: string; body: string; confirm: string } {
  switch (model.kind) {
    case "reattach": return { title: t("hold.reattach.title"), body: t("hold.reattach.body", { n: model.count }), confirm: t("hold.reattach.confirm") };
    case "applyPreset": return { title: t("presets.apply.title"), body: t("presets.apply.body"), confirm: t("presets.apply.confirm") };
    case "replaceDraft": return { title: t("result.replaceDraft.title"), body: t("result.replaceDraft.body"), confirm: t("result.replaceDraft.confirm") };
  }
}

function NoticeBody({ model }: { model: NoticeDialogModel }) {
  const { t } = useI18n();
  return (
    <>
      <p className="run-plan__warning">{noticeCopy(t, model).body}</p>
      {model.prompt ? <p className="run-plan__prompt">{model.prompt}</p> : null}
      <SettingsTable rows={model.settings} open />
    </>
  );
}

function NoticeContent({ model, onSettle }: { model: NoticeDialogModel; onSettle: (ok: boolean) => void }) {
  const { t } = useI18n();
  return (
    <>
      <div id="run-plan-body" className="run-plan__body">
        <NoticeBody model={model} />
      </div>
      <DialogActions onCancel={() => onSettle(false)} confirm={{ label: noticeCopy(t, model).confirm, onClick: () => onSettle(true) }} />
    </>
  );
}

function titleText(t: Translate, locale: Locale, model: ConfirmDialogModel): string {
  if (model.variant === "account-count") return t("imageLane.confirmTitle");
  if (model.variant === "anew") return t("runPlan.titleAnew");
  if (model.variant === "dismiss") return dismissTitle(t, model);
  if (model.variant === "manage") return manageTitle(t, model.kind);
  if (model.variant === "review") return reviewTitle(t, model);
  if (model.variant === "notice") return noticeCopy(t, model).title;
  // A short confirmation of one credit price names the amount in its title; every other plan says what the dialog is.
  if (model.variant === "plan" && isCompact(model)) return uiCreditText(locale, model.totals.creditsUpperBound ? "compactTitleUpTo" : "compactTitle", { n: model.totals.credits });
  return t("runPlan.title");
}

const isCompact = (model: PlanDialogModel): boolean => (model.presentation ?? presentationOf(model)) === "compact";

/** A plan is the wide dialog, the short confirmation and a few single questions are narrow. */
function sizeOf(model: ConfirmDialogModel): ModalSize {
  if (model.variant === "execute" || model.variant === "review") return "lg";
  return model.variant === "plan" && !isCompact(model) ? "lg" : "md";
}

export function RunPlanDialog({ model, onSettle, onOpenHolds }: RunPlanDialogProps) {
  const { t, locale } = useI18n();
  return (
    <Modal open labelledBy="run-plan-title" describedBy="run-plan-body" purpose="form" size={sizeOf(model)} className={`run-plan run-plan--${model.variant}`}
      onClose={() => onSettle(false)} data-testid="run-plan-dialog">
      <h2 id="run-plan-title" className="run-plan__title">{titleText(t, locale, model)}</h2>
      {model.variant === "account-count" ? <AccountCountContent model={model} onSettle={onSettle} /> : null}
      {model.variant === "anew" ? <AnewContent model={model} onSettle={onSettle} /> : null}
      {model.variant === "dismiss" ? <DismissContent model={model} onSettle={onSettle} /> : null}
      {model.variant === "notice" ? <NoticeContent model={model} onSettle={onSettle} /> : null}
      {model.variant === "manage" ? <ManageContent model={model} onSettle={onSettle} /> : null}
      {model.variant === "review" ? <ReviewContent model={model} onSettle={onSettle} onOpenHolds={onOpenHolds} /> : null}
      {model.variant === "execute" ? <ExecuteContent model={model} onSettle={onSettle} /> : null}
      {model.variant === "plan" ? <PlanContent key={model.planHash} model={model} onSettle={onSettle} onOpenHolds={onOpenHolds} /> : null}
    </Modal>
  );
}
