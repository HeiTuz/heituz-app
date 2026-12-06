import { curateFeed } from "../../lib/presetFeed/curation";
import { framingOfItem, runMetadata } from "../../lib/presetFeed/feedMetadata";
import { subjectOfPreset, type PresetSubject } from "../../lib/presetFeed/subject";
import { parsePresetFeed, THUMB_PATH } from "../../shared/preset/feedSchema";
import type { PresetFeed, PresetFeedMetrics, PresetFraming } from "../../shared/preset/feedTypes";
import { closestStyleRatio, feedPhotoStyle, styleRatioOfSize, type FeedPhotoStyle } from "../../ui/src/lib/photoStyles";
import { MOBILE_STYLE_RATIOS, type TrialRatio } from "./trialCloud";
import { createCoverLimiter, type CoverLimiter, type CoverTicket } from "./coverQueue";
import {
  FeedFetchError, REQUEST_TIMEOUT_MS, failureCode, fetchLimited, joinJob, startJob,
  type FeedFailureCode, type FeedFetch, type Fetched, type Job,
} from "./presetFeedTransport";

export { FeedFetchError, REQUEST_TIMEOUT_MS };
export type { FeedFailureCode, FeedFetch, FeedFetchInit, FeedFetchResponse } from "./presetFeedTransport";

export const FEED_MAX_BYTES = 8 * 1024 * 1024;
export const THUMB_MAX_BYTES = 2 * 1024 * 1024;
export const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
export const FAILURE_BACKOFF_BASE_MS = 60_000;
export const FAILURE_BACKOFF_MAX_MS = 15 * 60_000;

const FEED_FILE = "feed.json";
const META_FILE = "feed.meta.json";

export type FeedStatus = "loading" | "ready" | "empty" | "offline" | "error";

export interface FeedCard {
  readonly id: string;
  readonly title: string;
  readonly family: string;
  /** thumbs/<name> relative path from the feed; pass it to useFeedCover. */
  readonly cover: string;
  readonly aspect: string | null;
  readonly publishedAt: string;
  /** The mobile ratio this look starts with: the desktop size's ratio, moved to the closest one mobile offers. */
  readonly ratio: TrialRatio;
  readonly style: FeedPhotoStyle;
  readonly framing: PresetFraming | null;
  readonly people: number | null;
  /** Which tab the look belongs to; couples ('group') show in both. Counted from the feed's own prompt, not `style.prompt`. */
  readonly subject: PresetSubject;
  readonly metrics?: PresetFeedMetrics | null;
}

/** Names are "feed.json", "feed.meta.json" and "thumbs/<name>"; the core validates thumbnail names before it calls the store. */
export interface FeedStore {
  read(name: string): Promise<Uint8Array | null>;
  /** Replaces the file whole: a reader sees the old bytes or the new ones. */
  write(name: string, bytes: Uint8Array): Promise<void>;
  size(name: string): number | null;
  remove(name: string): void;
  /** File names under thumbs/. */
  listThumbs(): string[];
  uri(name: string): string;
}

export interface FeedDeps {
  /** The pinned feed address, or null when none is configured. */
  readonly feedUrl: URL | null;
  readonly fetch: FeedFetch;
  readonly store: FeedStore;
  readonly now: () => number;
  readonly timeoutMs?: number;
}

export interface FeedSnapshot {
  readonly status: Exclude<FeedStatus, "loading">;
  readonly cards: readonly FeedCard[];
  readonly failure?: FeedFailureCode;
}

/** The configured address: https, no credentials, no query or fragment, and a file name at the end. Anything else is not used. */
export function parseFeedUrl(raw: string | undefined): URL | null {
  const value = raw?.trim();
  if (!value || value === "off") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const clean = url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && !url.pathname.endsWith("/");
  return clean ? url : null;
}

/** The address of a thumbnail: the feed's own directory plus the strict relative path, on the same origin. */
export function thumbUrl(feedUrl: URL, cover: string): URL | null {
  if (!THUMB_PATH.test(cover)) return null;
  const directory = feedUrl.pathname.slice(0, feedUrl.pathname.lastIndexOf("/") + 1);
  const url = new URL(cover, feedUrl);
  const stays = url.origin === feedUrl.origin && url.pathname === directory + cover && !url.search && !url.hash && !url.username && !url.password;
  return stays ? url : null;
}

export function cardsOf(feed: PresetFeed): FeedCard[] {
  return curateFeed(feed).presets.map((item) => {
    const style = feedPhotoStyle(item);
    const closest = closestStyleRatio(styleRatioOfSize(style.size), MOBILE_STYLE_RATIOS);
    const people = item.people ?? runMetadata(item.id).people ?? null;
    return {
      id: item.id, title: item.title, family: item.family, cover: item.cover, aspect: item.aspect,
      publishedAt: item.publishedAt, ratio: MOBILE_STYLE_RATIOS.find((ratio) => ratio === closest) ?? "3:4", style,
      framing: framingOfItem(item) ?? null,
      people, subject: subjectOfPreset({ prompt: item.prompt, people }),
      ...(item.metrics ? { metrics: item.metrics } : {}),
    };
  });
}

const IMAGE_TYPES = ["image/webp", "image/jpeg", "image/png"];

function imageKind(bytes: Uint8Array): "webp" | "jpeg" | "png" | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 4 && bytes[0] === 0x89 && ascii(1, 4) === "PNG") return "png";
  return null;
}

function kindOfPath(path: string): "webp" | "jpeg" | "png" {
  const extension = path.slice(path.lastIndexOf(".") + 1);
  return extension === "jpg" ? "jpeg" : (extension as "webp" | "jpeg" | "png");
}


interface FeedMeta {
  readonly feedUrl: string;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly fetchedAt: number;
  readonly failures: number;
  readonly retryAfter: number;
  readonly lastFailure: FeedFailureCode | null;
}

/** What one feed session remembers between calls. */
interface SessionState {
  readonly deps: FeedDeps;
  covers: ReadonlySet<string> | null;
  loadJob: Job<FeedSnapshot> | null;
  loadJobForced: boolean;
  readonly verified: Map<string, number>;
  readonly coverJobs: Map<string, Job<string | undefined>>;
  readonly coverTickets: Map<string, CoverTicket>;
  readonly limiter: CoverLimiter;
  readonly coverFailures: Map<string, { count: number; retryAfter: number }>;
}

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const backoff = (count: number) => Math.min(FAILURE_BACKOFF_BASE_MS * 2 ** (count - 1), FAILURE_BACKOFF_MAX_MS);

async function readMeta(state: SessionState): Promise<FeedMeta | null> {
  try {
    const bytes = await state.deps.store.read(META_FILE);
    const value: unknown = bytes ? JSON.parse(decode(bytes)) : null;
    const href = state.deps.feedUrl?.href;
    if (value === null || typeof value !== "object") return null;
    const meta = value as Record<string, unknown>;
    if (!href || meta.feedUrl !== href) return null;
    const num = (key: string) => (typeof meta[key] === "number" && Number.isFinite(meta[key]) ? (meta[key] as number) : 0);
    const str = (key: string) => (typeof meta[key] === "string" ? (meta[key] as string) : null);
    return {
      feedUrl: href, etag: str("etag"), lastModified: str("lastModified"), fetchedAt: num("fetchedAt"),
      failures: num("failures"), retryAfter: num("retryAfter"), lastFailure: str("lastFailure") as FeedFailureCode | null,
    };
  } catch {
    return null;
  }
}

const writeMeta = (state: SessionState, meta: FeedMeta) =>
  state.deps.store.write(META_FILE, new TextEncoder().encode(JSON.stringify(meta)));

/** The cached feed, only when it came from the configured address and still passes the schema. */
async function readCache(state: SessionState): Promise<PresetFeed | null> {
  try {
    if (!(await readMeta(state))) return null;
    const bytes = await state.deps.store.read(FEED_FILE);
    const parsed = bytes ? parsePresetFeed(JSON.parse(decode(bytes))) : null;
    return parsed?.ok ? parsed.feed : null;
  } catch {
    return null;
  }
}

function remember(state: SessionState, feed: PresetFeed): FeedCard[] {
  const cards = cardsOf(feed);
  state.covers = new Set(cards.map((card) => card.cover));
  return cards;
}

function conditionalHeaders(meta: FeedMeta | null, cached: PresetFeed | null): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (cached && meta?.etag) headers["if-none-match"] = meta.etag;
  if (cached && meta?.lastModified) headers["if-modified-since"] = meta.lastModified;
  return headers;
}

function parseFeedBytes(bytes: Uint8Array): PresetFeed {
  let parsed;
  try {
    parsed = parsePresetFeed(JSON.parse(decode(bytes)));
  } catch {
    throw new FeedFetchError("bad_body", "feed is not JSON");
  }
  if (!parsed.ok) throw new FeedFetchError("bad_body", parsed.error);
  return parsed.feed;
}

/** Writes a validated feed, then its meta, then removes the thumbnails it no longer lists. Nothing is written for an invalid feed. */
async function storeFeed(state: SessionState, url: URL, fetched: Fetched): Promise<PresetFeed> {
  const { store, now } = state.deps;
  const feed = parseFeedBytes(fetched.bytes);
  await store.write(FEED_FILE, fetched.bytes);
  await writeMeta(state, {
    feedUrl: url.href, etag: fetched.headers.get("etag"), lastModified: fetched.headers.get("last-modified"),
    fetchedAt: now(), failures: 0, retryAfter: 0, lastFailure: null,
  });
  const wanted = new Set(feed.presets.map((item) => item.cover));
  for (const name of store.listThumbs()) if (!wanted.has("thumbs/" + name)) store.remove("thumbs/" + name);
  return feed;
}

/** Downloads the feed (conditionally when a cache exists) and returns the feed to show. Throws on failure and leaves the cache as it was. */
async function download(state: SessionState, url: URL, meta: FeedMeta | null, cached: PresetFeed | null, signal: AbortSignal): Promise<PresetFeed> {
  const fetched = await fetchLimited(state.deps, url, conditionalHeaders(meta, cached), FEED_MAX_BYTES, signal);
  if (fetched.status === 200) return storeFeed(state, url, fetched);
  if (!cached || !meta) throw new FeedFetchError("bad_body", "304 without a cached feed");
  await writeMeta(state, { ...meta, fetchedAt: state.deps.now(), failures: 0, retryAfter: 0, lastFailure: null });
  return cached;
}

interface RefreshContext {
  readonly url: URL;
  readonly force: boolean;
  readonly signal: AbortSignal;
  readonly cached: PresetFeed | null;
  readonly meta: FeedMeta | null;
}

interface RefreshOutcome {
  readonly feed: PresetFeed | null;
  readonly failure: FeedFailureCode | null;
}

async function recordFailure(state: SessionState, context: RefreshContext, error: unknown): Promise<RefreshOutcome> {
  const failure = failureCode(error);
  if (failure === "aborted") throw error;
  const { url, meta, cached } = context;
  const failures = (meta?.failures ?? 0) + 1;
  const base: FeedMeta = meta ?? { feedUrl: url.href, etag: null, lastModified: null, fetchedAt: 0, failures: 0, retryAfter: 0, lastFailure: null };
  await writeMeta(state, { ...base, failures, retryAfter: state.deps.now() + backoff(failures), lastFailure: failure }).catch(() => undefined);
  return { feed: cached, failure };
}

/** Goes to the network when the cache is missing, stale or forced, and not inside a failure backoff. */
async function refresh(state: SessionState, context: RefreshContext): Promise<RefreshOutcome> {
  const { url, force, signal, cached, meta } = context;
  const now = state.deps.now();
  const due = force || !cached || !meta || now - meta.fetchedAt >= REFRESH_INTERVAL_MS;
  const backedOff = !force && meta !== null && now < meta.retryAfter;
  if (!due || backedOff) return { feed: cached, failure: meta?.lastFailure ?? null };
  try {
    return { feed: await download(state, url, meta, cached, signal), failure: null };
  } catch (error) {
    return recordFailure(state, context, error);
  }
}

function snapshotOf(state: SessionState, outcome: RefreshOutcome): FeedSnapshot {
  if (outcome.feed) {
    const cards = remember(state, outcome.feed);
    if (outcome.failure) return { status: "offline", cards, failure: outcome.failure };
    return { status: cards.length > 0 ? "ready" : "empty", cards };
  }
  const offline = outcome.failure === "network" || outcome.failure === "timeout";
  return { status: offline ? "offline" : "error", cards: [], failure: outcome.failure ?? undefined };
}

async function runLoad(state: SessionState, force: boolean, signal: AbortSignal): Promise<FeedSnapshot> {
  if (signal.aborted) throw new FeedFetchError("aborted", "load stopped");
  const url = state.deps.feedUrl;
  if (!url) return { status: "error", cards: [] };
  if (force) state.coverFailures.clear();
  const cached = await readCache(state);
  const meta = await readMeta(state);
  return snapshotOf(state, await refresh(state, { url, force, signal, cached, meta }));
}

/** Loads the feed. Aborting the signal stops the request when no other caller still waits for it, and rejects with an "aborted" error. */
function loadFeed(state: SessionState, force: boolean, signal: AbortSignal): Promise<FeedSnapshot> {
  const running = state.loadJob;
  if (running && !running.controller.signal.aborted && (!force || state.loadJobForced)) return joinJob(running, signal);
  const afterRunning = running ? running.promise.then(() => undefined, () => undefined) : Promise.resolve();
  const job = startJob((jobSignal) => afterRunning.then(() => runLoad(state, force, jobSignal)), () => {
    if (state.loadJob === job) state.loadJob = null;
  });
  state.loadJob = job;
  state.loadJobForced = force;
  return joinJob(job, signal);
}

/** True for an existing thumbnail file that passes the size and image-header checks; a file that does not is removed. */
async function validFile(state: SessionState, path: string): Promise<boolean> {
  const { store } = state.deps;
  const size = store.size(path);
  if (size === null) return false;
  if (state.verified.get(path) === size) return true;
  const bytes = size > 0 && size <= THUMB_MAX_BYTES ? await store.read(path) : null;
  if (bytes && imageKind(bytes) === kindOfPath(path)) {
    state.verified.set(path, size);
    return true;
  }
  state.verified.delete(path);
  store.remove(path);
  return false;
}

async function downloadCover(state: SessionState, url: URL, path: string, signal: AbortSignal): Promise<string> {
  const { store } = state.deps;
  const fetched = await fetchLimited(state.deps, url, { accept: IMAGE_TYPES.join(",") }, THUMB_MAX_BYTES, signal);
  const type = (fetched.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const kind = kindOfPath(path);
  if (fetched.status !== 200 || !IMAGE_TYPES.includes(type) || type !== "image/" + kind || imageKind(fetched.bytes) !== kind) {
    throw new FeedFetchError("bad_type", "not the image its name says");
  }
  await store.write(path, fetched.bytes);
  return store.uri(path);
}

async function fetchCover(state: SessionState, path: string, ticket: CoverTicket, signal: AbortSignal): Promise<string | undefined> {
  const { feedUrl, store, now } = state.deps;
  if (!feedUrl) return undefined;
  if (await validFile(state, path)) return store.uri(path);
  const failed = state.coverFailures.get(path);
  if (failed && now() < failed.retryAfter) return undefined;
  const url = thumbUrl(feedUrl, path);
  if (!url) return undefined;
  try {
    const release = await state.limiter.acquire(ticket, signal);
    let uri: string;
    try {
      uri = await downloadCover(state, url, path, signal);
    } finally {
      release();
    }
    state.coverFailures.delete(path);
    return uri;
  } catch (error) {
    if (failureCode(error) === "aborted") throw error;
    // A quiet warm-up failure must not block the card that shows this cover later.
    if (!ticket.urgent) return undefined;
    const count = (failed?.count ?? 0) + 1;
    state.coverFailures.set(path, { count, retryAfter: now() + backoff(count) });
    return undefined;
  }
}

/** The local file address of a feed thumbnail, downloading it once; undefined when it cannot be had now. */
async function coverFile(state: SessionState, path: string, signal: AbortSignal, idle = false): Promise<string | undefined> {
  if (!THUMB_PATH.test(path)) return undefined;
  if (state.covers === null) {
    const cached = await readCache(state);
    if (cached) remember(state, cached);
  }
  if (!state.covers?.has(path)) return undefined;
  const running = state.coverJobs.get(path);
  if (running && !running.controller.signal.aborted) {
    const waiting = state.coverTickets.get(path);
    if (!idle && waiting) state.limiter.promote(waiting);
    return joinJob(running, signal);
  }
  const ticket: CoverTicket = { urgent: !idle };
  const job = startJob((jobSignal) => fetchCover(state, path, ticket, jobSignal), () => {
    if (state.coverJobs.get(path) === job) {
      state.coverJobs.delete(path);
      state.coverTickets.delete(path);
    }
  });
  state.coverJobs.set(path, job);
  state.coverTickets.set(path, ticket);
  return joinJob(job, signal);
}

export function createPresetFeed(deps: FeedDeps) {
  const state: SessionState = {
    deps, covers: null, loadJob: null, loadJobForced: false,
    verified: new Map(), coverJobs: new Map(), coverFailures: new Map(),
    coverTickets: new Map(), limiter: createCoverLimiter(),
  };
  return {
    load: (force: boolean, signal: AbortSignal) => loadFeed(state, force, signal),
    cover: (path: string, signal: AbortSignal, idle = false) => coverFile(state, path, signal, idle),
  };
}

export type PresetFeedSession = ReturnType<typeof createPresetFeed>;

/** Starts a load for a screen and returns its cleanup: after cleanup the request is cancelled (unless another screen shares it) and nothing is reported. */
export function watchFeed(session: PresetFeedSession, force: boolean, report: (snapshot: FeedSnapshot) => void): () => void {
  const controller = new AbortController();
  session.load(force, controller.signal).then(
    (snapshot) => { if (!controller.signal.aborted) report(snapshot); },
    () => undefined,
  );
  return () => controller.abort();
}

/** Warms the disk copy of thumbnails no card shows yet, behind every shown card and within the idle share of the download limit. Returns its cleanup. */
export function prefetchCovers(session: PresetFeedSession, covers: readonly string[]): () => void {
  const controller = new AbortController();
  for (const cover of covers) session.cover(cover, controller.signal, true).catch(() => undefined);
  return () => controller.abort();
}

/** Same for one thumbnail; reports only a found address. */
export function watchCover(session: PresetFeedSession, cover: string, report: (uri: string) => void): () => void {
  const controller = new AbortController();
  session.cover(cover, controller.signal).then(
    (uri) => { if (uri && !controller.signal.aborted) report(uri); },
    () => undefined,
  );
  return () => controller.abort();
}
