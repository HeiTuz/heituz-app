import {
  Canvas, Image as CanvasImage, Fill, FilterMode, Group, MipmapMode, Picture, Skia, TileMode,
  type SkImage, type SkPaint, type SkPictureRecorder, type SkRuntimeEffect,
} from "@shopify/react-native-skia";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, PixelRatio, StyleSheet, Text, View } from "react-native";
import { colorParamsForSliders, colorUniforms } from "../modules/render/color";
import { observePreviewCommit } from "./editorDragProbe";
import { scheduleSkiaDispose, type StageController } from "./editorStageController";
import { IconButton } from "./icons";
import { useLocale } from "./i18n";
import { fontSize, radius, space, usePalette } from "./theme";

type Props = {
  source: SkImage | undefined;
  controller: StageController;
  colorEffect: SkRuntimeEffect | null;
  saving: boolean;
  /** 칸 배치 크기(화면 픽셀). 손을 뗀 뒤 미리보기를 이 크기에 맞춰 그리는 데 쓴다. */
  onLayoutPx: (size: { width: number; height: number }) => void;
  photoReady: boolean;
  /** 값이 커밋될 때마다 바뀐다. 원본 비교를 고정해 둔 채 슬라이더를 움직이면 고정을 푼다. */
  editTick: number;
};

type StageSize = { width: number; height: number };
const neutralLook = { lutMax: -1, strength: 0 };

function createDirectResources(source: SkImage, stage: StageSize) {
  if (stage.width <= 1 || stage.height <= 1) return null;
  const sw = source.width(), sh = source.height();
  if (sw <= 0 || sh <= 0) return null;
  const scale = Math.min(stage.width / sw, stage.height / sh);
  const width = sw * scale, height = sh * scale;
  const x = (stage.width - width) / 2, y = (stage.height - height) / 2;
  const matrix = Skia.Matrix();
  matrix.translate(x, y);
  matrix.scale(width / sw, height / sh);
  const srcShader = source.makeShaderOptions(TileMode.Clamp, TileMode.Clamp, FilterMode.Linear, MipmapMode.None, matrix);
  matrix.dispose();
  if (!srcShader) return null;
  return {
    srcShader,
    bounds: Skia.XYWHRect(x, y, width, height),
    stageBounds: Skia.XYWHRect(0, 0, stage.width, stage.height),
  };
}

function fitContainTransform(width: number, height: number, stage: StageSize) {
  if (width <= 0 || height <= 0 || stage.width <= 0 || stage.height <= 0) {
    return [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }];
  }
  const scale = Math.min(stage.width / width, stage.height / height);
  return [
    { translateX: (stage.width - width * scale) / 2 },
    { translateY: (stage.height - height * scale) / 2 },
    { scale },
  ];
}

function useDirectPicture(
  source: SkImage, stage: StageSize, showingOriginal: boolean,
  directColor: ReturnType<StageController["getSnapshot"]>["directColor"], colorEffect: SkRuntimeEffect | null,
) {
  const resources = useMemo(() => colorEffect ? createDirectResources(source, stage) : null, [source, stage, colorEffect]);
  useEffect(() => () => { if (resources) scheduleSkiaDispose(() => resources.srcShader.dispose()); }, [resources]);
  const recorderRef = useRef<SkPictureRecorder | null>(null);
  const paintRef = useRef<SkPaint | null>(null);
  useEffect(() => () => {
    recorderRef.current?.dispose();
    paintRef.current?.dispose();
    recorderRef.current = null;
    paintRef.current = null;
  }, []);
  const picture = useMemo(() => {
    if (showingOriginal || !directColor || !resources || !colorEffect) return null;
    const recorder = (recorderRef.current ??= Skia.PictureRecorder());
    const paint = (paintRef.current ??= Skia.Paint());
    const uniforms = colorUniforms(colorEffect, colorParamsForSliders(directColor), neutralLook, null);
    const shader = colorEffect.makeShaderWithChildren(uniforms, [resources.srcShader]);
    paint.setShader(shader);
    const canvas = recorder.beginRecording(resources.stageBounds);
    canvas.drawRect(resources.bounds, paint);
    const recorded = recorder.finishRecordingAsPicture();
    paint.setShader(null);
    shader.dispose();
    return recorded;
  }, [showingOriginal, directColor, resources, colorEffect]);
  useEffect(() => () => { if (picture) scheduleSkiaDispose(() => picture.dispose()); }, [picture]);
  return picture;
}

const StageCanvas = memo(function StageCanvas({
  source, stage, showingOriginal, backgroundColor, controller, colorEffect,
}: {
  source: SkImage; stage: StageSize; showingOriginal: boolean;
  backgroundColor: string; controller: StageController; colorEffect: SkRuntimeEffect | null;
}) {
  const snapshot = useSyncExternalStore(controller.subscribeStage, controller.getSnapshot);
  const directPicture = useDirectPicture(source, stage, showingOriginal, snapshot.directColor, colorEffect);
  const lastCommit = useRef<unknown>(null);
  useEffect(() => () => controller.markCommitted(null), [controller]);
  useLayoutEffect(() => {
    controller.markCommitted(snapshot.preview);
    if (showingOriginal || stage.width <= 1) return;
    const commitKey = directPicture ?? snapshot.preview;
    if (!commitKey || lastCommit.current === commitKey) return;
    lastCommit.current = commitKey;
    observePreviewCommit();
  }, [controller, snapshot.preview, snapshot.directColor, directPicture, showingOriginal, stage.width, source]);
  return <Canvas opaque colorSpace="srgb" style={StyleSheet.absoluteFill}>
    <Fill color={backgroundColor} />
    {showingOriginal ? (
      <CanvasImage image={source} x={0} y={0} width={stage.width} height={stage.height} fit="contain" />
    ) : directPicture ? (
      <Picture picture={directPicture} />
    ) : snapshot.preview?.kind === "picture" ? (
      <Group transform={fitContainTransform(snapshot.preview.width, snapshot.preview.height, stage)}>
        <Picture picture={snapshot.preview.picture} />
      </Group>
    ) : (
      <CanvasImage
        image={snapshot.preview?.kind === "image" ? snapshot.preview.image : source}
        x={0} y={0} width={stage.width} height={stage.height} fit="contain"
      />
    )}
  </Canvas>;
});

function StageSpinner({ saving, visible, controller, color, surface, border }: {
  saving: boolean; visible: boolean; controller: StageController; color: string; surface: string; border: string;
}) {
  const active = useSyncExternalStore(controller.subscribeSpinner, controller.isSpinnerActive);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) { setSlow(false); return; }
    const timer = setTimeout(() => setSlow(true), 300);
    return () => clearTimeout(timer);
  }, [active]);
  if (!saving && !(active && slow && visible)) return null;
  return <View style={[styles.spinner, { backgroundColor: surface, borderColor: border }]}>
    <ActivityIndicator color={color} />
  </View>;
}

/** 사진 영역. 원본 버튼은 누르는 동안 원본을 보여 주고, 한 번 눌러 고정할 수도 있다. */
export const EditorStage = memo(function EditorStage({ source, controller, colorEffect, saving, photoReady, editTick, onLayoutPx }: Props) {
  const palette = usePalette();
  const { t } = useLocale();
  const [pinned, setPinned] = useState(false);
  const [held, setHeld] = useState(false);
  const [stage, setStage] = useState<StageSize>({ width: 1, height: 1 });
  const showingOriginal = pinned || held;
  useEffect(() => setPinned(false), [editTick]);
  return <View style={[styles.stage, { backgroundColor: palette.surfaceStrong }]}
    onLayout={(event) => {
      const { width, height } = event.nativeEvent.layout;
      setStage({ width, height });
      onLayoutPx({ width: width * PixelRatio.get(), height: height * PixelRatio.get() });
    }}>
    {source && <StageCanvas source={source} stage={stage} showingOriginal={showingOriginal}
      backgroundColor={palette.surfaceStrong} controller={controller} colorEffect={colorEffect} />}
    <StageSpinner saving={saving} visible={Boolean(source)} controller={controller} color={palette.textSecondary}
      surface={palette.surface} border={palette.border} />
    {!source && !photoReady && <ActivityIndicator color={palette.textSecondary} />}
    {source && showingOriginal && <View pointerEvents="none" style={[styles.badge, { backgroundColor: palette.surface, borderColor: palette.border }]}>
      <Text style={[styles.badgeText, { color: palette.text }]}>{t("editor.comparing")}</Text>
    </View>}
    {source && <View style={[styles.compare, { backgroundColor: palette.surface, borderColor: palette.border }]}>
      <IconButton name="eye" label={t(showingOriginal ? "editor.comparing" : "editor.compareHold")} kind="secondary"
        selected={showingOriginal} onPress={() => setPinned(!pinned)}
        onLongPress={() => setHeld(true)} onPressOut={() => setHeld(false)} delayLongPress={300} />
    </View>}
  </View>;
});

const styles = StyleSheet.create({
  stage: { flex: 1, minHeight: 0, justifyContent: "center", alignItems: "center" },
  compare: {
    position: "absolute", right: space.md, bottom: space.md,
    borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.sm, overflow: "hidden",
  },
  badge: {
    position: "absolute", left: space.md, top: space.md,
    paddingHorizontal: space.sm, paddingVertical: space.xs,
    borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.sm,
  },
  badgeText: { fontSize: fontSize.body, includeFontPadding: false },
  spinner: {
    position: "absolute", top: space.md, right: space.md,
    padding: space.xs, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.sm,
  },
});
