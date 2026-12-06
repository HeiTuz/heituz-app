import test from "node:test";
import assert from "node:assert/strict";
import { hasHighIdentityFinding, lintIdentity, type IdentityLintCode, type IdentityLintSeverity } from "../shared/preset/identityLint.js";

const FLAGGED: ReadonlyArray<readonly [string, IdentityLintCode, IdentityLintSeverity]> = [
  ["Use Image 1 only for the woman's identity: keep her face shape and natural skin tone.", "R2", "medium"],
  ["Her makeup is precise: flawless but natural, lightly retouched skin and a dark matte lip.", "Q1", "high"],
  ["Y2K doll makeup with a soft pink lip.", "Q1", "high"],
  ["She wears natural soft makeup on clean, even skin.", "Q1", "suspect"],
  ["She is an adult woman in her twenties and faces the camera.", "A1", "high"],
  ["He is a 22-year-old man by the window.", "A1", "high"],
  ["A candid photograph of a young woman on an ice rink.", "A1", "medium"],
  ["A portrait of a Korean woman at a café table.", "A2", "high"],
  ["A minimalist Korean fashion editorial portrait photograph of a woman.", "A2-L", "suspect"],
  ["She has full lips in muted dusty rose.", "F1", "high"],
  ["A subtle closed-mouth smile with faint dimples.", "F1", "high"],
  ["Subtle but defined makeup on naturally fair peach-pink skin.", "F2", "high"],
  ["The palette is milky white, ice-blue shadow, porcelain skin and blue-black hair.", "F2", "high"],
  ["Night-flash color with crushed blacks and restrained warm skin.", "F2", "suspect"],
  ["Color-negative rendering with warm white balance and golden skin.", "F2", "suspect"],
  ["She wears a semi-matte 冷白瓷肌 base.", "F2", "high"],
  ["Dewy skin with subtle scattered freckles across the nose.", "F3", "high"],
  ["A small dark beauty mark beneath the outer corner of the eye.", "F3", "high"],
  ["She has a very slim, skinny build and a narrow waist.", "B1", "high"],
  ["She is naturally slender and stands close to the wall.", "B1", "high"],
  ["She has 7.5-head proportions, a small head over level shoulders and a long neck.", "B2", "high"],
  ["She is 7.5 heads tall.", "B2", "high"],
  ["Matte base with no visible shine and flawless skin.", "Q1", "high"],
  ["Use image 1 only for identity.", "R2", "medium"],
  ["Her chin turned slightly down, her neck long.", "B2", "high"],
  ["A studio fashion portrait of a woman with a polished idol-style look.", "C1", "high"],
  ["A photograph of an adult man, a male fashion model, standing alone.", "C1", "high"],
];

const CLEAN: readonly string[] = [
  "Use the attached reference only for who this person is: keep their own face, facial features, natural skin tone and body build exactly as shown there.",
  "Soft ivory eyeshadow and a rosy blush across the cheeks and nose bridge.",
  "A white porcelain cup of tea rests beside her hand.",
  "The key light models her face softly from camera-left.",
  "Natural visible skin texture under the flash rather than a smooth beauty-filter finish.",
  "No freckles, no beauty marks added.",
  "A small head tilt toward the window, her shoulders relaxed.",
  "Thin wire frame glasses sit low on her nose.",
  "A medium-long frame from the top of her head to her knees.",
  "Loose linen pants with heavy wrinkles bunch around the knees.",
  "Her long, glossy ash-blonde hair falls past the shoulders, with grey contact lenses and a red lip.",
  "A Korean self photo studio with a pastel backdrop.",
  "The washes are thin and luminous, bleeding into one another.",
];

test("each identity phrase is reported with its rubric code and severity", () => {
  for (const [text, code, severity] of FLAGGED) {
    const findings = lintIdentity(text);
    assert.ok(findings.some((finding) => finding.code === code && finding.severity === severity), `${code}/${severity}: ${text} -> ${JSON.stringify(findings)}`);
  }
});

test("style, light, objects and asked-for absence are not reported", () => {
  for (const text of CLEAN) assert.deepEqual(lintIdentity(text), [], text);
});

test("a finding quotes the sentence it came from, and only a high one counts as high", () => {
  // Given
  const prompt = "A 35mm film snapshot of a woman on a sofa. She is an adult woman in her twenties. Warm light falls on the rug.";
  // When
  const findings = lintIdentity(prompt);
  // Then
  assert.deepEqual(findings, [{ code: "A1", quote: "She is an adult woman in her twenties.", severity: "high" }]);
  assert.equal(hasHighIdentityFinding(findings), true);
  assert.equal(hasHighIdentityFinding(lintIdentity("A candid snapshot of a young woman on a bench.")), false);
});
