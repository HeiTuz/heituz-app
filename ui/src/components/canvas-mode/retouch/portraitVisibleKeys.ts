import type { FaceKey } from "../../../lib/retouch/faceKeys";
import type { SkinKey } from "../../../lib/retouch/skinRecipe";

export type PortraitFaceSubTabId = "shape" | "ratio" | "brows" | "eyes" | "nose" | "mouth" | "portrait";

/**
 * the reference's Facial Reshape order (build 718 capture, session/face-reshape-contract-20261018): temple, cheekbone, lower jaw,
 * face size, V-line, jawline length, face width, chin taper, chin length, chin shape. Every key has an engine builder.
 * Head L/R (8025/8026) and face direction (30010) are drawn; the AI face line (90115) has no config yet and stays pending.
 * Brows follow the reference eyebrow tab order (capture reference-brows-neutral.ax.txt). Eyes follow the reference eye tab order
 * minus eyeball size, whose the reference parameter is still unconfirmed (session/facial-details-20261018/EYES-MAPPING.md 5).
 * Nose follows the reference nose tab order (session/facial-details-20261018/NOSE-MAPPING.md 2, nose slider block 851-962):
 * nose size, nose length, nose hor, nose bridge, nose wing, nose tip. The engine still renders the current nose
 * coefficients, so the tab wires the controls without claiming the reference numerical parity.
 * Mouth follows the reference mouth tab order (session/facial-details-20261018/MOUTH-MAPPING.md 2): mouth size, mouth
 * width, mouth height, mouth hor, mouth angle. Only the five rows whose direction was compared get a control;
 * upper lip and lower lip stay out until their direction is settled, and smile belongs to expressions. M-shape lips: + deepens
 * the M, which the reference export of that key (15/16-juri-frontal-lipMShape) agrees with since the 2026-11-25 fix in
 * face/rigidFeatures.ts; the row stays out of the panel until it is reviewed on its own.
 * The last tab is the volume and light keys of the R11 panel: engine-backed, but not
 * compared with a reference export. Head size and neck sit in the body group (RetouchWaistGroup).
 */
export const PORTRAIT_FACE_SUBTABS: readonly { id: PortraitFaceSubTabId; keys: readonly FaceKey[] }[] = [
  { id: "shape", keys: ["faceLift", "temple", "cheekbone", "jaw", "faceSize", "vShape", "jawlineLength", "faceWidth", "chinTaper", "chinLength", "chinShape", "facePitch"] },
  { id: "ratio", keys: ["hairline", "foreheadHeight", "foreheadWidth", "philtrum", "middleSection", "lowerSection"] },
  { id: "brows", keys: ["browThickness", "browDistance", "browTilt", "browArch", "browPosition"] },
  { id: "eyes", keys: ["eyeSize", "eyeHeight", "eyeWidth", "eyeDistance", "eyeInner", "eyeOuter", "eyeTilt", "eyePosition"] },
  { id: "nose", keys: ["noseSize", "noseLength", "noseShift", "noseBridge", "noseWidth", "noseTip"] },
  { id: "mouth", keys: ["mouthSize", "mouthWidth", "mouthVertical", "mouthShift", "mouthTilt"] },
  { id: "portrait", keys: ["doubleChin", "cheekPlump", "foreheadPlump", "faceHighlight"] },
];

export const PORTRAIT_FACE_KEYS: readonly FaceKey[] = PORTRAIT_FACE_SUBTABS.flatMap((tab) => tab.keys);

export const PORTRAIT_SKIN_KEYS: readonly SkinKey[] = ["texture", "sharpness"];

/**
 * Blemish and eye keys measured against the reference build 732 exports.
 * Acne, dark circles, iris and whites brightness have no the reference signal on the reference photo yet and stay hidden until implemented.
 */
export const PORTRAIT_BLEMISH_KEYS: readonly SkinKey[] = ["shine"];
export const PORTRAIT_EYE_KEYS: readonly SkinKey[] = ["eyeBrightness", "whitesCleanse"];

/** Lip makeup amount measured against the build 732 lip export; other makeup groups have no spatial evidence yet. */
export const PORTRAIT_MAKEUP_KEYS: readonly SkinKey[] = ["lipMakeup"];
