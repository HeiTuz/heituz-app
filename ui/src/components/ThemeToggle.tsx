import { Select } from "./controls/Select";
import { useI18n } from "../i18n";
import { useTheme, type ThemeMode } from "../hooks/useTheme";

const MODES: ThemeMode[] = ["light", "dark", "system"];

export function ThemeToggle() {
  const { t } = useI18n();
  const { mode, setMode } = useTheme();

  return <Select items={MODES.map(value => ({ value, label: t(`settings.theme.${value}`) }))} value={mode} onChange={setMode} ariaLabel={t("settings.theme.label")} />;
}
