import { basename, dirname } from "node:path";
import type { Express, Request, Response } from "express";
import type { AppConfig } from "../lib/runtimeContext.js";
import { DirectoryFeedSource, type PresetFeedSource } from "../lib/presetFeed/feedSource.js";
import { parseFeedUrl, RemoteFeedSource } from "../lib/presetFeed/remoteFeedSource.js";
import { logWarn } from "../lib/logger.js";
import { familiesOf, parseFeedQuery, sliceFeed } from "../lib/presetFeed/feedQuery.js";
import type { PresetFeedPage } from "../shared/preset/feedTypes.js";
import { categoryForPreset, curateFeed, groupsOf } from "../lib/presetFeed/curation.js";

/**
 * The preset feed: the styles produced outside the app. Two read-only routes:
 *   GET /api/presets/feed                list, newest first: ?limit= ?cursor= ?family= ?q=
 *   GET /api/presets/feed/thumb/:name    a thumbnail the feed names
 * A missing or unreadable feed is not an error: the list answers `status: "none"` or `"invalid"` with no presets, and the app
 * has no styles to show. Nothing here starts a generation or reads outside the feed directory.
 */

const THUMB_URL = "/api/presets/feed/thumb/";
const THUMB_NAME = /^[A-Za-z0-9_-]{1,64}\.(?:webp|jpg|jpeg|png)$/;
const THUMB_TYPES: Readonly<Record<string, string>> = { webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" };

type PresetsConfig = Pick<AppConfig["presets"], "feedDir"> & Partial<Omit<AppConfig["presets"], "feedDir">>;

/**
 * The source the app reads. With `IMGGEN2_PRESET_FEED_URL` (https only) it is the hosted feed's downloaded copy, then the local
 * feed folder (`IMGGEN2_PRESET_FEED_DIR`, else `<config dir>/preset-feed`); without it, the local folder. The offline preview never
 * uses the hosted feed. A setting that is not an https address is logged and ignored.
 */
export function resolvePresetFeedSource(config: { readonly presets: PresetsConfig }, options: { readonly offline?: boolean } = {}): PresetFeedSource {
  const { presets } = config;
  const local = new DirectoryFeedSource(presets.feedDir);
  const address = options.offline ? "" : (presets.feedUrl ?? "");
  if (address === "") return local;
  const parsed = parseFeedUrl(address);
  if (parsed.ok === false) {
    logWarn("preset-feed", "remote_url_refused", { error: parsed.error });
    return local;
  }
  return new RemoteFeedSource({
    url: parsed.url, cacheDir: presets.feedCacheDir ?? `${presets.feedDir}-cache`, local, intervalMs: presets.feedRefreshMs ?? 6 * 60 * 60 * 1000,
    limits: { feedBytes: presets.feedMaxBytes ?? 8 * 1024 * 1024, thumbBytes: presets.feedThumbMaxBytes ?? 2 * 1024 * 1024, thumbsBytes: presets.feedThumbsMaxBytes ?? 256 * 1024 * 1024 },
  });
}

const addressOf = (path: string): string => `${THUMB_URL}${path.slice("thumbs/".length)}`;

function badQuery(res: Response, message: string): void {
  res.status(400).json({ error: { code: "INVALID_QUERY", message } });
}

async function sendPage(source: PresetFeedSource, req: Request, res: Response): Promise<void> {
  const parsed = parseFeedQuery(req.query);
  if (parsed.ok === false) return badQuery(res, parsed.message);
  const { status, feed: rawFeed } = await source.load();
  const feed = rawFeed ? curateFeed(rawFeed) : null;
  const slice = feed ? sliceFeed(feed, parsed.query, addressOf) : { total: 0, presets: [], nextCursor: null };
  const page: PresetFeedPage = {
    ok: true, status, feedVersion: feed?.feedVersion ?? null, generatedAt: feed?.generatedAt ?? null,
    total: slice.total, families: feed ? familiesOf(feed.presets) : [], groups: feed ? groupsOf(feed.presets) : [], presets: slice.presets, nextCursor: slice.nextCursor,
  };
  res.json(page);
}

async function sendThumb(source: PresetFeedSource, req: Request, res: Response): Promise<void> {
  const name = String(req.params.name ?? "");
  const file = THUMB_NAME.test(name) ? await source.thumbFile(`thumbs/${name}`) : null;
  if (!file) {
    res.status(404).json({ error: { code: "NOT_FOUND", message: "No such thumbnail" } });
    return;
  }
  res.setHeader("Content-Type", THUMB_TYPES[name.split(".").pop()!] ?? "application/octet-stream");
  res.setHeader("X-Content-Type-Options", "nosniff");
  // A thumbnail's name is a digest of its source and recipe, so a name never changes what it shows.
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  // With a root, only the part below it is checked for dot folders: a feed folder under `.heituz` or `.offline-preview-data` is fine.
  res.sendFile(basename(file), { root: dirname(file), dotfiles: "deny", cacheControl: false });
}

export function registerPresetFeedRoutes(app: Express, ctx: { readonly config: { readonly presets: PresetsConfig } }, source: PresetFeedSource = resolvePresetFeedSource(ctx.config)): void {
  app.get("/api/presets/feed", (req, res) => sendPage(source, req, res));
  app.get("/api/presets/feed/thumb/:name", (req, res) => sendThumb(source, req, res));
  app.get("/api/presets/feed/:id", async (req, res) => {
    const { feed } = await source.load();
    const preset = feed ? curateFeed(feed).presets.find((item) => item.id === req.params.id) : undefined;
    if (!preset) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "No such preset" } });
      return;
    }
    res.json({ ok: true, preset: { ...preset, group: categoryForPreset(preset), cover: addressOf(preset.cover), images: preset.images.map(addressOf) } });
  });
}
