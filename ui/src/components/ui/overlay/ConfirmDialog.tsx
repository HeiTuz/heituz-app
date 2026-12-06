import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import "../../../styles/ui-overlay.css";
import { useModalFocus } from "../../../hooks/useModalFocus";
import { useLayeredDismiss } from "./layeredClose";
import { useRegisterOpenModal } from "./openModals";

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly body: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  /** The confirming action destroys something: its button is drawn as a destructive one. */
  readonly destructive?: boolean;
  /** The confirming action is running: its button shows a spinner and cannot be pressed twice. */
  readonly confirming?: boolean;
  readonly onConfirm: () => void;
  /** Cancel, Escape and the browser's own close request. There is no scrim press: a confirmation is answered, not dismissed. */
  readonly onCancel: () => void;
  readonly className?: string;
  readonly "data-testid"?: string;
}

/**
 * A question that needs a yes or a no (astryx AlertDialog). Mounted only while open. Focus starts on Cancel, the least destructive answer,
 * and returns to the opener afterwards. It joins the shared useModalFocus stack like Modal does, so Escape answers only the topmost layer: this
 * one over a Modal, or over a legacy dialog, closes first and leaves the one below open. The caller closes it after confirming.
 */
export function ConfirmDialog(props: ConfirmDialogProps) {
  return props.open ? <OpenConfirmDialog {...props} /> : null;
}

function OpenConfirmDialog({ title, body, confirmLabel, cancelLabel, destructive, confirming, onConfirm, onCancel, className, "data-testid": testId }: ConfirmDialogProps) {
  const dismiss = useLayeredDismiss(onCancel, true);
  // Astryx puts the first focus on Cancel itself (data-autofocus), so the hook must not move it.
  const ref = useModalFocus<HTMLDialogElement>(true, dismiss.fromLegacyStack, { trap: false, autoFocus: false, restoreFocus: false });
  useRegisterOpenModal();
  return (
    <AlertDialog
      ref={ref}
      isOpen
      onOpenChange={dismiss.fromAstryx}
      title={title}
      description={body}
      actionLabel={confirmLabel}
      cancelLabel={cancelLabel}
      actionVariant={destructive ? "destructive" : "primary"}
      isActionLoading={confirming}
      onAction={onConfirm}
      className={className}
      data-testid={testId}
    />
  );
}
