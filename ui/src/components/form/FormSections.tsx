import { useCreditPlan } from "../../hooks/useCreditPlan";
import { useI18n } from "../../i18n";
import { creditSurfaceStateOf } from "../../lib/creditPlanModel";
import { BASIC_IMAGE_TEMPLATE } from "../../lib/basicImageForm";
import { activeCapabilityOf } from "../../lib/capabilityFacts";
import { IS_DEV_UI } from "../../lib/devMode";
import { openAccountSettings } from "../../lib/settingsFocus";
import { useFormRunStore } from "../../store/formRunState";
import { useAppStore } from "../../store/useAppStore";
import { useSubscriptionConnection } from "../home/HomeAccount";
import { useMpwStore } from "../../store/mpwStore";
import type { ReactNode } from "react";

/** Small pieces of the create form: which template it is, why a request leaves the template, and the steps behind the form. */

export function FormTemplateHeader() {
  const { t } = useI18n();
  return (
    <div className="form-template">
      <span className="form-template__name">{t("form.templateTitle")}</span>
      <span className="form-template__version">v{BASIC_IMAGE_TEMPLATE.version}</span>
    </div>
  );
}

/** Without a title the section is only a spacing group (the MPW switch is its own label); the id then sits on the section. */
export function FormSection({ id, title, children }: { id: string; title?: string; children: ReactNode }) {
  if (title === undefined) return <section id={id} className="form-card">{children}</section>;
  return (
    <section className="form-card" aria-labelledby={id}>
      <h2 id={id} className="form-card__title">{title}</h2>
      {children}
    </section>
  );
}

/**
 * The request is not a template run: it goes the way it always went, and cannot be moved to the workflow. The words name the engine's route, which is
 * not something a person chooses, so only a development build draws them; the create screen says why "move to a workflow" is off in its own words
 * (B3b, on its own id).
 */
export function ClassicRouteBadge({ id }: { id: string }) {
  const { t } = useI18n();
  if (!IS_DEV_UI) return null;
  return <p id={id} role="status" className="form-classic-badge">{t("form.classicBadge")}</p>;
}

/** The form is a short workflow; this shows its steps, the middle one dashed while MPW is off, and (in development builds) the last plan. */
export function StepsPreview() {
  const { t } = useI18n();
  const mpw = useMpwStore((state) => state.enabled);
  const planHash = useFormRunStore((state) => state.lastPlanHash);
  return (
    <details className="form-card form-steps">
      <summary className="form-steps__summary">{t("form.section.steps")}</summary>
      <ol className="form-steps__list">
        <li className="form-steps__step">{t("form.step.prompt")}</li>
        <li className="form-steps__step" data-skipped={mpw ? undefined : "true"}>
          {t("form.step.mpw")}{mpw ? null : <small>{t("form.step.skipped")}</small>}
        </li>
        <li className="form-steps__step">{t("form.step.image")}</li>
      </ol>
      {IS_DEV_UI && planHash ? <p className="form-steps__hash">{t("form.step.planHash", { hash: planHash })}</p> : null}
    </details>
  );
}

/**
 * The model card of a model that bills the user's own account while none is connected: says so and goes to the account
 * settings. A model that bills credits needs no connection (decision 19), so it never asks for one; it says "coming soon" only in a
 * product build whose credit state is `unavailable` (no cloud, so the credit plans do not exist), and never in a state that can be
 * asked. Nothing is claimed before the server has answered (`unknown`), so a connected user never sees the first hint flash by.
 */
export function FormConnectHint() {
  const { t } = useI18n();
  const billing = useAppStore((state) => activeCapabilityOf(state)?.billing);
  const connection = useSubscriptionConnection();
  const creditsUnavailable = creditSurfaceStateOf(useCreditPlan()) === "unavailable";
  if (billing === "credits" && !IS_DEV_UI) return creditsUnavailable ? <p role="status" className="form-connect">{t("credits.planSoon")}</p> : null;
  if (connection.state !== "disconnected" || billing !== "subscription") return null;
  return (
    <p role="status" className="form-connect">
      {t("form.connectFirst")}
      <button type="button" className="mpw-switch__action" onClick={() => openAccountSettings("connections")}>{t("home.connect.action")}</button>
    </p>
  );
}
