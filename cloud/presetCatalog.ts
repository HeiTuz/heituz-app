import { readFileSync, statSync } from 'node:fs';
import { parsePresetFeed } from '../shared/preset/feedSchema.js';
import type { StyleLookupItem, StylePromptResolver } from './enrollment.js';

function parseCatalog(raw: unknown): Map<string, StyleLookupItem> {
  const parsed = parsePresetFeed(raw);
  if ('error' in parsed) throw new Error(`invalid preset feed: ${parsed.error}`);
  const catalog = new Map<string, StyleLookupItem>();
  for (const preset of parsed.feed.presets) {
    catalog.set(preset.id, { prompt: preset.prompt, ...(preset.people !== undefined ? { people: preset.people } : {}) });
  }
  return catalog;
}

export function loadPresetCatalogFromPath(filePath: string): Map<string, StyleLookupItem> {
  return parseCatalog(JSON.parse(readFileSync(filePath, 'utf8')));
}

export function createFileStyleResolver(filePath: string, onError?: (error: unknown) => void): StylePromptResolver {
  let lastMtimeMs: number | undefined;
  let lastSize: number | undefined;
  let catalog: Map<string, StyleLookupItem> | undefined;
  return styleId => {
    try {
      const stat = statSync(filePath);
      if (catalog === undefined || stat.mtimeMs !== lastMtimeMs || stat.size !== lastSize) {
        catalog = loadPresetCatalogFromPath(filePath);
        lastMtimeMs = stat.mtimeMs;
        lastSize = stat.size;
      }
    } catch (error) {
      onError?.(error);
    }
    return catalog?.get(styleId);
  };
}

export interface UrlStyleResolverOptions {
  readonly ttlMs?: number;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly onError?: (error: unknown) => void;
}

export function createUrlStyleResolver(feedUrl: string, options: UrlStyleResolverOptions = {}): StylePromptResolver {
  const ttlMs = options.ttlMs ?? 60_000;
  const timeoutMs = options.timeoutMs ?? 5_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  let expiresAt = 0;
  let catalog: Map<string, StyleLookupItem> | undefined;
  let inflight: Promise<void> | undefined;
  async function refresh(): Promise<void> {
    try {
      const res = await fetchImpl(feedUrl, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`preset feed http ${res.status}`);
      catalog = parseCatalog(await res.json());
      expiresAt = now() + ttlMs;
    } catch (error) {
      options.onError?.(error);
    }
  }
  return async styleId => {
    if (catalog === undefined || now() >= expiresAt) {
      inflight ??= refresh().finally(() => { inflight = undefined; });
      await inflight;
    }
    return catalog?.get(styleId);
  };
}
