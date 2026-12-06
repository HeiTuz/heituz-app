import { useMemo } from "react";
import { useI18n } from "../../i18n";
import { templateOnlyBlockOf, type ClassicReason } from "../../lib/basicImageForm";
import { formSourceOf } from "../../store/storeFormRun";
import { useAppStore } from "../../store/useAppStore";

/**
 * The reasons the selected lane cannot run with what the form has on, for a lane only the template run can use. The generate
 * button stays off while there are any, and nothing is sent: the classic request that would carry these things refuses the lane.
 */
export function useTemplateOnlyReasons(): ClassicReason[] {
  // One string, so the selector's result is stable between renders that change nothing.
  const key = useAppStore((state) => templateOnlyBlockOf(formSourceOf(state)).join(","));
  return useMemo(() => (key ? (key.split(",") as ClassicReason[]) : []), [key]);
}

type Translate = (key: string) => string;

/** One literal key per reason, so the dictionary contract sees every key. A reason the lane cannot reach has no line. */
function reasonLine(t: Translate, reason: ClassicReason): string | null {
  switch (reason) {
    case "mode": return t("form.templateOnly.mode");
    case "insertedPrompts": return t("form.templateOnly.insertedPrompts");
    case "storyboard": return t("form.templateOnly.storyboard");
    case "elements": return t("form.templateOnly.elements");
    case "urlReference": return t("form.templateOnly.urlReference");
    default: return null;
  }
}

export function TemplateOnlyNotice() {
  const { t } = useI18n();
  const reasons = useTemplateOnlyReasons();
  if (reasons.length === 0) return null;
  const lines = reasons.map((reason) => reasonLine(t, reason)).filter((line): line is string => line !== null);
  return (
    <div className="mpw-blocked" role="alert" id="template-only-notice">
      <p className="mpw-blocked__reason">{t("form.templateOnly.title")}</p>
      {lines.length > 0 ? <ul className="mpw-blocked__list">{lines.map((line) => <li key={line}>{line}</li>)}</ul> : null}
    </div>
  );
}
