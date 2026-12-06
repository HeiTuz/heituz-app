import { useI18n } from "../../i18n";
import { Select } from "./Select";
type Props = {
  /** Sorted allowed values (seconds). Non-uniform gaps snap by index. */
  values: ReadonlyArray<number>;
  /** Current value; null means Auto (parameter omitted). */
  value: number | null;
  /** Contract default shown while in Auto. */
  defaultValue?: number;
  onChange: (value: number | null) => void;
  /** Renders an Auto chip that clears the value (non-required parameters). */
  allowAuto?: boolean;
  disabled?: boolean;
  ariaLabel: string;
};

export function DurationSlider({ values, value, onChange, allowAuto = false, disabled, ariaLabel }: Props) {
  const { t } = useI18n();
  if (!values.length) return null;
  return <Select items={[...(allowAuto ? [{ value: "auto", label: t("size.autoLabel") }] : []),
    ...values.map(seconds => ({ value: String(seconds), label: `${seconds}s` }))]}
    value={value === null ? "auto" : String(value)} disabled={disabled} ariaLabel={ariaLabel}
    onChange={next => onChange(next === "auto" ? null : Number(next))} />;
}
