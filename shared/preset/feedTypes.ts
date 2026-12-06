/**
 * The preset feed: the styles the app offers, produced outside the app (today from the Threads daily
 * automation) and read by the app as a directory (`feed.json` plus thumbnails). Types and constants only, so the renderer can take
 * this file without the schema (`feedSchema.ts` imports zod, which stays out of the renderer bundle).
 */

export const PRESET_FEED_SCHEMA = "imggen2.presetFeed.v1" as const;

/** How many presets the home screen shows. */
export const PRESET_FEED_HOME_COUNT = 8;
/** Thumbnails per preset (the published carousel has four images). */
export const PRESET_FEED_MAX_IMAGES = 4;
/** Shorter edge of an exported thumbnail, in pixels (the cards crop a centered square, so this is the sharp side). */
export const PRESET_FEED_THUMB_EDGE = 512;
/** Page size of the list route: the default, and the most a request may ask for. */
export const PRESET_FEED_PAGE_DEFAULT = 24;
export const PRESET_FEED_PAGE_MAX = 60;

export const PRESET_FRAMINGS = ["portrait", "upper", "full"] as const;
export type PresetFraming = (typeof PRESET_FRAMINGS)[number];

export const PRESET_BEST_RANKINGS = ["threads_views", "likes", "generations", "engagement", "curated"] as const;
export type PresetBestRanking = (typeof PRESET_BEST_RANKINGS)[number];

export interface PresetFeedMetrics {
  readonly threadsViews?: number | null | undefined;
  readonly likes?: number | null | undefined;
  readonly generations?: number | null | undefined;
}

/** Where a preset was published. `permalink` is the address of the public post, when the source has one. */
export interface PresetFeedOrigin {
  readonly kind: "threads";
  readonly permalink?: string;
}

export interface PresetFeedItem {
  /** The run it came from, e.g. `2026-10-13-lunch`. */
  readonly id: string;
  readonly title: string;
  /** The kind of picture, as the automation names it (`coastal vacation portrait`). */
  readonly family: string;
  /** `YYYY-MM-DD`. */
  readonly date: string;
  /** Which post of the day (`lunch`, `dinner`, or a special run's name). */
  readonly slot: string;
  /** When it was published, ISO 8601; newest first is by this, then by `id`. */
  readonly publishedAt: string;
  /** Relative path of the cover thumbnail inside the feed directory; the first of `images`. */
  readonly cover: string;
  /** Relative paths of up to `PRESET_FEED_MAX_IMAGES` thumbnails, in the order they were published. */
  readonly images: readonly string[];
  /** The style part of the published prompt (`shared/preset/stylePrompt.ts`). */
  readonly prompt: string;
  /** `W:H` of the pictures, when the source names one. */
  readonly aspect: string | null;
  /** The model the pictures were made with, as the source names it. */
  readonly modelLabel: string;
  readonly source: PresetFeedOrigin;
  /** Composition framing tag (`SV-30`), omitted or null when untagged. */
  readonly framing?: PresetFraming | null | undefined;
  /** Number of people in the composition (`SV-30`), omitted or null when untagged. */
  readonly people?: number | null | undefined;
  /** Optional engagement metrics used for Weekly Top 10 ranking (Threads views now; likes/generations at launch). */
  readonly metrics?: PresetFeedMetrics | null | undefined;
}

export interface PresetFeed {
  readonly schema: typeof PRESET_FEED_SCHEMA;
  /** Digest of `presets`: changes exactly when the content does, so a reader can tell a new feed from the one it has. */
  readonly feedVersion: string;
  /** When the newest preset was published (not when the file was written), so the same input gives the same file. */
  readonly generatedAt: string;
  /** Newest first. */
  readonly presets: readonly PresetFeedItem[];
}

/** A preset as the list route answers it: `cover` and `images` are addresses the renderer can load, not paths in the feed directory. */
export const PRESET_FEED_CATEGORIES = [
  "selfie", "beauty_profile", "daily_cafe", "street_daily", "night_flash", "travel_outdoor", "concept_wedding",
] as const;
export type PresetFeedGroup = (typeof PRESET_FEED_CATEGORIES)[number];
/** The filter value for the weekly Best 10 (not a category: it picks from all of them). */
export const PRESET_FEED_BEST = "best";
export type PresetFeedItemView = PresetFeedItem & { readonly group?: PresetFeedGroup };

export interface PresetFeedFamily {
  readonly family: string;
  readonly count: number;
}

/** `GET /api/presets/feed` */
export interface PresetFeedPage {
  readonly ok: true;
  /** `none` when no feed is set up; `invalid` when there is one that cannot be read. The app has no styles to show in both cases. */
  readonly status: "ready" | "none" | "invalid";
  readonly feedVersion: string | null;
  readonly generatedAt: string | null;
  /** Presets matching the filters, over all pages. */
  readonly total: number;
  readonly families: readonly PresetFeedFamily[];
  /** Curated groups for the UI; original families remain available to existing consumers. */
  readonly groups?: readonly PresetFeedFamily[];
  readonly presets: readonly PresetFeedItemView[];
  /** Pass as `cursor` for the next page; null on the last one. */
  readonly nextCursor: string | null;
}
