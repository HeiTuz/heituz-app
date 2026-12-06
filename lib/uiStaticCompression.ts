// Transfer compression for the built UI (ui/dist). A middleware in front of express.static answers with a brotli or
// gzip variant held in memory when every condition is clear, and calls next() otherwise, so the uncompressed
// express.static response stays the fallback for anything unusual.
import express from "express";
import type { Request, RequestHandler, Response } from "express";
import type { Stats } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { errInfo } from "./errInfo.js";
import { logWarn } from "./logger.js";

export type UiStaticEncoding = "br" | "gzip";
export type UiStaticSettings = {
  compression: boolean;
  /** Files below this size are not worth a variant. */
  minBytes: number;
  /** Larger files (the retouch wasm runtime, models) are sent as they are. */
  maxSourceBytes: number;
  /** Upper bound for all compressed bodies kept in memory. */
  cacheMaxBytes: number;
  brotliQuality: number;
};
export type UiStaticHeaderSetter = (res: Response, filePath: string, stats: Stats) => void;
export type UiStaticCompressor = (encoding: UiStaticEncoding, source: Buffer) => Promise<Buffer>;
export type UiStaticStats = { compressions: number; cachedBytes: number; cachedEntries: number };

// Text formats ui/dist ships. Images, woff2 and the MediaPipe models are already compressed. wasm would shrink, but
// the only one is 13 MB: it is outside maxSourceBytes and would cost seconds on first use and megabytes of cache.
const COMPRESSIBLE_EXTENSIONS = new Set([".js", ".mjs", ".css", ".html", ".svg", ".json", ".map", ".txt"]);
const SERVER_PREFERENCE: readonly UiStaticEncoding[] = ["br", "gzip"];
// Escaped separators, dots and NUL are left to express.static, which has its own rules for them.
const AMBIGUOUS_ESCAPE = /%(?:2f|5c|2e|00)/i;
const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

function qualityOf(params: string[]): number {
  const raw = params.map((param) => /^q\s*=\s*(.*)$/.exec(param)?.[1]).find((value) => value !== undefined);
  if (raw === undefined) return 1;
  const value = raw === "" ? Number.NaN : Number(raw);
  return value >= 0 && value <= 1 ? value : 0;
}

/** Picks br or gzip from Accept-Encoding, or null when the client should get the identity response. */
export function negotiateUiStaticEncoding(header: string | undefined): UiStaticEncoding | null {
  if (!header) return null;
  const weights = new Map<string, number>();
  for (const item of header.split(",")) {
    const [coding, ...params] = item.split(";").map((part) => part.trim().toLowerCase());
    if (coding) weights.set(coding, qualityOf(params));
  }
  let best: UiStaticEncoding | null = null;
  let bestWeight = 0;
  for (const coding of SERVER_PREFERENCE) {
    const weight = weights.get(coding) ?? weights.get("*") ?? 0;
    if (weight > bestWeight) { best = coding; bestWeight = weight; }
  }
  const identity = weights.get("identity");
  return identity !== undefined && identity > bestWeight ? null : best;
}

function requestedEncoding(req: Request): UiStaticEncoding | null {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  const { headers } = req;
  if (headers.range || headers["if-match"] || headers["if-unmodified-since"]) return null;
  return negotiateUiStaticEncoding(headers["accept-encoding"]?.toString());
}

/** Path segments below the root, or null for anything express.static refuses or that needs its judgement. */
function assetSegments(urlPath: string): string[] | null {
  if (AMBIGUOUS_ESCAPE.test(urlPath)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (!decoded.startsWith("/") || /[\0\\:]/.test(decoded)) return null;
  const segments = decoded.slice(1).split("/");
  if (segments[segments.length - 1] === "") segments[segments.length - 1] = "index.html";
  return segments.some((segment) => segment === "" || segment.startsWith(".")) ? null : segments;
}

type LocatedAsset = { servedPath: string; realPath: string; stats: Stats };

async function locateAsset(root: string, urlPath: string): Promise<LocatedAsset | null> {
  const segments = assetSegments(urlPath);
  if (!segments) return null;
  try {
    const realPath = join(await realpath(root), ...segments);
    // A symbolic link anywhere below the root (or a differently cased name) resolves to another path.
    if (await realpath(realPath) !== realPath) return null;
    const stats = await stat(realPath);
    return stats.isFile() ? { servedPath: join(root, ...segments), realPath, stats } : null;
  } catch {
    return null;
  }
}

function compressible(filePath: string, size: number, settings: UiStaticSettings): boolean {
  return COMPRESSIBLE_EXTENSIONS.has(extname(filePath).toLowerCase()) && size >= settings.minBytes && size <= settings.maxSourceBytes;
}

/** A cheap look at the URL alone: a directory request (index.html) or a text extension. */
function mayBeCompressible(urlPath: string): boolean {
  return urlPath.endsWith("/") || COMPRESSIBLE_EXTENSIONS.has(extname(urlPath).toLowerCase());
}

type CacheEntry = { size: number; mtimeMs: number; body: Buffer | null };

/** Compressed bodies by file and encoding, least recently used first. A null body records "not smaller, or too large to keep". */
class VariantCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly pending = new Map<string, Promise<Buffer | null>>();
  private bytes = 0;
  private compressions = 0;
  constructor(private readonly maxBytes: number, private readonly compress: UiStaticCompressor) {}

  stats(): UiStaticStats {
    return { compressions: this.compressions, cachedBytes: this.bytes, cachedEntries: this.entries.size };
  }

  get(asset: LocatedAsset, encoding: UiStaticEncoding): Promise<Buffer | null> {
    const key = `${asset.realPath}\0${encoding}`;
    const { size, mtimeMs } = asset.stats;
    const hit = this.entries.get(key);
    if (hit && hit.size === size && hit.mtimeMs === mtimeMs) {
      this.entries.delete(key);
      this.entries.set(key, hit);
      return Promise.resolve(hit.body);
    }
    // Requests that arrive while the first one is still compressing share its result.
    const pendingKey = `${key}\0${size}\0${mtimeMs}`;
    const running = this.pending.get(pendingKey);
    if (running) return running;
    const started = this.build(key, asset, encoding).finally(() => this.pending.delete(pendingKey));
    this.pending.set(pendingKey, started);
    return started;
  }

  private async build(key: string, asset: LocatedAsset, encoding: UiStaticEncoding): Promise<Buffer | null> {
    const { size, mtimeMs } = asset.stats;
    this.compressions += 1;
    let body: Buffer | null;
    try {
      const source = await readFile(asset.realPath);
      if (source.length !== size) return null;
      const compressed = await this.compress(encoding, source);
      // A variant too large to keep would be compressed again on every request, so the plain file is sent instead.
      body = compressed.length < source.length && compressed.length <= this.maxBytes ? compressed : null;
    } catch (error) {
      logWarn("uiStatic", "compression-failed", { file: basename(asset.realPath), encoding, message: errInfo(error).message });
      return null;
    }
    this.store(key, { size, mtimeMs, body });
    return body;
  }

  private store(key: string, entry: CacheEntry): void {
    this.remove(key);
    const cost = entry.body?.length ?? 0;
    this.entries.set(key, entry);
    this.bytes += cost;
    for (const oldest of this.entries.keys()) {
      if (this.bytes <= this.maxBytes) break;
      this.remove(oldest);
    }
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes -= entry.body?.length ?? 0;
  }
}

function addVaryAcceptEncoding(res: Response): void {
  const current = res.getHeader("Vary");
  const fields = current === undefined ? [] : String(current).split(",").map((field) => field.trim()).filter(Boolean);
  if (fields.some((field) => field === "*" || field.toLowerCase() === "accept-encoding")) return;
  res.setHeader("Vary", [...fields, "Accept-Encoding"].join(", "));
}

/** Same shape as express.static's weak ETag, with the encoding added so the variants never validate each other. */
function variantEtag(stats: Stats, encoding: UiStaticEncoding): string {
  return `W/"${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}-${encoding}"`;
}

type Variant = { asset: LocatedAsset; encoding: UiStaticEncoding; body: Buffer };

/** Mirrors the order express.static uses: caller's headers first, then defaults for whatever is still unset. */
function sendVariant(req: Request, res: Response, variant: Variant, setHeaders: UiStaticHeaderSetter): void {
  const { asset, encoding, body } = variant;
  setHeaders(res, asset.servedPath, asset.stats);
  if (!res.getHeader("Cache-Control")) res.setHeader("Cache-Control", "public, max-age=0");
  if (!res.getHeader("Last-Modified")) res.setHeader("Last-Modified", asset.stats.mtime.toUTCString());
  res.setHeader("ETag", variantEtag(asset.stats, encoding));
  if (!res.getHeader("Content-Type")) res.type(extname(asset.servedPath));
  addVaryAcceptEncoding(res);
  if (req.fresh) {
    res.removeHeader("Content-Type");
    res.status(304).end();
    return;
  }
  res.setHeader("Content-Encoding", encoding);
  res.setHeader("Content-Length", body.length);
  if (req.method === "HEAD") res.end();
  else res.end(body);
}

function defaultCompressor(settings: UiStaticSettings): UiStaticCompressor {
  return (encoding, source) => encoding === "br"
    ? brotliAsync(source, { params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: settings.brotliQuality,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: source.length,
    } })
    : gzipAsync(source);
}

/**
 * Handlers that serve `root`: the compression middleware (unless switched off) followed by express.static.
 * `setHeaders` runs for both, so a compressed response carries the headers the plain one does.
 */
export function createUiStatic(
  root: string,
  setHeaders: UiStaticHeaderSetter,
  settings: UiStaticSettings,
  compress: UiStaticCompressor = defaultCompressor(settings),
): { handlers: RequestHandler[]; stats: () => UiStaticStats } {
  const staticRoot = resolve(root);
  const cache = new VariantCache(settings.cacheMaxBytes, compress);
  if (!settings.compression) {
    return { handlers: [express.static(staticRoot, { setHeaders })], stats: () => cache.stats() };
  }
  const compressed: RequestHandler = async (req, res, next) => {
    // API calls, generated images and every other non-text path leave before any file system call.
    const encoding = mayBeCompressible(req.path) ? requestedEncoding(req) : null;
    const asset = encoding && await locateAsset(staticRoot, req.path);
    if (!encoding || !asset || !compressible(asset.realPath, asset.stats.size, settings)) return next();
    const body = await cache.get(asset, encoding);
    if (!body) return next();
    sendVariant(req, res, { asset, encoding, body }, setHeaders);
  };
  // The identity response of a file that also has compressed variants must say so, or a shared cache mixes them up.
  const plain = express.static(staticRoot, {
    setHeaders: (res: Response, filePath: string, stats: Stats) => {
      setHeaders(res, filePath, stats);
      if (compressible(filePath, stats.size, settings)) addVaryAcceptEncoding(res);
    },
  });
  return { handlers: [compressed, plain], stats: () => cache.stats() };
}
