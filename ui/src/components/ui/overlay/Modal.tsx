import type { ComponentProps, ReactNode } from "react";
import { Dialog } from "@astryxdesign/core/Dialog";
import "../../../styles/ui-overlay.css";
import { useModalFocus, type CloseReason } from "../../../hooks/useModalFocus";
import { useLayeredDismiss } from "./layeredClose";
import { useRegisterOpenModal } from "./openModals";

type NameProps =
  | { readonly label: string; readonly labelledBy?: undefined }
  | { readonly labelledBy: string; readonly label?: undefined };

export type ModalSize = "sm" | "md" | "lg" | "xl";

/** The widths of the dialogs the app has today (a confirmation, the default, a form, a wide one), as astryx widths. */
const WIDTHS: Record<ModalSize, number> = { sm: 360, md: 440, lg: 560, xl: 760 };

export type ModalProps = NameProps & {
  readonly open: boolean;
  /** Why the dialog asks to close. Escape arrives once per press, whatever else is open above or below. */
  readonly onClose: (reason: CloseReason) => void;
  /** The id of the text that says what the dialog is about (aria-describedby): the body of a question, the lead sentence of a welcome. It must be in the dialog. */
  readonly describedBy?: string;
  readonly size?: ModalSize;
  /** `form` (default): Escape closes, a press on the scrim does not. `info`: both close. `required`: neither; the user must choose. */
  readonly purpose?: "form" | "info" | "required";
  readonly padding?: ComponentProps<typeof Dialog>["padding"];
  readonly className?: string;
  readonly "data-testid"?: string;
  readonly children: ReactNode;
};

/**
 * A modal dialog (astryx Dialog). It is mounted only while open: a closed one leaves no text in the page and no exit animation to wait for.
 * It names itself (aria-label or aria-labelledby, one of the two is required), may point at its description (`describedBy`), and declares
 * role="dialog" aria-modal="true" itself.
 *
 * Focus: it goes to [data-modal-initial-focus] when the content marks one, else to the first focusable (not to the heading, which is what
 * astryx does on its own), and returns to the element that opened the dialog when it closes. The dialog joins the shared useModalFocus stack, so a
 * legacy dialog underneath it does not react to Escape or Tab, and one Escape closes only the topmost layer (see layeredClose.ts).
 */
export function Modal(props: ModalProps) {
  return props.open ? <OpenModal {...props} /> : null;
}

function OpenModal({ onClose, describedBy, size = "md", purpose = "form", padding, label, labelledBy, className, "data-testid": testId, children }: ModalProps) {
  const dismiss = useLayeredDismiss(onClose, purpose !== "required");
  // Tab containment and focus return belong to astryx's dialog; the hook is here for the shared stack and the initial focus.
  const ref = useModalFocus<HTMLDialogElement>(true, dismiss.fromLegacyStack, { trap: false, restoreFocus: false });
  useRegisterOpenModal();
  return (
    <Dialog
      ref={ref}
      isOpen
      onOpenChange={dismiss.fromAstryx}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      purpose={purpose}
      width={WIDTHS[size]}
      padding={padding}
      className={className}
      data-testid={testId}
    >
      {children}
    </Dialog>
  );
}
