import type express from 'express';
import { z } from 'zod';
import { resolveBestRanking } from '../lib/presetFeed/curation.js';
import type { PresetBestRanking, PresetFeedMetrics } from '../shared/preset/feedTypes.js';
import { bearer } from './app.js';
import type { CloudAuth } from './auth.js';
import type { CloudStore } from './store.js';

export const PRESET_STATS_SCOPE = 'preset-stats';
export const PRESET_LIKE_SCOPE = 'preset-like';

const presetStatsSchema = z.object({
  presetId: z.string().min(1),
  threadsViews: z.number().int().nonnegative(),
  likes: z.number().int().nonnegative(),
  generations: z.number().int().nonnegative(),
  updatedAt: z.number(),
}).strict();
export type PresetStatsRecord = z.infer<typeof presetStatsSchema>;

const presetLikeSchema = z.object({
  presetId: z.string().min(1),
  accountId: z.string().min(1),
  at: z.number(),
}).strict();

const likeBodySchema = z.object({ liked: z.boolean() }).strict();
const presetIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

function readStats(store: CloudStore, presetId: string, nowMs: number): PresetStatsRecord {
  return store.get(PRESET_STATS_SCOPE, presetId, presetStatsSchema)
    ?? { presetId, threadsViews: 0, likes: 0, generations: 0, updatedAt: nowMs };
}

export function recordPresetGeneration(store: CloudStore, rawPresetId: string, nowMs = Date.now()): PresetStatsRecord {
  const presetId = presetIdSchema.parse(rawPresetId);
  return store.transaction(() => {
    const prev = readStats(store, presetId, nowMs);
    const next: PresetStatsRecord = { ...prev, generations: prev.generations + 1, updatedAt: nowMs };
    store.put(PRESET_STATS_SCOPE, presetId, next);
    return next;
  });
}

export function togglePresetLike(
  store: CloudStore,
  rawPresetId: string,
  accountId: string,
  liked: boolean,
  nowMs = Date.now(),
): PresetStatsRecord & { readonly liked: boolean } {
  const presetId = presetIdSchema.parse(rawPresetId);
  const likeKey = `${presetId}:${accountId}`;
  return store.transaction(() => {
    const existing = store.get(PRESET_LIKE_SCOPE, likeKey, presetLikeSchema);
    const prev = readStats(store, presetId, nowMs);
    let likes = prev.likes;
    if (liked && !existing) {
      store.put(PRESET_LIKE_SCOPE, likeKey, { presetId, accountId, at: nowMs });
      likes += 1;
    } else if (!liked && existing) {
      store.remove(PRESET_LIKE_SCOPE, likeKey);
      likes = Math.max(0, likes - 1);
    }
    const next: PresetStatsRecord = { ...prev, likes, updatedAt: nowMs };
    store.put(PRESET_STATS_SCOPE, presetId, next);
    return { ...next, liked };
  });
}

export function setThreadsViews(
  store: CloudStore,
  viewsByPresetId: Readonly<Record<string, number>>,
  nowMs = Date.now(),
): number {
  return store.transaction(() => {
    let updated = 0;
    for (const [rawId, views] of Object.entries(viewsByPresetId)) {
      const presetId = presetIdSchema.parse(rawId);
      const count = z.number().int().nonnegative().parse(views);
      const prev = readStats(store, presetId, nowMs);
      store.put(PRESET_STATS_SCOPE, presetId, { ...prev, threadsViews: count, updatedAt: nowMs });
      updated += 1;
    }
    return updated;
  });
}

export function getPresetStatsMap(store: CloudStore): Record<string, PresetFeedMetrics> {
  const map: Record<string, PresetFeedMetrics> = {};
  for (const row of store.list(PRESET_STATS_SCOPE, presetStatsSchema)) {
    map[row.presetId] = { threadsViews: row.threadsViews, likes: row.likes, generations: row.generations };
  }
  return map;
}

export function mountPresetMetricsRoutes(
  app: express.Express,
  auth: CloudAuth,
  store: CloudStore,
  options: { readonly bestRanking?: PresetBestRanking | undefined; readonly now?: (() => number) | undefined } = {},
): void {
  const now = options.now ?? Date.now;
  const ranking = options.bestRanking ?? resolveBestRanking(undefined);

  app.get('/v1/presets/stats', (_req, res) => {
    res.json({ ranking, stats: getPresetStatsMap(store) });
  });

  app.post('/v1/presets/:id/like', (req, res) => {
    const accountId = auth.account(bearer(req.headers.authorization));
    const { liked } = likeBodySchema.parse(req.body);
    res.json(togglePresetLike(store, req.params.id, accountId, liked, now()));
  });
}
