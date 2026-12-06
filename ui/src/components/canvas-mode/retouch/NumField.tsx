import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "../../../i18n";
import { decimalsOf, parseNumberDraft, snapToStep } from "../../../lib/retouch/sliderMath";

interface NumFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  digits?: number;
  /** Typed values snap to this step and the value is shown without trailing zeros. Defaults to step with fixed digits. */
  snap?: number;
  disabled?: boolean;
  /** No visible label: the label text becomes the input's accessible name. */
  compact?: boolean;
  onCommit: (value: number) => void;
}

type Limits = Pick<NumFieldProps, "min" | "max" | "step" | "snap" | "value" | "onCommit">;

/** Applies a typed value when it parses and lies inside the range; returns false for an invalid entry. */
function commitTyped(raw: string, { min, max, step, snap, value, onCommit }: Limits): boolean {
  const result = parseNumberDraft(raw, min, max);
  if (result.kind === "invalid") return false;
  const next = snapToStep(result.value, min, max, snap ?? step);
  if (next !== value) onCommit(next);
  return true;
}

const formatShown = (value: number, digits: number, snap?: number): string =>
  snap === undefined ? value.toFixed(digits) : String(Number(value.toFixed(decimalsOf(snap))));

/** Number box: Enter or leaving the box applies a typed value inside min..max, Escape drops it. Stepper clicks apply at once. */
export function NumField({ label, value, min, max, step, digits = 0, snap, disabled, compact, onCommit }: NumFieldProps) {
  const { t } = useI18n();
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const skipBlur = useRef(false);
  const parsed = draft === null ? null : parseNumberDraft(draft, min, max);
  const invalid = parsed?.kind === "invalid";
  const shown = formatShown(value, digits, snap);
  const apply = (raw: string): boolean => commitTyped(raw, { min, max, step, snap, value, onCommit });
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && draft !== null) {
      event.preventDefault();
      if (apply(draft)) setDraft(null);
    } else if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      skipBlur.current = true;
      setDraft(null);
      event.currentTarget.blur();
    }
  };
  return (
    <div className="canvas-retouch__field">
      {compact ? null : <label htmlFor={id} title={label}>{label}</label>}
      <input
        id={id}
        aria-label={compact ? label : undefined}
        aria-invalid={invalid || undefined}
        title={t("photoEdit.numberHint", { min, max })}
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={draft ?? shown}
        onChange={(event) => {
          const raw = event.currentTarget.value;
          const typed = (event.nativeEvent as InputEvent).inputType !== undefined;
          if (typed || !apply(raw)) setDraft(raw);
          else setDraft(null);
        }}
        onKeyDown={keyDown}
        onBlur={() => {
          if (skipBlur.current) {
            skipBlur.current = false;
            setDraft(null);
            return;
          }
          if (draft !== null) apply(draft);
          setDraft(null);
        }}
      />
    </div>
  );
}
