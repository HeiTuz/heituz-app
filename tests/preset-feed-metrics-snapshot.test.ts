import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { bestPresetsForDate } from '../lib/presetFeed/curation.ts';
import { exportThreadsFeed, METRICS_FREEZE_MARKER, METRICS_SNAPSHOT_SCHEMA } from '../lib/presetFeed/exportThreads.ts';
import type { PresetFeed } from '../shared/preset/feedTypes.ts';
import { writeRun } from './_presetFeedFixture.ts';

const run = promisify(execFile);
const NOW = Date.UTC(2026, 11, 5, 0, 0, 0);
const SCRIPT_PATH = join(import.meta.dirname, '..', 'scripts', 'presets', 'export-threads-feed.mjs');

async function setup(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'heituz-metrics-snapshot-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const sourceDir = join(root, 'threads');
  for (const id of ['2026-12-01-lunch', '2026-12-02-lunch', '2026-12-03-lunch']) await writeRun(sourceDir, { id, framing: 'portrait', people: 1 });
  const views = async (id: string, n: number) => writeFile(join(sourceDir, 'runs', id, 'post', 'insights.jsonl'), JSON.stringify({ stage: '72h', media_id: '1', metrics: { views: n } }) + '\n');
  await views('2026-12-01-lunch', 300);
  await views('2026-12-02-lunch', 200);
  await views('2026-12-03-lunch', 100);
  return { root, sourceDir, views };
}

async function exported(outDir: string) {
  const feedBytes = await readFile(join(outDir, 'feed.json'));
  const feed = JSON.parse(feedBytes.toString('utf8')) as PresetFeed;
  return { feed, feedBytes, byId: new Map(feed.presets.map((p) => [p.id, p])) };
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

async function thumbBytes(outDir: string): Promise<Map<string, Buffer>> {
  const names = (await readdir(join(outDir, 'thumbs'))).sort();
  const entries = await Promise.all(names.map(async (name) => [name, await readFile(join(outDir, 'thumbs', name))] as const));
  return new Map(entries);
}

function assertWarningExport(
  warnings: string[],
  summary: Awaited<ReturnType<typeof exportThreadsFeed>>,
  byId: Map<string, PresetFeed['presets'][number]>,
  reasonPattern: RegExp,
) {
  assert.equal(warnings.length, 1);
  const line = warnings[0]!;
  assert.equal(line.includes('\n'), false);
  assert.match(line, /^WARNING metrics snapshot: /);
  assert.match(line, /Threads views are NOT frozen/);
  assert.match(line, reasonPattern);
  assert.deepEqual(summary.metricsSnapshot, { warning: line });
  assert.equal('path' in summary.metricsSnapshot, false);
  assert.equal('frozen' in summary.metricsSnapshot, false);
  assert.deepEqual(byId.get('2026-12-01-lunch')?.metrics, { threadsViews: 300 });
  assert.deepEqual(byId.get('2026-12-02-lunch')?.metrics, { threadsViews: 200 });
  assert.deepEqual(byId.get('2026-12-03-lunch')?.metrics, { threadsViews: 100 });
}

test('nothing configured gives byte-identical feed, thumbs, and summary with no warning or marker', async (t) => {
  const { root, sourceDir } = await setup(t);
  const overridesDir = join(root, 'overrides');
  await mkdir(overridesDir);
  const outA = join(root, 'out-a');
  const outB = join(root, 'out-b');
  const outC = join(root, 'out-c');
  const warnings: string[] = [];
  const warn = (line: string) => { warnings.push(line); };

  const sumA = await exportThreadsFeed({ sourceDir, outDir: outA, warn });
  const sumB = await exportThreadsFeed({ sourceDir, outDir: outB, metricsSnapshot: { env: undefined, overridesDir: undefined }, warn });
  const sumC = await exportThreadsFeed({ sourceDir, outDir: outC, metricsSnapshot: { env: undefined, overridesDir }, warn });

  assert.equal(warnings.length, 0);
  assert.equal(sumA.metricsSnapshot, undefined);
  assert.equal('metricsSnapshot' in sumA, false);
  assert.equal(JSON.stringify(sumB), JSON.stringify(sumA));
  assert.equal(JSON.stringify(sumC), JSON.stringify(sumA));
  const [a, b, c] = await Promise.all([exported(outA), exported(outB), exported(outC)]);
  assert.deepEqual(a.byId.get('2026-12-01-lunch')?.metrics, { threadsViews: 300 });
  assert.deepEqual(b.feedBytes, a.feedBytes);
  assert.deepEqual(c.feedBytes, a.feedBytes);
  assert.deepEqual(await thumbBytes(outB), await thumbBytes(outA));
  assert.deepEqual(await thumbBytes(outC), await thumbBytes(outA));
  assert.equal(await exists(join(outA, METRICS_FREEZE_MARKER)), false);
  assert.equal(await exists(join(outB, METRICS_FREEZE_MARKER)), false);
  assert.equal(await exists(join(outC, METRICS_FREEZE_MARKER)), false);
});

test('a snapshot freezes views, writes and refreshes .metrics-freeze, and keeps Top 10 order', async (t) => {
  const { root, sourceDir, views } = await setup(t);
  const snap = join(root, 'snap.json');
  const outDir = join(root, 'out');
  const warnings: string[] = [];
  const snapV1 = JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { '2026-12-01-lunch': 300, '2026-12-02-lunch': 200, '2026-12-03-lunch': null } });
  await writeFile(snap, snapV1);
  await views('2026-12-03-lunch', 999999);
  await writeRun(sourceDir, { id: '2026-12-04-lunch', framing: 'portrait', people: 1 });
  await views('2026-12-04-lunch', 888888);

  const summary = await exportThreadsFeed({ sourceDir, outDir, metricsSnapshot: { env: snap }, warn: (line) => { warnings.push(line); } });
  const { feed, byId } = await exported(outDir);
  assert.equal(warnings.length, 0);
  assert.equal(feed.presets.length, 4);
  assert.deepEqual(byId.get('2026-12-01-lunch')?.metrics, { threadsViews: 300 });
  assert.equal(byId.get('2026-12-03-lunch')?.metrics, undefined);
  assert.equal(byId.get('2026-12-04-lunch')?.metrics, undefined);
  assert.deepEqual(summary.metricsSnapshot, { path: snap, frozen: 2, unlisted: ['2026-12-04-lunch'] });
  const ranked = bestPresetsForDate(feed.presets, NOW, 'threads_views').map((p) => p.id);
  assert.deepEqual(ranked.slice(0, 2), ['2026-12-01-lunch', '2026-12-02-lunch']);

  const marker1 = JSON.parse(await readFile(join(outDir, METRICS_FREEZE_MARKER), 'utf8'));
  assert.deepEqual(marker1, { path: snap, sha256: createHash('sha256').update(snapV1).digest('hex'), frozen: 2 });

  const snapV2 = JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { '2026-12-01-lunch': 300, '2026-12-02-lunch': 200, '2026-12-03-lunch': 50 } });
  await writeFile(snap, snapV2);
  await exportThreadsFeed({ sourceDir, outDir, metricsSnapshot: { env: snap }, warn: (line) => { warnings.push(line); } });
  const marker2 = JSON.parse(await readFile(join(outDir, METRICS_FREEZE_MARKER), 'utf8'));
  assert.deepEqual(marker2, { path: snap, sha256: createHash('sha256').update(snapV2).digest('hex'), frozen: 3 });
  assert.equal(warnings.length, 0);
});

test('warnings on unusable env/file states: exports unfrozen with exit-0 behavior and one WARNING line', async (t) => {
  const { root, sourceDir } = await setup(t);
  const cases: { name: string; snapContent?: string; env?: string }[] = [
    { name: 'env is empty string', env: '' },
    { name: 'env path missing', env: join(root, 'missing.json') },
    { name: '0-byte file', snapContent: '' },
    { name: 'whitespace-only file', snapContent: '  \n\t ' },
    { name: 'empty JSON object', snapContent: '{}' },
    { name: 'empty JSON array', snapContent: '[]' },
    { name: 'empty threadsViews object', snapContent: JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: {} }) },
    { name: 'all values null', snapContent: JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { '2026-12-01-lunch': null, '2026-12-02-lunch': null } }) },
  ];

  for (const [i, c] of cases.entries()) {
    const outDir = join(root, `out-${i}`);
    const snap = join(root, `snap-${i}.json`);
    if (c.snapContent !== undefined) await writeFile(snap, c.snapContent);
    const warnings: string[] = [];
    const summary = await exportThreadsFeed({
      sourceDir,
      outDir,
      metricsSnapshot: { env: c.env ?? snap },
      warn: (line) => { warnings.push(line); },
    });
    const { byId } = await exported(outDir);
    assertWarningExport(warnings, summary, byId, /metrics snapshot:/);
    assert.equal(await exists(join(outDir, METRICS_FREEZE_MARKER)), false, c.name);
  }
});

test('deleting default snapshot or omitting overridesDir with marker warns how to silence and keeps marker', async (t) => {
  const { root, sourceDir } = await setup(t);
  const overridesDir = join(root, 'overrides');
  await mkdir(overridesDir);
  const defaultSnap = join(overridesDir, 'metrics-snapshot.json');
  await writeFile(defaultSnap, JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { '2026-12-01-lunch': 900 } }));

  const outDir = join(root, 'out');
  const warnings: string[] = [];
  const warn = (line: string) => { warnings.push(line); };
  await exportThreadsFeed({ sourceDir, outDir, metricsSnapshot: { overridesDir }, warn });
  assert.equal(warnings.length, 0);
  const markerPath = join(outDir, METRICS_FREEZE_MARKER);
  assert.equal(await exists(markerPath), true);

  await rm(defaultSnap);
  const sumDeleted = await exportThreadsFeed({ sourceDir, outDir, metricsSnapshot: { overridesDir }, warn });
  assertWarningExport(warnings, sumDeleted, (await exported(outDir)).byId, new RegExp(`delete ${markerPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.equal(await exists(markerPath), true);

  warnings.length = 0;
  const sumNoOverrides = await exportThreadsFeed({ sourceDir, outDir, metricsSnapshot: { env: undefined, overridesDir: undefined }, warn });
  assertWarningExport(warnings, sumNoOverrides, (await exported(outDir)).byId, new RegExp(`delete ${markerPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.equal(await exists(markerPath), true);

  warnings.length = 0;
  await rm(markerPath);
  const sumSilenced = await exportThreadsFeed({ sourceDir, outDir, metricsSnapshot: { overridesDir }, warn });
  assert.equal(warnings.length, 0);
  assert.equal(sumSilenced.metricsSnapshot, undefined);
  assert.equal(await exists(markerPath), false);
});

test('a corrupt snapshot, wrong schema, or bad view count still stops the export', async (t) => {
  const { root, sourceDir } = await setup(t);
  const bad = join(root, 'bad.json');
  const warnings: string[] = [];
  const warn = (line: string) => { warnings.push(line); };

  await writeFile(bad, '{not valid json');
  await assert.rejects(exportThreadsFeed({ sourceDir, outDir: join(root, 'out-1'), metricsSnapshot: { env: bad }, warn }));
  await writeFile(bad, JSON.stringify({ schema: 'other', threadsViews: {} }));
  await assert.rejects(exportThreadsFeed({ sourceDir, outDir: join(root, 'out-2'), metricsSnapshot: { env: bad }, warn }), /is not/);
  await writeFile(bad, JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { a: -1 } }));
  await assert.rejects(exportThreadsFeed({ sourceDir, outDir: join(root, 'out-3'), metricsSnapshot: { env: bad }, warn }), /bad view count/);
  await writeFile(bad, JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { a: 1.5 } }));
  await assert.rejects(exportThreadsFeed({ sourceDir, outDir: join(root, 'out-4'), metricsSnapshot: { env: bad }, warn }), /bad view count/);
  await writeFile(bad, JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA }));
  await assert.rejects(exportThreadsFeed({ sourceDir, outDir: join(root, 'out-5'), metricsSnapshot: { env: bad }, warn }), /no threadsViews/);
  await writeFile(bad, JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { a: 1e25 } }));
  await assert.rejects(exportThreadsFeed({ sourceDir, outDir: join(root, 'out-6'), metricsSnapshot: { env: bad }, warn }), /bad view count/);
  await writeFile(bad, JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { a: Number.MAX_SAFE_INTEGER + 1 } }));
  await assert.rejects(exportThreadsFeed({ sourceDir, outDir: join(root, 'out-7'), metricsSnapshot: { env: bad }, warn }), /bad view count/);
  await writeFile(bad, JSON.stringify([1]));
  await assert.rejects(exportThreadsFeed({ sourceDir, outDir: join(root, 'out-8'), metricsSnapshot: { env: bad }, warn }), /is not/);
  assert.equal(warnings.length, 0);
});

test('a snapshot whose ids match none of the feed warns and exports unfrozen', async (t) => {
  const { root, sourceDir } = await setup(t);
  const snap = join(root, 'unmatched.json');
  const outDir = join(root, 'out-unmatched');
  await writeFile(snap, JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { '2026-11-01-lunch': 999 } }));
  const warnings: string[] = [];

  const summary = await exportThreadsFeed({
    sourceDir,
    outDir,
    metricsSnapshot: { env: snap },
    warn: (line) => { warnings.push(line); },
  });

  assert.equal(warnings.length, 1);
  const line = warnings[0]!;
  assert.equal(line.includes('\n'), false);
  assert.match(line, /^WARNING metrics snapshot: /);
  assert.match(line, /match none/);
  assert.match(line, /Threads views are NOT frozen/);
  assert.deepEqual(summary.metricsSnapshot, {
    path: snap,
    frozen: 0,
    unlisted: ['2026-12-01-lunch', '2026-12-02-lunch', '2026-12-03-lunch'],
    warning: line,
  });
  const { byId } = await exported(outDir);
  assert.deepEqual(byId.get('2026-12-01-lunch')?.metrics, { threadsViews: 300 });
  assert.deepEqual(byId.get('2026-12-02-lunch')?.metrics, { threadsViews: 200 });
  assert.deepEqual(byId.get('2026-12-03-lunch')?.metrics, { threadsViews: 100 });
  assert.equal(await exists(join(outDir, METRICS_FREEZE_MARKER)), false);
});

test('env value is trimmed and whitespace-only env behaves like empty string', async (t) => {
  const { root, sourceDir } = await setup(t);
  const snap = join(root, 'trimmed.json');
  await writeFile(snap, JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { '2026-12-01-lunch': 555, '2026-12-02-lunch': 444 } }));

  const outTrimmed = join(root, 'out-trimmed');
  const trimmedWarnings: string[] = [];
  const trimmedSummary = await exportThreadsFeed({
    sourceDir,
    outDir: outTrimmed,
    metricsSnapshot: { env: `  ${snap}  ` },
    warn: (line) => { trimmedWarnings.push(line); },
  });
  assert.equal(trimmedWarnings.length, 0);
  assert.deepEqual(trimmedSummary.metricsSnapshot, { path: snap, frozen: 2, unlisted: ['2026-12-03-lunch'] });
  assert.deepEqual((await exported(outTrimmed)).byId.get('2026-12-01-lunch')?.metrics, { threadsViews: 555 });
  const marker = JSON.parse(await readFile(join(outTrimmed, METRICS_FREEZE_MARKER), 'utf8'));
  assert.equal(marker.path, snap);

  const emptyWarnings: string[] = [];
  const spaceWarnings: string[] = [];
  const sumEmpty = await exportThreadsFeed({ sourceDir, outDir: join(root, 'out-empty'), metricsSnapshot: { env: '' }, warn: (l) => { emptyWarnings.push(l); } });
  const sumSpace = await exportThreadsFeed({ sourceDir, outDir: join(root, 'out-space'), metricsSnapshot: { env: '   ' }, warn: (l) => { spaceWarnings.push(l); } });
  assert.deepEqual(spaceWarnings, emptyWarnings);
  assert.deepEqual(sumSpace.metricsSnapshot, sumEmpty.metricsSnapshot);
  assertWarningExport(spaceWarnings, sumSpace, (await exported(join(root, 'out-space'))).byId, /is empty/);
  assert.equal(await exists(join(root, 'out-space', METRICS_FREEZE_MARKER)), false);

  const overridesDir = join(root, 'overrides');
  await mkdir(overridesDir);
  const missingEmptyWarnings: string[] = [];
  const missingSpaceWarnings: string[] = [];
  const sumMissingEmpty = await exportThreadsFeed({ sourceDir, outDir: join(root, 'out-miss-empty'), metricsSnapshot: { env: '', overridesDir }, warn: (l) => { missingEmptyWarnings.push(l); } });
  const sumMissingSpace = await exportThreadsFeed({ sourceDir, outDir: join(root, 'out-miss-space'), metricsSnapshot: { env: '   ', overridesDir }, warn: (l) => { missingSpaceWarnings.push(l); } });
  assert.deepEqual(missingSpaceWarnings, missingEmptyWarnings);
  assert.deepEqual(sumMissingSpace.metricsSnapshot, sumMissingEmpty.metricsSnapshot);
  assertWarningExport(missingSpaceWarnings, sumMissingSpace, (await exported(join(root, 'out-miss-space'))).byId, /is empty and .* does not exist/);

  const defaultSnap = join(overridesDir, 'metrics-snapshot.json');
  await writeFile(defaultSnap, JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { '2026-12-01-lunch': 888 } }));
  const fbEmptyWarnings: string[] = [];
  const fbSpaceWarnings: string[] = [];
  const sumFbEmpty = await exportThreadsFeed({ sourceDir, outDir: join(root, 'out-fb-empty'), metricsSnapshot: { env: '', overridesDir }, warn: (l) => { fbEmptyWarnings.push(l); } });
  const sumFbSpace = await exportThreadsFeed({ sourceDir, outDir: join(root, 'out-fb-space'), metricsSnapshot: { env: '   ', overridesDir }, warn: (l) => { fbSpaceWarnings.push(l); } });
  assert.equal(fbEmptyWarnings.length, 0);
  assert.equal(fbSpaceWarnings.length, 0);
  assert.deepEqual(sumFbSpace.metricsSnapshot, sumFbEmpty.metricsSnapshot);
  assert.deepEqual(sumFbSpace.metricsSnapshot, { path: defaultSnap, frozen: 1, unlisted: ['2026-12-02-lunch', '2026-12-03-lunch'] });
  assert.deepEqual((await exported(join(root, 'out-fb-space'))).byId.get('2026-12-01-lunch')?.metrics, { threadsViews: 888 });
});

test('export-threads-feed.mjs wires IMGGEN2_PRESET_FEED_METRICS_SNAPSHOT and IMGGEN2_PRESET_FEED_OVERRIDES_DIR', async (t) => {
  const { root, sourceDir, views } = await setup(t);
  await views('2026-12-01-lunch', 10);
  await views('2026-12-02-lunch', 20);
  const baseEnv = { ...process.env };
  delete baseEnv.IMGGEN2_PRESET_FEED_METRICS_SNAPSHOT;
  delete baseEnv.IMGGEN2_PRESET_FEED_OVERRIDES_DIR;

  const envSnap = join(root, 'env-snap.json');
  await writeFile(envSnap, JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { '2026-12-01-lunch': 500, '2026-12-02-lunch': 400, '2026-12-03-lunch': 300 } }));
  const outEnv = join(root, 'out-env');
  const resEnv = await run(process.execPath, ['--import', 'tsx', SCRIPT_PATH, '--source', sourceDir, '--out', outEnv, '--json'], {
    env: { ...baseEnv, IMGGEN2_PRESET_FEED_METRICS_SNAPSHOT: envSnap },
  });
  assert.equal(resEnv.stderr, '');
  const sumEnv = JSON.parse(resEnv.stdout);
  assert.deepEqual(sumEnv.metricsSnapshot, { path: envSnap, frozen: 3, unlisted: [] });
  assert.deepEqual((await exported(outEnv)).byId.get('2026-12-01-lunch')?.metrics, { threadsViews: 500 });
  assert.equal(await exists(join(outEnv, METRICS_FREEZE_MARKER)), true);

  const overridesDir = join(root, 'overrides');
  await mkdir(join(overridesDir, 'prompts'), { recursive: true });
  await mkdir(join(overridesDir, 'thumbs'), { recursive: true });
  await writeFile(join(overridesDir, 'prompts', '2026-12-01-lunch.txt'), 'A sunlit editorial portrait on film.\n');
  const defaultSnap = join(overridesDir, 'metrics-snapshot.json');
  await writeFile(defaultSnap, JSON.stringify({ schema: METRICS_SNAPSHOT_SCHEMA, threadsViews: { '2026-12-01-lunch': 777, '2026-12-02-lunch': 666 } }));
  const outDefault = join(root, 'out-default');
  const resDefault = await run(process.execPath, ['--import', 'tsx', SCRIPT_PATH, '--source', sourceDir, '--out', outDefault, '--json'], {
    env: { ...baseEnv, IMGGEN2_PRESET_FEED_OVERRIDES_DIR: overridesDir },
  });
  assert.equal(resDefault.stderr, '');
  const sumDefault = JSON.parse(resDefault.stdout);
  assert.deepEqual(sumDefault.metricsSnapshot, { path: defaultSnap, frozen: 2, unlisted: ['2026-12-03-lunch'] });
  const exportedDefault = await exported(outDefault);
  assert.deepEqual(exportedDefault.byId.get('2026-12-01-lunch')?.metrics, { threadsViews: 777 });
  assert.equal(exportedDefault.byId.get('2026-12-03-lunch')?.metrics, undefined);
  assert.equal(await exists(join(outDefault, METRICS_FREEZE_MARKER)), true);
});
