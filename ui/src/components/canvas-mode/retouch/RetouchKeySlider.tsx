import { useId } from "react";
import { useI18n } from "../../../i18n";
import { sliderKeySteps } from "../../../lib/retouch/sliderMath";
import { InfoTip } from "../../controls/InfoTip";
import { FineRange } from "./FineRange";
import { NumField } from "./NumField";

/** Drag resolution of the face and skin sliders; arrow keys move 1, Shift 10, Alt this much. */
const KEY_DRAG_STEP = 0.1;

interface RetouchKeySliderProps {
  label: string;
  help?: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  /** Extra control placed on the label line, e.g. the left/right link toggle. */
  extra?: React.ReactNode;
  onChange: (value: number) => void;
}

/** Slider with a number box; Shift-drag and Alt+arrows fine-tune in 0.1, a double click returns it to 0. */
export function RetouchKeySlider({ label, help, value, min, max, disabled, extra, onChange }: RetouchKeySliderProps) {
  const { t } = useI18n();
  const id = useId();
  const helpId = `${id}-help`;
  const steps = sliderKeySteps(KEY_DRAG_STEP, 1);
  return (
    <div className="canvas-retouch__key">
      <span className="canvas-retouch__key-head">
        <label htmlFor={id} className="canvas-retouch__key-label">{label}</label>
        {help ? <InfoTip label={label} describedById={helpId}>{help}</InfoTip> : null}
      </span>
      {extra}
      <NumField compact label={label} value={value} min={min} max={max} step={1} snap={KEY_DRAG_STEP} disabled={disabled} onCommit={onChange} />
      <FineRange id={id} className="canvas-retouch__key-range" min={min} max={max} step={KEY_DRAG_STEP} keyStep={1} neutral={0}
        value={value} disabled={disabled} title={`${t("photoEdit.sliderHint", steps)} ${t("canvas.retouch.sliderReset")}.`} describedBy={help ? helpId : undefined} onChange={onChange} />
    </div>
  );
}
