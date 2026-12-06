import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  AccessibilityInfo, findNodeHandle, FlatList, Image, Pressable, StyleSheet, Text, View,
} from "react-native";
import type { LayoutChangeEvent } from "react-native";
import { useLocale, type LocaleContextValue } from "./i18n";
import { ShimmerBlock } from "./motion";
import { Banner, Button } from "./shell";
import { fontSize, radius, space, touchMin, usePalette } from "./theme";
import { gridListData, openFailedCopy, takeOpenResult } from "./albumLiveFormat";
import { type AlbumController, type AlbumView } from "./albumController";
import { useAlbumScrollAudit } from "./albumScrollBench";
import { albumCopy, type AlbumPhase, type AlbumPhoto } from "./albumState";

export { useTrialAlbum } from "./useTrialAlbum";

const columns = 3;
const skeletonCount = 12;
const viewabilityConfig = { itemVisiblePercentThreshold: 1 };
const skeletonPhotos: AlbumPhoto[] = Array.from({ length: skeletonCount }, (_, index) => ({
  id: "skeleton-" + index, label: "불러오는 중", path: "", createdAt: 0,
}));
const keyExtractor = (item: AlbumPhoto) => item.id;

function TrialCapture({ album }: { album: AlbumController }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.trial}>
      <Button label="시험 상태" kind="text" onPress={() => setOpen((current) => !current)} />
      {open && (
        <View>
          <Button label="썸네일 로딩" kind="text" onPress={album.showLoading} />
          <Button label="로딩 끝내기" kind="text" onPress={album.finishLoading} />
          <Button label="읽기 실패" kind="text" onPress={album.fail} />
        </View>
      )}
    </View>
  );
}

function AccessChoices({ album }: { album: AlbumController }) {
  return (
    <View accessibilityLabel="시험용 권한 창">
      <AlbumMessage text="시험용 권한 창" />
      <Button label={albumCopy.allowAll} kind="secondary" onPress={album.allowAll} />
      <Button label={albumCopy.allowSome} kind="secondary" onPress={album.startLimitedPick} />
      <Button label={albumCopy.allowNone} kind="secondary" onPress={album.allowNone} />
    </View>
  );
}

function LimitEditor({ album }: { album: AlbumController }) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(album.allowedIds));
  const toggle = (id: string) => setPicked((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  return (
    <View accessibilityLabel="보이는 사진">
      {album.allPhotos.map((photo) => {
        const selected = picked.has(photo.id);
        return (
          <Pressable key={photo.id} accessibilityRole="checkbox" accessibilityLabel={photo.label} accessibilityState={{ checked: selected }} onPress={() => toggle(photo.id)} style={styles.choiceRow}>
            <AlbumMessage text={`${selected ? "선택됨" : "선택 안 됨"} ${photo.label}`} />
          </Pressable>
        );
      })}
      <Button label={albumCopy.applyLimit} kind="secondary" onPress={() => album.applyLimit([...picked])} />
    </View>
  );
}

function SettingsReturn({ album }: { album: AlbumController }) {
  return (
    <View accessibilityLabel="시험용 설정 변경">
      <AlbumMessage text="시험용 설정 변경" />
      <Button label="전체 접근" kind="secondary" onPress={() => album.returnFromSettings("full")} />
      <Button label="제한된 접근" kind="secondary" onPress={() => album.returnFromSettings("limited", album.allowedIds)} />
      <Button label="거부됨" kind="secondary" onPress={() => album.returnFromSettings("denied")} />
      <Button label="연결 안 됨" kind="secondary" onPress={() => album.returnFromSettings("disconnected")} />
    </View>
  );
}

function translateAlbumError(message: string | null, t: LocaleContextValue["t"]): string {
  if (!message || message === albumCopy.failed) return t("album.failed");
  if (message === openFailedCopy) return t("viewer.loadFailed");
  return message;
}

function PickButton({ onPick }: { onPick: () => void }) {
  const { t } = useLocale();
  return <Button label={t("album.pick")} kind="secondary" onPress={onPick} />;
}

function AlbumMessage({ text }: { text: string }) {
  const palette = usePalette();
  return <Text style={[styles.message, { color: palette.textSecondary }]}>{text}</Text>;
}

function ChoiceProblem({ album }: { album: AlbumController }) {
  const { t } = useLocale();
  if (!album.choiceError) return null;
  return (
    <View accessibilityLabel={t("album.failed")}>
      <AlbumMessage text={translateAlbumError(album.choiceError, t)} />
      <Button label={t("album.retry")} kind="secondary" onPress={album.retryChoices} />
      <Button label={t("common.cancel")} kind="text" onPress={album.cancelChoices} />
    </View>
  );
}

function useRetainedScope(name: string, key: string, retainVisible: AlbumController["retainVisible"]) {
  const retain = useRef(retainVisible);
  retain.current = retainVisible;
  useEffect(() => {
    retain.current(name, key ? key.split("\n") : []);
    return () => retain.current(name, []);
  }, [name, key]);
}

function RecentStatus({ album }: { album: AlbumController }) {
  const { t } = useLocale();
  if (album.phase === "empty") return null;
  if (album.phase === "disconnected") return <Button label={t("album.connect")} kind="secondary" onPress={album.connect} />;
  if (album.phase === "denied") {
    return (
      <View>
        <Button label={t("album.settings")} kind="secondary" onPress={album.openSettings} />
        {album.trialChrome && album.awaitingSettings && <SettingsReturn album={album} />}
      </View>
    );
  }
  if (album.trialChrome && album.phase === "prompt") {
    return (
      <View>
        <ChoiceProblem album={album} />
        {album.editingLimit ? <LimitEditor album={album} /> : <AccessChoices album={album} />}
      </View>
    );
  }
  return (
    <View>
      <AlbumMessage text={translateAlbumError(album.error, t)} />
      <Button label={t("album.retry")} kind="secondary" onPress={album.retry} />
    </View>
  );
}

function useAlbumThumb(album: AlbumController, id: string, grid: boolean) {
  const [, bump] = useState(0);
  const albumRef = useRef(album);
  albumRef.current = album;
  const uri = grid ? album.thumbUri(id) : "";
  const failed = grid ? album.isThumbFailed(id) : false;
  const snapRef = useRef({ uri, failed });
  snapRef.current = { uri, failed };
  useEffect(() => {
    if (!grid) return;
    const sync = () => {
      const current = albumRef.current;
      if (snapRef.current.uri !== current.thumbUri(id) || snapRef.current.failed !== current.isThumbFailed(id)) {
        bump((count) => count + 1);
      }
    };
    sync();
    return album.subscribeThumb(id, sync);
  }, [album, id, grid]);
  return { uri, failed };
}

const RecentCell = memo(function RecentCell({
  album, id, label, path, size, loading, color, borderColor, textColor, onOpen,
}: {
  album: AlbumController;
  id: string;
  label: string;
  path: string;
  size: number;
  loading: boolean;
  color: string;
  borderColor: string;
  textColor: string;
  onOpen: (id: string, fixturePath: string) => void;
}) {
  const { t } = useLocale();
  const { uri, failed } = useAlbumThumb(album, id, !loading);
  const handlePress = useCallback(() => {
    if (failed) album.retryThumb(id);
    else onOpen(id, path);
  }, [album, failed, id, onOpen, path]);
  const handleError = useCallback(() => album.markThumb(id), [album, id]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={failed ? `${label} ${t("album.retry")}` : label}
      accessibilityHint={failed ? t("album.thumbFailed") : undefined}
      disabled={loading}
      onPress={handlePress}
      style={({ pressed }) => [
        styles.recentCell,
        { width: size, height: size, backgroundColor: color, borderColor },
        pressed && !loading && styles.pressed,
      ]}
    >
      {loading && <ShimmerBlock style={StyleSheet.absoluteFill} />}
      {!loading && failed && <Text style={[styles.retryText, { color: textColor }]}>{t("album.retry")}</Text>}
      {!loading && !failed && uri !== "" && <Image source={{ uri }} resizeMode="cover" style={StyleSheet.absoluteFill} accessibilityIgnoresInvertColors onError={handleError} />}
    </Pressable>
  );
});

export function RecentAlbum({ album, onView }: { album: AlbumController; onView: AlbumView }) {
  const palette = usePalette();
  const { t } = useLocale();
  const [width, setWidth] = useState(0);
  const recentKey = album.recent.map((photo) => photo.id).join("\n");
  useRetainedScope("recent", recentKey, album.retainVisible);
  const open = useAssetOpen(album, onView);
  if (album.phase !== "loading" && album.phase !== "full" && album.phase !== "limited") return <RecentStatus album={album} />;
  const loading = album.phase === "loading";
  const loadingLabel = t("album.loading");
  const items = loading ? Array.from({ length: 6 }, (_, index) => ({ id: "recent-skeleton-" + index, label: loadingLabel, path: "" })) : album.recent;
  const cell = width > 0 ? Math.floor((width - space.xs * (columns - 1)) / columns) : 96;
  return (
    <View style={styles.recent} onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}>
      {album.openError && <AlbumMessage text={translateAlbumError(album.openError, t)} />}
      {album.openError && album.openErrorId && <Button label={t("album.retry")} kind="text" onPress={() => retryOpen(album, open)} />}
      {items.map((photo) => (
        <RecentCell
          key={photo.id}
          album={album}
          id={photo.id}
          label={photo.label}
          path={photo.path}
          size={cell}
          loading={loading}
          color={palette.surfaceStrong}
          borderColor={palette.border}
          textColor={palette.textSecondary}
          onOpen={open}
        />
      ))}
    </View>
  );
}

function retryOpen(album: AlbumController, open: (id: string, path: string) => void) {
  if (album.openErrorId) open(album.openErrorId, "");
}

function AlbumHeader({ album, sheet, onPick, onLayout }: {
  album: AlbumController;
  sheet: boolean;
  onPick: () => void;
  onLayout: (event: LayoutChangeEvent) => void;
}) {
  const { t } = useLocale();
  return (
    <View style={styles.header} onLayout={onLayout}>
      {album.phase === "disconnected" && <AlbumMessage text={t("album.disconnected")} />}
      {album.phase === "denied" && <AlbumMessage text={t("album.denied")} />}
      {album.phase === "empty" && <AlbumMessage text={t("album.empty")} />}
      {album.phase === "failed" && <AlbumMessage text={translateAlbumError(album.error, t)} />}
      {album.phase === "disconnected" && <Button label={t("album.connect")} kind={sheet ? "secondary" : "primary"} onPress={album.connect} />}
      {album.phase === "denied" && <Button label={t("album.settings")} kind="secondary" onPress={album.openSettings} />}
      {album.phase === "failed" && <Button label={t("album.retry")} kind="secondary" onPress={album.retry} />}
      {album.phase === "limited" && <AlbumMessage text={t("album.limitedHint")} />}
      {album.phase === "limited" && <Button label={t("album.settings")} kind="secondary" onPress={album.openSettings} />}
      {(album.phase === "limited" || album.phase === "empty") && <Button label={t("album.changeVisible")} kind="text" onPress={album.changeVisible} />}
      {!sheet && album.phase !== "prompt" && <PickButton onPick={onPick} />}
      {album.trialChrome && album.phase === "prompt" && (album.editingLimit ? <LimitEditor album={album} /> : <AccessChoices album={album} />)}
      {album.trialChrome && album.awaitingSettings && <SettingsReturn album={album} />}
      {album.trialChrome && album.editingLimit && album.phase !== "prompt" && <LimitEditor album={album} />}
      <ChoiceProblem album={album} />
      {album.trialChrome && <TrialCapture album={album} />}
    </View>
  );
}

function gridData(phase: AlbumPhase, photos: AlbumPhoto[]): AlbumPhoto[] {
  if (phase === "loading") return skeletonPhotos;
  return phase === "full" || phase === "limited" ? photos : [];
}

type CellHandle = ComponentRef<typeof View>;

function useReturnFocus(visible: boolean, cells: { current: Map<string, CellHandle | null> }, lastId: { current: string | null }) {
  const wasVisible = useRef(visible);
  useEffect(() => {
    if (visible && !wasVisible.current) {
      const node = lastId.current ? cells.current.get(lastId.current) : undefined;
      const tag = node ? findNodeHandle(node) : null;
      if (typeof tag === "number") AccessibilityInfo.setAccessibilityFocus(tag);
    }
    wasVisible.current = visible;
  }, [visible, cells, lastId]);
}

type AlbumCellProps = {
  album: AlbumController;
  id: string;
  label: string;
  fixturePath: string;
  size: number;
  grid: boolean;
  color: string;
  borderColor: string;
  textColor: string;
  onCellRef: (id: string, node: CellHandle | null) => void;
  onOpen: (id: string, fixturePath: string) => void;
  onError: (id: string) => void;
  onRetry: (id: string) => void;
};

const AlbumCell = memo(function AlbumCell({
  album, id, label, fixturePath, size, grid, color, borderColor, textColor, onCellRef, onOpen, onError, onRetry,
}: AlbumCellProps) {
  const { t } = useLocale();
  const { uri, failed } = useAlbumThumb(album, id, grid);
  const skeleton = id.startsWith("skeleton");
  const cellLabel = skeleton ? t("album.loading") : label;
  const setRef = useCallback((node: CellHandle | null) => onCellRef(id, node), [id, onCellRef]);
  const handlePress = useCallback(() => {
    if (failed) onRetry(id);
    else onOpen(id, fixturePath);
  }, [failed, fixturePath, id, onOpen, onRetry]);
  const handleError = useCallback(() => onError(id), [id, onError]);
  return (
    <View ref={setRef} collapsable={false} style={[styles.cell, { width: size, height: size, backgroundColor: color, borderColor }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={failed ? `${cellLabel} ${t("album.retry")}` : cellLabel}
        accessibilityHint={failed ? t("album.thumbFailed") : undefined}
        disabled={skeleton}
        onPress={handlePress}
        style={({ pressed }) => [styles.cellButton, pressed && !skeleton && styles.pressed]}
      >
        {skeleton && <ShimmerBlock style={StyleSheet.absoluteFill} />}
        {failed && <Text style={[styles.retryText, { color: textColor }]}>{t("album.retry")}</Text>}
        {grid && !failed && uri !== "" && <Image source={{ uri }} resizeMode="cover" style={StyleSheet.absoluteFill} accessibilityIgnoresInvertColors onError={handleError} />}
      </Pressable>
    </View>
  );
});

function useAssetOpen(album: AlbumController, onView: AlbumView, visible = true) {
  const albumRef = useRef(album);
  const onViewRef = useRef(onView);
  const visibleRef = useRef(visible);
  const alive = useRef(true);
  albumRef.current = album;
  onViewRef.current = onView;
  visibleRef.current = visible;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      albumRef.current.cancelOpen();
    };
  }, []);
  return useCallback((id: string, fixturePath: string) => {
    const current = albumRef.current;
    if (current.trialChrome) {
      if (fixturePath) onViewRef.current(fixturePath);
      return;
    }
    void current.openPhoto(id).then((result) => {
      takeOpenResult(result, alive.current && visibleRef.current, id, onViewRef.current, albumRef.current.release);
    });
  }, []);
}

function useAlbumScope(sheet: boolean, visible: boolean, retainVisible: AlbumController["retainVisible"], cancelOpen: () => void) {
  const lastIdsRef = useRef<readonly string[]>([]);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const retain = useRef(retainVisible);
  retain.current = retainVisible;
  const cancel = useRef(cancelOpen);
  cancel.current = cancelOpen;
  const scope = sheet ? "sheet" : "grid";
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  useEffect(() => {
    if (visible) retain.current(scope, lastIdsRef.current);
    else {
      cancel.current();
      retain.current(scope, []);
    }
    return () => cancel.current();
  }, [visible, scope]);
  useEffect(() => () => retain.current(scope, []), [scope]);
  return useRef(({ viewableItems }: { viewableItems: ReadonlyArray<{ item: { id: string } }> }) => {
    const ids = viewableItems.map((entry) => entry.item.id);
    lastIdsRef.current = ids;
    if (visibleRef.current) retain.current(scopeRef.current, ids);
  }).current;
}

function useCellHandlers(
  album: AlbumController,
  open: (id: string, fixturePath: string) => void,
  cells: { current: Map<string, CellHandle | null> },
  lastId: { current: string | null },
) {
  const albumRef = useRef(album);
  albumRef.current = album;
  const onCellRef = useCallback((id: string, node: CellHandle | null) => {
    if (node) cells.current.set(id, node);
    else cells.current.delete(id);
  }, [cells]);
  const onOpen = useCallback((id: string, fixturePath: string) => {
    lastId.current = id;
    open(id, fixturePath);
  }, [lastId, open]);
  const onError = useCallback((id: string) => albumRef.current.markThumb(id), []);
  const onRetry = useCallback((id: string) => albumRef.current.retryThumb(id), []);
  const onRetryOpen = useCallback(() => retryOpen(albumRef.current, open), [open]);
  return { onCellRef, onOpen, onError, onRetry, onRetryOpen };
}

function useAlbumRenderItem(
  album: AlbumController,
  cell: number,
  colors: { surface: string; border: string; text: string },
  open: (id: string, fixturePath: string) => void,
  cells: { current: Map<string, CellHandle | null> },
  lastId: { current: string | null },
) {
  const { onCellRef, onOpen, onError, onRetry, onRetryOpen } = useCellHandlers(album, open, cells, lastId);
  const grid = album.phase === "full" || album.phase === "limited";
  const renderItem = useCallback(({ item }: { item: AlbumPhoto }) => (
    <AlbumCell
      album={album} id={item.id} label={item.label} fixturePath={item.path} size={cell} grid={grid}
      color={colors.surface} borderColor={colors.border} textColor={colors.text}
      onCellRef={onCellRef} onOpen={onOpen} onError={onError} onRetry={onRetry}
    />
  ), [album, cell, grid, colors.surface, colors.border, colors.text, onCellRef, onOpen, onError, onRetry]);
  return { renderItem, onRetryOpen };
}

function OpenErrorBar({ message, canRetry, onRetry }: { message: string | null; canRetry: boolean; onRetry: () => void }) {
  const { t } = useLocale();
  if (!message) return null;
  return (
    <View style={styles.openErrorBar}>
      <Banner tone="error" message={translateAlbumError(message, t)} />
      {canRetry && <Button label={t("album.retry")} kind="secondary" onPress={onRetry} />}
    </View>
  );
}

export function TrialAlbum({ album, onView, onPick, sheet = false, visible = true }: {
  album: AlbumController; onView: AlbumView; onPick: () => void; sheet?: boolean; visible?: boolean;
}) {
  const palette = usePalette();
  const [listSize, setListSize] = useState({ width: 0, height: 0 });
  const [headerHeight, setHeaderHeight] = useState<number | null>(null);
  const listRef = useRef<FlatList<AlbumPhoto>>(null);
  const cells = useRef(new Map<string, CellHandle | null>());
  const lastId = useRef<string | null>(null);
  const gap = space.xs;
  const cell = listSize.width > 0 ? Math.floor((listSize.width - gap * (columns - 1)) / columns) : 0;
  useReturnFocus(visible, cells, lastId);
  const open = useAssetOpen(album, onView, visible);
  const onViewableItemsChanged = useAlbumScope(sheet, visible, album.retainVisible, album.cancelOpen);
  const { renderItem, onRetryOpen } = useAlbumRenderItem(
    album, cell, { surface: palette.surfaceStrong, border: palette.border, text: palette.textSecondary }, open, cells, lastId,
  );
  const data = useMemo(() => gridData(album.phase, album.photos), [album.phase, album.photos]);
  const grid = album.phase === "full" || album.phase === "limited";
  const extraData = useMemo(() => ({ cell, grid, headerHeight, color: palette.surfaceStrong }), [cell, grid, headerHeight, palette.surfaceStrong]);
    const getItemLayout = useCallback((_data: ArrayLike<AlbumPhoto> | null | undefined, index: number) => ({
    length: cell, offset: (headerHeight ?? 0) + gap + index * (cell + gap), index,
  }), [cell, gap, headerHeight]);
  const onListLayout = useCallback((e: LayoutChangeEvent) => setListSize((prev) =>
    prev.width === e.nativeEvent.layout.width && prev.height === e.nativeEvent.layout.height ? prev : e.nativeEvent.layout,
  ), []);
  const onHeaderLayout = useCallback((event: LayoutChangeEvent) => setHeaderHeight(event.nativeEvent.layout.height), []);
  const scrollAudit = useAlbumScrollAudit(listRef, {
    scope: sheet ? "sheet" : "grid", visible, grid, photoCount: data.length,
    readThumbStats: () => ({ thumbCount: album.thumbCount, failedThumbCount: album.thumbFailed.length }),
    cell, columns, gap, paddingBottom: space.lg, headerHeight, listHeight: listSize.height,
  });
  return (
    <View style={styles.fill}>
      <OpenErrorBar message={album.openError} canRetry={Boolean(album.openErrorId)} onRetry={onRetryOpen} />
      <FlatList
        ref={listRef} style={styles.fill} data={gridListData(cell, headerHeight, data)} removeClippedSubviews={false} keyExtractor={keyExtractor} numColumns={columns} extraData={extraData}
        windowSize={7} maxToRenderPerBatch={12} initialNumToRender={18}
        getItemLayout={cell > 0 && headerHeight !== null ? getItemLayout : undefined}
        onLayout={onListLayout} onViewableItemsChanged={onViewableItemsChanged} viewabilityConfig={viewabilityConfig}
        {...scrollAudit}
        columnWrapperStyle={styles.gridRow} contentContainerStyle={styles.gridContent}
        ListHeaderComponent={<AlbumHeader album={album} sheet={sheet} onPick={onPick} onLayout={onHeaderLayout} />}
        renderItem={renderItem}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  openErrorBar: { gap: space.xs, paddingBottom: space.sm },
  header: { gap: space.sm, paddingBottom: space.sm },
  message: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.45), includeFontPadding: false },
  trial: { gap: space.xs },
  recent: { flexDirection: "row", flexWrap: "wrap", gap: space.xs },
  recentCell: {
    overflow: "hidden", borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center", justifyContent: "center",
  },
  cell: { overflow: "hidden", borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth },
  cellButton: { flex: 1, alignItems: "center", justifyContent: "center" },
  retryText: {
    fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.3),
    fontWeight: "600", textAlign: "center", paddingHorizontal: space.xs, includeFontPadding: false,
  },
  pressed: { opacity: 0.72 },
  gridRow: { gap: space.xs },
  gridContent: { gap: space.xs, paddingBottom: space.lg },
  choiceRow: { minHeight: touchMin, justifyContent: "center" },
});
