import test from "node:test";
import assert from "node:assert/strict";
import { faceKindCount, isFaceDescription, isReferenceDirective, mentionsName, toStylePrompt, MAX_REMOVED_SHARE } from "../shared/preset/stylePrompt.js";

const SCENE = "A rocky seaside swimming spot overlooking clear turquoise water, with a white beach towel spread on a sunlit ledge and a paper bag of cherries beside it.";
const LIGHT = "Bright direct midday sunlight creates crisp highlights and moderately defined shadows, with fine film grain and slightly cool shadows.";
const FACE = "A beautiful Korean woman in her early 20s with delicate facial proportions, a softly tapered oval face, a small refined nose, softly defined cheekbones, and almond-shaped dark brown eyes.";

test("a prompt with nothing to take out comes back as it was", () => {
  const text = `${SCENE}\n\n${LIGHT}`;
  const result = toStylePrompt(text);
  assert.equal(result.prompt, text);
  assert.deepEqual(result.removed, []);
  assert.equal(result.ambiguous, null);
});

test("a description of the face goes, the scene around it stays word for word", () => {
  const result = toStylePrompt(`${SCENE}\n\nSUBJECT & EXPRESSION\n${FACE} Her expression is quiet and introspective, with a gaze that drifts downward.\n\n${LIGHT}`);
  assert.equal(result.prompt, `${SCENE}\n\nSUBJECT & EXPRESSION\nHer expression is quiet and introspective, with a gaze that drifts downward.\n\n${LIGHT}`);
  assert.deepEqual(result.removed.map((entry) => entry.reason), ["face"]);
  assert.equal(result.removed[0]!.text, FACE);
});

test("a section title whose text is all gone goes with it", () => {
  const result = toStylePrompt(`${SCENE}\n\nSUBJECT & BEAUTY\n${FACE}\n\nLIGHTING & COLOR\n${LIGHT}`);
  assert.equal(result.prompt, `${SCENE}\n\nLIGHTING & COLOR\n${LIGHT}`);
  assert.doesNotMatch(result.prompt, /SUBJECT/);
});

test("face kinds: three kinds, or two with an age or an origin, make a face description; makeup does not", () => {
  assert.equal(isFaceDescription("A slim oval face with a small straight nose and high cheekbones."), true);
  assert.equal(isFaceDescription("A Korean woman with almond-shaped brown eyes and a small nose."), true);
  assert.equal(isFaceDescription("A woman with almond-shaped brown eyes and a small nose."), false);
  assert.equal(isFaceDescription("Soft side light defines the cheekbones and jawline."), false);
  assert.equal(isFaceDescription("Korean-inspired makeup with luminous ivory skin, a rosy blush on the cheekbones and a small refined nose."), false);
  assert.equal(faceKindCount("faint dimples"), 2, "freckles, dimples and beauty marks weigh double");
  assert.equal(isFaceDescription("Her luminous fair skin has a warm peach undertone, delicate freckles and tiny natural beauty marks."), true);
});

test("a sentence that names a person from the run goes, whatever else it says", () => {
  assert.equal(mentionsName("Photographed as Xiǎo Lán would pose.", ["Xiǎo Lán"]), true);
  assert.equal(mentionsName("Photographed as XIAO LAN would pose.", ["Xiǎo Lán"]), true, "marks and case do not matter");
  assert.equal(mentionsName("A hanadul bag.", ["hana"]), false, "a name is a whole word");
  assert.equal(mentionsName("샤오란처럼 웃는다.", ["샤오란"]), true, "a Hangul name is found with its particle");
  assert.equal(mentionsName("아오이가 창가에 서 있다.", ["아오이"]), true);
  assert.equal(mentionsName("가아오이.", ["아오이"]), false, "but not inside a longer word");
  const result = toStylePrompt(`${SCENE} The woman is Juri from the group. ${LIGHT}`, ["Juri"]);
  assert.equal(result.prompt, `${SCENE} ${LIGHT}`);
  assert.deepEqual(result.removed, [{ reason: "name", text: "The woman is Juri from the group." }]);
});

test("a sentence that tells the model to use a reference goes", () => {
  for (const sentence of [
    "Use the reference image for her face.",
    "Keep the same face as the attached photo.",
    "The woman matches the likeness of the uploaded portrait.",
    "Preserve her facial identity exactly.",
    "첨부한 이미지의 얼굴을 그대로 쓴다.",
  ]) assert.equal(isReferenceDirective(sentence), true, sentence);
  assert.equal(isReferenceDirective("A mirror reflects the shelf and a photo frame on the wall."), false);
  assert.equal(isReferenceDirective("The scene feels like a photograph resembling an unplanned party snapshot."), false);
  assert.equal(toStylePrompt(`${SCENE} Use the reference image for her face. ${LIGHT}`).prompt, `${SCENE} ${LIGHT}`);
});

test("a reference phrase in the middle of a long list is cut out alone", () => {
  const list = "Digital portrait photograph, soft diffusion, fine halation, stable facial identity, natural hand with natural fingers, clean logo-free clothing.";
  const result = toStylePrompt(`${SCENE} ${list} ${LIGHT}`);
  assert.equal(result.prompt, `${SCENE} Digital portrait photograph, soft diffusion, fine halation, natural hand with natural fingers, clean logo-free clothing. ${LIGHT}`);
  assert.deepEqual(result.removed, [{ reason: "reference", text: "stable facial identity" }]);
  const wholeSentence = toStylePrompt(`${SCENE} Keep the same face as the attached photo, please. ${LIGHT}`);
  assert.equal(wholeSentence.removed[0]!.text, "Keep the same face as the attached photo, please.");
});

test("a section title that carries a name or a reference goes with its line", () => {
  const result = toStylePrompt(`${SCENE}\n\nSUBJECT: AOI TANAKA\nA woman by the window with soft light.\n\nREFERENCE IMAGE: FACE\n${LIGHT}`, ["Aoi Tanaka"]);
  assert.doesNotMatch(result.prompt, /AOI|REFERENCE/);
  assert.match(result.prompt, /A woman by the window with soft light\./);
  assert.deepEqual(result.removed.map((entry) => entry.reason), ["name", "reference"]);
});

test("lighting that mentions the face is style; keeping the same face or looking like a famous person is not", () => {
  assert.equal(isReferenceDirective("Keep the face softly lit by the window."), false);
  assert.equal(isReferenceDirective("Maintain facial expression and relaxed posture."), false);
  assert.equal(isReferenceDirective("Keep the same face across the set."), true);
  assert.equal(isReferenceDirective("She looks like a famous actress, Han Yuju."), true);
  assert.equal(isReferenceDirective("She looks like Han Yuju."), true);
  assert.equal(isReferenceDirective("The corridor looks like an old hospital."), false);
});

test("a prompt of several model variants, one that is mostly identity, and one that is left too short are ambiguous", () => {
  const variants = toStylePrompt("[1] Midjourney\nA profile-photo style close-up, eye level, of a woman on a sunny balcony.\n\n[2] Grok\nA profile-photo style close-up, eye level, of a woman on a sunny balcony.");
  assert.equal(variants.ambiguous, "multi_variant_prompt");
  const faceHeavy = toStylePrompt(`${SCENE}\n\n${FACE}\n\n${FACE.replace("beautiful", "striking")}`);
  assert.ok(faceHeavy.removed.reduce((sum, entry) => sum + entry.text.length, 0) > faceHeavy.prompt.length * MAX_REMOVED_SHARE);
  assert.equal(faceHeavy.ambiguous, "identity_dominant");
  assert.equal(toStylePrompt(FACE).ambiguous, "identity_dominant");
  assert.equal(toStylePrompt("A woman on a rock.").ambiguous, "prompt_too_short");
});

test("the cleaned prompt keeps no name, reference or face description it was told to remove", () => {
  const dirty = `${SCENE}\n\nSUBJECT\n${FACE} Xiaolan looks into the camera. Use the reference image.\n\n${LIGHT}`;
  const result = toStylePrompt(dirty, ["Xiaolan"]);
  assert.doesNotMatch(result.prompt, /Xiaolan|reference image|oval face/);
  assert.deepEqual(result.removed.map((entry) => entry.reason), ["face", "name", "reference"]);
});

const LAYERED = [
  "## Identity Reference",
  "If an attached image is provided, the woman in this photo is that person: take only the 얼굴형 from it. If none is provided, she is a 22-year-old Korean woman with 小脸, a clean 턱선 and 맑고 흰 피부.",
  "",
  "## Pose",
  "식탁에 앉기 — She sits facing the camera almost straight on behind a marble table, one hand propping her cheek, her eyes on the lens.",
  "",
  "## Light",
  "천장 램프 — Warm yellow lamps in the ceiling pool soft amber light on the plaster, the column and the tabletop of the quiet room.",
  "",
  "## Scene",
  "西餐厅 — A high, classically finished restaurant interior fills the background: cream plaster walls, a square cream column, an ornate ceiling moulding and a veined stone tabletop across the lower third of the frame.",
].join("\n");
const SINGLE = "A 35mm film snapshot taken across a restaurant table of a woman propping her cheek on her hand, looking into the lens under warm lamps, one single photograph with one pose only.";

test("a labelled variant list gives the layered variant, or the Seedream one when it is named", () => {
  // Given
  const layered = `${SINGLE}\n\n[2] GPT Image 2.6 · [3] Grok Imagine Image 2.0\n${LAYERED}\n[…]\n`;
  const named = `[1] Seedream 5.5\n${SINGLE}\n\n[2] GPT Image 2.6\n${LAYERED}`;
  // When
  const fromLayered = toStylePrompt(layered);
  const fromNamed = toStylePrompt(named);
  // Then
  assert.equal(fromLayered.ambiguous, null);
  assert.match(fromLayered.prompt, /## Pose/);
  assert.doesNotMatch(fromLayered.prompt, /\[…\]|If none is provided|Identity Reference/);
  assert.equal(fromNamed.ambiguous, null);
  assert.equal(fromNamed.prompt, SINGLE);
});

test("a labelled variant list with no explicit Seedream variant and several or no layered ones stays ambiguous", () => {
  // Given
  const twoLayered = `${SINGLE}\n\n[2] GPT Image 2.6\n${LAYERED}\n\n[3] Grok\n${LAYERED}`;
  const noLayered = `${SINGLE}\n\n[2] GPT Image 2.6 · [3] Grok\n${SINGLE} Again.`;
  const twoSeedream = `[1] Seedream 5.5\n${SINGLE}\n\n[2] Seedream 5 Pro\n${SINGLE} Again.`;
  // When / Then
  for (const text of [twoLayered, noLayered, twoSeedream]) assert.equal(toStylePrompt(text).ambiguous, "multi_variant_prompt");
});

test("the fallback half of an identity brief is taken out as a reference", () => {
  // Given
  const text = `${SINGLE} If none is provided, she is a 22-year-old Korean woman with 小脸 and 맑고 흰 피부. Hair, makeup and everything else follow this prompt.`;
  // When
  const result = toStylePrompt(text);
  // Then
  assert.doesNotMatch(result.prompt, /If none is provided|everything else follow/);
  assert.equal(result.removed.length, 2);
});
