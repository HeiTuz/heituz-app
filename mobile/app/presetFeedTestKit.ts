import { PRESET_FEED_SCHEMA, type PresetFeed, type PresetFeedItem } from "../../shared/preset/feedTypes";
import { createPresetFeed, parseFeedUrl, type FeedFetchInit, type FeedFetchResponse, type FeedStore } from "./presetFeedCore";

export const FEED_ADDRESS = "https://feed.example.test/preset-feed/feed.json";
export const THUMB_ADDRESS = "https://feed.example.test/preset-feed/thumbs/";

export function item(id: string, over: Partial<PresetFeedItem> = {}): PresetFeedItem {
  return {
    id, title: id, family: "front-camera selfie", date: "2026-10-28", slot: "lunch",
    publishedAt: "2026-10-28T03:00:00.000Z", cover: "thumbs/a.webp", images: ["thumbs/a.webp"],
    prompt: "style " + id, aspect: "4:5", modelLabel: "Test", source: { kind: "threads" }, ...over,
  };
}

export const feedOf = (presets: readonly PresetFeedItem[]): PresetFeed => ({
  schema: PRESET_FEED_SCHEMA, feedVersion: "0123456789abcdef", generatedAt: "2026-10-28T05:00:00.000Z", presets,
});

export const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
export const webp = (size = 32) => Uint8Array.from({ length: size }, (_unused, index) => "RIFF\0\0\0\0WEBP".charCodeAt(index) || 0);
export const jpeg = () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

interface Reply {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly chunks?: readonly Uint8Array[];
  readonly redirected?: boolean;
  readonly cancelled?: { value: boolean };
}

export function reply({ status = 200, headers = {}, chunks = [], redirected = false, cancelled }: Reply): FeedFetchResponse {
  let next = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[next++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() {
      if (cancelled) cancelled.value = true;
    },
  });
  const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return { status, redirected, headers: { get: (name) => lower[name.toLowerCase()] ?? null }, body };
}

export const json = (value: unknown, headers: Record<string, string> = {}) =>
  reply({ headers: { "content-type": "application/json", ...headers }, chunks: [encode(value)] });
export const image = (bytes: Uint8Array, type = "image/webp") => reply({ headers: { "content-type": type }, chunks: [bytes] });

export type Route = (init: FeedFetchInit) => FeedFetchResponse | Promise<FeedFetchResponse>;

export function setup(options: { feedUrl?: string | null; timeoutMs?: number } = {}) {
  const files = new Map<string, Uint8Array>();
  const writes: string[] = [];
  const store: FeedStore = {
    read: async (name) => files.get(name) ?? null,
    write: async (name, bytes) => { writes.push(name); files.set(name, bytes); },
    size: (name) => files.get(name)?.byteLength ?? null,
    remove: (name) => { files.delete(name); },
    listThumbs: () => [...files.keys()].filter((name) => name.startsWith("thumbs/")).map((name) => name.slice(7)),
    uri: (name) => "file:///cache/preset-feed/" + name,
  };
  const routes = new Map<string, Route>();
  const calls: { url: string; init: FeedFetchInit }[] = [];
  const clock = { now: 1_000_000 };
  const feedUrl = options.feedUrl === null ? null : parseFeedUrl(options.feedUrl ?? FEED_ADDRESS);
  const raw = createPresetFeed({
    feedUrl, store, now: () => clock.now, timeoutMs: options.timeoutMs,
    fetch: async (url, init) => {
      calls.push({ url, init });
      const route = routes.get(url);
      if (!route) throw new TypeError("Network request failed");
      return route(init);
    },
  });
  const session = {
    load: (force: boolean) => raw.load(force, new AbortController().signal),
    cover: (path: string) => raw.cover(path, new AbortController().signal),
  };
  return { files, writes, store, routes, calls, clock, session, raw };
}

export const sample = () => feedOf([item("one"), item("two", { cover: "thumbs/b.webp", images: ["thumbs/b.webp"], publishedAt: "2026-10-27T03:00:00.000Z" })]);

/** A response whose body never delivers data; `cancelled` settles when the reader cancels it. */
export function stalledBody() {
  let markCancelled = () => {};
  const cancelled = new Promise<void>((resolve) => { markCancelled = resolve; });
  const body = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined), cancel: () => markCancelled() });
  const response: FeedFetchResponse = { status: 200, redirected: false, headers: { get: () => null }, body };
  return { response, cancelled };
}

export function started() {
  let mark = () => {};
  const reached = new Promise<void>((resolve) => { mark = resolve; });
  return { reached, mark };
}
