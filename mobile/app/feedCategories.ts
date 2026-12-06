import { bestPresetsForDate, categoryForPreset, resolveBestRanking } from "../../lib/presetFeed/curation";
import { enrollmentBodySex, enrollmentBodyTypeSchema } from "../../shared/cloud/enrollment";
import { PRESET_FEED_CATEGORIES, type PresetBestRanking, type PresetFeedGroup, type PresetFeedMetrics } from "../../shared/preset/feedTypes";
import type { FeedCard } from "./presetFeedCore";

export type FeedCategoryFilter = "all" | PresetFeedGroup;

const LABELS: Record<PresetFeedGroup, string> = {
  selfie: "셀카 · 거울샷",
  beauty_profile: "뷰티 · 프로필",
  daily_cafe: "일상 · 카페",
  street_daily: "스트릿 · 코디",
  night_flash: "밤 · 플래시",
  travel_outdoor: "여행 · 야외",
  concept_wedding: "웨딩 · 컨셉",
};

export const FEED_CATEGORY_OPTIONS: ReadonlyArray<{ value: FeedCategoryFilter; label: string }> = [
  { value: "all", label: "전체" },
  ...PRESET_FEED_CATEGORIES.map((value) => ({ value, label: LABELS[value] })),
];

/** The cards of one category in the feed's order; "all" keeps every card. */
export function filterCardsByCategory(cards: readonly FeedCard[], filter: FeedCategoryFilter): FeedCard[] {
  return filter === "all" ? [...cards] : cards.filter((card) => categoryForPreset(card) === filter);
}

function pickMaxMetric(a: number | null | undefined, b: number | null | undefined): number | undefined {
  const va = typeof a === "number" && Number.isFinite(a) && a >= 0 ? a : undefined;
  const vb = typeof b === "number" && Number.isFinite(b) && b >= 0 ? b : undefined;
  if (va === undefined) return vb;
  if (vb === undefined) return va;
  return Math.max(va, vb);
}

/** Merges server-side live preset stats into parsed feed cards without letting 0 clobber feed metrics. */
export function mergeCardMetrics(
  cards: readonly FeedCard[],
  stats?: Readonly<Record<string, PresetFeedMetrics>> | null,
): FeedCard[] {
  if (!stats) return [...cards];
  return cards.map((card) => {
    const live = stats[card.id];
    if (!live) return card;
    const threadsViews = pickMaxMetric(card.metrics?.threadsViews, live.threadsViews);
    const likes = pickMaxMetric(card.metrics?.likes, live.likes);
    const generations = pickMaxMetric(card.metrics?.generations, live.generations);
    const merged: PresetFeedMetrics = {
      ...(threadsViews !== undefined && threadsViews > 0 ? { threadsViews } : {}),
      ...(likes !== undefined && likes > 0 ? { likes } : {}),
      ...(generations !== undefined && generations > 0 ? { generations } : {}),
    };
    return Object.keys(merged).length > 0 ? { ...card, metrics: merged } : card;
  });
}

/** This week's Best 10: Threads views by default; switchable via EXPO_PUBLIC_HEITUZ_BEST_RANKING or server ranking. */
export function bestCards(
  cards: readonly FeedCard[],
  nowMs: number,
  strategy?: PresetBestRanking,
  serverRanking?: PresetBestRanking,
): FeedCard[] {
  const envRanking = process.env.EXPO_PUBLIC_HEITUZ_BEST_RANKING;
  const trimmed = envRanking?.trim();
  const active = strategy ?? (trimmed ? resolveBestRanking(trimmed) : resolveBestRanking(serverRanking));
  return bestPresetsForDate(cards, nowMs, active);
}

/** The two tabs of the feed: women's and men's looks. */
export type FeedTab = "f" | "m";

/** The cards of one tab in the feed's order. A look with more than one person ('group') shows in both tabs. */
export function cardsForTab(cards: readonly FeedCard[], tab: FeedTab): FeedCard[] {
  return cards.filter((card) => card.subject === tab || card.subject === "group");
}

/** "All" plus only the categories that have at least one of these cards, in the usual order. */
export function categoryOptionsFor(cards: readonly FeedCard[]): ReadonlyArray<{ value: FeedCategoryFilter; label: string }> {
  const present = new Set(cards.map((card) => categoryForPreset(card)));
  return FEED_CATEGORY_OPTIONS.filter((option) => option.value === "all" || present.has(option.value));
}

/** 사용자 성별: 새 체형 키(f_*, m_*)면 그 성별, 옛 키나 값 없음이면 null. */
export function viewerSexOf(build: unknown): FeedTab | null {
  const parsed = enrollmentBodyTypeSchema.safeParse(build);
  return parsed.success ? enrollmentBodySex(parsed.data) : null;
}

/** 보이는 탭: 남자 카드가 없으면 탭 자체가 없어 여자 고정, 있으면 고른 탭, 사용자 성별, 여자 순이다. */
export function resolveFeedTab(hasMen: boolean, picked: FeedTab | null, viewerSex: FeedTab | null): FeedTab {
  return hasMen ? picked ?? viewerSex ?? "f" : "f";
}
