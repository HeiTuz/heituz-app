import type { ComponentProps, ReactNode } from "react";
import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import "../../../styles/ui-overlay.css";
import { useModalFocus, type CloseReason } from "../../../hooks/useModalFocus";
import { useLayeredDismiss } from "./layeredClose";
import { useRegisterOpenModal } from "./openModals";

export interface SheetProps {
  readonly open: boolean;
  /** Escape, a press on the scrim or a swipe down. Escape arrives once per press, whatever else is open above or below. */
  readonly onClose: (reason: CloseReason) => void;
  /** The sheet's accessible name. Required: a sheet without one is an unnamed dialog. */
  readonly label: string;
  readonly height?: ComponentProps<typeof BottomSheet>["height"];
  readonly purpose?: "form" | "info" | "required";
  readonly padding?: ComponentProps<typeof BottomSheet>["padding"];
  readonly className?: string;
  readonly "data-testid"?: string;
  readonly children: ReactNode;
}

/**
 * A panel that slides up from the bottom edge (astryx BottomSheet), for a phone. Mounted only while open, so a closed one leaves no text.
 * Like Modal it joins the shared useModalFocus stack and closes once per Escape press.
 */
export function Sheet(props: SheetProps) {
  return props.open ? <OpenSheet {...props} /> : null;
}

function OpenSheet({ onClose, label, height, purpose = "info", padding, className, "data-testid": testId, children }: SheetProps) {
  const dismiss = useLayeredDismiss(onClose, purpose !== "required");
  const ref = useModalFocus<HTMLDivElement>(true, dismiss.fromLegacyStack, { trap: false, autoFocus: false, restoreFocus: false });
  useRegisterOpenModal();
  return (
    <BottomSheet
      ref={ref}
      isOpen
      onOpenChange={dismiss.fromAstryx}
      label={label}
      height={height}
      purpose={purpose}
      padding={padding}
      className={className}
      data-testid={testId}
    >
      {children}
    </BottomSheet>
  );
}
