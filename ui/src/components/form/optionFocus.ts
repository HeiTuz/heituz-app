import { useEffect, useState } from "react";
import type { OptionSlot } from "./optionChipModel";

/**
 * The jump from a chip under the model, or an item of the footer summary, to the control it names. A jump only moves focus: nothing is changed, sent or
 * confirmed. The controls are found in the page (the option slots of the generation controls panel carry `data-option-slot`), so a chip and the control it
 * names need no shared state; a control that is folded away (the form's inputs collapsed on a phone, a closed `<details>`) is opened first.
 */

export type JumpTarget = "model" | "refs" | OptionSlot;

const FOCUSABLE = 'select, input:not([type="hidden"]), textarea, button, [tabindex]:not([tabindex="-1"])';
/** The form's collapsible inputs (CreateWorkspace): its toggle names this id. */
const INPUTS_TOGGLE = '[aria-controls="create-inputs-fields"][aria-expanded="false"]';

const isShown = (element: Element): boolean => (element as HTMLElement).getClientRects().length > 0;
const isEnabled = (element: HTMLElement): boolean => !(element as HTMLButtonElement).disabled && element.getAttribute("aria-disabled") !== "true";

/** The elements that can take focus for a target, shown or not. */
function candidatesOf(target: JumpTarget, attachLabel: string): HTMLElement[] {
  if (target === "model") return [...document.querySelectorAll<HTMLElement>("#sidebar-generation-model")];
  if (target === "refs") return [...document.querySelectorAll<HTMLElement>("button")].filter((button) => button.getAttribute("aria-label") === attachLabel);
  return [...document.querySelectorAll<HTMLElement>(`[data-option-slot="${target}"]`)].flatMap((slot) => [...slot.querySelectorAll<HTMLElement>(FOCUSABLE)]);
}

const pickable = (target: JumpTarget, attachLabel: string): HTMLElement | undefined =>
  candidatesOf(target, attachLabel).find((element) => isShown(element) && isEnabled(element));

/** Whether anything was folded away that this opened. */
function openFolds(target: JumpTarget, attachLabel: string): boolean {
  let opened = false;
  const toggle = document.querySelector<HTMLElement>(INPUTS_TOGGLE);
  if (toggle) { toggle.click(); opened = true; }
  for (const element of candidatesOf(target, attachLabel)) {
    for (let node = element.parentElement; node; node = node.parentElement) {
      if (node instanceof HTMLDetailsElement && !node.open) { node.open = true; opened = true; }
    }
  }
  return opened;
}

function focusPicked(target: JumpTarget, attachLabel: string): boolean {
  const element = pickable(target, attachLabel);
  if (!element) return false;
  element.scrollIntoView({ block: "nearest" });
  element.focus();
  return document.activeElement === element;
}

/** Moves focus to the control a chip or a summary item names, opening what is folded over it. Returns whether focus is there now (a folded control may take a frame). */
export function focusJumpTarget(target: JumpTarget, attachLabel: string): boolean {
  if (focusPicked(target, attachLabel)) return true;
  if (!openFolds(target, attachLabel)) return false;
  if (focusPicked(target, attachLabel)) return true;
  requestAnimationFrame(() => { focusPicked(target, attachLabel); });
  return false;
}

/** The option slot that has focus inside it, or null: the chip of that slot shows where the person is. */
export function useActiveOptionSlot(): OptionSlot | null {
  const [slot, setSlot] = useState<OptionSlot | null>(null);
  useEffect(() => {
    const read = (event: FocusEvent) => {
      const found = event.type === "focusout" ? null : (event.target as Element | null)?.closest?.("[data-option-slot]")?.getAttribute("data-option-slot") ?? null;
      setSlot(found as OptionSlot | null);
    };
    document.addEventListener("focusin", read);
    document.addEventListener("focusout", read);
    return () => { document.removeEventListener("focusin", read); document.removeEventListener("focusout", read); };
  }, []);
  return slot;
}
