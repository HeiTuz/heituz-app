import { useI18n } from "../../i18n";
import type { GenerateItem } from "../../types";

/** What a photo is called on the photo-edit screen: the words it was made from (60 characters at most), or "untitled result". */
export function usePhotoLabel(): (item: GenerateItem) => string {
  const { t } = useI18n();
  const untitled = t("home.untitledResult");
  return (item) => (item.userPrompt?.trim() || item.prompt?.trim() || untitled).slice(0, 60);
}
