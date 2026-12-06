import { useShallow } from "zustand/react/shallow";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { OptionGroup } from "../OptionGroup";
import { closestStyleRatio, type StyleAspectRatio } from "../../lib/photoStyles";
import { styleRatioChoices } from "./styleRunStore";

/**
 * The styles screen's ratio control. Only the ratios the selected lane and model take are offered, and a wanted ratio outside them
 * (a pick made on another lane, or the look's own) shows as the closest one, which is the ratio the run sends.
 */
export function StylesRatioPicker({ wanted, disabled, onChange }: {
  wanted: StyleAspectRatio; disabled: boolean; onChange: (ratio: StyleAspectRatio) => void;
}) {
  const { t } = useI18n();
  const choices = useAppStore(useShallow((s) => styleRatioChoices(s)));
  return <OptionGroup<StyleAspectRatio> title={t("size.grokAspectTitle")} disabled={disabled}
    items={choices.map((value) => ({ value, label: value }))} value={closestStyleRatio(wanted, choices)} onChange={onChange} />;
}
