import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { fetch as expoFetch } from "expo/fetch";
import { Directory, File, Paths } from "expo-file-system";
import type { PresetBestRanking, PresetFeedMetrics } from "../../shared/preset/feedTypes";
import { recordFeedRequest } from "./captureTrafficProbe";
import { mergeCardMetrics } from "./feedCategories";
import { fetchPresetStats, localCloudEnabled } from "./localCloud";
import { createPresetFeed, parseFeedUrl, prefetchCovers, watchCover, watchFeed, type FeedCard, type FeedSnapshot, type FeedStatus, type FeedStore, type PresetFeedSession } from "./presetFeedCore";

export type { FeedCard, FeedStatus } from "./presetFeedCore";

function createExpoStore(): FeedStore {
  const root = new Directory(Paths.cache, "preset-feed");
  const thumbs = new Directory(root, "thumbs");
  const fileOf = (name: string) => new File(root, ...name.split("/"));
  return {
    async read(name) {
      const file = fileOf(name);
      return file.exists ? file.bytes() : null;
    },
    async write(name, bytes) {
      thumbs.create({ intermediates: true, idempotent: true });
      const temporary = fileOf(name + ".tmp");
      if (temporary.exists) temporary.delete();
      temporary.create();
      await temporary.write(bytes);
      temporary.moveSync(fileOf(name), { overwrite: true });
    },
    size(name) {
      const file = fileOf(name);
      return file.exists ? file.size : null;
    },
    remove(name) {
      const file = fileOf(name);
      if (file.exists) file.delete();
    },
    listThumbs() {
      if (!thumbs.exists) return [];
      return thumbs.list().filter((entry): entry is File => entry instanceof File).map((entry) => entry.name);
    },
    uri: (name) => fileOf(name).uri,
  };
}

let shared: PresetFeedSession | undefined;

// Keep the app's local development connection up while exercising a failed feed request.
const simulatedDisconnect = __DEV__ && process.env.EXPO_PUBLIC_HEITUZ_FEED_OFFLINE === "1";

function presetFeed() {
  shared ??= createPresetFeed({
    // Expo inlines only this exact expression at build time.
    feedUrl: parseFeedUrl(process.env.EXPO_PUBLIC_HEITUZ_PRESET_FEED_URL),
    fetch: (url, init) => {
      if (simulatedDisconnect) return Promise.reject(new TypeError("Feed connection unavailable"));
      recordFeedRequest();
      return expoFetch(url, init);
    },
    store: createExpoStore(),
    now: Date.now,
  });
  return shared;
}

interface FeedState {
  readonly status: FeedStatus;
  readonly cards: readonly FeedCard[];
  readonly failure?: FeedSnapshot["failure"];
}

interface LivePresetStats {
  readonly ranking?: PresetBestRanking;
  readonly stats?: Record<string, PresetFeedMetrics>;
}

function useLivePresetStats(active: boolean, roundCount: number): LivePresetStats {
  const [liveStats, setLiveStats] = useState<LivePresetStats>({});
  useEffect(() => {
    if (!active || !localCloudEnabled || simulatedDisconnect) return;
    let canceled = false;
    void fetchPresetStats().then(
      (data) => { if (!canceled) setLiveStats({ ranking: data.ranking, stats: data.stats }); },
      () => undefined,
    );
    return () => { canceled = true; };
  }, [active, roundCount]);
  return liveStats;
}

export function usePresetFeed(active: boolean) {
  const [state, setState] = useState<FeedState>({ status: "loading", cards: [] });
  const [round, setRound] = useState({ count: 0, force: false });
  const [refreshing, setRefreshing] = useState(false);
  const liveStats = useLivePresetStats(active, round.count);
  useEffect(() => {
    if (!active) return;
    return watchFeed(presetFeed(), round.force || simulatedDisconnect, (snapshot) => {
      setState(snapshot);
      setRefreshing(false);
    });
  }, [active, round]);
  useEffect(() => {
    if (!active) return;
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") setRound((previous) => ({ count: previous.count + 1, force: false }));
    });
    return () => sub.remove();
  }, [active]);
  const reload = useCallback(() => {
    setRefreshing(true);
    setRound((previous) => ({ count: previous.count + 1, force: true }));
  }, []);
  // A new array per render would defeat the memoised cards below it.
  const cards = useMemo(() => mergeCardMetrics(state.cards, liveStats.stats), [state.cards, liveStats.stats]);
  return { ...state, cards, bestRanking: liveStats.ranking, reload, refreshing };
}

export function useFeedCover(cover: string, active: boolean): string | undefined {
  const [found, setFound] = useState<{ cover: string; uri: string } | null>(null);
  useEffect(() => {
    if (!active) return;
    return watchCover(presetFeed(), cover, (uri) => setFound({ cover, uri }));
  }, [cover, active]);
  return found?.cover === cover ? found.uri : undefined;
}

/** Downloads these covers quietly ahead of time; pass a stable array. */
export function usePrefetchCovers(covers: readonly string[]) {
  const stopRef = useRef<(() => void) | undefined>(undefined);
  // The previous batch is stopped only after the new cards have joined its downloads, so a cover already in flight is not fetched twice.
  useEffect(() => {
    const previous = stopRef.current;
    stopRef.current = covers.length ? prefetchCovers(presetFeed(), covers) : undefined;
    previous?.();
  }, [covers]);
  useEffect(() => () => stopRef.current?.(), []);
}
