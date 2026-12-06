import { memo, useCallback, useMemo, useRef, useState } from "react";
import type { PresetBestRanking } from "../../shared/preset/feedTypes";
import { ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import { Icon } from "./icons";
import { useLocale, type TranslationKey } from "./i18n";
import { FadeImage, ShimmerBlock, SpringPressable, ThinkingOrb } from "./motion";
import { Banner, Button, EmptyState, SectionTitle, SegmentedControl } from "./shell";
import { fontSize, radius, space, touchMin, useAppLayout, usePalette } from "./theme";
import { SwipeCardDeck, type DeckCardItem } from "./visuals";
import { useFeedCover, usePrefetchCovers, type usePresetFeed } from "./usePresetFeed";
import type { FeedCard } from "./presetFeedCore";
import {
  bestCards, cardsForTab, categoryOptionsFor, filterCardsByCategory, resolveFeedTab, type FeedCategoryFilter, type FeedTab,
} from "./feedCategories";

type Feed = ReturnType<typeof usePresetFeed>;
const firstPage = 16;

export function FeedCover({ cover, aspectRatio = 0.85 }: { cover: string; aspectRatio?: number; sheen?: boolean }) {
  const palette = usePalette();
  const uri = useFeedCover(cover, true);
  return <View style={[styles.cover, { aspectRatio, backgroundColor: palette.surfaceStrong }]} pointerEvents="none">
    {uri ? <FadeImage source={{ uri }} resizeMode="cover" style={StyleSheet.absoluteFill}
      accessibilityIgnoresInvertColors /> : <Icon name="image" size={28} color={palette.textSecondary} />}
  </View>;
}

function feedCardWidth(columns: number, gridWidth: number): number | "100%" {
  if (columns <= 1) return "100%";
  return Math.max(0, Math.floor((gridWidth - space.md * (columns - 1)) / columns));
}

const StyleCard = memo(function StyleCard({ card, featured, columns, cardWidth, onSelect }: {
  card: FeedCard; featured?: boolean; columns: number; cardWidth: number | "100%"; onSelect: (card: FeedCard) => void;
}) {
  const palette = usePalette();
  const width = columns === 2 && featured ? 152 : cardWidth;
  return <View style={{ width }}>
    <SpringPressable scaleTo={0.985} containerStyle={styles.fullWidth}
      accessibilityRole="button" accessibilityLabel={card.title}
      onPress={() => onSelect(card)}
      style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
      <View style={[styles.cardFrame, { backgroundColor: palette.surfaceStrong, borderColor: palette.border }]}>
        <FeedCover cover={card.cover} />
      </View>
      <Text numberOfLines={2} style={[styles.name, { color: palette.text }]}>{card.title}</Text>
    </SpringPressable>
  </View>;
});

const CATEGORY_KEYS: Record<FeedCategoryFilter, TranslationKey> = {
  all: "feed.cat.all",
  selfie: "feed.cat.selfie",
  beauty_profile: "feed.cat.beauty_profile",
  daily_cafe: "feed.cat.daily_cafe",
  street_daily: "feed.cat.street_daily",
  night_flash: "feed.cat.night_flash",
  travel_outdoor: "feed.cat.travel_outdoor",
  concept_wedding: "feed.cat.concept_wedding",
};

function SkeletonGrid({ cardWidth }: { cardWidth: number | "100%" }) {
  const { t } = useLocale();
  return <View style={styles.skeletonWrap}>
    <ThinkingOrb compact title={t("feed.loadingTitle")} subtitle={t("feed.loadingSub")} />
    <View accessible accessibilityRole="progressbar" accessibilityLabel={t("feed.loadingTitle")} style={styles.grid}>
      {Array.from({ length: 4 }, (_, index) => <ShimmerBlock key={index} style={[styles.skeleton, { width: cardWidth }]} />)}
    </View>
  </View>;
}

const TodayStyles = memo(function TodayStyles({ cards, select, columns, cardWidth }: {
  cards: FeedCard[]; select: (card: FeedCard) => void; columns: number; cardWidth: number | "100%";
}) {
  const { t } = useLocale();
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const fresh = cards.filter((card) => Date.parse(card.publishedAt) >= start.getTime());
  if (!fresh.length) return null;
  const items = fresh.slice(0, 6).map((card) => (
    <StyleCard key={card.id} card={card} columns={columns} cardWidth={cardWidth} featured onSelect={select} />
  ));
  if (columns !== 2) return <>
    <SectionTitle eyebrow="NEW ARRIVALS">{t("feed.today")}</SectionTitle>
    <View style={styles.grid}>{items}</View>
  </>;
  return <>
    <SectionTitle eyebrow="NEW ARRIVALS">{t("feed.today")}</SectionTitle>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.reel}>
      {items}
    </ScrollView>
  </>;
});

const BestStyles = memo(function BestStyles({ cards, select, ranking }: {
  cards: FeedCard[]; select: (card: FeedCard) => void; columns: number; ranking?: PresetBestRanking;
}) {
  const palette = usePalette();
  const { t } = useLocale();
  const best = useMemo(() => bestCards(cards, Date.now(), undefined, ranking), [cards, ranking]);
  const [deckIndex, setDeckIndex] = useState(0);
  const count = best.length;
  const safeIdx = count > 0 ? deckIndex % count : 0;
  const uri0 = useFeedCover(best[safeIdx]?.cover ?? "", count > 0);
  const uri1 = useFeedCover(best[(safeIdx + 1) % Math.max(1, count)]?.cover ?? "", count > 1);
  const uri2 = useFeedCover(best[(safeIdx + 2) % Math.max(1, count)]?.cover ?? "", count > 2);
  if (!count) return null;
  const items: DeckCardItem[] = best.map((card, index) => ({
    id: card.id,
    title: card.title,
    meta: card.publishedAt ? card.publishedAt.slice(0, 10) : "WEEKLY EDIT",
    rank: String(index + 1).padStart(2, "0"),
    imageUri: index === safeIdx ? uri0 : index === (safeIdx + 1) % count ? uri1 : index === (safeIdx + 2) % count ? uri2 : undefined,
  }));
  return <>
    <SectionTitle eyebrow="ATELIER · WEEKLY EDIT">{t("feed.best10")}</SectionTitle>
    <SwipeCardDeck
      items={items}
      actionLabel={t("detail.generate")}
      onStep={setDeckIndex}
      onSelect={(item) => {
        const picked = best.find((card) => card.id === item.id);
        if (picked) select(picked);
      }}
    />
    <Text style={[styles.note, { color: palette.textSecondary }]}>{t("feed.bestNote")}</Text>
  </>;
});

function CategoryChips({ options, value, onChange }: {
  options: ReturnType<typeof categoryOptionsFor>; value: FeedCategoryFilter; onChange: (value: FeedCategoryFilter) => void;
}) {
  const palette = usePalette();
  const { t } = useLocale();
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
    {options.map((option) => {
      const selected = option.value === value;
      const label = t(CATEGORY_KEYS[option.value]);
      return <SpringPressable key={option.value} scaleTo={0.97}
        accessibilityRole="button" accessibilityLabel={label}
        accessibilityState={{ selected }} onPress={() => onChange(option.value)}
        style={[styles.chip, {
          backgroundColor: selected ? palette.accent : palette.surface,
          borderColor: selected ? palette.accent : palette.border,
        }]}>
        <Text style={[styles.chipText, { color: selected ? palette.onAccent : palette.textSecondary }]}>
          {label}
        </Text>
      </SpringPressable>;
    })}
  </ScrollView>;
}

/** The tab, category and page of the feed. The tab starts at the viewer's own sex until they pick one; with no men's looks there is no tab. */
function useFeedView(cards: readonly FeedCard[], viewerSex: FeedTab | null) {
  const [picked, setPicked] = useState<FeedTab | null>(null);
  const [category, setCategory] = useState<FeedCategoryFilter>("all");
  const [visible, setVisible] = useState(firstPage);
  const hasMen = useMemo(() => cards.some((card) => card.subject === "m"), [cards]);
  const tab = resolveFeedTab(hasMen, picked, viewerSex);
  const tabCards = useMemo(() => cardsForTab(cards, tab), [cards, tab]);
  const options = useMemo(() => categoryOptionsFor(tabCards), [tabCards]);
  const active = options.some((option) => option.value === category) ? category : "all";
  const shown = useMemo(() => filterCardsByCategory(tabCards, active), [tabCards, active]);
  const selectCategory = (next: FeedCategoryFilter) => { setCategory(next); setVisible(firstPage); };
  const selectTab = (next: FeedTab) => { setPicked(next); selectCategory("all"); };
  return { hasMen, tab, tabCards, options, category: active, shown, visible, selectTab, selectCategory, more: () => setVisible((count) => count + firstPage) };
}

function FeedTabs({ tab, onChange }: { tab: FeedTab; onChange: (tab: FeedTab) => void }) {
  const { t } = useLocale();
  return <SegmentedControl value={tab} onChange={onChange}
    options={[{ value: "f", label: t("feed.tab.f") }, { value: "m", label: t("feed.tab.m") }]} />;
}

export function StyleFeed({ feed, onSelect: onSelectProp, viewerSex = null }: {
  feed: Feed; onSelect: (card: FeedCard) => void; viewerSex?: FeedTab | null;
}) {
  // Memoised cards keep one callback for the whole mount; the parent passes a new arrow every render.
  const latestSelect = useRef(onSelectProp);
  latestSelect.current = onSelectProp;
  const onSelect = useCallback((card: FeedCard) => latestSelect.current(card), []);
  const layout = useAppLayout();
  const { t } = useLocale();
  const columns = layout.columns;
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const gridWidth = measuredWidth > 0 ? measuredWidth : Math.max(0, layout.contentMaxWidth - space.lg * 2);
  const cardWidth = feedCardWidth(columns, gridWidth);
  const onGridLayout = (event: LayoutChangeEvent) => {
    const next = Math.floor(event.nativeEvent.layout.width);
    if (next > 0) setMeasuredWidth((current) => current === next ? current : next);
  };
  const { status, cards, bestRanking, reload, failure } = feed;
  const view = useFeedView(cards, viewerSex);
  const { shown, visible } = view;
  // One batch ahead: the next page's covers, so "more" finds them on disk.
  const upcoming = useMemo(() => shown.slice(visible, visible + firstPage).map((card) => card.cover), [shown, visible]);
  usePrefetchCovers(upcoming);
  const unavailable = failure === "network" || failure === "timeout";
  if (status === "loading" && !cards.length) return <View onLayout={onGridLayout}><SkeletonGrid cardWidth={cardWidth} /></View>;
  if (!cards.length) {
    return status === "empty"
      ? <EmptyState icon="sparkles" message={t("feed.empty")} />
      : <EmptyState icon="globe" message={unavailable ? t("feed.errorNetwork") : t("feed.error")}
          action={<Button label={t("common.retry")} kind="primary" icon="arrow-clockwise" onPress={reload} />} />;
  }
  return <View style={styles.container} onLayout={onGridLayout}>
    {status === "offline" && <View style={styles.retry}>
      <Banner tone="info" message={unavailable ? t("feed.offline") : t("feed.offlineStale")} />
      <Button label={t("common.retry")} kind="text" icon="arrow-clockwise" onPress={reload} />
    </View>}
    {view.hasMen && <FeedTabs tab={view.tab} onChange={view.selectTab} />}
    <BestStyles cards={view.tabCards} select={onSelect} columns={columns} ranking={bestRanking} />
    <TodayStyles cards={view.tabCards} select={onSelect} columns={columns} cardWidth={cardWidth} />
    <SectionTitle eyebrow="STYLE ARCHIVE">{t("feed.all")}</SectionTitle>
    <CategoryChips options={view.options} value={view.category} onChange={view.selectCategory} />
    <View style={styles.grid}>
      {shown.slice(0, visible).map((card) =>
        <StyleCard key={card.id} card={card} columns={columns} cardWidth={cardWidth} onSelect={onSelect} />)}
    </View>
    {visible < shown.length && <Button label={t("feed.more")} icon="caret-down" onPress={view.more} />}
  </View>;
}

const styles = StyleSheet.create({
  container: { gap: space.lg },
  skeletonWrap: { gap: space.lg },
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-start", gap: space.md },
  reel: { gap: space.md, paddingBottom: space.xs },
  fullWidth: { width: "100%" },
  card: { width: "100%", gap: space.xs },
  cardFrame: { width: "100%", overflow: "hidden", borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth },
  cover: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
  name: {
    fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.35),
    fontWeight: "500", letterSpacing: -0.2, paddingHorizontal: 2, includeFontPadding: false,
  },
  skeleton: { aspectRatio: 0.76, borderRadius: radius.card },
  note: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.4), includeFontPadding: false },
  chips: { flexDirection: "row", gap: space.sm, paddingBottom: space.xs },
  chip: { minHeight: touchMin, justifyContent: "center", paddingHorizontal: space.md, borderRadius: radius.pill, borderWidth: 1 },
  chipText: {
    fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.3),
    fontWeight: "600", letterSpacing: 0.3, textAlign: "center", includeFontPadding: false,
  },
  retry: { gap: space.xs },
});
