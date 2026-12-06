import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { PresetFeedItemSchema, comparePresets, parsePresetFeed } from "../../shared/preset/feedSchema.js";
import { PRESET_FEED_SCHEMA, type PresetFeed, type PresetFeedItem } from "../../shared/preset/feedTypes.js";
import { readThreadsRun, type ExclusionReason, type RunCandidate, type RunRead } from "./threadsRun.js";
import { readSeriesRun } from "./seriesRun.js";
import { readGrowthTags, type GrowthTags } from "./growthTags.js";
import { ensureThumb, pruneThumbs, ThumbDecodeError, writeAtomic } from "./thumbnails.js";
import { assertFeedFolder, assertSourceAndTarget, lockFeedFolder } from "./exportGuard.js";
import { FEED_EXCLUSIONS, type FeedExclusion } from "./exclusions.js";
import { seedreamPolishDetailed } from "./seedreamPolish.js";
import { applyFeedOverrides, assertSeparateInput, loadFeedOverrides, type FeedOverrides } from "./feedOverrides.js";
import { hasHighIdentityFinding, lintIdentity, type IdentityLintFinding } from "../../shared/preset/identityLint.js";

/**
 * Turns the runs of the Threads daily automation (`<source>/runs/*`) into a preset feed directory: `feed.json` and
 * `thumbs/<digest>.webp`. The source is only read. The same runs give the same files: no clock is read, the feed is dated by its
 * newest post, a thumbnail is named by its source picture, one that is already there is kept, and one no run names any more is
 * removed.
 */

export type ExportExclusionReason = ExclusionReason | "image_unreadable" | "invalid_item" | "excluded_by_list" | "identity_lint";

/** What the identity check does with a prompt that has a high finding: only report it (the default), or leave the run out. */
export type IdentityLintMode = "report" | "exclude";

export interface ExportExclusion {
  readonly id: string;
  readonly reason: ExportExclusionReason;
  readonly detail?: string;
}

export interface ExportSummary {
  readonly included: readonly string[];
  readonly excluded: readonly ExportExclusion[];
  /** Sentences taken out of the prompts, per included run. */
  readonly stripped: readonly { readonly id: string; readonly reasons: readonly string[] }[];
  readonly thumbs: { readonly written: number; readonly reused: number; readonly removed: number };
  readonly feedVersion: string;
  readonly generatedAt: string;
  readonly feedWritten: boolean;
  readonly overrides?: { readonly prompts: number; readonly covers: number; readonly unmatchedIds: readonly string[] };
  /** The identity check of each published prompt that has a finding (`shared/preset/identityLint.ts`), and what it was run as. */
  readonly identity: { readonly mode: IdentityLintMode; readonly prompts: readonly { readonly id: string; readonly findings: readonly IdentityLintFinding[] }[] };
  /** Sentences of published Seedream prompts that lost a noun when an unknown word was taken out (reported, never repaired). */
  readonly broken: readonly { readonly id: string; readonly quotes: readonly string[] }[];
  /** Present when a views snapshot froze `metrics.threadsViews`, or warned that a configured freeze fell back to unfrozen. */
  readonly metricsSnapshot?: MetricsSnapshotSummary;
}

export const METRICS_SNAPSHOT_SCHEMA = "heituz.preset-feed.metrics-snapshot/1";
export const METRICS_FREEZE_MARKER = ".metrics-freeze";

export interface MetricsSnapshotSource {
  readonly env?: string | undefined;
  readonly overridesDir?: string | undefined;
}

export type MetricsSnapshotSummary =
  | { readonly path: string; readonly frozen: number; readonly unlisted: readonly string[]; readonly warning?: string }
  | { readonly warning: string };

/**
 * A frozen Threads view count per preset id (`{ schema, threadsViews: { "<id>": n | null } }`). While a snapshot is given, the export
 * writes the snapshot's value as `metrics.threadsViews` instead of the count read from `post/insights.jsonl`; an id with null or one
 * the snapshot does not list (a run published after it) gets no view count, so new views never reorder the Top 10. Other metrics stay.
 */
export interface MetricsSnapshot {
  readonly path: string;
  readonly sha256: string;
  readonly threadsViews: ReadonlyMap<string, number | null>;
}

type MetricsSnapshotPlan =
  | { readonly kind: "none" }
  | { readonly kind: "frozen"; readonly snapshot: MetricsSnapshot }
  | { readonly kind: "warning"; readonly warning: string };

/**
 * Parses and validates snapshot bytes. A file that exists but is invalid JSON, has the wrong schema, or has a bad view count
 * (negative, non-integer, or unsafe integer) throws and stops the export: an accidentally corrupted file must not unfreeze the
 * public Top 10, and a failure is the only signal ops sees.
 */
function parseMetricsSnapshot(path: string, bytes: Buffer, parsed?: unknown): MetricsSnapshot {
  const raw: unknown = parsed !== undefined ? parsed : JSON.parse(bytes.toString("utf8"));
  const record = raw as { schema?: unknown; threadsViews?: unknown };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || record.schema !== METRICS_SNAPSHOT_SCHEMA) {
    throw new Error(`Metrics snapshot is not ${METRICS_SNAPSHOT_SCHEMA}: ${path}`);
  }
  const views = record.threadsViews;
  if (typeof views !== "object" || views === null || Array.isArray(views)) throw new Error(`Metrics snapshot has no threadsViews object: ${path}`);
  const threadsViews = new Map<string, number | null>();
  for (const [id, value] of Object.entries(views)) {
    if (value !== null && !(typeof value === "number" && Number.isSafeInteger(value) && value >= 0)) {
      throw new Error(`Metrics snapshot has a bad view count for ${id}: ${path}`);
    }
    threadsViews.set(id, value);
  }
  return { path, sha256: createHash("sha256").update(bytes).digest("hex"), threadsViews };
}

/** Reads and checks a snapshot file; a file that is missing or not in the format stops the export (no silent unfreezing). */
export async function loadMetricsSnapshot(path: string): Promise<MetricsSnapshot> {
  return parseMetricsSnapshot(path, await readFile(path));
}

async function hasFreezeMarker(outDir: string): Promise<boolean> {
  try {
    await stat(join(outDir, METRICS_FREEZE_MARKER));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function readIfPresent(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function formatSnapshotWarning(reason: string, silenceMarkerPath?: string): string {
  const silence = silenceMarkerPath ? ` To silence this warning, delete ${silenceMarkerPath}.` : "";
  return `WARNING metrics snapshot: ${reason}; Threads views are NOT frozen.${silence}`;
}

function isEmptyJsonContainer(raw: unknown): boolean {
  if (Array.isArray(raw)) return raw.length === 0;
  return typeof raw === "object" && raw !== null && Object.keys(raw).length === 0;
}

function validateUsableSnapshot(path: string, bytes: Buffer): MetricsSnapshotPlan {
  const text = bytes.toString("utf8").trim();
  if (text.length === 0) {
    return { kind: "warning", warning: formatSnapshotWarning(`${path} is empty`) };
  }
  const raw: unknown = JSON.parse(text);
  if (isEmptyJsonContainer(raw)) {
    return { kind: "warning", warning: formatSnapshotWarning(`${path} is empty`) };
  }
  const snapshot = parseMetricsSnapshot(path, bytes, raw);
  if (snapshot.threadsViews.size === 0) {
    return { kind: "warning", warning: formatSnapshotWarning(`${path} has empty threadsViews`) };
  }
  if (![...snapshot.threadsViews.values()].some((value) => value !== null)) {
    return { kind: "warning", warning: formatSnapshotWarning(`${path} has only null view counts`) };
  }
  return { kind: "frozen", snapshot };
}

async function resolveMetricsSnapshot(outDir: string, source: MetricsSnapshotSource | undefined): Promise<MetricsSnapshotPlan> {
  const envDefined = source?.env !== undefined;
  const trimmedEnv = source?.env?.trim() ?? "";
  const envNonEmpty = trimmedEnv.length > 0;
  const defaultPath = source?.overridesDir ? resolve(source.overridesDir, "metrics-snapshot.json") : undefined;
  const targetPath = envNonEmpty ? resolve(trimmedEnv) : defaultPath;
  const markerPath = join(outDir, METRICS_FREEZE_MARKER);
  const markerExists = await hasFreezeMarker(outDir);
  if (targetPath !== undefined) {
    const bytes = await readIfPresent(targetPath);
    if (bytes !== undefined) return validateUsableSnapshot(targetPath, bytes);
    if (envNonEmpty) return { kind: "warning", warning: formatSnapshotWarning(`${targetPath} does not exist`) };
    if (envDefined) return { kind: "warning", warning: formatSnapshotWarning(`IMGGEN2_PRESET_FEED_METRICS_SNAPSHOT is empty and ${targetPath} does not exist`) };
    if (markerExists) return { kind: "warning", warning: formatSnapshotWarning(`${targetPath} is missing (freeze marker present)`, markerPath) };
    return { kind: "none" };
  }
  if (envDefined) return { kind: "warning", warning: formatSnapshotWarning("IMGGEN2_PRESET_FEED_METRICS_SNAPSHOT is empty") };
  if (markerExists) return { kind: "warning", warning: formatSnapshotWarning("overrides directory is not configured and no snapshot env is set (freeze marker present)", markerPath) };
  return { kind: "none" };
}

async function writeFreezeMarker(outDir: string, snapshot: MetricsSnapshot, frozen: number): Promise<void> {
  const payload = `${JSON.stringify({ path: snapshot.path, sha256: snapshot.sha256, frozen }, null, 2)}\n`;
  await writeAtomic(join(outDir, METRICS_FREEZE_MARKER), payload);
}

/** Puts the snapshot's view count on each preset (none for null or an unlisted id); likes and generations are kept as read. */
export function freezeThreadsViews(items: readonly PresetFeedItem[], snapshot: MetricsSnapshot): { items: PresetFeedItem[]; frozen: number; unlisted: string[] } {
  let frozen = 0;
  const unlisted: string[] = [];
  const out = items.map((item) => {
    const listed = snapshot.threadsViews.has(item.id);
    if (!listed) unlisted.push(item.id);
    const value = listed ? snapshot.threadsViews.get(item.id) ?? null : null;
    const { threadsViews: _read, ...rest } = item.metrics ?? {};
    const metrics = value !== null ? { ...rest, threadsViews: value } : rest;
    if (value !== null) frozen++;
    const { metrics: _old, ...base } = item;
    return (Object.keys(metrics).length > 0 ? { ...base, metrics } : base) as PresetFeedItem;
  });
  return { items: out, frozen, unlisted: unlisted.sort() };
}

interface AppliedMetricsSnapshot {
  readonly items: readonly PresetFeedItem[];
  readonly marker?: { readonly snapshot: MetricsSnapshot; readonly frozen: number };
  readonly warning?: string;
  readonly summary?: MetricsSnapshotSummary;
}

function applyMetricsSnapshot(items: readonly PresetFeedItem[], plan: MetricsSnapshotPlan): AppliedMetricsSnapshot {
  if (plan.kind === "none") return { items };
  if (plan.kind === "warning") return { items, warning: plan.warning, summary: { warning: plan.warning } };
  const result = freezeThreadsViews(items, plan.snapshot);
  if (result.frozen === 0 && items.length > 0) {
    const reason = result.unlisted.length === items.length
      ? `ids in ${plan.snapshot.path} match none of the ${items.length} feed presets`
      : `${plan.snapshot.path} froze 0 of ${items.length} feed presets`;
    const warning = formatSnapshotWarning(reason);
    return { items, warning, summary: { path: plan.snapshot.path, frozen: 0, unlisted: result.unlisted, warning } };
  }
  return {
    items: result.items,
    marker: { snapshot: plan.snapshot, frozen: result.frozen },
    summary: { path: plan.snapshot.path, frozen: result.frozen, unlisted: result.unlisted },
  };
}

export const EMPTY_FEED_TIME = "1970-01-01T00:00:00.000Z";

/** The last outcome the automation recorded for each run (`history/index.jsonl`). */
async function readOutcomes(sourceDir: string): Promise<Map<string, string>> {
  const outcomes = new Map<string, string>();
  // No history file is fine (nothing was revoked); a file that cannot be read is not.
  const raw = await readFile(join(sourceDir, "history", "index.jsonl"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  for (const line of raw.split("\n")) {
    try {
      const row: unknown = JSON.parse(line);
      const record = row as { run?: unknown; outcome?: unknown };
      if (typeof record.run === "string" && typeof record.outcome === "string") outcomes.set(record.run, record.outcome);
    } catch {
      // A line that is not JSON is not an outcome.
    }
  }
  return outcomes;
}

async function toItem(outDir: string, candidate: RunCandidate): Promise<{ item: PresetFeedItem; written: number; reused: number }> {
  const paths: string[] = [];
  let written = 0;
  for (const image of candidate.images) {
    const thumb = await ensureThumb(outDir, image);
    paths.push(thumb.path);
    written += thumb.written ? 1 : 0;
  }
  const item: PresetFeedItem = {
    id: candidate.id, title: candidate.title, family: candidate.family, date: candidate.date, slot: candidate.slot,
    publishedAt: candidate.publishedAt, cover: paths[0]!, images: paths, prompt: candidate.prompt, aspect: candidate.aspect,
    modelLabel: candidate.modelLabel,
    source: candidate.permalink ? { kind: "threads", permalink: candidate.permalink } : { kind: "threads" },
    ...(candidate.framing !== undefined ? { framing: candidate.framing } : {}),
    ...(candidate.people !== undefined ? { people: candidate.people } : {}),
    ...(candidate.metrics !== undefined ? { metrics: candidate.metrics } : {}),
  };
  return { item, written, reused: paths.length - written };
}

export function buildFeed(presets: readonly PresetFeedItem[]): PresetFeed {
  const sorted = [...presets].sort(comparePresets);
  const feedVersion = createHash("sha256").update(JSON.stringify(sorted)).digest("hex").slice(0, 16);
  return { schema: PRESET_FEED_SCHEMA, feedVersion, generatedAt: sorted[0]?.publishedAt ?? EMPTY_FEED_TIME, presets: sorted };
}

export async function writeFeed(outDir: string, feed: PresetFeed): Promise<boolean> {
  const path = join(outDir, "feed.json");
  const next = `${JSON.stringify(feed, null, 2)}\n`;
  const current = await readFile(path, "utf8").catch(() => null);
  if (current === next) return false;
  await writeAtomic(path, next);
  return true;
}

/** A Seedream run's prompt as the Seedream ModelArk paragraph (`seedreamPolish.ts`); other models keep the prompt that was published. */
function withSeedreamPrompt(candidate: RunCandidate, into: Collected): RunCandidate {
  if (!into.seedreamMpw || !/seedream/i.test(candidate.modelLabel)) return candidate;
  const polished = seedreamPolishDetailed(candidate.prompt);
  if (polished.broken.length > 0) into.broken.push({ id: candidate.id, quotes: polished.broken });
  return { ...candidate, prompt: polished.prompt };
}

interface Collected {
  readonly seedreamMpw: boolean;
  readonly items: PresetFeedItem[];
  readonly excluded: ExportExclusion[];
  readonly stripped: { id: string; reasons: string[] }[];
  readonly broken: { id: string; quotes: readonly string[] }[];
  written: number;
  reused: number;
}

/** Turns one read run into a feed item, or leaves it out with the reason. An id the feed already has is left out, never added twice. */
async function acceptRead(outDir: string, id: string, read: RunRead, into: Collected): Promise<void> {
  if (read.ok === false) {
    into.excluded.push(read.detail === undefined ? { id, reason: read.reason } : { id, reason: read.reason, detail: read.detail });
    return;
  }
  try {
    const made = await toItem(outDir, withSeedreamPrompt(read.candidate, into));
    const checked = PresetFeedItemSchema.safeParse(made.item);
    if (!checked.success) {
      into.excluded.push({ id, reason: "invalid_item", detail: `${checked.error.issues[0]?.path.join(".")}: ${checked.error.issues[0]?.message}` });
      return;
    }
    if (into.items.some((item) => item.id === made.item.id)) {
      into.excluded.push({ id, reason: "invalid_item", detail: "id: duplicate id" });
      return;
    }
    into.items.push(checked.data as PresetFeedItem);
    into.written += made.written;
    into.reused += made.reused;
    if (read.candidate.removed.length > 0) into.stripped.push({ id, reasons: read.candidate.removed.map((entry) => entry.reason) });
  } catch (error) {
    // Only a picture that cannot be decoded leaves its run out; a disk or permission failure stops the export instead of thinning the feed.
    if (!(error instanceof ThumbDecodeError)) throw error;
    into.excluded.push({ id, reason: "image_unreadable", detail: error.message });
  }
}

async function collectRun(outDir: string, runsDir: string, id: string, outcome: string | undefined, into: Collected, listed: ReadonlyMap<string, string>, tags: GrowthTags): Promise<void> {
  const decided = listed.get(id);
  if (decided !== undefined) {
    into.excluded.push({ id, reason: "excluded_by_list", detail: decided });
    return;
  }
  // A series run (complete `post/series-receipt.json`) is its own source of presets, one per card: the single-preset path below never sees it.
  const series = await readSeriesRun(runsDir, id, join(dirname(runsDir), "series"));
  if (series.kind === "complete") {
    if (outcome === "revoked") {
      into.excluded.push({ id, reason: "revoked" });
      return;
    }
    for (const entry of series.reads) {
      const itemDecided = listed.get(entry.id);
      if (itemDecided !== undefined) into.excluded.push({ id: entry.id, reason: "excluded_by_list", detail: itemDecided });
      else await acceptRead(outDir, entry.id, entry.read, into);
    }
    return;
  }
  await acceptRead(outDir, id, await readThreadsRun(runsDir, id, outcome, tags), into);
}

/**
 * Reads `<sourceDir>/runs` and writes the feed into `outDir`. Throws when `outDir` is inside the source (links and letter case
 * resolved), is a folder that holds something else, or is in use by another export.
 */
export async function exportThreadsFeed(options: {
  readonly sourceDir: string;
  readonly outDir: string;
  readonly exclusions?: readonly FeedExclusion[];
  readonly overrideDirs?: { readonly prompts: string; readonly images?: string };
  /** Write Seedream presets' prompts as the MPW Seedream ModelArk paragraph. */
  readonly seedreamMpw?: boolean;
  /** "exclude" leaves out a run whose final prompt has a high identity finding; the default only reports. */
  readonly identityLint?: IdentityLintMode;
  /** Snapshot source (`env` and/or `overridesDir`); resolves the views freeze file and warns if freeze intent has no usable snapshot. */
  readonly metricsSnapshot?: MetricsSnapshotSource | undefined;
  /** Receives single-line warning messages (default: `console.error`). */
  readonly warn?: ((line: string) => void) | undefined;
}): Promise<ExportSummary> {
  const sourceDir = resolve(options.sourceDir);
  const outDir = resolve(options.outDir);
  await assertSourceAndTarget(sourceDir, outDir);
  const dirs = options.overrideDirs;
  if (dirs) {
    await assertSeparateInput(dirs.prompts, outDir);
    if (dirs.images) await assertSeparateInput(dirs.images, outDir);
  }
  await assertFeedFolder(outDir);
  const snapshotPlan = await resolveMetricsSnapshot(outDir, options.metricsSnapshot);
  await mkdir(outDir, { recursive: true });
  const release = await lockFeedFolder(outDir);
  try {
    const overrides = dirs ? await loadFeedOverrides(dirs.prompts, dirs.images) : undefined;
    const listed = new Map((options.exclusions ?? FEED_EXCLUSIONS).map((entry) => [entry.id, entry.reason]));
    const warn = options.warn ?? ((line: string) => console.error(line));
    return await exportLocked(sourceDir, outDir, listed, overrides, { seedreamMpw: options.seedreamMpw === true, identityLint: options.identityLint ?? "report", snapshotPlan, warn });
  } finally {
    await release();
  }
}

/** Checks the prompts as they will be published (after overrides); in "exclude" mode a run with a high finding is left out. */
export function checkIdentity(items: readonly PresetFeedItem[], mode: IdentityLintMode, excluded: ExportExclusion[]): { kept: PresetFeedItem[]; identity: ExportSummary["identity"] } {
  const prompts = items.map((item) => ({ id: item.id, findings: lintIdentity(item.prompt) })).filter((entry) => entry.findings.length > 0);
  if (mode === "report") return { kept: [...items], identity: { mode, prompts } };
  const out = new Map(prompts.filter((entry) => hasHighIdentityFinding(entry.findings)).map((entry) => [entry.id, entry.findings]));
  for (const [id, findings] of out) {
    const codes = [...new Set(findings.filter((finding) => finding.severity === "high").map((finding) => finding.code))];
    excluded.push({ id, reason: "identity_lint", detail: codes.join(", ") });
  }
  return { kept: items.filter((item) => !out.has(item.id)), identity: { mode, prompts } };
}

/** Broken sentences that are still in the feed: an override or the identity check may have replaced or left out the prompt. */
function stillPublished(broken: Collected["broken"], presets: readonly PresetFeedItem[]): ExportSummary["broken"] {
  const prompts = new Map(presets.map((preset) => [preset.id, preset.prompt]));
  return broken
    .map((entry) => ({ id: entry.id, quotes: entry.quotes.filter((quote) => prompts.get(entry.id)?.includes(quote)) }))
    .filter((entry) => entry.quotes.length > 0);
}

async function exportLocked(
  sourceDir: string, outDir: string, listed: ReadonlyMap<string, string>, overrides: FeedOverrides | undefined,
  options: { readonly seedreamMpw: boolean; readonly identityLint: IdentityLintMode; readonly snapshotPlan: MetricsSnapshotPlan; readonly warn: (line: string) => void },
): Promise<ExportSummary> {
  const runsDir = join(sourceDir, "runs");
  const outcomes = await readOutcomes(sourceDir);
  const tags = await readGrowthTags(sourceDir);
  const ids = (await readdir(runsDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  if (overrides) await assertOverrideRunsPresent(outDir, new Set(ids), outcomes, listed, overrides);
  const into: Collected = { seedreamMpw: options.seedreamMpw, items: [], excluded: [], stripped: [], broken: [], written: 0, reused: 0 };
  for (const id of ids) await collectRun(outDir, runsDir, id, outcomes.get(id), into, listed, tags);
  const applied = overrides ? await applyFeedOverrides(into.items, outDir, overrides) : undefined;
  const counts = applied?.counts;
  const included = new Set(into.items.map((item) => item.id));
  const checked = checkIdentity(applied?.items ?? into.items, options.identityLint, into.excluded);
  const metrics = applyMetricsSnapshot(checked.kept, options.snapshotPlan);
  const feed = buildFeed(metrics.items);
  const feedWritten = await writeFeed(outDir, feed);
  const removed = await pruneThumbs(outDir, new Set(feed.presets.flatMap((preset) => preset.images)));
  if (metrics.marker) await writeFreezeMarker(outDir, metrics.marker.snapshot, metrics.marker.frozen);
  else if (metrics.warning !== undefined) options.warn(metrics.warning);
  return {
    included: feed.presets.map((preset) => preset.id), excluded: into.excluded, stripped: into.stripped,
    thumbs: { written: into.written + (counts?.written ?? 0), reused: into.reused + (counts?.reused ?? 0), removed },
    feedVersion: feed.feedVersion, generatedAt: feed.generatedAt, feedWritten, identity: checked.identity,
    broken: stillPublished(into.broken, feed.presets),
    ...(metrics.summary ? { metricsSnapshot: metrics.summary } : {}),
    ...(overrides && counts ? { overrides: {
      prompts: counts.prompts, covers: counts.covers,
      unmatchedIds: [...new Set([...overrides.prompts.keys(), ...overrides.images.keys()])].filter((id) => !included.has(id)).sort(),
    } } : {}),
  };
}

/**
 * The run an override is tied to. A series card `<run>-N` (N is 1..99) follows its parent when that parent is a known run
 * folder, an exclusion-list id, or an outcome; a real folder named `<run>-N` is still itself.
 */
function overrideRunId(
  id: string,
  ids: ReadonlySet<string>,
  outcomes: ReadonlyMap<string, string>,
  listed: ReadonlyMap<string, string>,
): string {
  if (ids.has(id) || listed.has(id) || outcomes.has(id)) return id;
  const parent = /^(.*)-([1-9][0-9]?)$/.exec(id)?.[1];
  if (parent !== undefined && (ids.has(parent) || listed.has(parent) || outcomes.has(parent))) return parent;
  return id;
}

/** A partial runs mirror must not silently erase published overrides from an existing feed. */
async function assertOverrideRunsPresent(
  outDir: string, ids: ReadonlySet<string>, outcomes: ReadonlyMap<string, string>,
  listed: ReadonlyMap<string, string>, overrides: FeedOverrides,
): Promise<void> {
  const previous = await readFile(join(outDir, "feed.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (previous === undefined) return;
  const parsed = parsePresetFeed(JSON.parse(previous));
  if (parsed.ok === false) throw new Error(`Invalid existing feed: ${parsed.error}`);
  const missing = parsed.feed.presets.filter(({ id }) => {
    const runId = overrideRunId(id, ids, outcomes, listed);
    return !ids.has(runId) && !listed.has(runId) && !listed.has(id)
      && outcomes.get(runId) !== "revoked" && outcomes.get(runId) !== "held"
      && (overrides.prompts.has(id) || overrides.images.has(id));
  });
  if (missing.length > 0) throw new Error(`Missing published override runs: ${missing.map(({ id }) => id).join(", ")}`);
}
