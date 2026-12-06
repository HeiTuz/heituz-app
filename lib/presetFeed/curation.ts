import { comparePresets } from "../../shared/preset/feedSchema.js";
import {
  PRESET_BEST_RANKINGS, PRESET_FEED_BEST, PRESET_FEED_CATEGORIES,
  type PresetBestRanking, type PresetFeed, type PresetFeedFamily, type PresetFeedGroup, type PresetFeedItem,
} from "../../shared/preset/feedTypes.js";
import { CATEGORY_RUNS } from "./categoryMap.js";

/** App-side policy, reapplied whenever the daily feed is read. */
export const FEED_CURATION = {
  exclude: [
    "2026-10-02-dinner", "2026-10-03-dinner", "2026-10-03-lunch",
    "2026-10-04-lunch", "2026-10-04-dinner", "2026-10-05-dinner",
    "2026-10-05-lunch", "2026-10-06-dinner", "2026-10-07-dinner",
    "2026-10-07-lunch", "2026-10-08-dinner", "2026-10-08-lunch",
    "2026-10-28-lunchclaude",
  ],
  /** Three weekly batches of ten; one batch is the Best 10, and the batch changes every week (Monday 00:00 KST). */
  best: [
    [
      "2026-11-29-morning", "2026-11-27-lunch", "2026-11-26-dinner", "2026-11-26-morning", "2026-11-24-lunch",
      "2026-11-19-dinner", "2026-11-08-dinner", "2026-11-22-lunch", "2026-11-20-lunch", "2026-11-14-lunch",
    ],
    [
      "2026-11-27-dinner", "2026-11-16-morning", "2026-11-19-morning", "2026-11-12-lunch", "2026-11-21-lunch",
      "2026-11-15-morning", "2026-11-23-lunch", "2026-10-30-night", "2026-11-07-night", "2026-11-23-dinner",
    ],
    [
      "2026-10-23-bwwistfulfinal", "2026-10-19-lunch", "2026-11-18-dinner", "2026-10-31-lunch", "2026-11-11-dinner",
      "2026-10-13-lunch", "2026-11-21-morning", "2026-10-18-beauty", "2026-11-21-dinner", "2026-10-30-dinner",
    ],
  ],
} as const;

const excluded: ReadonlySet<string> = new Set(FEED_CURATION.exclude);
const runCategories = new Map<string, PresetFeedGroup>(
  PRESET_FEED_CATEGORIES.flatMap((category) => CATEGORY_RUNS[category].map((id): [string, PresetFeedGroup] => [id, category])),
);

/** The category of a run the table does not list: by words in its family, else spread by a digest of the id (the same id always lands in the same place). */
function fallbackCategory(item: Pick<PresetFeedItem, "id" | "family">): PresetFeedGroup {
  const text = item.family.toLowerCase();
  if (/selfie|mirror/.test(text)) return "selfie";
  if (/wedding|concept|editorial|hanbok/.test(text)) return "concept_wedding";
  if (/night|flash|neon|party|concert/.test(text)) return "night_flash";
  if (/travel|vacation|coastal|sport|outdoor/.test(text)) return "travel_outdoor";
  if (/beauty|profile|close-up|portrait/.test(text)) return "beauty_profile";
  if (/cafe|window|home/.test(text)) return "daily_cafe";
  if (/street|snap/.test(text)) return "street_daily";
  let digest = 0;
  for (const char of item.id) digest = (digest * 31 + char.charCodeAt(0)) >>> 0;
  return PRESET_FEED_CATEGORIES[digest % PRESET_FEED_CATEGORIES.length]!;
}

/** The curated category shown in the app: the audit's table first, a rule by family for a run that is not in it. */
export function categoryForPreset(item: Pick<PresetFeedItem, "id" | "family">): PresetFeedGroup {
  return runCategories.get(item.id) ?? fallbackCategory(item);
}

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
/** 1970-01-05 was the first Monday: KST weeks run Monday 00:00 to the next Monday 00:00. */
const FIRST_MONDAY_MS = 4 * DAY_MS;

/** Which batch of the Best 10 is on: the KST week number modulo the number of batches. */
export function bestBatchIndex(nowMs: number): number {
  const week = Math.floor((nowMs + KST_OFFSET_MS - FIRST_MONDAY_MS) / (7 * DAY_MS));
  const count = FEED_CURATION.best.length;
  return ((week % count) + count) % count;
}

export const DEFAULT_BEST_RANKING: PresetBestRanking = "threads_views";
export const BEST_TOP_COUNT = 10;

export function resolveBestRanking(raw?: string | null): PresetBestRanking {
  const trimmed = raw?.trim();
  return PRESET_BEST_RANKINGS.find((value) => value === trimmed) ?? DEFAULT_BEST_RANKING;
}

export function rankScore(
  item: Pick<PresetFeedItem, "metrics">,
  strategy: PresetBestRanking = DEFAULT_BEST_RANKING,
): number {
  const m = item.metrics;
  if (!m) return 0;
  if (strategy === "threads_views") return m.threadsViews ?? 0;
  if (strategy === "likes") return m.likes ?? 0;
  if (strategy === "generations") return m.generations ?? 0;
  if (strategy === "engagement") return (m.likes ?? 0) * 2 + (m.generations ?? 0) * 3;
  return 0;
}

function compareByRanking(
  a: Pick<PresetFeedItem, "id" | "publishedAt" | "metrics">,
  b: Pick<PresetFeedItem, "id" | "publishedAt" | "metrics">,
  strategy: PresetBestRanking,
): number {
  const diff = rankScore(b, strategy) - rankScore(a, strategy);
  if (diff !== 0) return diff;
  const fallback = (b.metrics?.threadsViews ?? 0) - (a.metrics?.threadsViews ?? 0);
  if (fallback !== 0) return fallback;
  return comparePresets(a, b);
}

function padBestPresets<T extends Pick<PresetFeedItem, "id">>(
  picked: T[],
  items: readonly T[],
  nowMs: number,
): T[] {
  const seen = new Set(picked.map((item) => item.id));
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const id of FEED_CURATION.best[bestBatchIndex(nowMs)] ?? []) {
    if (picked.length >= BEST_TOP_COUNT) break;
    const candidate = !seen.has(id) ? byId.get(id) : undefined;
    if (candidate) {
      picked.push(candidate);
      seen.add(id);
    }
  }
  for (const item of items) {
    if (picked.length >= BEST_TOP_COUNT) break;
    if (!seen.has(item.id)) {
      picked.push(item);
      seen.add(item.id);
    }
  }
  return picked;
}

/**
 * Weekly Top 10: ranks by `strategy` (default: Threads views; switchable to likes/generations/engagement at launch).
 * Pads partial scored lists from `FEED_CURATION.best[bestBatchIndex(nowMs)]` and remaining items up to `BEST_TOP_COUNT`.
 * Falls back to `FEED_CURATION.best[bestBatchIndex(nowMs)]` when no items carry positive metrics for that strategy.
 */
export function bestPresetsForDate<T extends Pick<PresetFeedItem, "id"> & Partial<Pick<PresetFeedItem, "publishedAt" | "metrics">>>(
  items: readonly T[],
  nowMs: number,
  strategy: PresetBestRanking = DEFAULT_BEST_RANKING,
): T[] {
  if (strategy !== "curated") {
    const scored = items.filter((item) => rankScore(item, strategy) > 0);
    if (scored.length > 0) {
      const sorted = [...scored].sort((a, b) => compareByRanking(
        { id: a.id, publishedAt: a.publishedAt ?? "", metrics: a.metrics },
        { id: b.id, publishedAt: b.publishedAt ?? "", metrics: b.metrics },
        strategy,
      )).slice(0, BEST_TOP_COUNT);
      return sorted.length < BEST_TOP_COUNT ? padBestPresets(sorted, items, nowMs) : sorted;
    }
  }
  const byId = new Map(items.map((item) => [item.id, item]));
  return (FEED_CURATION.best[bestBatchIndex(nowMs)] ?? []).flatMap((id) => byId.get(id) ?? []);
}

/** Exclude first, then keep the first exact title in the feed's normal newest-first order. */
export function curateFeed(feed: PresetFeed): PresetFeed {
  const titles = new Set<string>();
  const presets = [...feed.presets].sort(comparePresets).filter((item) => {
    if (excluded.has(item.id) || titles.has(item.title)) return false;
    titles.add(item.title);
    return true;
  });
  return { ...feed, presets };
}

export function groupsOf(
  presets: readonly PresetFeedItem[],
  nowMs: number = Date.now(),
  strategy: PresetBestRanking = DEFAULT_BEST_RANKING,
): PresetFeedFamily[] {
  const counts = new Map<PresetFeedGroup, number>();
  for (const item of presets) {
    const group = categoryForPreset(item);
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  const best = bestPresetsForDate(presets, nowMs, strategy).length;
  return [
    ...(best > 0 ? [{ family: PRESET_FEED_BEST, count: best }] : []),
    ...PRESET_FEED_CATEGORIES.filter((category) => counts.has(category)).map((category) => ({ family: category, count: counts.get(category)! })),
  ];
}
