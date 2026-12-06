import { useRef, type FocusEvent } from "react";
import { useI18n } from "../../i18n";
import { composeCharacterSheetPrompt } from "../../lib/characterSheetPrompt";
import { CHARACTER_SHEET_FIELD_MAX, type CharacterSheet } from "../../../../shared/workflow/characterSheet";
import type { ImageNodeData } from "../../store/storeTypes";
import { characterSheetOptions } from "../../lib/characterSheetOptions";
import { CharacterSheetSelect } from "./CharacterSheetSelect";

export function CharacterSheetForm({ sheet, outfitReference, onEditStart, onPatch }: {
  sheet: CharacterSheet;
  outfitReference: boolean;
  onEditStart(): void;
  onPatch(patch: Partial<ImageNodeData>): void;
}) {
  const { t } = useI18n();
  const editing = useRef(false);
  const labels = {
    height: t("workflow.characterSheet.height"), bodyType: t("workflow.characterSheet.bodyType"),
    photoStyle: t("workflow.characterSheet.photoStyle"), hairColor: t("workflow.characterSheet.hairColor"),
    upperBodyAngle: t("workflow.characterSheet.upperBodyAngle"), emotion: t("workflow.characterSheet.emotion"),
    extra: t("workflow.characterSheet.extra"),
  };
  const options = characterSheetOptions(t);
  const beginEdit = () => {
    if (editing.current) return;
    editing.current = true;
    onEditStart();
  };
  const endEdit = (event: FocusEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    editing.current = false;
  };
  const edit = (key: keyof CharacterSheet, value: string) => {
    beginEdit();
    const characterSheet = { ...sheet, [key]: value };
    onPatch({ characterSheet });
  };
  return <div className="workflow-node__controls character-sheet-form nodrag nowheel" onBlurCapture={endEdit}>
    {(["height", "bodyType", "photoStyle", "hairColor", "emotion"] as const).map(key =>
      <CharacterSheetSelect key={key} label={labels[key]} value={sheet[key]} options={options[key]} onChange={value => edit(key, value)} />)}
    <label>{labels.extra}<textarea value={sheet.extra} maxLength={CHARACTER_SHEET_FIELD_MAX} onChange={event => edit("extra", event.target.value)} /></label>
    <label>{t("workflow.characterSheet.preview")}
      <textarea readOnly value={composeCharacterSheetPrompt(sheet, outfitReference)} />
    </label>
  </div>;
}
