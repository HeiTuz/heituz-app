import { useId } from "react";
import { useI18n } from "../../../i18n";
import { sliderKeySteps } from "../../../lib/retouch/sliderMath";
import { FineRange } from "./FineRange";
import { NumField } from "./NumField";

interface RetouchSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** Where a double click returns to. */
  neutral?: number;
  digits?: number;
  /** Plain drag moves in a tenth of step; arrow keys still move one step. */
  fine?: boolean;
  disabled?: boolean;
  onChange: (value: number) => void;
}

export function RetouchSlider({ label, value, min, max, step, neutral = 0, digits = 0, fine = false, disabled, onChange }: RetouchSliderProps) {
  const { t } = useI18n();
  const id = useId();
  const dragStep = fine ? step / 10 : step;
  const steps = sliderKeySteps(dragStep, step);
  const boxLabel = `${label}. ${t("photoEdit.numberHint", { min, max })}`;
  return (
    <div className="canvas-retouch__slider">
      <label htmlFor={id}>{label}</label>
      <NumField compact label={boxLabel} value={value} min={min} max={max} step={step} digits={digits} snap={dragStep}
        disabled={disabled} onCommit={onChange} />
      <FineRange id={id} min={min} max={max} step={dragStep} keyStep={step} neutral={neutral} value={value} disabled={disabled}
        title={`${t("photoEdit.sliderHint", steps)} ${t("canvas.retouch.sliderReset")}.`} onChange={onChange} />
    </div>
  );
}
