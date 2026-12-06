/** Face tab rows: labels and direction help per key. Every t() call keeps a literal key so the i18n contract test finds it. */
import type { FaceGroup, FaceKey } from "../../../lib/retouch/faceKeys";

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

export type DirKind = "down" | "big" | "wide" | "long" | "short" | "up" | "right" | "slim" | "apart" | "tilt" | "thick" | "full" | "tall" | "sym" | "arch" | "mouthTilt" | "volume" | "highlight" | "doubleChin";

export function faceGroupLabels(t: Translate): Record<FaceGroup, string> {
  return {
    shape: t("canvas.retouch.fgShape"),
    brows: t("canvas.retouch.fgBrows"),
    eyes: t("canvas.retouch.fgEyes"),
    nose: t("canvas.retouch.fgNose"),
    mouth: t("canvas.retouch.fgMouth"),
    symmetry: t("canvas.retouch.fgSymmetry"),
    neck: t("canvas.retouch.fgNeck"),
    portrait: t("canvas.retouch.fgPortrait"),
  };
}

export function faceKeyLabels(t: Translate): Record<FaceKey, string> {
  return {
    faceSize: t("canvas.retouch.fkFaceSize"),
    faceWidth: t("canvas.retouch.fkFaceWidth"),
    temple: t("canvas.retouch.fkTemple"),
    cheekbone: t("canvas.retouch.fkCheekbone"),
    jaw: t("canvas.retouch.fkJaw"),
    vShape: t("canvas.retouch.fkVShape"),
    jawlineLength: t("canvas.retouch.fkJawlineLength"),
    hairline: t("canvas.retouch.fkHairline"),
    foreheadHeight: t("canvas.retouch.fkForeheadHeight"),
    foreheadWidth: t("canvas.retouch.fkForeheadWidth"),
    philtrum: t("canvas.retouch.fkPhiltrum"),
    middleSection: t("canvas.retouch.fkMiddleSection"),
    lowerSection: t("canvas.retouch.fkLowerSection"),
    chinTaper: t("canvas.retouch.fkChinTaper"),
    chinLength: t("canvas.retouch.fkChinLength"),
    chinShape: t("canvas.retouch.fkChinShape"),
    faceLift: t("canvas.retouch.fkFaceLift"),
    facePitch: t("canvas.retouch.fkFacePitch"),
    browThickness: t("canvas.retouch.fkBrowThickness"),
    browDistance: t("canvas.retouch.fkBrowDistance"),
    browTilt: t("canvas.retouch.fkBrowTilt"),
    browArch: t("canvas.retouch.fkBrowArch"),
    browPosition: t("canvas.retouch.fkBrowPosition"),
    eyeSize: t("canvas.retouch.fkEyeSize"),
    eyeballSize: t("canvas.retouch.fkEyeballSize"),
    eyeHeight: t("canvas.retouch.fkEyeHeight"),
    eyeWidth: t("canvas.retouch.fkEyeWidth"),
    eyeDistance: t("canvas.retouch.fkEyeDistance"),
    eyeInner: t("canvas.retouch.fkEyeInner"),
    eyeOuter: t("canvas.retouch.fkEyeOuter"),
    eyeTilt: t("canvas.retouch.fkEyeTilt"),
    eyePosition: t("canvas.retouch.fkEyePosition"),
    noseSize: t("canvas.retouch.fkNoseSize"),
    noseLength: t("canvas.retouch.fkNoseLength"),
    noseShift: t("canvas.retouch.fkNoseShift"),
    noseBridge: t("canvas.retouch.fkNoseBridge"),
    noseWidth: t("canvas.retouch.fkNoseWidth"),
    noseTip: t("canvas.retouch.fkNoseTip"),
    mouthSize: t("canvas.retouch.fkMouthSize"),
    mouthWidth: t("canvas.retouch.fkMouthWidth"),
    mouthVertical: t("canvas.retouch.fkMouthVertical"),
    mouthShift: t("canvas.retouch.fkMouthShift"),
    lipMShape: t("canvas.retouch.fkLipMShape"),
    mouthTilt: t("canvas.retouch.fkMouthTilt"),
    upperLip: t("canvas.retouch.fkUpperLip"),
    lowerLip: t("canvas.retouch.fkLowerLip"),
    smile: t("canvas.retouch.fkSmile"),
    faceSymmetry: t("canvas.retouch.fkFaceSymmetry"),
    eyeLevel: t("canvas.retouch.fkEyeLevel"),
    eyeBalance: t("canvas.retouch.fkEyeBalance"),
    neckLeft: t("canvas.retouch.fkNeckLeft"),
    neckRight: t("canvas.retouch.fkNeckRight"),
    doubleChin: t("canvas.retouch.fkDoubleChin"),
    cheekPlump: t("canvas.retouch.fkCheekPlump"),
    foreheadPlump: t("canvas.retouch.fkForeheadPlump"),
    headZoom: t("canvas.retouch.fkHeadZoom"),
    faceHighlight: t("canvas.retouch.fkFaceHighlight"),
  };
}

export const FACE_KEY_DIRECTION: Record<FaceKey, DirKind> = {
  faceSize: "big",
  faceWidth: "wide",
  temple: "full",
  cheekbone: "wide",
  jaw: "slim",
  vShape: "slim",
  jawlineLength: "long",
  hairline: "up",
  foreheadHeight: "long",
  foreheadWidth: "wide",
  philtrum: "long",
  middleSection: "long",
  lowerSection: "long",
  chinTaper: "slim",
  chinLength: "long",
  chinShape: "wide",
  faceLift: "full",
  facePitch: "down",
  browThickness: "thick",
  browDistance: "apart",
  browTilt: "tilt",
  browArch: "arch",
  browPosition: "up",
  eyeSize: "big",
  eyeballSize: "big",
  eyeHeight: "tall",
  eyeWidth: "wide",
  eyeDistance: "apart",
  eyeInner: "wide",
  eyeOuter: "wide",
  eyeTilt: "tilt",
  eyePosition: "up",
  noseSize: "big",
  noseLength: "short",
  noseShift: "right",
  noseBridge: "wide",
  noseWidth: "wide",
  noseTip: "big",
  mouthSize: "big",
  mouthWidth: "wide",
  mouthVertical: "up",
  mouthShift: "right",
  lipMShape: "arch",
  mouthTilt: "mouthTilt",
  upperLip: "thick",
  lowerLip: "thick",
  smile: "tilt",
  faceSymmetry: "sym",
  eyeLevel: "sym",
  eyeBalance: "sym",
  neckLeft: "wide", neckRight: "wide", doubleChin: "doubleChin",
  cheekPlump: "volume", foreheadPlump: "volume", headZoom: "big", faceHighlight: "highlight",
};

export function directionHelp(kind: DirKind, t: Translate): string {
  switch (kind) {
    case "down": return t("canvas.retouch.dirDown");
    case "big": return t("canvas.retouch.dirBig");
    case "wide": return t("canvas.retouch.dirWide");
    case "long": return t("canvas.retouch.dirLong");
    case "short": return t("canvas.retouch.dirShort");
    case "up": return t("canvas.retouch.dirUp");
    case "right": return t("canvas.retouch.dirRight");
    case "slim": return t("canvas.retouch.dirSlim");
    case "apart": return t("canvas.retouch.dirApart");
    case "tilt": return t("canvas.retouch.dirTilt");
    case "mouthTilt": return t("canvas.retouch.dirMouthTilt");
    case "thick": return t("canvas.retouch.dirThick");
    case "full": return t("canvas.retouch.dirFull");
    case "tall": return t("canvas.retouch.dirTall");
    case "sym": return t("canvas.retouch.dirSym");
    case "arch": return t("canvas.retouch.dirArch");
    case "volume": return t("canvas.retouch.dirVolume");
    case "highlight": return t("canvas.retouch.dirHighlight");
    case "doubleChin": return t("canvas.retouch.dirDoubleChin");
  }
}
