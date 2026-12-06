import { useAppStore } from "../../store/useAppStore";
import { getVisibleGalleryItems } from "../../lib/galleryShortcuts";
import { isVideoItem } from "../../lib/videoMedia";
import { useI18n } from "../../i18n";
import { createText } from "../../i18n/uiCreate";
import { Button, Card } from "../ui";
import type { GenerateItem } from "../../types";

/** The newest result the library holds that is not a canvas version, or null while it holds none. */
export function useRecentResult(): GenerateItem | null {
  return useAppStore((state) => getVisibleGalleryItems(state.history)[0] ?? null);
}

/**
 * "Pick up your latest result" (flow brief B.3): the create screen shows only a result made or chosen in this session (D1), so a person who
 * comes back finds the newest one offered here instead of an empty screen. Opening it is choosing it (the same as a press on the history strip); it
 * sends nothing.
 */
export function RecentResultCard({ item }: { readonly item: GenerateItem }) {
  const { locale } = useI18n();
  const selectHistory = useAppStore((state) => state.selectHistory);
  const picture = isVideoItem(item) ? null : item.thumb ?? item.url ?? item.image;
  const prompt = item.userPrompt?.trim() || item.prompt?.trim() || "";
  return (
    <Card className="create-recent" data-testid="create-recent-result">
      {picture ? <img className="create-recent__picture" src={picture} alt={createText(locale, "recentImageAlt")} loading="lazy" decoding="async" /> : null}
      <div className="create-recent__text">
        <h2 className="create-recent__title">{createText(locale, "recentTitle")}</h2>
        <p className="create-recent__body">{prompt || createText(locale, "recentBody")}</p>
        <Button variant="primary" size="md" onClick={() => selectHistory(item)}>{createText(locale, "recentAction")}</Button>
      </div>
    </Card>
  );
}
