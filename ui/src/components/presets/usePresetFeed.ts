import { useCallback, useEffect, useRef, useState } from "react";
import { PRESET_FEED_HOME_COUNT, PRESET_FEED_PAGE_DEFAULT, type PresetFeedFamily, type PresetFeedItemView, type PresetFeedPage } from "../../../../shared/preset/feedTypes";
import { t } from "../../i18n";
import { fetchPresetFeed } from "../../lib/api-presets";
import { useAppStore } from "../../store/useAppStore";

/**
 * "loading": nothing answered yet. "empty": the server answered and there is no feed (or none that matches): the screens say there is nothing yet and
 * offer nothing to retry. "error": the request failed, or the server answered that it holds a feed it cannot read (`invalid`): the screens say it could not be
 * loaded and offer to try again.
 */
export type FeedStatus = "loading" | "ready" | "empty" | "error";

/** The status a page of the feed route stands for. `none` is an empty feed; `invalid` is a read that failed on the server, so it is an error and not an empty answer. */
export function feedStatusOf(page: Pick<PresetFeedPage, "status" | "presets">): FeedStatus {
  if (page.status === "invalid") return "error";
  return page.status === "ready" && page.presets.length > 0 ? "ready" : "empty";
}

/** The latest answer for home, kept for the session so a return to home shows it at once and refreshes it in the background. */
let homeCache: readonly PresetFeedItemView[] | null = null;

/** The newest `PRESET_FEED_HOME_COUNT` presets for the home screen. An empty feed and a failed request are told apart, so the screen can offer to try again. */
export function useHomeFeed(): { status: FeedStatus; presets: readonly PresetFeedItemView[]; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ status: FeedStatus; presets: readonly PresetFeedItemView[] }>(
    homeCache ? { status: homeCache.length > 0 ? "ready" : "empty", presets: homeCache } : { status: "loading", presets: [] },
  );
  useEffect(() => {
    const controller = new AbortController();
    fetchPresetFeed({ limit: PRESET_FEED_HOME_COUNT }, controller.signal).then((page) => {
      const status = feedStatusOf(page);
      // An unreadable feed is not an answer to keep: the next visit asks again instead of showing the last good list or an empty one.
      homeCache = status === "error" ? null : page.presets;
      setState({ status, presets: page.presets });
    }, () => { if (!controller.signal.aborted) setState((current) => (current.status === "loading" ? { status: "error", presets: [] } : current)); });
    return () => controller.abort();
  }, [attempt]);
  const retry = useCallback(() => {
    setState((current) => ({ ...current, status: "loading" }));
    setAttempt((value) => value + 1);
  }, []);
  return { ...state, retry };
}

export interface PresetListFilters {
  readonly family: string | null;
  readonly query: string;
}

export interface PresetList {
  readonly status: FeedStatus;
  readonly presets: readonly PresetFeedItemView[];
  readonly families: readonly PresetFeedFamily[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly loadMore: () => void;
  readonly retry: () => void;
}

interface ListPage {
  readonly status: FeedStatus;
  readonly presets: readonly PresetFeedItemView[];
  readonly families: readonly PresetFeedFamily[];
  readonly total: number;
  readonly cursor: string | null;
}

const SEARCH_DELAY_MS = 250;
const FIRST: ListPage = { status: "loading", presets: [], families: [], total: 0, cursor: null };

/** A saved pick may live past page one. Resolve it before publishing a fallback selection. */
async function firstPages(filters: PresetListFilters, query: string, selectedId: string | null | undefined, signal: AbortSignal) {
  const request = { limit: PRESET_FEED_PAGE_DEFAULT, family: filters.family, q: query };
  let answer = await fetchPresetFeed(request, signal);
  const presets = [...answer.presets];
  while (!filters.family && !query && selectedId && !presets.some((preset) => preset.id === selectedId) && answer.nextCursor) {
    answer = await fetchPresetFeed({ ...request, cursor: answer.nextCursor }, signal);
    presets.push(...answer.presets);
  }
  return { ...answer, presets };
}

/**
 * The list screen: the first page for the filters, then more pages on request. The search waits a moment after typing stops. Each
 * change of filter starts a new generation; an answer that belongs to an earlier one is dropped, and while the first page of the new
 * one is on its way there is no cursor, so "more" cannot page the old list with the new filters.
 */
export function usePresetList(filters: PresetListFilters, selectedId?: string | null): PresetList {
  const [settledQuery, setSettledQuery] = useState(filters.query);
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<ListPage>(FIRST);
  const [loadingMore, setLoadingMore] = useState(false);
  const generation = useRef(0);
  const live = useRef(new AbortController());
  const selection = useRef(selectedId);
  selection.current = selectedId;

  useEffect(() => {
    const timer = setTimeout(() => setSettledQuery(filters.query), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [filters.query]);

  useEffect(() => {
    live.current.abort();
    const controller = new AbortController();
    live.current = controller;
    const mine = ++generation.current;
    setLoadingMore(false);
    setPage((current) => ({ ...current, status: "loading", cursor: null }));
    firstPages({ family: filters.family, query: settledQuery }, settledQuery, selection.current, controller.signal).then((answer) => {
      if (mine !== generation.current) return;
      setPage({ status: answer.status === "ready" ? "ready" : feedStatusOf(answer), presets: answer.presets, families: answer.groups ?? answer.families, total: answer.total, cursor: answer.nextCursor });
    }, () => { if (mine === generation.current) setPage((current) => ({ ...current, status: "error", cursor: null })); });
    return () => controller.abort();
  }, [filters.family, settledQuery, attempt]);

  const loadMore = useCallback(() => {
    if (!page.cursor || loadingMore) return;
    const mine = generation.current;
    setLoadingMore(true);
    fetchPresetFeed({ limit: PRESET_FEED_PAGE_DEFAULT, cursor: page.cursor, family: filters.family, q: settledQuery }, live.current.signal).then((answer) => {
      if (mine !== generation.current) return;
      setPage((current) => ({ ...current, presets: [...current.presets, ...answer.presets], cursor: answer.nextCursor, total: answer.total }));
      setLoadingMore(false);
    }, () => {
      if (mine !== generation.current) return;
      setLoadingMore(false);
      useAppStore.getState().showToast(t("presets.loadFailed"), true);
    });
  }, [page.cursor, loadingMore, filters.family, settledQuery]);

  const retry = useCallback(() => { setAttempt((value) => value + 1); }, []);
  return { status: page.status, presets: page.presets, families: page.families, total: page.total, hasMore: page.cursor !== null, loadingMore, loadMore, retry };
}
