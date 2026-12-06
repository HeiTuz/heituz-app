import { mkdir, readdir, readFile, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { comparePresets, parsePresetFeed } from "../../shared/preset/feedSchema.js";
import type { PresetFeed } from "../../shared/preset/feedTypes.js";
import { logWarn } from "../logger.js";
import { resolvePublicDownloadTarget } from "../grokImageDownloadPolicy.js";
import { pinnedHttpGet, PinnedBodyTooLarge, readPinnedBody, type PinnedHttpResponse } from "../pinnedHttpGet.js";
import { DirectoryFeedSource, type LoadedFeed, type PresetFeedSource } from "./feedSource.js";
import { writeAtomic } from "./thumbnails.js";

/**
 * The hosted copy of the preset feed. The server downloads `feed.json` and the thumbnails it
 * names into a cache folder of its own and the app reads that folder with the same `DirectoryFeedSource` it uses for a local feed,
 * so the routes and the renderer never see the hosted address. Order of what answers: the cache, then the local feed folder, then
 * nothing (the app has no styles to show).
 *
 * A refresh changes the cache only when the whole new feed checks out: schema, size limits, and every thumbnail present, `image/webp`
 * and WebP bytes. Thumbnails go in first and `feed.json` last, so the cache never names a file it does not have. A refresh that fails
 * leaves the previous cache as it was.
 *
 * Network rules: https only, public addresses only (the destination is resolved and pinned, see `grokImageDownloadPolicy.ts`), and
 * only the origin of the configured address is ever asked: thumbnails are `thumbs/<name>` beside `feed.json`, a redirect to another
 * origin is refused.
 */

export interface RemoteFeedLimits {
  /** `feed.json`, in bytes. */
  readonly feedBytes: number;
  /** One thumbnail. */
  readonly thumbBytes: number;
  /** All thumbnails the feed names, together. */
  readonly thumbsBytes: number;
}

/** One GET to the destination, with the destination checked. Replaced in tests; the default allows public https hosts only. */
export type FeedGet = (url: URL, headers: Record<string, string>, signal: AbortSignal) => Promise<PinnedHttpResponse>;

export interface Scheduler {
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface RemoteFeedSourceOptions {
  readonly url: URL;
  readonly cacheDir: string;
  /** Answers when the cache has no feed (the local feed folder). */
  readonly local: PresetFeedSource;
  readonly intervalMs: number;
  readonly limits: RemoteFeedLimits;
  readonly get?: FeedGet | undefined;
  readonly now?: (() => number) | undefined;
  readonly scheduler?: Scheduler | undefined;
  /** Time allowed for one request, headers to last byte. */
  readonly timeoutMs?: number | undefined;
}

export type RefreshResult =
  | { readonly status: "updated" | "unchanged"; readonly thumbsDownloaded: number; readonly reason?: undefined }
  | { readonly status: "not_modified"; readonly thumbsDownloaded: 0; readonly reason?: undefined }
  | { readonly status: "failed"; readonly thumbsDownloaded: number; readonly reason: string };

export type FeedUrlParse = { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly error: string };

/** The configured address: an https URL of `feed.json` without credentials. */
export function parseFeedUrl(raw: string): FeedUrlParse {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: "not a URL" };
  }
  if (url.protocol !== "https:") return { ok: false, error: "only https is allowed" };
  if (url.username !== "" || url.password !== "") return { ok: false, error: "credentials in the address are not allowed" };
  url.hash = "";
  return { ok: true, url };
}

class RemoteFeedError extends Error {
  constructor(readonly code: string, detail?: string) {
    super(detail === undefined ? code : `${code} (${detail})`);
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_HOPS = 3;
const DEFAULT_TIMEOUT_MS = 30_000;
const THUMBS_AT_ONCE = 4;
const THUMB_DIR = "thumbs";

const defaultGet: FeedGet = async (url, headers, signal) => {
  // Refused before any connection: not https, a literal or resolved address that is not public.
  const target = await resolvePublicDownloadTarget(url, signal).catch((error: unknown) => {
    signal.throwIfAborted();
    throw new RemoteFeedError("destination_refused", error instanceof Error ? error.message : String(error));
  });
  return pinnedHttpGet(target, signal, { headers });
};

interface Meta {
  readonly url: string;
  readonly etag?: string;
  readonly lastModified?: string;
  readonly checkedAt: string;
  readonly feedVersion: string;
}

interface Fetched {
  readonly status: number;
  readonly headers: PinnedHttpResponse["headers"];
  readonly body: Buffer | null;
}

const mediaType = (value: string | null): string => (value ?? "").split(";")[0]!.trim().toLowerCase();
const isWebp = (bytes: Buffer): boolean => bytes.length > 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";

export class RemoteFeedSource implements PresetFeedSource {
  readonly kind = "remote" as const;
  private readonly cache: DirectoryFeedSource;
  private active: PresetFeedSource;
  private inflight: Promise<RefreshResult> | null = null;
  private readonly get: FeedGet;
  private readonly now: () => number;
  private readonly scheduler: Scheduler;

  constructor(private readonly options: RemoteFeedSourceOptions) {
    this.cache = new DirectoryFeedSource(options.cacheDir);
    this.active = this.cache;
    this.get = options.get ?? defaultGet;
    this.now = options.now ?? Date.now;
    this.scheduler = options.scheduler ?? { setInterval: (run, ms) => { const handle = setInterval(run, ms); handle.unref(); return handle; }, clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout) };
  }

  async load(): Promise<LoadedFeed> {
    const cached = await this.cache.load();
    if (cached.status === "ready") {
      this.active = this.cache;
      return cached;
    }
    this.active = this.options.local;
    return this.options.local.load();
  }

  async thumbFile(relativePath: string): Promise<string | null> {
    await this.load();
    return this.active.thumbFile(relativePath);
  }

  /** Checks the host now and then every `intervalMs`. Returns the function that stops it. Failures are logged, never thrown. */
  startRefresh(): () => void {
    void this.refresh();
    const handle = this.scheduler.setInterval(() => void this.refresh(), this.options.intervalMs);
    return () => this.scheduler.clearInterval(handle);
  }

  /** One check of the host. Calls that overlap share one run. */
  refresh(): Promise<RefreshResult> {
    this.inflight ??= this.refreshOnce().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async refreshOnce(): Promise<RefreshResult> {
    const progress = { downloaded: 0 };
    try {
      return await this.run(progress);
    } catch (error) {
      const reason = error instanceof RemoteFeedError ? error.message : error instanceof Error ? `network (${error.message})` : "network";
      logWarn("preset-feed", "remote_refresh_failed", { host: this.options.url.host, path: this.options.url.pathname, reason });
      return { status: "failed", thumbsDownloaded: progress.downloaded, reason };
    }
  }

  private async run(progress: { downloaded: number }): Promise<RefreshResult> {
    const { url, cacheDir } = this.options;
    const previous = await this.conditions();
    const feedResponse = await this.fetch(url, previous.headers, this.options.limits.feedBytes, "feed");
    if (feedResponse.status === 304 && previous.meta) {
      await this.writeMeta({ ...previous.meta, checkedAt: this.checkedAt() });
      return { status: "not_modified", thumbsDownloaded: 0 };
    }
    if (feedResponse.status !== 200 || !feedResponse.body) throw new RemoteFeedError("feed_http", String(feedResponse.status));
    const text = feedResponse.body.toString("utf8");
    const feed = this.validate(text);
    const names = [...new Set(feed.presets.flatMap((preset) => preset.images))];
    await mkdir(join(cacheDir, THUMB_DIR), { recursive: true });
    await this.fetchThumbs(names, progress);
    const changed = (await readFile(join(cacheDir, "feed.json"), "utf8").catch(() => null)) !== text;
    if (changed) await writeAtomic(join(cacheDir, "feed.json"), text);
    const etag = feedResponse.headers.get("etag");
    const lastModified = feedResponse.headers.get("last-modified");
    await this.writeMeta({ url: url.href, ...(etag ? { etag } : {}), ...(lastModified ? { lastModified } : {}), checkedAt: this.checkedAt(), feedVersion: feed.feedVersion });
    await this.prune(new Set(names));
    return { status: changed ? "updated" : "unchanged", thumbsDownloaded: progress.downloaded };
  }

  private checkedAt(): string {
    return new Date(this.now()).toISOString();
  }

  /** What to send so an unchanged feed answers 304: only when the cache holds a feed that came from this address. */
  private async conditions(): Promise<{ meta: Meta | null; headers: Record<string, string> }> {
    const meta = await this.readMeta();
    const hasFeed = (await stat(join(this.options.cacheDir, "feed.json")).catch(() => null))?.isFile() === true;
    if (!meta || !hasFeed || meta.url !== this.options.url.href) return { meta: null, headers: {} };
    return { meta, headers: { ...(meta.etag ? { "If-None-Match": meta.etag } : {}), ...(meta.lastModified ? { "If-Modified-Since": meta.lastModified } : {}) } };
  }

  private async readMeta(): Promise<Meta | null> {
    try {
      const value: unknown = JSON.parse(await readFile(join(this.options.cacheDir, "feed.meta.json"), "utf8"));
      const meta = value as Partial<Meta>;
      return typeof meta.url === "string" && typeof meta.checkedAt === "string" && typeof meta.feedVersion === "string" ? (meta as Meta) : null;
    } catch {
      return null;
    }
  }

  private async writeMeta(meta: Meta): Promise<void> {
    await mkdir(this.options.cacheDir, { recursive: true });
    await writeAtomic(join(this.options.cacheDir, "feed.meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  }

  private validate(text: string): PresetFeed {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new RemoteFeedError("feed_invalid", "not JSON");
    }
    const parsed = parsePresetFeed(raw);
    if (parsed.ok === false) throw new RemoteFeedError("feed_invalid", parsed.error);
    const feed = { ...parsed.feed, presets: [...parsed.feed.presets].sort(comparePresets) };
    for (const preset of feed.presets) {
      for (const image of preset.images) if (!image.endsWith(".webp")) throw new RemoteFeedError("feed_invalid", `${preset.id}: ${image} is not a .webp thumbnail`);
    }
    return feed;
  }

  /** Downloads the thumbnails the cache lacks. Names are digests, so one that is there is the same picture. */
  private async fetchThumbs(paths: readonly string[], progress: { downloaded: number }): Promise<void> {
    const { cacheDir, limits } = this.options;
    let total = 0;
    const missing: string[] = [];
    for (const path of paths) {
      const info = await stat(join(cacheDir, path)).catch(() => null);
      if (info?.isFile() && info.size > 0) total += info.size;
      else missing.push(path);
    }
    if (total > limits.thumbsBytes) throw new RemoteFeedError("thumbs_too_large", `${total} bytes`);
    const queue = [...missing];
    let stopped = false;
    const worker = async (): Promise<void> => {
      try {
        for (let path = queue.shift(); path !== undefined && !stopped; path = queue.shift()) {
          const bytes = await this.thumb(path);
          total += bytes.length;
          if (total > limits.thumbsBytes) throw new RemoteFeedError("thumbs_too_large", `${total} bytes`);
          await writeAtomic(join(cacheDir, path), bytes);
          progress.downloaded += 1;
        }
      } catch (error) {
        stopped = true; // the other workers finish the thumbnail they are on and take no more
        throw error;
      }
    };
    await Promise.all(Array.from({ length: Math.min(THUMBS_AT_ONCE, queue.length) }, worker));
  }

  private async thumb(path: string): Promise<Buffer> {
    // `thumbs/<name>` is a plain relative path (the schema allows nothing else), so it resolves beside feed.json on the same origin.
    const response = await this.fetch(new URL(path, this.options.url), {}, this.options.limits.thumbBytes, "thumb");
    if (response.status !== 200 || !response.body) throw new RemoteFeedError(`thumb_http_${response.status}`, path);
    if (mediaType(response.headers.get("content-type")) !== "image/webp") throw new RemoteFeedError("thumb_type", `${path}: ${response.headers.get("content-type") ?? "none"}`);
    if (!isWebp(response.body)) throw new RemoteFeedError("thumb_not_webp", path);
    return response.body;
  }

  /** One GET with same-origin redirects only, a time limit and a byte limit. 304 and error statuses come back with no body. */
  private async fetch(start: URL, headers: Record<string, string>, maxBytes: number, what: "feed" | "thumb"): Promise<Fetched> {
    const signal = AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let url = start;
    for (let hop = 0; ; hop++) {
      const response = await this.get(url, headers, signal);
      if (REDIRECTS.has(response.status)) {
        const location = response.headers.get("location");
        response.cancel();
        if (!location?.trim()) throw new RemoteFeedError("redirect_without_location");
        if (hop >= MAX_HOPS) throw new RemoteFeedError("too_many_redirects");
        url = new URL(location, url);
        if (url.origin !== this.options.url.origin) throw new RemoteFeedError("redirect_cross_origin", url.origin);
        continue;
      }
      if (response.status !== 200) {
        response.cancel();
        return { status: response.status, headers: response.headers, body: null };
      }
      try {
        return { status: 200, headers: response.headers, body: await readPinnedBody(response, maxBytes) };
      } catch (error) {
        if (error instanceof PinnedBodyTooLarge) throw new RemoteFeedError(`${what}_too_large`, `over ${maxBytes} bytes`);
        throw error;
      }
    }
  }

  /** Removes the cached thumbnails the new feed no longer names, and temp files a stopped download left. */
  private async prune(keep: ReadonlySet<string>): Promise<void> {
    const directory = join(this.options.cacheDir, THUMB_DIR);
    for (const name of await readdir(directory).catch(() => [] as string[])) {
      if (/\.tmp$/.test(name) || (name.endsWith(".webp") && !keep.has(`${THUMB_DIR}/${name}`))) await unlink(join(directory, name)).catch(() => undefined);
    }
  }
}
