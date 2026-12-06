import { BETA_TERMS } from "../../legal/betaLegal";
import { CheckboxInput } from "../ui";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** What the sign-in asks first: the beta terms to read, and one box that says the person is 18 or over and agrees. */
export function BetaConsent({ t, agreed, onChange }: { t: Translate; agreed: boolean; onChange: (agreed: boolean) => void }) {
  return (
    <div className="beta-consent" data-beta-consent>
      {BETA_TERMS.map((section) => (
        <details key={section.id} className="beta-consent__item">
          <summary>{t(`credits.consent.${section.id}.title`)}</summary>
          <ul>{Array.from({ length: section.lines }, (_, index) => <li key={index}>{t(`credits.consent.${section.id}.line${index + 1}`)}</li>)}</ul>
        </details>
      ))}
      <div className="beta-consent__agree">
        <CheckboxInput label={t("credits.consent.agree")} value={agreed} onChange={onChange} />
      </div>
    </div>
  );
}
