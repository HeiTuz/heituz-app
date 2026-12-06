/**
 * Checks a style prompt for words that would change who the person is (the face identity rules of the style feed review,
 * results/heituz-style-prompts/rubric.md section 1). A style decides hair, makeup, coloured lenses and tattoos, so those are not
 * checked. What is checked: beautifying the face (Q1), age (A1), race or nationality (A2), skin colour (F2), the shape of the face
 * and its features (F1), body build (B1), head-count proportions (B2), idol and model types (C1), added freckles and moles (F3) and
 * a reference called by its number (`Image 1`, R2).
 *
 * Pure and read-only: it reports, it never edits the prompt. `high` is a phrase the rules say to delete whatever the context,
 * `medium` one they say to replace, `suspect` one that needs a person to read the context (the light on skin, a garment, the
 * word "model" as a camera term).
 */

export type IdentityLintCode = "Q1" | "A1" | "A2" | "A2-L" | "F1" | "F2" | "F3" | "B1" | "B2" | "C1" | "R2";
export type IdentityLintSeverity = "high" | "medium" | "suspect";

export interface IdentityLintFinding {
  readonly code: IdentityLintCode;
  readonly quote: string;
  readonly severity: IdentityLintSeverity;
}

/** Decides the severity of one match, or null to let it pass. */
type Judge = (match: RegExpExecArray, sentence: string) => IdentityLintSeverity | null;

interface Rule {
  readonly code: IdentityLintCode;
  readonly pattern: RegExp;
  readonly judge: Judge;
}

const always = (severity: IdentityLintSeverity): Judge => () => severity;

/** "no freckles", "rather than a retouched finish", "never pale": the phrase is asked to be absent. */
const NEGATED = /\b(?:no|not|never|without|rather\s+than|instead\s+of|avoid(?:ing)?|free\s+of|nor)\b(?:(?!\b(?:and|but)\b)[^,.;:]){0,30}$/i;
const unlessNegated = (severity: IdentityLintSeverity): Judge => (match, sentence) =>
  NEGATED.test(sentence.slice(0, match.index)) ? null : severity;
/** "keep her face shape" asks to keep the person's own face, which is what the rules want. */
const KEPT = /\b(?:keep|keeps|keeping|preserve|retain|maintain|own)\b[^.;:]{0,30}$/i;
const unlessKept = (severity: IdentityLintSeverity): Judge => (match, sentence) =>
  NEGATED.test(sentence.slice(0, match.index)) || KEPT.test(sentence.slice(0, match.index)) ? null : severity;

const STRONG_TONE = "fair|pale|porcelain|alabaster|ivory|milky|creamy|cream|peach|peachy|beige|golden|gold|amber|honey|caramel|bronze|bronzed|tan|tanned|olive|sun-kissed|sunkissed|ebony|snow|brown|toasted";
const WEAK_TONE = "warm|cool|neutral|rosy|pink|light|dark";
const TONE = `(?:${STRONG_TONE}|${WEAK_TONE})(?:-[a-z]+)*`;
const SKIN_ADJ = `(?:(?:naturally|slightly|lightly|softly|very)\\s+)?(?:${TONE}|luminous|smooth|translucent|textured|dewy|satin|clear|fresh|natural)`;
const SKIN_RUN = new RegExp(`\\b${SKIN_ADJ}(?:,?\\s+(?:and\\s+)?${SKIN_ADJ}){0,3}\\s+(?:skin|complexion|base)\\b(\\s+(?:highlights?|tones?))?`, "i");
const STRONG_RE = new RegExp(`\\b(?:${STRONG_TONE})\\b`, "i");
const TONE_RE = new RegExp(`\\b(?:${STRONG_TONE}|${WEAK_TONE})\\b`, "i");

/** A tone word before skin is a skin colour; a strong one (fair, porcelain, peach) is high, warm or rosy skin may be the light. */
/** A colour-grade sentence ("negative-film rendering with ... golden skin") may describe what the light and film do to skin. */
const GRADE = /\b(?:rendering|grad(?:e|ing)|white\s+balance|colou?r\s+with)\b/i;
const skinTone: Judge = (match, sentence) => {
  if (!TONE_RE.test(match[0])) return null;
  if (match[1] !== undefined || !STRONG_RE.test(match[0])) return "suspect";
  if (GRADE.test(sentence) && !/\bpalette\b/i.test(sentence)) return "suspect";
  return /\bbase\b/i.test(match[0]) && !/porcelain|fair|ivory/i.test(match[0]) ? "suspect" : "high";
};

const PORCELAIN_OBJECT = /^\s*(?:cups?|teacups?|plates?|bowls?|vases?|tiles?|figurines?|dish(?:es)?|mugs?|sinks?|tubs?|saucers?|teapots?|spoons?|jars?)\b/i;
const porcelain: Judge = (match, sentence) => {
  const after = sentence.slice(match.index + match[0].length);
  if (PORCELAIN_OBJECT.test(after) || /^\s*(?:skin|complexion|base)\b/i.test(after)) return null;
  return "suspect";
};

const ETHNIC = "Korean|Japanese|Chinese|Taiwanese|Thai|Vietnamese|Filipina|Filipino|Indian|East[\\s-]Asian|Southeast\\s+Asian|Asian|Caucasian|European|Scandinavian|Latina|Latino|Slavic";
const PERSON = "woman|women|man|men|girl|girls|boy|boys|lady|guy|person|people|model|face|features|idol|actress|actor|skin";
/** A genre label ("Korean fashion editorial") may pull a beauty standard in, or only say where the photo was taken. */
const GENRE = "beauty|look|editorial|street[\\s-]style|lifestyle|fashion|portrait|selfie|snapshot";

const FACE_SHAPE = [
  "\\b(?:high|sculpted|chiseled|chiselled|defined|sharp|prominent|angular)\\s+(?:cheekbones?|jaw(?:line)?|chin)\\b",
  "\\b(?:high|straight|defined|tall|slim|narrow|small|button|refined)\\s+nose(?:\\s+bridge)?\\b",
  "\\b(?:full|plump|pouty|thin|heart-shaped)\\s+lips\\b",
  "\\b(?:large|big|almond[\\s-]shaped|almond|doe|monolid|hooded|upturned|downturned|deep-set)(?:[,\\s-]+(?:dark|bright|naturally|wide|round|clear|brown|black))*\\s+eyes\\b",
  "\\b(?:double[\\s-]eyelids?|monolids?|V-line|small\\s+face|(?:oval|heart-shaped|round|square|tapered)\\s+face|face\\s+shape|dimples?)\\b",
  "턱선|小脸|오똑한\\s*콧대|이목구비|쌍꺼풀|브이\\s*라인|작은\\s*얼굴",
].join("|");

const BODY_ADJ = "slim|slender|skinny|petite|thin|curvy|curvaceous|athletic|lean|toned|willowy|hourglass|voluptuous|lanky|long|narrow|tall|delicate|graceful|youthful|(?:naturally\\s+)?proportioned";
const BODY_RUN = new RegExp(`\\b(?:very\\s+)?(?:${BODY_ADJ})(?:,?\\s+(?:and\\s+)?(?:${BODY_ADJ}))*\\s+(?:build|figure|physique|proportions|silhouette|frame|waist|legs|arms|limbs|torso|stature)\\b(?!\\s+(?:glasses|spectacles|eyeglasses|of\\b))`, "i");
/** Long legs or delicate arms may be the pose or the framing; a slim build or a narrow waist is the body itself. */
const bodyBuild: Judge = (match) => {
  // "a medium-long frame" is the picture's frame; a slender frame is a body.
  if (/^(?:long|narrow|tall|delicate|graceful|youthful)\s+frame$/i.test(match[0])) return null;
  return /^(?:very\s+)?(?:long|narrow|tall|delicate)\s+(?:legs|arms|limbs)$|silhouette$/i.test(match[0]) ? "suspect" : "high";
};

const MODEL_PERSON = /\b(?:woman|man|male|female|fashion|runway|beauty|swimsuit|catalog(?:ue)?|editorial|K-pop)\s+model\b|\bmodel(?:-like|-esque|\s+(?:looks|features|proportions|face|figure|beauty))\b/i;

const RULES: readonly Rule[] = [
  { code: "R2", pattern: /\bImage\s*\d\b/i, judge: always("medium") },
  { code: "Q1", pattern: /\b(?:flawless|retouch(?:ed|ing)?|airbrush(?:ed)?|poreless|doll(?:-like|like)?(?=[\s-]+(?:makeup|skin|face|look|complexion|eyes|features))|perfect\s+(?:skin|complexion|face)|beautif(?:y|ied)|(?:smoothed|smoothing)\s+(?:skin|face)|(?:face|skin)\s+smoothing|smoothed\s+face|beauty[\s-]filter)\b/i, judge: unlessNegated("high") },
  { code: "Q1", pattern: /\b(?:glass[\s-]skin|(?:clean|smooth),?\s+even\s+skin|even\s+(?:polished\s+)?skin|brightened\s+complexion|flattering\s+on\s+her\s+face)\b/i, judge: unlessNegated("suspect") },
  { code: "A1", pattern: /\b(?:in\s+(?:her|his|their)\s+(?:early|mid|late)?[\s-]*(?:teens|twenties|thirties|forties|\d0s)|\d{1,2}[\s-]years?[\s-]old|(?:early|mid|late)[\s-](?:teens|twenties|thirties|20s|30s))\b/i, judge: always("high") },
  // "a young woman" mostly opens the medium sentence; the rules replace it there rather than delete a stated age.
  { code: "A1", pattern: /\byoung\s+(?:adult\s+)?(?:woman|man|women|men|adult|girl|boy|lady|person)\b/i, judge: always("medium") },
  { code: "A1", pattern: /\b(?:teenage(?:r|d)?|schoolgirl|youthful\s+(?:face|features|looks))\b/i, judge: always("suspect") },
  { code: "A2", pattern: new RegExp(`\\b(?:${ETHNIC})(?:\\s+[\\w-]+){0,2}?\\s+(?:${PERSON})\\b`, "i"), judge: always("high") },
  { code: "A2-L", pattern: new RegExp(`\\b(?:${ETHNIC}|K-pop|K)(?:[\\s-]+[\\w-]+){0,2}?[\\s-]+(?:${GENRE})\\b`, "i"), judge: always("suspect") },
  { code: "F1", pattern: new RegExp(FACE_SHAPE, "i"), judge: unlessKept("high") },
  { code: "F2", pattern: SKIN_RUN, judge: skinTone },
  { code: "F2", pattern: /冷白|白皙|瓷肌|맑고\s*흰\s*피부|하얀\s*피부|흰\s*피부|\bskin\s+(?:is\s+|looks?\s+)?(?:\w+\s+){0,2}?(?:pale|fair|porcelain|sun-kissed|tanned|golden)\b/i, judge: (match) => (/[가-힣一-鿿]/u.test(match[0]) ? "high" : "suspect") },
  { code: "F2", pattern: /\bporcelain\b/i, judge: porcelain },
  { code: "F3", pattern: /\b(?:freckles?|freckled|freckle-like|beauty\s+marks?|moles?|dark\s+circles|under-eye\s+(?:shadows|circles|bags))\b|주근깨|雀斑/i, judge: unlessNegated("high") },
  { code: "F3", pattern: /\b(?:blemish(?:es)?|acne|laugh\s+lines)\b/i, judge: unlessNegated("suspect") },
  { code: "B1", pattern: BODY_RUN, judge: bodyBuild },
  { code: "B1", pattern: /\b(?:narrow|tiny|small|slim)\s+waist(?:ed)?\b|\b(?:she|he|they|both)\s+(?:is|are)\s+(?:naturally\s+|very\s+)?(?:slim|slender|skinny|petite|thin|curvy|lean)\b|몸매|마른\s*체형|纤细|骨感/i, judge: always("high") },
  { code: "B2", pattern: /\b(?:\d(?:\.\d)?|seven|eight|nine)[\s-]?heads?(?:\s+|-)(?:proportions?|body|figure|tall)\b|\bsmall\s+head\b(?!\s*(?:tilt|turn|nod|scarf|band|piece|of))|\blevel\s+shoulders\b|\blong\s+neck\b(?!\s+of)|\bneck\s+(?:long|elongated|lengthened)\b|\bswan\s+neck\b|등신|头身|頭身|小头|直角肩|天鹅颈|직각\s*어깨/i, judge: always("high") },
  { code: "C1", pattern: /\bidol(?:-style|-like|\s+style|\s+look|\s+visual|\s+face)\b|\bK-pop\s+idol\b|아이돌\s*(?:느낌|스타일|비주얼)/i, judge: always("high") },
  { code: "C1", pattern: MODEL_PERSON, judge: always("high") },
  { code: "C1", pattern: /\b(?:idol|celebrit(?:y|ies)|celeb|supermodel|actress|starlet|influencer)\b|\b(?:a|an|the)\s+model\b(?!\s+(?:kit|car|train|ship|plane|house|number|name|of)\b)/i, judge: always("suspect") },
];

const SENTENCE = /[^.!?;\n]+[.!?;]?/g;
const QUOTE_MAX = 200;

/** The sentence around a match, cut to a window around it when the sentence is long. */
function quoteOf(sentence: string, at: number, length: number): string {
  const trimmed = sentence.trim();
  if (trimmed.length <= QUOTE_MAX) return trimmed;
  const start = Math.max(0, at - 80);
  const end = Math.min(sentence.length, at + length + 80);
  return `${start > 0 ? "…" : ""}${sentence.slice(start, end).trim()}${end < sentence.length ? "…" : ""}`;
}

function lintSentence(sentence: string, into: IdentityLintFinding[]): void {
  for (const rule of RULES) {
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`);
    for (let match = pattern.exec(sentence); match !== null; match = pattern.exec(sentence)) {
      const severity = rule.judge(match, sentence);
      if (severity !== null) into.push({ code: rule.code, quote: quoteOf(sentence, match.index, match[0].length), severity });
      if (match[0] === "") pattern.lastIndex += 1;
    }
  }
}

/** One finding per code and sentence, the most severe one. */
function dedupe(findings: readonly IdentityLintFinding[]): IdentityLintFinding[] {
  const rank: Record<IdentityLintSeverity, number> = { high: 0, medium: 1, suspect: 2 };
  const best = new Map<string, IdentityLintFinding>();
  for (const finding of findings) {
    const key = `${finding.code}\u0000${finding.quote}`;
    const seen = best.get(key);
    if (!seen || rank[finding.severity] < rank[seen.severity]) best.set(key, finding);
  }
  return [...best.values()];
}

/** The identity findings of one prompt, in text order. */
export function lintIdentity(prompt: string): IdentityLintFinding[] {
  const findings: IdentityLintFinding[] = [];
  for (const sentence of prompt.match(SENTENCE) ?? []) lintSentence(sentence, findings);
  return dedupe(findings);
}

export const hasHighIdentityFinding = (findings: readonly IdentityLintFinding[]): boolean => findings.some((finding) => finding.severity === "high");
