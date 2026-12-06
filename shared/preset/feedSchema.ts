import { z } from "zod";
import {
  PRESET_BEST_RANKINGS, PRESET_FEED_MAX_IMAGES, PRESET_FEED_SCHEMA, PRESET_FRAMINGS,
  type PresetFeed, type PresetFeedItem,
} from "./feedTypes.js";

/** A thumbnail inside the feed directory: `thumbs/<name>` with a plain name, so nothing can climb out or name a scheme. */
export const THUMB_PATH = /^thumbs\/[A-Za-z0-9_-]{1,64}\.(?:webp|jpg|jpeg|png)$/;
const RelativePathSchema = z.string().regex(THUMB_PATH, "thumbs/<name>.webp");

const PermalinkSchema = z.string().max(300).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /(^|\.)threads\.(?:com|net)$/.test(url.hostname);
  } catch {
    return false;
  }
}, "https Threads address");

const TextSchema = (max: number) => z.string().trim().min(1).max(max);

export const PresetFramingSchema = z.enum(PRESET_FRAMINGS);
export const PresetPeopleSchema = z.number().int().min(1);
export const PresetBestRankingSchema = z.enum(PRESET_BEST_RANKINGS);
export const PresetFeedMetricsSchema = z.object({
  threadsViews: z.number().int().nonnegative().nullable().optional(),
  likes: z.number().int().nonnegative().nullable().optional(),
  generations: z.number().int().nonnegative().nullable().optional(),
}).strict();

export const PresetFeedItemSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  title: TextSchema(120),
  family: TextSchema(64),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  slot: z.string().regex(/^[A-Za-z0-9._-]{1,32}$/),
  publishedAt: z.iso.datetime(),
  cover: RelativePathSchema,
  images: z.array(RelativePathSchema).min(1).max(PRESET_FEED_MAX_IMAGES),
  prompt: TextSchema(20_000),
  aspect: z.string().regex(/^\d{1,2}:\d{1,2}$/).nullable(),
  modelLabel: TextSchema(80),
  source: z.object({ kind: z.literal("threads"), permalink: PermalinkSchema.optional() }).strict(),
  framing: PresetFramingSchema.nullable().optional(),
  people: PresetPeopleSchema.nullable().optional(),
  metrics: PresetFeedMetricsSchema.nullable().optional(),
}).strict().refine((item) => item.images[0] === item.cover, { message: "cover is the first image", path: ["cover"] });

export const PresetFeedSchema = z.object({
  schema: z.literal(PRESET_FEED_SCHEMA),
  feedVersion: z.string().regex(/^[0-9a-f]{16}$/),
  generatedAt: z.iso.datetime(),
  presets: z.array(PresetFeedItemSchema).max(5000),
}).strict().superRefine((feed, context) => {
  const seen = new Set<string>();
  feed.presets.forEach((preset, index) => {
    if (seen.has(preset.id)) context.addIssue({ code: "custom", message: `duplicate id ${preset.id}`, path: ["presets", index, "id"] });
    seen.add(preset.id);
  });
});

export type PresetFeedParse = { readonly ok: true; readonly feed: PresetFeed } | { readonly ok: false; readonly error: string };

/** Validates a parsed `feed.json`; the error names the first problem and where it is. */
export function parsePresetFeed(raw: unknown): PresetFeedParse {
  const parsed = PresetFeedSchema.safeParse(raw);
  if (parsed.success) return { ok: true, feed: parsed.data as PresetFeed };
  const issue = parsed.error.issues[0];
  return { ok: false, error: `${(issue?.path ?? []).join(".") || "feed"}: ${issue?.message ?? "invalid"}` };
}

/** The order the feed keeps: newest published first, the run id breaking a tie. */
export function comparePresets(a: Pick<PresetFeedItem, "publishedAt" | "id">, b: Pick<PresetFeedItem, "publishedAt" | "id">): number {
  if (a.publishedAt !== b.publishedAt) return a.publishedAt < b.publishedAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}
