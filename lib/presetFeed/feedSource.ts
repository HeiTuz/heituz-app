import { readFile, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { parsePresetFeed } from "../../shared/preset/feedSchema.js";
import type { PresetFeed } from "../../shared/preset/feedTypes.js";
import { logWarn } from "../logger.js";
import { curateFeed } from "./curation.js";

/**
 * Where the app reads the preset feed from. The app only asks a source for the feed and for a thumbnail file; where they come from
 * is the source's business. `DirectoryFeedSource` (a folder with `feed.json` and `thumbs/`, what the export writes) is the only
 * one that reads a folder; `RemoteFeedSource` (remoteFeedSource.ts) keeps a downloaded copy of a hosted feed in such a folder and
 * is chosen in `resolvePresetFeedSource`. Nothing else knows the difference.
 */

export interface LoadedFeed {
  /** `none`: no feed there. `invalid`: there is one the app cannot read. Either way the app has no styles to show. */
  readonly status: "ready" | "none" | "invalid";
  readonly feed: PresetFeed | null;
}

export interface PresetFeedSource {
  readonly kind: "directory" | "remote";
  load(): Promise<LoadedFeed>;
  /** The file of a thumbnail the loaded feed names (`thumbs/<name>`), or null for anything else. */
  thumbFile(relativePath: string): Promise<string | null>;
  /** A source that keeps itself up to date starts doing so and returns the function that stops it; the server calls this once at start. */
  startRefresh?(): () => void;
}

const NONE: LoadedFeed = { status: "none", feed: null };
const INVALID: LoadedFeed = { status: "invalid", feed: null };

export class DirectoryFeedSource implements PresetFeedSource {
  readonly kind = "directory" as const;
  private readonly root: string;
  private cached: { readonly signature: string; readonly loaded: LoadedFeed; readonly thumbs: ReadonlySet<string> } | null = null;

  constructor(directory: string) {
    this.root = resolve(directory);
  }

  async load(): Promise<LoadedFeed> {
    const path = join(this.root, "feed.json");
    const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") logWarn("preset-feed", "stat_failed", { path, error: error.message });
      return null;
    });
    if (!info?.isFile()) {
      this.cached = null;
      return NONE;
    }
    const signature = `${info.mtimeMs}:${info.size}`;
    if (this.cached?.signature === signature) return this.cached.loaded;
    const loaded = await this.read(path);
    const thumbs = new Set(loaded.feed?.presets.flatMap((preset) => preset.images) ?? []);
    this.cached = { signature, loaded, thumbs };
    return loaded;
  }

  private async read(path: string): Promise<LoadedFeed> {
    try {
      const parsed = parsePresetFeed(JSON.parse(await readFile(path, "utf8")));
      // The pages rely on newest-first; a feed written by hand or by another tool is put in that order here.
      if (parsed.ok === true) return { status: "ready", feed: curateFeed(parsed.feed) };
      logWarn("preset-feed", "invalid", { path, error: parsed.error });
    } catch (error) {
      logWarn("preset-feed", "unreadable", { path, error: error instanceof Error ? error.message : String(error) });
    }
    return INVALID;
  }

  async thumbFile(relativePath: string): Promise<string | null> {
    await this.load();
    if (!this.cached?.thumbs.has(relativePath)) return null;
    const file = resolve(this.root, relativePath);
    if (!file.startsWith(this.root + sep)) return null;
    const info = await stat(file).catch(() => null);
    return info?.isFile() ? file : null;
  }
}
