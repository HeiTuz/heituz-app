import { comparePresets } from "../../shared/preset/feedSchema.js";
import { bestPresetsForDate, categoryForPreset, curateFeed, DEFAULT_BEST_RANKING } from "./curation.js";
import {
  PRESET_FEED_BEST, PRESET_FEED_PAGE_DEFAULT, PRESET_FEED_PAGE_MAX,
  type PresetBestRanking, type PresetFeed, type PresetFeedFamily, type PresetFeedItem, type PresetFeedItemView,
} from "../../shared/preset/feedTypes.js";

/** What `GET /api/presets/feed` takes: a page of the newest presets, narrowed by family and by words in the title, family or prompt. */
export interface FeedQuery {
  readonly limit: number;
  readonly cursor: { readonly publishedAt: string; readonly id: string } | null;
  readonly family: string | null;
  readonly words: readonly string[];
}

export type FeedQueryParse = { readonly ok: true; readonly query: FeedQuery } | { readonly ok: false; readonly message: string };

const MAX_TEXT = 100;

const one = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

export function encodeCursor(item: Pick<PresetFeedItem, "publishedAt" | "id">): string {
  return Buffer.from(`${item.publishedAt}|${item.id}`, "utf8").toString("base64url");
}

function decodeCursor(raw: string): FeedQuery["cursor"] {
  const [publishedAt, id, extra] = Buffer.from(raw, "base64url").toString("utf8").split("|");
  return publishedAt && id && extra === undefined && !Number.isNaN(Date.parse(publishedAt)) ? { publishedAt, id } : null;
}

export function parseFeedQuery(raw: Record<string, unknown>): FeedQueryParse {
  const limitText = one(raw.limit);
  const limit = limitText === undefined ? PRESET_FEED_PAGE_DEFAULT : Number(limitText);
  if (!Number.isInteger(limit) || limit < 1 || limit > PRESET_FEED_PAGE_MAX) return { ok: false, message: `limit must be 1..${PRESET_FEED_PAGE_MAX}` };
  const cursorText = one(raw.cursor);
  const cursor = cursorText ? decodeCursor(cursorText.slice(0, 200)) : null;
  if (cursorText && !cursor) return { ok: false, message: "cursor is not one this feed gave" };
  const family = one(raw.family)?.trim().slice(0, MAX_TEXT) || null;
  const words = (one(raw.q) ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8).map((word) => word.slice(0, MAX_TEXT));
  return { ok: true, query: { limit, cursor, family, words } };
}

/** `best` is the week's Best 10; any other value is a category or one original family. */
function matches(item: PresetFeedItem, query: FeedQuery, best: ReadonlySet<string>): boolean {
  if (query.family === PRESET_FEED_BEST) {
    if (!best.has(item.id)) return false;
  } else if (query.family !== null && item.family !== query.family && categoryForPreset(item) !== query.family) return false;
  if (query.words.length === 0) return true;
  const haystack = `${item.title}\n${item.family}\n${item.prompt}`.toLowerCase();
  return query.words.every((word) => haystack.includes(word));
}

/** The families of the whole feed with how many presets each holds, the largest first. */
export function familiesOf(presets: readonly PresetFeedItem[]): PresetFeedFamily[] {
  const counts = new Map<string, number>();
  for (const preset of presets) counts.set(preset.family, (counts.get(preset.family) ?? 0) + 1);
  return [...counts].map(([family, count]) => ({ family, count })).sort((a, b) => b.count - a.count || a.family.localeCompare(b.family));
}

export interface FeedSlice {
  readonly total: number;
  readonly presets: readonly PresetFeedItemView[];
  readonly nextCursor: string | null;
}

/** One page of the feed (already newest first); `address` turns a thumbnail path into the address the renderer loads. */
export function sliceFeed(
  feed: PresetFeed,
  query: FeedQuery,
  address: (path: string) => string,
  nowMs: number = Date.now(),
  strategy: PresetBestRanking = DEFAULT_BEST_RANKING,
): FeedSlice {
  const curated = curateFeed(feed).presets;
  const best = new Set(bestPresetsForDate(curated, nowMs, strategy).map((item) => item.id));
  const found = curated.filter((item) => matches(item, query, best));
  const { cursor } = query;
  const after = cursor === null ? found : found.filter((item) => comparePresets(item, cursor) > 0);
  const page = after.slice(0, query.limit);
  const last = page[page.length - 1];
  const more = after.length > page.length && last !== undefined;
  const view = page.map((item): PresetFeedItemView => ({ ...item, group: categoryForPreset(item), cover: address(item.cover), images: item.images.map(address) }));
  return { total: found.length, presets: view, nextCursor: more ? encodeCursor(last) : null };
}
