import type { ReactNode } from "react";
import { useI18n } from "../../i18n";
import { Button, type ButtonVariant } from "../ui";

/**
 * The two answers every confirmation ends with: no, then yes. Cancel is a secondary button of the same size as the yes and takes the first focus
 * (`data-modal-initial-focus`), so a habitual Enter never confirms; the yes is the dialog's one primary action. Escape answers no through the modal.
 */
export interface DialogActionsProps {
  readonly onCancel: () => void;
  /** The yes. Null: there is nothing to confirm (the plan is blocked or waits for something else); the dialog then has the cancel alone. */
  readonly confirm: {
    readonly label: string;
    readonly onClick?: () => void;
    /** A submit button of a form (a name question) sends through the form's own handler. */
    readonly submit?: boolean;
    readonly disabled?: boolean;
    readonly variant?: ButtonVariant;
    readonly title?: string;
    readonly describedBy?: string;
    /** The ceiling a yes sends (credits plans), written on the button so a test and a reader see what the button approves. */
    readonly cap?: number | null;
  } | null;
  /** Takes the first focus instead of cancel: a name question starts on its own field. */
  readonly cancelTakesFocus?: boolean;
  /** Something to say beside the buttons (the one-line summary of what the plan sends). */
  readonly lead?: ReactNode;
}

export function DialogActions({ onCancel, confirm, cancelTakesFocus = true, lead }: DialogActionsProps) {
  const { t } = useI18n();
  return (
    <div className="run-plan__actions">
      {lead}
      <Button variant="secondary" size="lg" data-modal-initial-focus={cancelTakesFocus ? true : undefined} onClick={onCancel}>{t("runPlan.cancel")}</Button>
      {confirm ? (
        <Button
          variant={confirm.variant ?? "primary"} size="lg" type={confirm.submit ? "submit" : "button"} disabled={confirm.disabled}
          title={confirm.title} aria-describedby={confirm.describedBy} data-run-cap={confirm.cap ?? undefined} onClick={confirm.onClick}
        >{confirm.label}</Button>
      ) : null}
    </div>
  );
}
