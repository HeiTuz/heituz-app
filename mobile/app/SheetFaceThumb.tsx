import { useEffect, useState } from "react";
import { Image, Platform, StyleSheet, View } from "react-native";
import { NitroModules, type HybridObject } from "react-native-nitro-modules";
import { toImageUri } from "./firstFlow";
import { radius, usePalette } from "./theme";
import {
  computeSheetThumbLayout,
  extractSheetFacesFromPacket,
  isHorizontalSheet,
  isThreeTwoSheet,
  selectSheetFrontFace,
  type DetectedSheetFaces,
  type SheetFaceBox,
} from "./sheetFaceIcon";

interface Vision extends HybridObject<{ ios: "c++"; android: "c++" }> {
  detectImage(path: string): Promise<ArrayBuffer>;
}

const faceCache = new Map<string, DetectedSheetFaces | null>();
const pendingDetections = new Map<string, Promise<DetectedSheetFaces | null>>();

const fsPath = (uri: string) => (uri.startsWith("file://") ? decodeURIComponent(uri.slice(7)) : uri);

function canDetectSheetFaces(): boolean {
  return (Platform.OS === "android" || Platform.OS === "ios")
    && typeof NitroModules?.hasHybridObject === "function"
    && NitroModules.hasHybridObject("VisionDetector");
}

function detectSheetFaces(path: string): Promise<DetectedSheetFaces | null> {
  if (faceCache.has(path)) return Promise.resolve(faceCache.get(path) ?? null);
  if (!canDetectSheetFaces()) return Promise.resolve(null);
  const active = pendingDetections.get(path);
  if (active) return active;
  const task = NitroModules.createHybridObject<Vision>("VisionDetector")
    .detectImage(fsPath(path))
    .then((packet) => {
      const parsed = extractSheetFacesFromPacket(packet);
      faceCache.set(path, parsed);
      return parsed;
    })
    .catch(() => {
      faceCache.set(path, null);
      return null;
    })
    .finally(() => {
      pendingDetections.delete(path);
    });
  pendingDetections.set(path, task);
  return task;
}

function useSheetThumbLayout(path: string, isBody: boolean, size: number) {
  const [loaded, setLoaded] = useState<{ path: string; width: number; height: number } | null>(null);
  const [detectedState, setDetectedState] = useState<{ path: string; result: DetectedSheetFaces | null } | null>(null);
  useEffect(() => {
    if (faceCache.has(path)) return;
    let cancelled = false;
    void detectSheetFaces(path).then((result) => {
      if (!cancelled) setDetectedState({ path, result });
    });
    return () => { cancelled = true; };
  }, [path]);
  const dims = loaded?.path === path ? loaded : null;
  const detected = (detectedState?.path === path ? detectedState.result : faceCache.get(path)) ?? null;
  const imageWidth = dims?.width ?? detected?.width ?? 3;
  const imageHeight = dims?.height ?? detected?.height ?? 2;
  const face: SheetFaceBox | null = detected
    ? selectSheetFrontFace(detected.faces, {
      isBodySheet: isBody,
      isSheet: isHorizontalSheet(imageWidth, imageHeight),
      isLeftAnchorSheet: isThreeTwoSheet(imageWidth, imageHeight),
    })
    : null;
  const layout = computeSheetThumbLayout({ size, imageWidth, imageHeight, isBodySheet: isBody, detectedFace: face });
  const onLoadSize = (width: number, height: number) => {
    if (width > 0 && height > 0) setLoaded({ path, width, height });
  };
  return { layout, onLoadSize };
}

export function SheetFaceThumb(props: {
  path: string;
  isBody?: boolean;
  label: string;
  size?: number;
  borderRadius?: number;
}) {
  const palette = usePalette();
  const size = props.size ?? 64;
  const cornerRadius = props.borderRadius ?? radius.md;
  const { layout, onLoadSize } = useSheetThumbLayout(props.path, Boolean(props.isBody), size);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={props.label}
      style={{
        width: size, height: size, borderRadius: cornerRadius, overflow: "hidden",
        backgroundColor: palette.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border,
      }}
    >
      <Image
        source={{ uri: toImageUri(props.path) }}
        accessibilityIgnoresInvertColors
        onLoad={({ nativeEvent: { source } }) => onLoadSize(source.width, source.height)}
        style={{ position: "absolute", width: layout.width, height: layout.height, left: layout.left, top: layout.top }}
      />
    </View>
  );
}
