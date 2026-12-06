import type { FaceKey } from "../faceKeys";

export type PointPair = readonly [number, number];

/**
 * Names the landmarks the face engine reads, so the engine never hard-codes a detector's numbering.
 * Pairs are [person's right, person's left]; arrays keep the order the engine averages and draws them in.
 */
export interface FaceTopology {
  /** Stable name of the numbering; a detection carries it (DetectionResult.detector.topology) and topologyOf() looks it up. */
  id: TopologyId;
  /** True when reference-measured tables (contour templates, feature blobs) were fitted to this numbering. Without it the generic builders draw every key. */
  referenceTables: boolean;
  /** Keys this numbering cannot draw; they leave the picture unchanged. */
  unsupportedKeys: readonly FaceKey[];
  minPoints: number;
  pointCount: number;
  meshPointCount: number;
  eyeLowerRow: readonly [readonly number[], readonly number[]];
  widthEnds: PointPair;
  noseTip: number;
  noseTipTop: number;
  noseBridge: number;
  noseBridgeLow: number;
  noseBridgeTop: number;
  noseBase: number;
  noseUnder: number;
  noseWing: PointPair;
  foreheadTop: number;
  chin: number;
  upperLipTop: number;
  upperLipInner: number;
  lowerLipInner: number;
  lowerLipBottom: number;
  upperLipPeaks: PointPair;
  mouthCorner: PointPair;
  eyeOuter: PointPair;
  eyeInner: PointPair;
  eyeLidUpper: PointPair;
  eyeLidLower: PointPair;
  iris: PointPair;
  irisEdge: PointPair;
  browOuter: PointPair;
  browOuterUpper: PointPair;
  browPeak: PointPair;
  browInnerUpper: PointPair;
  browInner: PointPair;
  browMid: PointPair;
  foreheadSide: PointPair;
  foreheadSideUpper: PointPair;
  temple: PointPair;
  templeUpper: PointPair;
  cheekbone: readonly PointPair[];
  jawAngle: readonly PointPair[];
  jaw: readonly PointPair[];
  vLine: readonly PointPair[];
  chinSides: readonly PointPair[];
  mirrorPairs: readonly PointPair[];
  faceSizeRing: readonly number[];
  faceLiftRows: readonly { pairs: readonly PointPair[]; strength: number }[];
  foreheadMid: number;
  betweenBrows: number;
  browHigh: PointPair;
  hairlineSide: PointPair;
  cheekPlump: PointPair;
  noseRing: readonly number[];
  nostrils: readonly number[];
  faceOval: readonly number[];
  eyeRing: readonly [readonly number[], readonly number[]];
  browRing: readonly [readonly number[], readonly number[]];
  lipsOuter: readonly number[];
  lipsInner: readonly number[];
  faceSizeAnchorAlt: number;
  contourPath: readonly number[];
  eyesAndBrows: readonly number[];
  noseAndMouth: readonly number[];
  irisRing: readonly [readonly number[], readonly number[]];
  foreheadTopEdge: readonly number[];
  browUpperRow: readonly number[];
}

export type TopologyId = "mediapipe-478";

export const MEDIAPIPE_478: FaceTopology = {
  id: "mediapipe-478",
  referenceTables: true,
  unsupportedKeys: [],
  minPoints: 468,
  pointCount: 478,
  meshPointCount: 468,
  eyeLowerRow: [[145, 153, 154], [374, 380, 381]],
  widthEnds: [234, 454],
  noseTip: 1,
  noseTipTop: 4,
  noseBridge: 6,
  noseBridgeLow: 197,
  noseBridgeTop: 168,
  noseBase: 2,
  noseUnder: 94,
  noseWing: [129, 358],
  foreheadTop: 10,
  chin: 152,
  upperLipTop: 0,
  upperLipInner: 13,
  lowerLipInner: 14,
  lowerLipBottom: 17,
  upperLipPeaks: [37, 267],
  mouthCorner: [61, 291],
  eyeOuter: [33, 263],
  eyeInner: [133, 362],
  eyeLidUpper: [159, 386],
  eyeLidLower: [145, 374],
  iris: [468, 473],
  irisEdge: [469, 474],
  browOuter: [46, 276],
  browOuterUpper: [70, 300],
  browPeak: [105, 334],
  browInnerUpper: [107, 336],
  browInner: [55, 285],
  browMid: [52, 282],
  foreheadSide: [54, 284],
  foreheadSideUpper: [103, 332],
  temple: [127, 356],
  templeUpper: [21, 251],
  cheekbone: [[116, 345], [123, 352]],
  jawAngle: [[93, 323], [132, 361], [58, 288]],
  jaw: [[172, 397], [136, 365], [150, 379], [149, 378]],
  vLine: [[136, 365], [150, 379], [149, 378], [176, 400]],
  chinSides: [[176, 400], [148, 377]],
  mirrorPairs: [
    [127, 356], [234, 454], [93, 323], [132, 361], [58, 288], [172, 397], [136, 365], [150, 379], [149, 378], [176, 400], [148, 377],
    [33, 263], [133, 362], [46, 276], [70, 300], [105, 334], [107, 336], [55, 285], [61, 291],
  ],
  faceSizeRing: [10, 54, 127, 132, 172, 150, 152, 379, 397, 361, 356, 284],
  faceLiftRows: [
    { pairs: [[54, 284]], strength: 0.002 },
    { pairs: [[127, 356]], strength: 0.005 },
    { pairs: [[234, 454]], strength: 0.055 },
    { pairs: [[132, 361], [172, 397]], strength: 0.03 },
    { pairs: [[136, 365], [150, 379], [149, 378], [176, 400]], strength: 0.03 },
  ],
  foreheadMid: 151,
  betweenBrows: 9,
  browHigh: [65, 295],
  hairlineSide: [109, 338],
  cheekPlump: [205, 425],
  noseRing: [168, 6, 197, 129, 358, 1, 2, 98, 327],
  nostrils: [98, 327, 2],
  faceOval: [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109],
  eyeRing: [
    [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
    [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398],
  ],
  browRing: [
    [70, 63, 105, 66, 107, 55, 65, 52, 53, 46],
    [300, 293, 334, 296, 336, 285, 295, 282, 283, 276],
  ],
  lipsOuter: [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185],
  lipsInner: [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191],
  faceSizeAnchorAlt: 8,
  contourPath: [
    162, 127, 234, 93, 132, 58, 172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397, 288, 361, 323, 454, 356, 389,
  ],
  eyesAndBrows: [
    33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246,
    263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466,
    70, 63, 105, 66, 107, 55, 65, 52, 53, 46, 300, 293, 334, 296, 336, 285, 295, 282, 283, 276,
  ],
  noseAndMouth: [
    1, 2, 98, 327, 4, 5, 195, 197, 6, 168, 48, 278, 129, 358, 49, 279, 64, 294,
    61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185,
  ],
  irisRing: [[469, 470, 471, 472], [474, 475, 476, 477]],
  foreheadTopEdge: [332, 297, 338, 10, 109, 67, 103, 54],
  browUpperRow: [70, 63, 105, 66, 107, 336, 296, 334, 293, 300],
};

/** The numbering a detection's faces use. */
export function topologyOf(_detection?: unknown): FaceTopology {
  return MEDIAPIPE_478;
}

/** The numbering of one face's landmark array, for code that holds only the points. */
export function topologyForPoints(_points?: readonly unknown[]): FaceTopology {
  return MEDIAPIPE_478;
}
