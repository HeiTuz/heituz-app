import type { ReactNode } from "react";
import { InfoTip as UiInfoTip } from "../ui";

type InfoTipProps = {
  /** What the explanation is about, in the words next to the button. The button's name is "{label} 설명" / "About {label}". */
  label: string;
  /** The explanation. Text only. */
  children: ReactNode;
  /** An element elsewhere that points here with aria-describedby: the explanation stays under this id while the panel is closed. */
  describedById?: string;
  className?: string;
};

/**
 * A small (i) button that opens a panel with an explanation: the astryx InfoTip (ui/overlay/InfoTip). The panel is astryx's own layer
 * (the top layer, with the dialogs, menus and toasts), so it needs no portal of its own and shows above a dialog or a sheet, and Escape closes
 * it before the dialog. Hover and keyboard focus open it, and a click, tap, Enter or Space pins it until Escape or a press elsewhere.
 *
 * The outer `.info-tip` only holds the button in a line of text: other stylesheets address it to place the button (the node canvas hint, the
 * command palette's corner), and it draws nothing. `describedById` is the ui InfoTip's: a hidden copy of the text under that id for an element that names
 * it in aria-describedby.
 */
export function InfoTip({ label, children, describedById, className }: InfoTipProps) {
  return (
    <span className={`info-tip${className ? ` ${className}` : ""}`}>
      <UiInfoTip label={label} size="md" describedById={describedById}>{children}</UiInfoTip>
    </span>
  );
}
