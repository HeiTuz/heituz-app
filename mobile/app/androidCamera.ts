import { createElement } from "react";
import { Platform, requireNativeComponent, type HostComponent, type StyleProp, type ViewStyle } from "react-native";
import { NitroModules, type HybridObject } from "react-native-nitro-modules";
import type { CameraAccess, CaptureReason } from "./captureGuide";

export interface AndroidCamera extends HybridObject<{ android: "c++" }> {
  getAccess(): Promise<string>;
  requestAccess(): Promise<string>;
  takePhoto(): Promise<string>;
  pollFrame(cut: number): string;
  captureStill(): Promise<string>;
}

export type HeituzCameraPreviewProps = {
  active: boolean;
  cut: number;
  style?: StyleProp<ViewStyle>;
};

export type CameraFrame = {
  ready: boolean;
  cut: number;
  reasons: CaptureReason[];
  faces: number;
  ts: number;
};

const VALID_REASONS = new Set<CaptureReason>([
  "missing", "near", "face_count", "invalid_geometry", "pose_fit", "profile",
  "yaw_range", "wrong_direction", "roll", "pitch", "face_width", "eyes_closed",
  "movement", "invalid-frame", "too-dark", "too-bright", "blurred",
]);

let camera: AndroidCamera | undefined;
let nativePreview: HostComponent<HeituzCameraPreviewProps> | null | undefined;

export function hasNativeCamera(): boolean {
  if (Platform.OS !== "android") return false;
  try {
    return typeof NitroModules?.hasHybridObject === "function" && NitroModules.hasHybridObject("HeiTuzCamera");
  } catch {
    return false;
  }
}

export function androidCamera(): AndroidCamera {
  camera ??= NitroModules.createHybridObject<AndroidCamera>("HeiTuzCamera");
  return camera;
}

function resolveNativePreview(): HostComponent<HeituzCameraPreviewProps> | null {
  if (nativePreview !== undefined) return nativePreview;
  nativePreview = hasNativeCamera()
    ? requireNativeComponent<HeituzCameraPreviewProps>("HeituzCameraPreview")
    : null;
  return nativePreview;
}

export function HeituzCameraPreview(props: HeituzCameraPreviewProps) {
  const Native = resolveNativePreview();
  return Native ? createElement(Native, props) : null;
}

export function cameraAccessFromNative(value: string): CameraAccess {
  if (value === "granted" || value === "denied" || value === "none") return value;
  return "unknown";
}

function isCaptureReason(value: unknown): value is CaptureReason {
  return typeof value === "string" && VALID_REASONS.has(value as CaptureReason);
}

export function parseCameraFrame(json: string): CameraFrame {
  try {
    const raw: unknown = JSON.parse(json);
    if (!raw || typeof raw !== "object") {
      return { ready: false, cut: 0, reasons: ["invalid-frame"], faces: 0, ts: 0 };
    }
    const obj = raw as Record<string, unknown>;
    const reasons = Array.isArray(obj.reasons) ? obj.reasons.filter(isCaptureReason) : [];
    const cut = typeof obj.cut === "number" && Number.isFinite(obj.cut) ? obj.cut : 0;
    const faces = typeof obj.faces === "number" && Number.isFinite(obj.faces) ? obj.faces : 0;
    const ts = typeof obj.ts === "number" && Number.isFinite(obj.ts) ? obj.ts : 0;
    return { ready: obj.ready === true, cut, reasons, faces, ts };
  } catch {
    return { ready: false, cut: 0, reasons: ["invalid-frame"], faces: 0, ts: 0 };
  }
}
