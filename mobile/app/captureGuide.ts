/** S15 가짜 검출. 네트워크를 호출하지 않는다. */
import { translate, type AppLocale, type TranslationKey } from "./i18nCore";

export type CaptureIssue =
  | "missing" | "many" | "far" | "near" | "dark" | "bright" | "blur" | "eyes" | "tilt" | "turn";

const ORDER: readonly CaptureIssue[] = [
  "missing", "many", "far", "near", "dark", "bright", "blur", "eyes", "tilt", "turn",
];

const ISSUE_GUIDE_KEY: Record<CaptureIssue, TranslationKey> = {
  missing: "guide.missing",
  many: "guide.many",
  far: "guide.far",
  near: "guide.near",
  dark: "guide.dark",
  bright: "guide.bright",
  blur: "guide.blur",
  eyes: "guide.eyes",
  tilt: "guide.tilt",
  turn: "guide.turn",
};

export const CAPTURE_GUIDE: Record<CaptureIssue, string> = {
  missing: "얼굴이 보이지 않아요. 카메라를 얼굴 쪽으로 맞춰 주세요.",
  many: "한 사람만 나오게 해 주세요.",
  far: "조금 더 가까이 와 주세요.",
  near: "조금만 뒤로 가 주세요.",
  dark: "조금 어두워요. 밝은 곳으로 가 주세요.",
  bright: "뒤쪽이 너무 밝아요. 빛을 마주 보고 서 주세요.",
  blur: "흔들렸어요. 잠시 멈춰 주세요.",
  eyes: "눈을 떠 주세요.",
  tilt: "고개를 똑바로 해 주세요.",
  turn: "고개를 조금 더 돌려 주세요.",
};

export const MANUAL_HINT = "셔터를 눌러 직접 찍을 수도 있어요";
export const AUTO_HOLD_MS = 500;
export const MANUAL_HINT_MS = 30_000;

export function localizedCaptureGuide(issue: CaptureIssue, locale: AppLocale): string {
  return translate(locale, ISSUE_GUIDE_KEY[issue]);
}

export function localizedManualHint(locale: AppLocale): string {
  return translate(locale, "guide.manualHint");
}

export function primaryGuide(issues: readonly CaptureIssue[], locale: AppLocale = "ko"): string | null {
  const found = ORDER.find((issue) => issues.includes(issue));
  return found ? (locale === "ko" ? CAPTURE_GUIDE[found] : translate(locale, ISSUE_GUIDE_KEY[found])) : null;
}

export type CaptureClock = { heldMs: number; idleMs: number; autoFired: boolean; lastNow: number | null; cut: number };

export const initialCaptureClock = (): CaptureClock => ({ heldMs: 0, idleMs: 0, autoFired: false, lastNow: null, cut: 0 });

export function stepCapture(clock: CaptureClock, now: number, passing: boolean, active: boolean, cut: number) {
  if (!active) return { clock: { ...clock, heldMs: 0, lastNow: null }, auto: false, manualHint: false };
  if (clock.cut !== cut) {
    return { clock: { heldMs: 0, idleMs: 0, autoFired: false, lastNow: now, cut }, auto: false, manualHint: false };
  }
  const elapsed = clock.lastNow === null ? 0 : Math.max(0, now - clock.lastNow);
  const heldMs = passing ? clock.heldMs + elapsed : 0;
  const idleMs = clock.idleMs + elapsed;
  const auto = !clock.autoFired && passing && heldMs >= AUTO_HOLD_MS;
  return {
    clock: { heldMs, idleMs, autoFired: clock.autoFired || auto, lastNow: now, cut },
    auto,
    manualHint: idleMs >= MANUAL_HINT_MS,
  };
}

export type CameraAccess = "unknown" | "granted" | "denied" | "none";

export function accessFromChoice(choice: "grant" | "deny" | "none"): CameraAccess {
  if (choice === "grant") return "granted";
  return choice === "none" ? "none" : "denied";
}

export function reopenCapture(access: CameraAccess): "ask" | "open" {
  return access === "unknown" ? "ask" : "open";
}

export type CaptureReason = "missing" | "near" |
    "face_count" | "invalid_geometry" | "pose_fit" | "profile" | "yaw_range" | "wrong_direction"
  | "roll" | "pitch" | "face_width" | "eyes_closed" | "movement"
  | "invalid-frame" | "too-dark" | "too-bright" | "blurred";

const REASON_PRIORITY: readonly CaptureReason[] = [
  "missing", "face_count", "invalid-frame", "invalid_geometry", "pose_fit", "face_width", "near",
  "too-dark", "too-bright", "blurred", "movement", "eyes_closed", "roll", "pitch",
  "profile", "yaw_range", "wrong_direction",
];

const REASON_GUIDE_KEY: Record<CaptureReason, TranslationKey> = {
  missing: "guide.missing",
  near: "guide.near",
  "invalid-frame": "guide.invalid",
  invalid_geometry: "guide.invalid",
  pose_fit: "guide.invalid",
  face_count: "guide.many",
  face_width: "guide.far",
  "too-dark": "guide.dark",
  "too-bright": "guide.bright",
  blurred: "guide.blur",
  movement: "guide.blur",
  eyes_closed: "guide.eyes",
  roll: "guide.tilt",
  pitch: "guide.tilt",
  profile: "guide.profile",
  yaw_range: "guide.turn",
  wrong_direction: "guide.turn",
};

const REASON_GUIDE: Record<CaptureReason, string> = {
  missing: CAPTURE_GUIDE.missing,
  near: CAPTURE_GUIDE.near,
  "invalid-frame": "얼굴을 다시 비춰 주세요.",
  invalid_geometry: "얼굴을 다시 비춰 주세요.",
  pose_fit: "얼굴을 다시 비춰 주세요.",
  face_count: "한 사람만 나오게 해 주세요.",
  face_width: "조금 더 가까이 와 주세요.",
  "too-dark": "조금 어두워요. 밝은 곳으로 가 주세요.",
  "too-bright": "뒤쪽이 너무 밝아요. 빛을 마주 보고 서 주세요.",
  blurred: "흔들렸어요. 잠시 멈춰 주세요.",
  movement: "흔들렸어요. 잠시 멈춰 주세요.",
  eyes_closed: "눈을 떠 주세요.",
  roll: "고개를 똑바로 해 주세요.",
  pitch: "고개를 똑바로 해 주세요.",
  profile: "조금만 덜 돌려 주세요.",
  yaw_range: "고개를 조금 더 돌려 주세요.",
  wrong_direction: "고개를 조금 더 돌려 주세요.",
};

export function guideForReasons(reasons: readonly CaptureReason[], locale: AppLocale = "ko"): string | null {
  const found = REASON_PRIORITY.find((reason) => reasons.includes(reason));
  return found ? (locale === "ko" ? REASON_GUIDE[found] : translate(locale, REASON_GUIDE_KEY[found])) : null;
}

export function primaryReason(reasons: readonly CaptureReason[]): CaptureReason | null {
  return REASON_PRIORITY.find((reason) => reasons.includes(reason)) ?? null;
}

/** 컷 경고로 저장한 사유 코드를 현재 언어로 푼다. 옛 기록에 남은 문장은 그대로 보여 준다. */
export function warningText(note: string, locale: AppLocale): string {
  return Object.prototype.hasOwnProperty.call(REASON_GUIDE_KEY, note)
    ? translate(locale, REASON_GUIDE_KEY[note as CaptureReason])
    : note;
}

export function frameCanPass(reasons: readonly CaptureReason[]) {
  return reasons.length === 0;
}

export type FrontMeasure = { faces: number; widthRatio: number; noseOffset: number };

export const FRONT_PHOTO_TURN_GUIDE = "정면을 보고 찍은 사진을 골라 주세요.";

export const SINGLE_PHOTO_GUIDE: Record<"missing" | "many" | "far" | "near" | "turn", string> = {
  missing: "얼굴이 보이지 않아요. 얼굴이 나온 다른 사진을 골라 주세요.",
  many: "한 사람만 나온 사진을 골라 주세요.",
  far: "얼굴이 너무 작게 나왔어요. 얼굴이 더 크게 나온 사진을 골라 주세요.",
  near: "얼굴이 너무 크게 잘렸어요. 얼굴 전체가 나온 사진을 골라 주세요.",
  turn: "정면에 가까운 사진을 골라 주세요.",
};

const SINGLE_PHOTO_GUIDE_KEY: Record<"missing" | "many" | "far" | "near" | "turn", TranslationKey> = {
  missing: "guide.singleMissing",
  many: "guide.singleMany",
  far: "guide.singleFar",
  near: "guide.singleNear",
  turn: "guide.singleTurn",
};

/** 거부·전면 카메라 없음 경로. 한 사람, 얼굴 폭 0.35~0.60, 정면 코 편차 0.15 이하. */
export function frontPhotoIssues(measure: FrontMeasure): CaptureIssue[] {
  const issues: CaptureIssue[] = [];
  if (!Number.isFinite(measure.widthRatio) || !Number.isFinite(measure.noseOffset)) return ["missing"];
  if (measure.faces === 0) issues.push("missing");
  else if (measure.faces !== 1) issues.push("many");
  if (measure.widthRatio < 0.35) issues.push("far");
  else if (measure.widthRatio > 0.6) issues.push("near");
  if (Math.abs(measure.noseOffset) > 0.15) issues.push("turn");
  return issues;
}

export function frontPhotoGuide(measure: FrontMeasure, locale: AppLocale = "ko"): string | null {
  const issues = frontPhotoIssues(measure);
  const found = ORDER.find((issue) => issues.includes(issue));
  if (!found) return null;
  if (locale === "ko") return found === "turn" ? FRONT_PHOTO_TURN_GUIDE : CAPTURE_GUIDE[found];
  return found === "turn" ? translate(locale, "guide.frontTurn") : translate(locale, ISSUE_GUIDE_KEY[found]);
}

/** 사진첩에서 고른 한 장 검증. 일반 초상·셀피 비율(0.12~0.85)과 완화된 각도(0.65 이하)를 허용한다. */
export function singlePhotoIssues(measure: FrontMeasure): CaptureIssue[] {
  const issues: CaptureIssue[] = [];
  if (!Number.isFinite(measure.widthRatio) || !Number.isFinite(measure.noseOffset)) return ["missing"];
  if (measure.faces === 0) issues.push("missing");
  else if (measure.faces !== 1) issues.push("many");
  if (measure.widthRatio < 0.12) issues.push("far");
  else if (measure.widthRatio > 0.85) issues.push("near");
  if (Math.abs(measure.noseOffset) > 0.65) issues.push("turn");
  return issues;
}

export function singlePhotoGuide(measure: FrontMeasure, locale: AppLocale = "ko"): string | null {
  const issues = singlePhotoIssues(measure);
  const found = (["missing", "many", "far", "near", "turn"] as const).find((issue) => issues.includes(issue));
  if (!found) return null;
  return locale === "ko" ? SINGLE_PHOTO_GUIDE[found] : translate(locale, SINGLE_PHOTO_GUIDE_KEY[found]);
}
