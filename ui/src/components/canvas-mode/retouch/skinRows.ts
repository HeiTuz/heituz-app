/** Skin tab rows: group order, key ranges and labels. */
import type { Translate } from "./faceRows";
import type { SkinKey } from "../../../lib/retouch/skinRecipe";

export type SkinGroup = "skin" | "blemish" | "wrinkle" | "eyes" | "teeth" | "tone";

export interface SkinRow {
  key: SkinKey;
  min: number;
  max: number;
}

export const SKIN_ROWS: Record<SkinGroup, readonly SkinRow[]> = {
  skin: [
    { key: "smooth", min: 0, max: 100 },
    { key: "texture", min: -100, max: 100 },
    { key: "sharpness", min: 0, max: 100 },
    { key: "shine", min: 0, max: 100 },
  ],
  blemish: [
    { key: "freckle", min: 0, max: 100 },
    { key: "acne", min: 0, max: 100 },
    { key: "mole", min: 0, max: 100 },
  ],
  wrinkle: [
    { key: "eyeWrinkle", min: 0, max: 100 },
    { key: "foreheadWrinkle", min: 0, max: 100 },
    { key: "glabellaWrinkle", min: 0, max: 100 },
    { key: "smileLine", min: 0, max: 100 },
    { key: "marionette", min: 0, max: 100 },
    { key: "lipWrinkle", min: 0, max: 100 },
  ],
  eyes: [
    { key: "eyeBrightness", min: 0, max: 100 },
    { key: "irisBrightness", min: 0, max: 100 },
    { key: "whitesBrightness", min: 0, max: 100 },
    { key: "whitesCleanse", min: 0, max: 100 },
    { key: "eyeBags", min: 0, max: 100 },
    { key: "circles", min: 0, max: 100 },
  ],
  teeth: [
    { key: "teethBrightness", min: 0, max: 100 },
    { key: "teethDesaturate", min: 0, max: 100 },
  ],
  tone: [
    { key: "tone", min: 0, max: 100 },
    { key: "radiance", min: 0, max: 100 },
    { key: "rosy", min: -100, max: 100 },
  ],
};

export const SKIN_GROUP_ORDER = Object.keys(SKIN_ROWS) as SkinGroup[];

export function skinGroupLabels(t: Translate): Record<SkinGroup, string> {
  return {
    skin: t("canvas.retouch.sgSkin"),
    blemish: t("canvas.retouch.sgBlemish"),
    wrinkle: t("canvas.retouch.sgWrinkle"),
    eyes: t("canvas.retouch.sgEyes"),
    teeth: t("canvas.retouch.sgTeeth"),
    tone: t("canvas.retouch.sgTone"),
  };
}

export function skinKeyLabels(t: Translate): Record<SkinKey, string> {
  return {
    smooth: t("canvas.retouch.skinSmooth"),
    texture: t("canvas.retouch.skinTextureAmount"),
    sharpness: t("canvas.retouch.skinSharpness"),
    shine: t("canvas.retouch.akShine"),
    freckle: t("canvas.retouch.akFreckle"),
    acne: t("canvas.retouch.akAcne"),
    mole: t("canvas.retouch.akMole"),
    eyeWrinkle: t("canvas.retouch.akEyeWrinkle"),
    foreheadWrinkle: t("canvas.retouch.akForeheadWrinkle"),
    glabellaWrinkle: t("canvas.retouch.akGlabellaWrinkle"),
    smileLine: t("canvas.retouch.akSmileLine"),
    marionette: t("canvas.retouch.akMarionette"),
    lipWrinkle: t("canvas.retouch.akLipWrinkle"),
    lipMakeup: t("canvas.retouch.akLipMakeup"),
    eyeBrightness: t("canvas.retouch.akEyeBrightness"),
    irisBrightness: t("canvas.retouch.akIrisBrightness"),
    whitesBrightness: t("canvas.retouch.akWhitesBrightness"),
    whitesCleanse: t("canvas.retouch.akWhitesCleanse"),
    eyeBags: t("canvas.retouch.akEyeBags"),
    circles: t("canvas.retouch.skinCircles"),
    teethBrightness: t("canvas.retouch.akTeethBrightness"),
    teethDesaturate: t("canvas.retouch.akTeethDesaturate"),
    tone: t("canvas.retouch.skinTone"),
    radiance: t("canvas.retouch.akRadiance"),
    rosy: t("canvas.retouch.akRosy"),
  };
}

export function skinKeyHelps(t: Translate): Record<SkinKey, string> {
  return {
    smooth: t("canvas.retouch.skinAmountHelp"),
    sharpness: t("canvas.retouch.helpSkinSharpness"),
    texture: t("canvas.retouch.helpSkinTextureAmount"),
    tone: t("canvas.retouch.skinAmountHelp"),
    circles: t("canvas.retouch.skinAmountHelp"),
    shine: t("canvas.retouch.akShineHelp"),
    freckle: t("canvas.retouch.akFreckleHelp"),
    acne: t("canvas.retouch.akAcneHelp"),
    mole: t("canvas.retouch.akMoleHelp"),
    eyeWrinkle: t("canvas.retouch.akEyeWrinkleHelp"),
    foreheadWrinkle: t("canvas.retouch.akForeheadWrinkleHelp"),
    glabellaWrinkle: t("canvas.retouch.akGlabellaWrinkleHelp"),
    smileLine: t("canvas.retouch.akSmileLineHelp"),
    marionette: t("canvas.retouch.akMarionetteHelp"),
    lipWrinkle: t("canvas.retouch.akLipWrinkleHelp"),
    lipMakeup: t("canvas.retouch.akLipMakeupHelp"),
    eyeBrightness: t("canvas.retouch.akEyeBrightnessHelp"),
    irisBrightness: t("canvas.retouch.akIrisBrightnessHelp"),
    whitesBrightness: t("canvas.retouch.akWhitesBrightnessHelp"),
    whitesCleanse: t("canvas.retouch.akWhitesCleanseHelp"),
    eyeBags: t("canvas.retouch.akEyeBagsHelp"),
    teethBrightness: t("canvas.retouch.akTeethBrightnessHelp"),
    teethDesaturate: t("canvas.retouch.akTeethDesaturateHelp"),
    radiance: t("canvas.retouch.akRadianceHelp"),
    rosy: t("canvas.retouch.skinRosyHelp"),
  };
}
