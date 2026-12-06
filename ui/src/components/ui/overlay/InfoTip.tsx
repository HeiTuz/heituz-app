import type { ReactNode } from "react";
import { InfoTip as AstryxInfoTip } from "@astryxdesign/core/InfoTip";
import "../../../styles/ui-overlay.css";
import { useI18n } from "../../../i18n";

export interface InfoTipProps {
  /** The explanation. It appears on hover and on keyboard focus, and a click, tap, Enter or Space pins it until Escape or a press elsewhere. */
  readonly children: ReactNode;
  /** What the explanation is about, in the words next to the button; the button is named "{label} 설명" (common.infoAbout), as the control it replaces. */
  readonly label: string;
  readonly size?: "xsm" | "sm" | "md" | "lg";
  /** An element elsewhere that points here with aria-describedby: a hidden copy of the explanation stays in the page under this id while the tip is closed. */
  readonly describedById?: string;
  readonly className?: string;
  readonly "data-testid"?: string;
}

/**
 * A small (i) button that explains the thing beside it (astryx InfoTip). The text is not in the page until it is shown. It layers with Modal,
 * ConfirmDialog and the toasts: above a dialog, closed by its own Escape before the dialog is. Astryx accepts no test id on the button, so the
 * class name and test id sit on a wrapper span, as on the control it replaces. The text is in the page only while it is shown, so a sentence that must
 * stay readable to a test or a screen reader while the tip is closed is either drawn on the page or kept under `describedById`.
 */
export function InfoTip({ children, label, size, describedById, className, "data-testid": testId }: InfoTipProps) {
  const { t } = useI18n();
  return (
    <span className={`ui-info-tip${className ? ` ${className}` : ""}`} data-testid={testId}>
      <AstryxInfoTip content={children} label={t("common.infoAbout", { label })} size={size} />
      {describedById ? <span id={describedById} hidden>{children}</span> : null}
    </span>
  );
}
