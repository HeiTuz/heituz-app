import { Select } from "./controls/Select";
import { useAppStore } from "../store/useAppStore";
import { useI18n, SUPPORTED_LOCALES, type Locale } from "../i18n";

const LABEL: Record<Locale, string> = {
  ko: "KO",
  en: "EN",
  "zh-Hant": "正體",
  "zh-Hans": "简体",
};

export function LanguageToggle() {
  const { t, locale } = useI18n();
  const setLocale = useAppStore((s) => s.setLocale);

  return <Select items={SUPPORTED_LOCALES.map(value => ({ value, label: LABEL[value], title: t(`language.${value}`) }))} value={locale} onChange={setLocale} ariaLabel={t("language.label")} />;
}
