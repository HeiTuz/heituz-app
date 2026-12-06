import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parsePresetFeed } from "../../shared/preset/feedSchema.js";
import { amzDateOf, sha256Hex, signV4 } from "./sigv4.js";

/**
 * Puts an exported preset feed folder (`feed.json` + `thumbs/`) on a Cloudflare R2 bucket through its S3 compatible API
 *. Order: the thumbnails first, `feed.json` last, so a reader never sees a feed that names a file
 * that is not there yet; a thumbnail already on the bucket under the same key (a digest of its picture) with the same size is
 * skipped; thumbnails the feed no longer names are removed only with `prune`, after the feed is up. Without `execute` nothing is sent:
 * no request of any kind, so a dry run needs no credentials and no network.
 *
 * The credentials arrive as `target` and are used only to sign. They are never written to a report, a log or an error message.
 */

export const FEED_CACHE_CONTROL = "public, max-age=300";
export const THUMB_CACHE_CONTROL = "public, max-age=31536000, immutable";
const REGION = "auto";
const SERVICE = "s3";
const LIST_PAGE = 1000;

export interface R2Target {
  /** `https://<account id>.r2.cloudflarestorage.com`; tests give a loopback address. */
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

export interface PublishOptions {
  /** The exported feed folder. */
  readonly dir: string;
  /** Key prefix in the bucket, e.g. `preset-feed/` (so the feed is `preset-feed/feed.json`). */
  readonly prefix: string;
  readonly prune: boolean;
  /** False: plan only, send nothing. */
  readonly execute: boolean;
  readonly target?: R2Target | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly now?: (() => Date) | undefined;
  readonly maxListPage?: number | undefined;
}

export interface PublishReport {
  readonly dryRun: boolean;
  readonly prefix: string;
  readonly feedVersion: string;
  readonly thumbs: { readonly total: number; readonly uploaded: number; readonly skipped: number; readonly bytesUploaded: number };
  readonly feedUploaded: boolean;
  /** Thumbnails removed from the bucket; null when `prune` is off (or a dry run). */
  readonly pruned: number | null;
}

interface Local {
  readonly feedBytes: Buffer;
  readonly feedVersion: string;
  readonly thumbs: readonly { readonly path: string; readonly bytes: Buffer }[];
}

export function normalizePrefix(raw: string): string {
  const trimmed = raw.replace(/^\/+/, "");
  if (!/^[A-Za-z0-9._/-]*$/.test(trimmed) || trimmed.split("/").includes("..")) throw new Error(`The key prefix "${raw}" has characters this script does not allow.`);
  return trimmed === "" || trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/** Reads and checks the folder before anything is sent: a feed that fails the schema, or one that names a thumbnail the folder lacks, is not published. */
async function readLocal(dir: string): Promise<Local> {
  const root = resolve(dir);
  const feedBytes = await readFile(join(root, "feed.json")).catch(() => {
    throw new Error(`${join(root, "feed.json")} is not readable; give the folder the export wrote.`);
  });
  let raw: unknown;
  try {
    raw = JSON.parse(feedBytes.toString("utf8"));
  } catch {
    throw new Error("feed.json is not JSON.");
  }
  const parsed = parsePresetFeed(raw);
  if (parsed.ok === false) throw new Error(`feed.json is not a valid feed: ${parsed.error}`);
  const paths = [...new Set(parsed.feed.presets.flatMap((preset) => preset.images))].sort();
  const thumbs: { path: string; bytes: Buffer }[] = [];
  for (const path of paths) {
    if (!path.endsWith(".webp")) throw new Error(`${path} is not a .webp thumbnail.`);
    const bytes = await readFile(join(root, path)).catch(() => {
      throw new Error(`The feed names ${path} but the folder has no such file.`);
    });
    thumbs.push({ path, bytes });
  }
  return { feedBytes, feedVersion: parsed.feed.feedVersion, thumbs };
}

class Bucket {
  private readonly send: typeof fetch;
  private readonly now: () => Date;

  constructor(private readonly target: R2Target, send: typeof fetch | undefined, now: (() => Date) | undefined) {
    this.send = send ?? fetch;
    this.now = now ?? (() => new Date());
  }

  private url(key: string, query?: Record<string, string>): URL {
    const url = new URL(`${this.target.endpoint.replace(/\/+$/, "")}/${this.target.bucket}${key === "" ? "" : `/${key}`}`);
    for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value);
    return url;
  }

  private async request(method: string, url: URL, body?: { bytes: Buffer; contentType: string; cacheControl: string }): Promise<Response> {
    const amzDate = amzDateOf(this.now());
    const payloadHash = sha256Hex(body?.bytes ?? "");
    const headers: Record<string, string> = { host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
    if (body) Object.assign(headers, { "content-type": body.contentType, "cache-control": body.cacheControl });
    const { authorization } = signV4({ method, url, headers, payloadHash, accessKeyId: this.target.accessKeyId, secretAccessKey: this.target.secretAccessKey, region: REGION, service: SERVICE, amzDate });
    const sent = { ...headers };
    delete sent.host; // fetch sets Host from the address; the signature covers the same value
    return this.send(url, { method, headers: { ...sent, Authorization: authorization }, ...(body ? { body: new Uint8Array(body.bytes) } : {}) });
  }

  /** The size of the object, or null when there is none. */
  async size(key: string): Promise<number | null> {
    const response = await this.request("HEAD", this.url(key));
    if (response.status === 404) return null;
    if (response.status !== 200) throw new Error(`HEAD ${key}: HTTP ${response.status}`);
    const length = Number(response.headers.get("content-length"));
    return Number.isFinite(length) ? length : -1;
  }

  async put(key: string, bytes: Buffer, contentType: string, cacheControl: string): Promise<void> {
    const response = await this.request("PUT", this.url(key), { bytes, contentType, cacheControl });
    await response.arrayBuffer();
    if (response.status < 200 || response.status > 299) throw new Error(`PUT ${key}: HTTP ${response.status}`);
  }

  async remove(key: string): Promise<void> {
    const response = await this.request("DELETE", this.url(key));
    await response.arrayBuffer();
    if (response.status < 200 || response.status > 299) throw new Error(`DELETE ${key}: HTTP ${response.status}`);
  }

  /** Every key under `prefix`, following the continuation tokens. */
  async list(prefix: string, pageSize: number): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const query: Record<string, string> = { "list-type": "2", prefix, "max-keys": String(pageSize), ...(token ? { "continuation-token": token } : {}) };
      const response = await this.request("GET", this.url("", query));
      const text = await response.text();
      if (response.status !== 200) throw new Error(`LIST ${prefix}: HTTP ${response.status}`);
      for (const match of text.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(match[1]!.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
      token = /<IsTruncated>true<\/IsTruncated>/.test(text) ? /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(text)?.[1] : undefined;
    } while (token);
    return keys;
  }
}

async function upload(bucket: Bucket, prefix: string, local: Local, counts: { uploaded: number; skipped: number; bytes: number }): Promise<void> {
  for (const thumb of local.thumbs) {
    const key = `${prefix}${thumb.path}`;
    if ((await bucket.size(key)) === thumb.bytes.length) {
      counts.skipped += 1;
      continue;
    }
    await bucket.put(key, thumb.bytes, "image/webp", THUMB_CACHE_CONTROL);
    counts.uploaded += 1;
    counts.bytes += thumb.bytes.length;
  }
  // The feed goes last: from here on it names only files that are on the bucket.
  await bucket.put(`${prefix}feed.json`, local.feedBytes, "application/json; charset=utf-8", FEED_CACHE_CONTROL);
}

/** Removes `thumbs/*.webp` keys under the prefix that the feed does not name. Nothing else on the bucket is touched. */
async function prune(bucket: Bucket, prefix: string, local: Local, pageSize: number): Promise<number> {
  const keep = new Set(local.thumbs.map((thumb) => `${prefix}${thumb.path}`));
  const stale = (await bucket.list(`${prefix}thumbs/`, pageSize)).filter((key) => key.endsWith(".webp") && !keep.has(key));
  for (const key of stale) await bucket.remove(key);
  return stale.length;
}

export async function publishFeed(options: PublishOptions): Promise<PublishReport> {
  const prefix = normalizePrefix(options.prefix);
  const local = await readLocal(options.dir);
  const base = { prefix, feedVersion: local.feedVersion };
  if (!options.execute) {
    return { ...base, dryRun: true, thumbs: { total: local.thumbs.length, uploaded: 0, skipped: 0, bytesUploaded: 0 }, feedUploaded: false, pruned: null };
  }
  if (!options.target) throw new Error("No bucket target was given.");
  const bucket = new Bucket(options.target, options.fetch, options.now);
  const counts = { uploaded: 0, skipped: 0, bytes: 0 };
  await upload(bucket, prefix, local, counts);
  const pruned = options.prune ? await prune(bucket, prefix, local, options.maxListPage ?? LIST_PAGE) : null;
  return { ...base, dryRun: false, thumbs: { total: local.thumbs.length, uploaded: counts.uploaded, skipped: counts.skipped, bytesUploaded: counts.bytes }, feedUploaded: true, pruned };
}

export function formatPublishReport(report: PublishReport, options: { readonly bucket: string; readonly prune: boolean }): string {
  const target = `${options.bucket}/${report.prefix}`;
  if (report.dryRun) {
    return [
      `dry run: nothing was sent (no request of any kind). Add --yes to upload.`,
      `would publish feed ${report.feedVersion} to ${target}: ${report.thumbs.total} thumbnails (those already on the bucket with the same size are skipped), then feed.json last`,
      options.prune ? `would then remove thumbs/*.webp under the prefix that the feed no longer names` : `no pruning (add --prune to remove thumbnails the feed no longer names)`,
    ].join("\n");
  }
  return [
    `published feed ${report.feedVersion} to ${target}`,
    `thumbnails: ${report.thumbs.uploaded} uploaded (${report.thumbs.bytesUploaded} bytes), ${report.thumbs.skipped} already there, ${report.thumbs.total} named by the feed`,
    `feed.json uploaded last`,
    report.pruned === null ? `no pruning` : `pruned ${report.pruned} thumbnails the feed no longer names`,
  ].join("\n");
}
