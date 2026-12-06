import type { ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { useI18n } from "../../i18n";
import { uiModelPickerText } from "../../i18n/uiModelPicker";
import { optionChipsOf } from "./optionChipModel";
import { focusJumpTarget, useActiveOptionSlot, type JumpTarget } from "./optionFocus";
import { useAppStore } from "../../store/useAppStore";
import { ToggleButton } from "../ui";
import "../../styles/ui-model-picker.css";

/** Marks the control a chip or a summary item jumps to. It adds no box of its own (`display: contents`). */
export function OptionSlotBox({ slot, children }: { slot: "size" | "quality" | "count"; children: ReactNode }) {
  return <div className="option-slot" data-option-slot={slot}>{children}</div>;
}

/** The jump of an item (a chip, a summary item) to its control, in the language of the screen. */
export function useJump(): (target: JumpTarget) => void {
  const { t } = useI18n();
  return (target) => { focusJumpTarget(target, t("prompt.attachTitle")); };
}

/**
 * The options a person changes often, one chip each (size, quality, count: only the ones the selected model has), under the model of the create form.
 * A chip says the option and its value now; pressing it moves focus to that option's control below, opening what is folded over it, and the chip
 * of the control that has focus is the pressed one. The chips change nothing themselves. The generation controls panel (the node's side panel too) does not
 * draw them: they are the create form's.
 */
export function OptionChips() {
  const { t, locale } = useI18n();
  // Only what the chips are made from: a progress tick, a toast or the history changing does not draw the row again.
  const state = useAppStore(useShallow((current) => ({
    provider: current.provider, uiMode: current.uiMode, imageModel: current.imageModel, imageToolModel: current.imageToolModel, quality: current.quality, count: current.count,
    multimode: current.multimode, multimodeMaxImages: current.multimodeMaxImages, referenceImages: current.referenceImages, providerUrlReference: current.providerUrlReference,
    referenceLimit: current.referenceLimit, videoModelSelected: current.videoModelSelected, videoResolution: current.videoResolution, videoAspectRatio: current.videoAspectRatio,
    comfyWorkflow: current.comfyWorkflow, comfyVideoWorkflow: current.comfyVideoWorkflow, resolvedSize: current.getResolvedSize(),
  })));
  const active = useActiveOptionSlot();
  const jump = useJump();
  const chips = optionChipsOf(state, state.resolvedSize, t);
  if (chips.length === 0) return null;
  return (
    <div className="option-chips" role="group" aria-label={uiModelPickerText(locale, "chipsLabel")}>
      {chips.map((chip) => (
        <ToggleButton
          key={chip.slot}
          size="sm"
          className="option-chip"
          label={`${chip.name} ${chip.value}`}
          data-testid={`option-chip-${chip.slot}`}
          isPressed={active === chip.slot}
          isDisabled={chip.fixed}
          tooltip={chip.fixed ? uiModelPickerText(locale, "chipFixed") : uiModelPickerText(locale, "chipJump", { name: chip.name })}
          onPressedChange={(_pressed, event) => { event.preventDefault(); jump(chip.slot); }}
        >
          <span className="option-chip__name">{chip.name}</span> {chip.value}
        </ToggleButton>
      ))}
    </div>
  );
}
