import { Select } from "../controls/Select";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import type { Provider } from "../../types";

const CHOICES: { value: Provider; labelKey: string }[] = [
  { value: "oauth", labelKey: "assetGen.modelGpt" },
  { value: "grok", labelKey: "assetGen.modelGrok" },
];

export function AssetGenModelPicker() {
  const { t } = useI18n();
  const provider = useAppStore((s) => s.assetGenProvider);
  const setProvider = useAppStore((s) => s.setAssetGenProvider);
  const normalized: Provider = provider === "grok" || provider === "grok-api" ? "grok" : "oauth";
  return (
    <div className="assetgen-field">
      <span className="assetgen-field__label" id="assetgen-model-label">{t("assetGen.model")}</span>
      <Select items={CHOICES.map(choice => ({ value: choice.value, label: t(choice.labelKey) }))}
        value={normalized} onChange={setProvider} ariaLabel={t("assetGen.model")} />
    </div>
  );
}
