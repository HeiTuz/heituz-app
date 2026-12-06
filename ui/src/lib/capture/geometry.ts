import type { Landmark, Size } from "../retouch/detectTypes";
import { buildFacePoseCorrespondences } from "../retouch/facePoseCorrespondences.ts";
import { fitFacePose } from "../retouch/facePoseFit.ts";
import type { StickerVec3 } from "../retouch/skinStickerGeometry";

import { PROFILE_NOSE_OFFSET } from "../retouch/face/adjustable.ts";
import { measureFace, upright } from "./geometryMeasurements.ts";
import { angles } from "./geometryPose.ts";

export type CaptureCut = "front" | "left" | "right";
/** 상위 단계가 직립 처리한 프레임. mirrored는 같은 ID의 정규화 x가 반사되었음을 뜻한다. */
export interface CaptureFrame extends Size {
  mirrored: boolean;
  faces: readonly (readonly Landmark[])[];
}
export type GeometryReason = "face_count" | "invalid_geometry" | "pose_fit" | "profile" |
  "yaw_range" | "wrong_direction" | "roll" | "pitch" | "face_width" | "eyes_closed" | "movement";

/** left/right는 피사체 자신의 회전 방향. left의 코는 비반사 영상의 +x 쪽이다. */
export function evaluateCaptureGeometry(frame: CaptureFrame, cut: CaptureCut, canonical: readonly StickerVec3[], previous?: CaptureFrame) {
  const failure = (reason: GeometryReason) => ({ ok: false, reasons: [reason], metrics: null });
  if (frame.faces.length !== 1) return failure("face_count");
  const points = upright(frame);
  const { width, height } = frame;
  const pairs = buildFacePoseCorrespondences(canonical, points, frame);
  if (!pairs) return failure("invalid_geometry");
  const measurements = measureFace(points, frame, previous);
  if (!measurements) return failure("invalid_geometry");
  const { noseOffset, widthRatio, eyeRatio, movement } = measurements;
  const fit = fitFacePose(pairs, width, height);
  if (!fit) return failure("pose_fit");
  const { roll, pitch } = angles(fit.pose.rotation);
  const reasons: GeometryReason[] = [];
  const offset = Math.abs(noseOffset);
  const eps = 1e-8;
  if (offset > PROFILE_NOSE_OFFSET + eps) reasons.push("profile");
  else if (cut === "front" ? offset > .15 + eps : offset < .56 - eps || offset > 1 + eps) reasons.push("yaw_range");
  else if (cut !== "front" && (noseOffset > 0) !== (cut === "left")) reasons.push("wrong_direction");
  if (Math.abs(roll) > 8 + eps) reasons.push("roll");
  if (Math.abs(pitch) > 10 + eps) reasons.push("pitch");
  if (widthRatio < .35 - eps || widthRatio > .60 + eps) reasons.push("face_width");
  if (eyeRatio < .15 - eps) reasons.push("eyes_closed");
  if (movement !== null && movement > .03 + eps) reasons.push("movement");
  return { ok: reasons.length === 0, reasons, metrics: { noseOffset, roll, pitch, widthRatio, eyeRatio, movement } };
}
