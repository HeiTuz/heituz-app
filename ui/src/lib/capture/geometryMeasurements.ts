import type { Landmark } from "../retouch/detectTypes";
import { noseOffset } from "../retouch/face/adjustable.ts";
import type { CaptureFrame } from "./geometry.ts";

export function upright(frame: CaptureFrame) {
  const face = frame.faces[0];
  return frame.mirrored ? face.map(p => p && ({ ...p, x: 1 - p.x })) : face;
}

export function measureFace(points: readonly Landmark[], frame: CaptureFrame, previous?: CaptureFrame) {
  const { width, height } = frame;
  const distance = (a: number, b: number) => Math.hypot((points[a].x - points[b].x) * width, (points[a].y - points[b].y) * height);
  const fw = distance(234, 454);
  const [l, r, n] = [points[234], points[454], points[1]];
  const offset = noseOffset({W: width, H: height, fw}, l, r, n);
  const eye = (a: number, b: number, c: number, d: number, e: number, f: number) =>
    (distance(b,f) + distance(c,e)) / (2 * distance(a,d));
  const eyeIds = [33,160,158,133,153,144,362,385,387,263,373,380];
  if (eyeIds.some(i => !points[i])) return null;
  const eyes = [eye(33,160,158,133,153,144), eye(362,385,387,263,373,380)];
  if (!eyes.every(Number.isFinite)) return null;
  const eyeRatio = Math.min(...eyes);
  const widthRatio = fw / width;
  if (![offset, widthRatio].every(Number.isFinite)) return null;
  let movement: number | null = null;
  if (previous?.faces.length === 1) {
    const prior = upright(previous);
    // 얼굴의 안정된 다섯 점이 움직인 RMS 거리 / 현재 얼굴 폭.
    const ids = [1,33,263,234,454];
    if (ids.some(i => !prior[i])) return null;
    movement = Math.sqrt(ids.reduce((sum,i) => sum + ((points[i].x-prior[i].x)*width)**2 +
      ((points[i].y-prior[i].y)*height)**2, 0) / ids.length) / fw;
    if (!Number.isFinite(movement)) return null;
  }
  return { noseOffset: offset, widthRatio, eyeRatio, movement };
}
