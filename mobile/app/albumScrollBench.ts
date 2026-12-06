import { useEffect, useMemo, useRef, type RefObject } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { cancelAlbumScrollSample, finishAlbumScrollSample, startAlbumScrollSample } from "./albumScrollProbe";

export type ScrollTarget = {
  scrollToOffset: (params: { offset: number; animated?: boolean }) => void;
};
export type ScrollTargetRef = { readonly current: ScrollTarget | null };

export type AlbumScrollConfig = {
  scope: string;
  visible: boolean;
  grid: boolean;
  photoCount: number;
  readThumbStats: () => { thumbCount: number; failedThumbCount: number };
  cell: number;
  columns: number;
  gap: number;
  paddingBottom: number;
  headerHeight: number | null;
  listHeight: number;
};

export type AlbumScrollListProps = {
  onContentSizeChange?: (width: number, height: number) => void;
  onScrollBeginDrag?: () => void;
  onScrollEndDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onMomentumScrollBegin?: () => void;
  onMomentumScrollEnd?: () => void;
};

const ROUND_FRACTIONS = [0.17, 0.34, 0.5, 0.67, 0.84, 1, 0.84, 0.67, 0.5, 0.34, 0.17, 0] as const;
const BENCH_ROUNDS = 3;
const STEP_MS = 280;
const SETTLE_MS = 380;
const INITIAL_DELAY_MS = 450;
const INTER_ROUND_MS = 250;
const EMPTY_PROPS: AlbumScrollListProps = {};

type BenchState = { cancelled: boolean; timer: ReturnType<typeof setTimeout> | null };
type BenchContext = {
  scope: string;
  scrollToOffset: (offset: number, animated: boolean) => void;
  readConfig: () => AlbumScrollConfig;
  readContentHeight: () => number;
  onDone: (photoCount: number) => void;
};

function estimateMaxScrollOffset(config: AlbumScrollConfig, contentHeight: number): number {
  const rows = Math.ceil(config.photoCount / config.columns);
  const estimated = (config.headerHeight ?? 0) + config.gap + rows * (config.cell + config.gap) + config.paddingBottom;
  const totalHeight = contentHeight > 0 ? contentHeight : estimated;
  return Math.max(0, totalHeight - config.listHeight);
}

function scheduleRoundStep(ctx: BenchContext, round: number, step: number, state: BenchState) {
  if (state.cancelled) return;
  const maxOffset = estimateMaxScrollOffset(ctx.readConfig(), ctx.readContentHeight());
  ctx.scrollToOffset(Math.round(maxOffset * ROUND_FRACTIONS[step]), true);
  if (step + 1 < ROUND_FRACTIONS.length) {
    state.timer = setTimeout(() => scheduleRoundStep(ctx, round, step + 1, state), STEP_MS);
    return;
  }
  state.timer = setTimeout(() => finishBenchRound(ctx, round, state), SETTLE_MS);
}

function finishBenchRound(ctx: BenchContext, round: number, state: BenchState) {
  if (state.cancelled) return;
  const { photoCount, readThumbStats } = ctx.readConfig();
  finishAlbumScrollSample({ ...readThumbStats(), run: round });
  if (round < BENCH_ROUNDS) {
    state.timer = setTimeout(() => startBenchRound(ctx, round + 1, state), INTER_ROUND_MS);
    return;
  }
  ctx.onDone(photoCount);
}

function startBenchRound(ctx: BenchContext, round: number, state: BenchState) {
  if (state.cancelled) return;
  const { photoCount } = ctx.readConfig();
  startAlbumScrollSample(ctx.scope, photoCount);
  scheduleRoundStep(ctx, round, 0, state);
}

function useManualScrollHandlers(
  auditEnabled: boolean,
  visible: boolean,
  latestRef: RefObject<AlbumScrollConfig>,
): AlbumScrollListProps {
  const manualDragRef = useRef(false);
  const momentumRef = useRef(false);
  useEffect(() => {
    if (!auditEnabled || visible || !manualDragRef.current) return;
    manualDragRef.current = false;
    momentumRef.current = false;
    cancelAlbumScrollSample();
  }, [auditEnabled, visible]);
  useEffect(() => () => {
    manualDragRef.current = false;
    momentumRef.current = false;
    cancelAlbumScrollSample();
  }, []);
  return useMemo(() => {
    if (!auditEnabled) return EMPTY_PROPS;
    const finishManual = () => {
      if (!manualDragRef.current) return;
      manualDragRef.current = false;
      finishAlbumScrollSample(latestRef.current.readThumbStats());
    };
    return {
      onScrollBeginDrag: () => {
        manualDragRef.current = true;
        momentumRef.current = false;
        const { scope, photoCount } = latestRef.current;
        startAlbumScrollSample(scope, photoCount);
      },
      onMomentumScrollBegin: () => { momentumRef.current = true; },
      onMomentumScrollEnd: () => {
        momentumRef.current = false;
        finishManual();
      },
      onScrollEndDrag: (event) => {
        const velocity = event.nativeEvent.velocity;
        const moving = Boolean(velocity && (velocity.x !== 0 || velocity.y !== 0));
        if (!momentumRef.current && !moving) finishManual();
      },
    };
  }, [auditEnabled, latestRef]);
}

function useAutomatedScrollBench(
  listRef: ScrollTargetRef,
  benchReady: boolean,
  scope: string,
  latestRef: RefObject<AlbumScrollConfig>,
  contentHeightRef: RefObject<number>,
) {
  const doneScopeRef = useRef<string | null>(null);
  useEffect(() => {
    if (!benchReady || doneScopeRef.current === scope) return;
    const state: BenchState = { cancelled: false, timer: null };
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
    const ctx: BenchContext = {
      scope,
      scrollToOffset: (offset, animated) => listRef.current?.scrollToOffset({ offset, animated }),
      readConfig: () => latestRef.current,
      readContentHeight: () => contentHeightRef.current,
      onDone: (photoCount) => {
        doneScopeRef.current = scope;
        console.info("HeiTuzAlbumScrollBenchDone", JSON.stringify({ scope, photoCount }));
      },
    };
    state.timer = setTimeout(() => startBenchRound(ctx, 1, state), INITIAL_DELAY_MS);
    return () => {
      state.cancelled = true;
      if (state.timer !== null) clearTimeout(state.timer);
      cancelAlbumScrollSample();
    };
  }, [benchReady, scope, listRef, latestRef, contentHeightRef]);
}

export function albumScrollBenchTarget(): "grid" | "sheet" | null {
  const mode = process.env.EXPO_PUBLIC_HEITUZ_ALBUM_SCROLL_BENCH;
  return mode === "grid" || mode === "sheet" ? mode : null;
}

export function useAlbumScrollAudit(
  listRef: ScrollTargetRef,
  config: AlbumScrollConfig,
): AlbumScrollListProps {
  const auditEnabled = process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT === "1";
  const benchMode = process.env.EXPO_PUBLIC_HEITUZ_ALBUM_SCROLL_BENCH;
  const benchEnabled = benchMode === "1" || benchMode === config.scope;
  const benchReady = benchEnabled && config.visible && config.grid && config.photoCount >= 100 && config.cell > 0;
  const latestRef = useRef(config);
  latestRef.current = config;
  const contentHeightRef = useRef(0);
  const manualProps = useManualScrollHandlers(auditEnabled, config.visible, latestRef);
  useAutomatedScrollBench(listRef, benchReady, config.scope, latestRef, contentHeightRef);
  return useMemo(() => {
    if (!auditEnabled && !benchEnabled) return EMPTY_PROPS;
    if (!benchEnabled) return manualProps;
    return {
      ...manualProps,
      onContentSizeChange: (_width: number, height: number) => { contentHeightRef.current = height; },
    };
  }, [auditEnabled, benchEnabled, manualProps]);
}
