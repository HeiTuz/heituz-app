import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { deleteAccount } from '../cloud/accountDeletion.ts';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { createEnrollmentService } from '../cloud/enrollment.ts';
import { saveEnrollmentSheet } from '../cloud/enrollmentStore.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { mountMemberRoutes } from '../cloud/members.ts';
import {
  getPresetStatsMap,
  mountPresetMetricsRoutes,
  PRESET_LIKE_SCOPE,
  recordPresetGeneration,
  setThreadsViews,
} from '../cloud/presetMetrics.ts';
import { CloudQuotes } from '../cloud/quotes.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { CloudWorker } from '../cloud/worker.ts';
import {
  bestBatchIndex,
  bestPresetsForDate,
  DEFAULT_BEST_RANKING,
  FEED_CURATION,
  groupsOf,
  resolveBestRanking,
} from '../lib/presetFeed/curation.ts';
import { exportThreadsFeed } from '../lib/presetFeed/exportThreads.ts';
import { sliceFeed } from '../lib/presetFeed/feedQuery.ts';
import {
  FACE_SHEET_TEMPLATE_ID,
  FACE_SHEET_TEMPLATE_VERSION,
  STYLE_WITH_SHEET_TEMPLATE_ID,
} from '../shared/cloud/enrollment.ts';
import { parsePresetFeed } from '../shared/preset/feedSchema.ts';
import { PRESET_FEED_SCHEMA, type PresetFeed } from '../shared/preset/feedTypes.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';
import { cloudInput, cloudJobsFixture, cloudPng } from './_cloudJobsFixture.ts';
import { writeRun } from './_presetFeedFixture.ts';

function sampleItem(id: string, metrics?: { threadsViews?: number; likes?: number; generations?: number }) {
  return {
    id,
    title: id,
    family: 'selfie',
    date: '2026-12-01',
    slot: 'lunch',
    publishedAt: '2026-12-01T03:00:00.000Z',
    cover: 'thumbs/a.webp',
    images: ['thumbs/a.webp'],
    prompt: 'studio portrait',
    aspect: '3:4',
    modelLabel: 'Seedream',
    source: { kind: 'threads' as const },
    ...(metrics ? { metrics } : {}),
  };
}

test('Weekly Top 10 defaults to threads_views and supports switching to likes, generations, engagement, and curated', () => {
  assert.equal(DEFAULT_BEST_RANKING, 'threads_views');
  assert.equal(resolveBestRanking(undefined), 'threads_views');
  assert.equal(resolveBestRanking('likes'), 'likes');
  assert.equal(resolveBestRanking('unknown'), 'threads_views');

  const items = Array.from({ length: 12 }, (_, i) => sampleItem(`run-${i + 1}`, {
    threadsViews: (i + 1) * 100,
    likes: 100 - i * 5,
    generations: i % 2 === 0 ? 50 + i : 10,
  }));
  const nowMs = Date.UTC(2026, 11, 3, 12, 0, 0);

  // 1. Default threads_views: top 10 highest views (run-12 down to run-3)
  const byViews = bestPresetsForDate(items, nowMs).map(x => x.id);
  assert.equal(byViews.length, 10);
  assert.equal(byViews[0], 'run-12');
  assert.equal(byViews[9], 'run-3');

  // 2. Likes ranking: run-1 has 100 likes
  const byLikes = bestPresetsForDate(items, nowMs, 'likes').map(x => x.id);
  assert.equal(byLikes[0], 'run-1');

  // 3. Generations ranking: run-11 (index 10, even) has 60 generations
  const byGens = bestPresetsForDate(items, nowMs, 'generations').map(x => x.id);
  assert.equal(byGens[0], 'run-11');

  // 4. Weighted engagement (likes * 2 + generations * 3)
  const byEngagement = bestPresetsForDate(items, nowMs, 'engagement').map(x => x.id);
  assert.equal(byEngagement[0], 'run-1'); // 100*2 + 50*3 = 350

  // 5. Fallback to FEED_CURATION.best when no metrics are present
  const noMetrics = FEED_CURATION.best.flat().map(id => sampleItem(id));
  const fallback = bestPresetsForDate(noMetrics, nowMs, 'threads_views');
  assert.equal(fallback.length, 10);
});

test('PresetFeedSchema validates metrics and rejects negative counts', () => {
  const valid = parsePresetFeed({
    schema: PRESET_FEED_SCHEMA,
    feedVersion: '0123456789abcdef',
    generatedAt: '2026-12-03T00:00:00.000Z',
    presets: [sampleItem('2026-12-01-lunch', { threadsViews: 4200, likes: 12, generations: 5 })],
  });
  assert.equal(valid.ok, true);

  const invalid = parsePresetFeed({
    schema: PRESET_FEED_SCHEMA,
    feedVersion: '0123456789abcdef',
    generatedAt: '2026-12-03T00:00:00.000Z',
    presets: [sampleItem('2026-12-01-lunch', { threadsViews: -1 })],
  });
  assert.equal(invalid.ok, false);
});

test('Cloud preset stats routes track likes idempotently, generations, and Threads views', async (t) => {
  const idp = await fakeIdp(Date.now);
  t.after(() => idp.close());
  const db = new Database(':memory:');
  const store = createCloudStore(db);
  const auth = createCloudAuth(store, idp.config, Date.now);
  const wallet = createWallet(store, { compensationTtlMs: 86400_000 });
  const app = createCloudApp(auth, inner => {
    mountMemberRoutes(inner, auth, store, wallet);
    mountPresetMetricsRoutes(inner, auth, store, { bestRanking: 'threads_views' });
  });
  const server = await listenCloud(app);
  t.after(async () => { await server.close(); db.close(); });

  const reg = await (await fetch(`${server.base}/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'like@example.com', password: 'password123', displayName: '테스터' }),
  })).json() as { token: string; accountId: string };

  setThreadsViews(store, { 'style-1': 9800 });
  recordPresetGeneration(store, 'style-1');

  const like1 = await (await fetch(`${server.base}/v1/presets/style-1/like`, {
    method: 'POST', headers: { authorization: `Bearer ${reg.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ liked: true }),
  })).json() as { likes: number; generations: number; threadsViews: number };
  assert.deepEqual({ likes: like1.likes, generations: like1.generations, threadsViews: like1.threadsViews }, {
    likes: 1, generations: 1, threadsViews: 9800,
  });

  // Duplicate like is idempotent
  const likeDup = await (await fetch(`${server.base}/v1/presets/style-1/like`, {
    method: 'POST', headers: { authorization: `Bearer ${reg.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ liked: true }),
  })).json() as { likes: number };
  assert.equal(likeDup.likes, 1);

  const stats = await (await fetch(`${server.base}/v1/presets/stats`)).json() as {
    ranking: string;
    stats: Record<string, { threadsViews: number; likes: number; generations: number }>;
  };
  assert.equal(stats.ranking, 'threads_views');
  assert.deepEqual(stats.stats['style-1'], { threadsViews: 9800, likes: 1, generations: 1 });

  await deleteAccount(store, reg.accountId);
  assert.equal(store.listIds(PRESET_LIKE_SCOPE).length, 0);
});

test('bestPresetsForDate pads partial scored sets to 10 via curated batch and remaining items, and strategy threads through groupsOf/sliceFeed', () => {
  const nowMs = Date.UTC(2026, 11, 3, 12, 0, 0);
  const batch = FEED_CURATION.best[bestBatchIndex(nowMs)]!;
  const items = [
    sampleItem(batch[0]!, { threadsViews: 500, likes: 1 }),
    sampleItem('scored-2', { threadsViews: 900, likes: 2 }),
    sampleItem('scored-3', { threadsViews: 200 }),
    sampleItem(batch[1]!),
    sampleItem(batch[2]!),
    ...Array.from({ length: 7 }, (_, i) => sampleItem(`extra-${i + 1}`)),
  ];

  const top10 = bestPresetsForDate(items, nowMs, 'threads_views').map(x => x.id);
  assert.equal(top10.length, 10);
  assert.equal(new Set(top10).size, 10);
  assert.deepEqual(top10.slice(0, 5), ['scored-2', batch[0], 'scored-3', batch[1], batch[2]]);
  assert.deepEqual(top10.slice(5), ['extra-1', 'extra-2', 'extra-3', 'extra-4', 'extra-5']);

  assert.equal(groupsOf(items, nowMs, 'likes')[0]?.count, 10);
  const feed = { schema: PRESET_FEED_SCHEMA, feedVersion: '0123456789abcdef', generatedAt: '2026-12-03T00:00:00.000Z', presets: items };
  const sliced = sliceFeed(feed, { limit: 20, cursor: null, family: 'best', words: [] }, p => p, nowMs, 'likes');
  assert.equal(sliced.total, 10);
  assert.equal(bestPresetsForDate(items.slice(0, 6), nowMs, 'threads_views').length, 6);
});

test('exportThreadsFeed reads Threads views from post/insights.jsonl and bestPresetsForDate ranks by them', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'heituz-insights-ranking-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const sourceDir = join(root, 'threads');
  const outDir = join(root, 'out');

  await writeRun(sourceDir, { id: '2026-12-02-lunch', framing: 'portrait', people: 1 });
  await writeRun(sourceDir, { id: '2026-12-03-lunch', framing: 'portrait', people: 1 });

  await writeFile(join(sourceDir, 'runs', '2026-12-02-lunch', 'post', 'insights.jsonl'), [
    '{ broken json',
    JSON.stringify({ stage: 'early', media_id: '1', error: { message: 'rate limit' } }),
    JSON.stringify({ stage: 'early', media_id: '1', metrics: { views: 1200, likes: 80 } }),
    JSON.stringify({ stage: '24h', media_id: '1', metrics: { views: 5400, likes: 120 } }),
    JSON.stringify({ stage: '72h', media_id: 'other', metrics: { views: 99999, likes: 999 } }),
  ].join('\n') + '\n');
  await writeFile(join(sourceDir, 'runs', '2026-12-03-lunch', 'post', 'insights.jsonl'), [
    JSON.stringify({ stage: '72h', media_id: '1', metrics: { views: 8700, likes: 40 } }),
  ].join('\n') + '\n');

  await exportThreadsFeed({ sourceDir, outDir });
  const exported = JSON.parse(await readFile(join(outDir, 'feed.json'), 'utf8')) as PresetFeed;
  const byId = new Map(exported.presets.map(p => [p.id, p]));
  assert.deepEqual(byId.get('2026-12-02-lunch')?.metrics, { threadsViews: 5400 });
  assert.deepEqual(byId.get('2026-12-03-lunch')?.metrics, { threadsViews: 8700 });

  const ranked = bestPresetsForDate(exported.presets, Date.UTC(2026, 11, 4, 12, 0, 0), 'threads_views').map(p => p.id);
  assert.deepEqual(ranked, ['2026-12-03-lunch', '2026-12-02-lunch']);
});

test('CloudWorker increments preset generations idempotently on succeeded direct & templated jobs, skipping failed & sheet jobs', async (t) => {
  const f = await cloudJobsFixture(t);
  const directOk = await f.submit('preset-direct-1', { ...cloudInput, presetId: '2026-12-02-lunch' });
  const inspected1 = await f.worker.inspect('account', directOk.id);
  assert.equal(inspected1.state, 'succeeded');
  assert.equal(getPresetStatsMap(f.store)['2026-12-02-lunch']?.generations, 1);

  // Repeated inspect/settle must not double-count the same job.
  await f.worker.inspect('account', directOk.id);
  assert.equal(getPresetStatsMap(f.store)['2026-12-02-lunch']?.generations, 1);

  // Failed generation must not increment generations.
  f.queue.failure = { errorType: 'internal_error', error: 'internal error' };
  const directFail = await f.submit('preset-direct-fail', { ...cloudInput, presetId: '2026-12-02-lunch' });
  const inspectedFail = await f.worker.inspect('account', directFail.id);
  assert.equal(inspectedFail.state, 'failed');
  assert.equal(getPresetStatsMap(f.store)['2026-12-02-lunch']?.generations, 1);
  f.queue.failure = null;

  // Templated style_with_sheet job increments for template.styleId, while face_sheet does not.
  const pngB64 = cloudPng.toString('base64');
  const moderation = {
    async checkInput() { return { outcome: 'allow' as const, minorRisk: false, scene: 'social', checkedAt: f.now() }; },
    async checkOutput() { return { outcome: 'allow' as const, minorRisk: false, scene: 'social', checkedAt: f.now() }; },
  };
  const enrollment = createEnrollmentService({
    store: f.store,
    moderation,
    now: f.now,
    resolveStylePrompt: id => (id === '2026-12-04-dinner-1' ? { prompt: 'Clean studio portrait', people: 1 } : null),
  });
  saveEnrollmentSheet(f.store, {
    sheetId: 'sheet-face-1',
    accountId: 'account',
    kind: 'face_sheet',
    templateVersion: FACE_SHEET_TEMPLATE_VERSION,
    bytes: cloudPng,
    contentType: 'image/png',
    moderationResult: 'allow',
    minorRisk: false,
    nowMs: f.now(),
  });
  const enrolledQuotes = new CloudQuotes(f.store, f.wallet, f.pricing, f.now, 100, enrollment);
  const enrolledJobs = new CloudJobs(f.store, f.wallet, enrolledQuotes, f.port, f.now, 86400, { moderation, enrollment });
  const enrolledWorker = new CloudWorker(enrolledJobs, undefined, { moderation });

  const sheetReq = {
    kind: 'image' as const, modelId: 'seedream-5-5' as const, size: 'fal:3:2:1.5K', quality: 'high' as const, format: 'png' as const,
    template: { id: FACE_SHEET_TEMPLATE_ID, options: { beauty: 'natural' as const, makeup: 'remove' as const } },
    images: [{ b64: pngB64 }],
  };
  const sheetQuote = await enrolledQuotes.issue('account', sheetReq);
  const sheetJob = await enrolledJobs.create('account', { clientAttemptId: 'sheet-1', quoteId: sheetQuote.quote.quoteId, input: sheetReq });
  await enrolledWorker.inspect('account', sheetJob.id);

  const styleReq = {
    kind: 'image' as const, modelId: 'seedream-5-5' as const, size: 'fal:3:4:1.5K', quality: 'high' as const, format: 'png' as const,
    template: { id: STYLE_WITH_SHEET_TEMPLATE_ID, styleId: '2026-12-04-dinner-1', sheetId: 'sheet-face-1' },
    images: [{ b64: pngB64 }],
  };
  const styleQuote = await enrolledQuotes.issue('account', styleReq);
  const styleJob = await enrolledJobs.create('account', { clientAttemptId: 'style-1', quoteId: styleQuote.quote.quoteId, input: styleReq });
  const styleDone = await enrolledWorker.inspect('account', styleJob.id);
  assert.equal(styleDone.state, 'succeeded');

  const stats = getPresetStatsMap(f.store);
  assert.equal(stats['2026-12-04-dinner-1']?.generations, 1);
  assert.equal(Object.keys(stats).length, 2);
});
