import { useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { PresetFeedItemView } from "../../../../shared/preset/feedTypes";
import { requestPromptFocus } from "../../store/promptFocus";
import { PresetDetail } from "../presets/PresetDetail";

interface CreateStyleDetail {
  /** A card's handler: opens that style's details over the form. */
  readonly open: (preset: PresetFeedItemView) => void;
  /** The dialog, or null while none is open. Drawn outside the stage. */
  readonly dialog: ReactNode;
}

/**
 * The details of the style a card opened on the create screen. A card opens them over the form instead of leaving for the list
 * screen, so what is being written stays in view. They are held by the screen, not by the card section: the section leaves the
 * stage as soon as a request is counted (the canvas takes its place, also for a run another client started), and a dialog being
 * read must stay until the person closes it. The presets screen's store is not used: it closes them on any other screen.
 */
export function useCreateStyleDetail(stageRef: RefObject<HTMLElement | null>, showInputs: () => void): CreateStyleDetail {
  const [detail, setDetail] = useState<PresetFeedItemView | null>(null);
  const opener = useRef<Element | null>(null);
  const open = (preset: PresetFeedItemView) => {
    opener.current = document.activeElement;
    setDetail(preset);
  };
  const close = () => {
    // The dialog is gone before the focus is placed: closing it hands the focus back to the card that opened it, and a focus placed earlier would be taken.
    flushSync(() => setDetail(null));
    // The card is gone once a result has taken the stage; the stage takes the focus then, so it does not fall to the page.
    if (!opener.current?.isConnected) stageRef.current?.focus();
  };
  const applied = () => {
    // A folded form hides the prompt, and a hidden field cannot take the cursor: the request made while it was hidden is spent.
    flushSync(showInputs);
    requestPromptFocus();
  };
  return { open, dialog: detail ? <PresetDetail preset={detail} onClose={close} onApplied={applied} /> : null };
}
