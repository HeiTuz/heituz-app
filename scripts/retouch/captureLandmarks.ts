import type { CaptureFrame } from "../../ui/src/lib/capture/geometry.ts";
import type { StickerVec3 } from "../../ui/src/lib/retouch/skinStickerGeometry.ts";

// 합성 cm 모델. MediaPipe 정점 ID를 유지하며 자세 앵커와 눈꺼풀만 사용한다.
const model: StickerVec3[] = Array.from({length: 478}, () => [0,0,0]);
for (const [id,x,y,z] of [
  [234,-6,0,0],[454,6,0,0],[1,0,0,4],[2,0,-1,3],[98,-1,-1,2],[327,1,-1,2],
  [61,-2,-3,1],[291,2,-3,1],[70,-4,3,1],[107,-2,3,2],[336,2,3,2],[300,4,3,1],
]) model[id] = [x,y,z];
for (const [start, ids] of [[-4,[33,160,158,133,153,144]], [2,[362,385,387,263,373,380]]] as const) {
  for (const [i,[dx,dy]] of [[0,0],[.5,.3],[1.5,.3],[2,0],[1.5,-.3],[.5,-.3]].entries()) {
    model[ids[i]] = [start+dx,1.5+dy,1];
  }
}
export const captureCanonical: readonly StickerVec3[] = model;
export function captureLandmarks({yaw = 0, roll = 0, pitch = 0, mirrored = false, depth = 34, shiftX = 0} = {} as {
  yaw?: number; roll?: number; pitch?: number; mirrored?: boolean; depth?: number; shiftX?: number;
}): CaptureFrame {
  const width = 720, height = 960;
  const [p,y,r] = [pitch,yaw,roll].map(v => v*Math.PI/180);
  const face = model.map(([mx,my,mz]) => {
    const py = -my*Math.cos(p) + mz*Math.sin(p), pz = -my*Math.sin(p) - mz*Math.cos(p);
    const xx = mx*Math.cos(y) + pz*Math.sin(y), zz = -mx*Math.sin(y) + pz*Math.cos(y) + depth;
    const x = .5 + (xx*Math.cos(r)-py*Math.sin(r))*height/(zz*width) + shiftX;
    return {x: mirrored ? 1-x : x, y: .5 + (xx*Math.sin(r)+py*Math.cos(r))/zz, z: 0};
  });
  return {width,height,mirrored,faces:[face]};
}
