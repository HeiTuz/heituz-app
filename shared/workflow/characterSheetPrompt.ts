import type { CharacterSheet } from "./characterSheet.js";

const sentence = (text: string): string => /[.!?\u3002\uff01\uff1f]\s*$/.test(text) ? text : `${text}.`;

/** Silhouette presets expand to a shape the model can draw from both sides; any other value is the user's own wording. */
const BODY_SHAPES: Readonly<Record<string, string>> = {
  hourglass: "classic hourglass, shoulders and hips about equal in width with a clearly narrowed waist, an X-shaped outline from the front and from behind and a defined waist curve in profile, the waist still anatomically plausible",
  "full hourglass": "full hourglass, a full chest and rounded hips around a small waist with strong chest-waist-hip contrast, healthy and natural rather than exaggerated",
  "soft curves": "soft curves, shoulders and hips about equal in width with gentle unbroken chest-waist-hip transitions, a softly defined waist that keeps real thickness, hips and thighs moderate and never wider than the shoulders",
  pear: "pear (A-shape), narrow shoulders and a slight upper body with hips and thighs clearly wider than the shoulders, leg length unchanged",
  "inverted triangle": "inverted triangle (V-shape), the shoulders are the widest part of the body, broad and level and visibly wider than the hips in the front and back views, the torso tapering down to narrow hips and slim legs, a soft outline without exaggerated muscle",
  straight: "slender straight (H-shape), shoulders, waist and hips nearly equal in width with no defined waistline, flat hips, slim but never gaunt",
};

/** Shared by the seed and the renderer; the engine only ever receives the resulting ordinary text prompt. */
export function composeCharacterSheetPrompt(sheet: CharacterSheet, outfitReference = false): string {
  const attributes: readonly [string, string][] = [
    ["Height", sheet.height], ["Body type", BODY_SHAPES[sheet.bodyType] ?? sheet.bodyType], ["Hair color", sheet.hairColor],
  ];
  const filled = attributes.flatMap(([label, value]) => value.trim() ? [`${label}: ${value}`] : []);
  const character = filled.length
    ? `${sentence(filled.join("; "))} Any unspecified traits must exactly match the attached face reference.`
    : outfitReference
      ? "Match the face reference exactly for face, hair and body, and the outfit reference exactly for clothing."
      : "Match the attached reference exactly for face, hair, body and outfit.";
  const clothing = outfitReference ? " Clothing comes from the attached outfit reference; do not copy that reference model's body proportions." : "";
  const expression = sheet.emotion.trim() ? sheet.emotion : "neutral";
  const style = sheet.photoStyle.trim() ? sheet.photoStyle : "realistic photo";
  return [
    "Create a 16:9 character sheet with four side-by-side views, left to right: front, side and back full-body views each taking 22% of the width, then a portrait taking the remaining 34%, all on a single continuous muted dark gray studio background, without dividers, borders or gaps.",
    `CHARACTER: ${character}${clothing}`,
    "Use the face reference to define identity; gender and facial features must match that reference exactly, with no beautifying, retouching or restyling of the face.",
    ...(sheet.extra.trim() ? [sheet.extra] : []),
    "FIRST: A full-body front view in a natural relaxed standing pose with arms down, never an A-pose or T-pose. Blank only the facial features inside the face area, leaving a smooth natural skin surface. Preserve the head silhouette, hair, ears and neck; keep both arms, wrists, hands, fingers, legs and feet intact and visible. The face-only edit must not erase exposed skin elsewhere or turn the body into an empty garment.",
    "SECOND: A full-body side view turned a full 90 degrees, in the same relaxed pose and outfit with the arms down and both feet visible, showing the whole profile outline from chest to hips and legs. The face is shown in true profile with its natural forehead, nose, lips, chin and jaw matching the face reference, not blanked.",
    "THIRD: A full-body back view in the same relaxed pose and outfit. Keep the head visible with the hair seen from behind, and show no face. Long hair falls naturally down the back without hiding the outline of the shoulders, waist and hips.",
    `FOURTH: A large head-and-shoulders portrait facing straight toward the camera, eyes looking into the lens, cropped just below the collarbones so the face fills most of the panel height, filling the right 34% of the width and never spilling into the full-body views; the face is in sharp focus. Expression: ${sentence(expression)} Only this portrait and the side profile show facial features.`,
    "Maintain the same character, hair and outfit across the views, with studio softbox lighting and consistent proportions.",
    "PROPORTIONS: Use the character reference's visible anatomy as the source of truth. Preserve head-to-body ratio, shoulder and hip widths, torso length and limb lengths unless Height or Body type explicitly requests a change. If the reference shows only a face, infer one plausible body and use it unchanged in all three full-body views. Match their scale and ground line, seen at eye level with natural 50mm perspective, with no slimming, elongation, wide-angle or perspective distortion; retain both hands and feet in each view.",
    `Photo style: ${sentence(style)}`,
    "Do not include text, labels, watermarks, numbers or logos anywhere.",
  ].join("\n");
}
