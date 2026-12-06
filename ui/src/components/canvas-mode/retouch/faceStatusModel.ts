import { faceUnavailableReason, facesAdjustable, type FaceAdjustable, type FaceUnadjustableReason, type FaceUnavailableReason } from "../../../lib/retouch/face/adjustable";
import type { DetectionResult } from "../../../lib/retouch/detectTypes";
import type { Locale } from "../../../i18n/locale";
import { retouchFaceText, type RetouchFaceKey } from "../../../i18n/uiRetouchFace";
import type { DetectionState } from "./useRetouchDetection";

/** Why the face tools cannot work at all, as the sentence key. A table, so no key is ever built from a variable. */
export const UNAVAILABLE_TEXT: Record<FaceUnavailableReason, RetouchFaceKey> = {
  notDetected: "reasonNotDetected",
  noFace: "reasonNoFace",
  noSegmentation: "reasonNoSegmentation",
  noneAdjustable: "reasonNoneAdjustable",
};

/** Why one face cannot be adjusted: the short word beside its chip. */
export const CHIP_REASON_TEXT: Record<FaceUnadjustableReason, RetouchFaceKey> = {
  small: "chipSmall",
  profile: "chipProfile",
  outOfRange: "chipOutOfRange",
};

/** Why one face cannot be adjusted: the sentence under the chips. */
export const FACE_REASON_TEXT: Record<FaceUnadjustableReason, RetouchFaceKey> = {
  small: "faceSmall",
  profile: "faceProfile",
  outOfRange: "faceOutOfRange",
};

/** What the face shape group says about detection: its own progress and failures first, then why the tools are unavailable. */
export type FaceStatusView =
  | { kind: "detecting" }
  | { kind: "unsupported" }
  | { kind: "failed" }
  | { kind: "ready" }
  | { kind: "unavailable"; reason: FaceUnavailableReason };

export interface FaceAnalysis {
  view: FaceStatusView;
  /** One entry per detected face, in face order. */
  faces: readonly FaceAdjustable[];
}

export function analyseFaces(state: Pick<DetectionState, "status" | "result">): FaceAnalysis {
  const result: DetectionResult | null = state.result;
  const faces = facesAdjustable(result);
  const reason = faceUnavailableReason(result);
  if (state.status === "loading") return { view: { kind: "detecting" }, faces };
  if (state.status === "unsupported") return { view: { kind: "unsupported" }, faces };
  if (state.status === "failed") return { view: { kind: "failed" }, faces };
  return { view: reason === null ? { kind: "ready" } : { kind: "unavailable", reason }, faces };
}

/** A detection that failed, or that never produced faces, can be asked again; a photo with no usable face cannot do better. */
export function canRetryDetection(view: FaceStatusView): boolean {
  return view.kind === "failed" || (view.kind === "unavailable" && view.reason === "notDetected");
}

/** The word beside each face chip (null for a face that can be adjusted). */
export function chipReasons(faces: readonly FaceAdjustable[], locale: Locale): (string | null)[] {
  return faces.map((entry) => ("reason" in entry ? retouchFaceText(locale, CHIP_REASON_TEXT[entry.reason]) : null));
}

/** The sentence about the selected face, or null when it can be adjusted (or there is no such face yet). */
export function selectedFaceNotice(faces: readonly FaceAdjustable[], selected: number, locale: Locale): string | null {
  const entry = faces[selected];
  return entry && "reason" in entry ? retouchFaceText(locale, FACE_REASON_TEXT[entry.reason]) : null;
}

/** True when the face rows may be used: the tools are available and the selected face can be adjusted. */
export function faceRowsReady(analysis: FaceAnalysis, selected: number): boolean {
  return analysis.view.kind === "ready" && analysis.faces[selected]?.ok === true;
}
