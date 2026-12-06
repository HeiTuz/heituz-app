import { useState } from "react";
import { useI18n } from "../../i18n";
import type { CharacterSheetOption } from "../../lib/characterSheetOptions";
import { CHARACTER_SHEET_FIELD_MAX } from "../../../../shared/workflow/characterSheet";

export function CharacterSheetSelect({ label, value, options, onChange, allowCustom = true }: {
  label: string;
  value: string;
  options: readonly CharacterSheetOption[];
  onChange(value: string): void;
  /** False for a value that must be one of the options (the styling node's table has no free text for it). */
  allowCustom?: boolean;
}) {
  const { t } = useI18n();
  const [custom, setCustom] = useState(false);
  const isCustom = allowCustom && (custom || !options.some(([option]) => option === value));
  return <div className="character-sheet-select">
    <label>{label}<select aria-label={label} value={isCustom ? "__custom" : value} onChange={event => {
      const next = event.target.value;
      setCustom(next === "__custom");
      if (next !== "__custom") onChange(next);
    }}>
      {options.map(([option, name]) => <option key={option} value={option}>{name}</option>)}
      {allowCustom ? <option value="__custom">{t("workflow.characterSheet.custom")}</option> : null}
    </select></label>
    {isCustom ? <label>{t("workflow.characterSheet.customValue", { field: label })}
      <input aria-label={t("workflow.characterSheet.customValue", { field: label })} value={value} maxLength={CHARACTER_SHEET_FIELD_MAX} onChange={event => onChange(event.target.value)} />
    </label> : null}
  </div>;
}
