/**
 * The style part of a published prompt. A prompt that was shared in public (a Threads reply attachment) was written for one
 * image: next to the scene, light, wardrobe and camera it can describe the face of the person in it, name the person, or tell the
 * model to use a reference photo. A preset is a style a stranger starts from, so those three kinds of sentence are taken out
 * and everything else stays word for word. Nothing is reworded: a sentence is kept whole or dropped whole.
 *
 *   name       the sentence names a person (the names the run itself lists, e.g. its characters)
 *   reference  the sentence tells the model to use or match a reference image, a face, a likeness or an identity
 *   face       the sentence is a description of face structure (face shape, jaw, cheekbones, nose, eyes, lips, skin tone ...):
 *              three kinds of feature, or two kinds together with an age or an origin ("a woman in her early 20s with ...")
 *
 * A prompt the rules cannot clean with confidence is not shortened further; `ambiguous` says why, and the exporter leaves the
 * preset out instead of publishing a guess:
 *   multi_variant_prompt  one text holds several model-specific variants of the prompt ("[1] Model / text") and none of them can be told
 *                         apart as the one to publish: a variant labelled Seedream wins, else the one layered in `## sections`
 *   identity_dominant     more than `MAX_REMOVED_SHARE` of the text had to go, so what is left is not the prompt that was shared
 *   prompt_too_short      less than `MIN_PROMPT_CHARS` is left
 */

export type StyleRemovalReason = "name" | "reference" | "face";
export type StylePromptAmbiguity = "multi_variant_prompt" | "identity_dominant" | "prompt_too_short";

export interface StyleRemoval {
  readonly reason: StyleRemovalReason;
  readonly text: string;
}

export interface StylePromptResult {
  readonly prompt: string;
  readonly removed: readonly StyleRemoval[];
  readonly ambiguous: StylePromptAmbiguity | null;
}

export const MAX_REMOVED_SHARE = 0.35;
export const MIN_PROMPT_CHARS = 120;

const REFERENCE_PATTERNS: readonly RegExp[] = [
  /\b(?:reference|ref)\s+(?:image|photo|picture|face|portrait)s?\b/i,
  /\bface\s+reference\b/i,
  /\b(?:attached|uploaded|provided|supplied|given)\s+(?:image|photo|picture|portrait|reference)s?\b/i,
  /\bsame\s+(?:person|woman|girl|man|face|identity|character|model)\s+as\b/i,
  // "Keep the face softly lit" is lighting; "keep the same face" and "preserve her facial identity" are identity.
  /\b(?:keep|preserve|maintain|retain|match|lock)\s+(?:the\s+|her\s+|his\s+)?(?:same\s+(?:face|facial\s+\w+|features)|(?:facial\s+)?(?:identity|likeness))\b/i,
  /\b(?:looks?\s+like|resembl\w+|styled\s+after|modell?ed\s+(?:on|after))\s+(?:(?:a|an|the)\s+)?(?:famous\s+|real\s+)?(?:actress|actor|singer|idol|celebrity|star)\b/i,
  /\blooks?\s+like\s+[A-Z][a-z]+\s+[A-Z][a-z]+/,
  /\bidentity\s+(?:lock|consistency|preservation|reference)\b/i,
  /\b(?:stable|consistent|same|preserved|locked|matching)\s+(?:facial\s+)?(?:identity|face)\b/i,
  /\blikeness\b/i,
  // The fallback half of an identity brief ("If none is provided, she is a 22-year-old ...") describes a face too.
  /\bif\s+(?:none|no\s+(?:image|photo|reference)\s+is)\s+(?:is\s+)?(?:provided|attached)\b/i,
  /\beverything\s+else\s+follows?\s+this\s+prompt\b/i,
  /\b(?:resembl\w*|look(?:s|ing)?\s+like)\s+(?:the\s+|a\s+)?(?:person|woman|girl|reference|subject)\b/i,
  /\bbased\s+on\s+(?:the\s+)?(?:reference|attached|uploaded|provided)\b/i,
  /(?:레퍼런스|참조\s*이미지|참고\s*이미지|첨부\s*(?:한|된)?\s*(?:이미지|사진)|동일\s*인물|같은\s*얼굴)/,
];

/** Kinds of face structure; each kind counts once per sentence (`weight` 2: freckles, dimples and beauty marks single a face out). */
const FACE_KINDS: ReadonlyArray<readonly [string, RegExp, number]> = [
  ["faceShape", /\b(?:oval|round|heart-shaped|square|angular|tapered|slender|narrow)\s+(?:and\s+\w+\s+)?face\b|\bface\s+shape\b/i, 1],
  ["jaw", /\bjaw(?:line)?\b/i, 1],
  ["cheekbones", /\bcheekbones?\b/i, 1],
  ["nose", /\bnose\b/i, 1],
  ["eyes", /\b(?:almond|hooded|monolid|upturned|downturned|round|large|wide|narrow|deep-set|doe)[\w\s,-]{0,24}?eyes?\b|\b(?:brown|dark|gray|grey|blue|green|hazel|amber|black)[\w-]*\s+(?:contact lenses|eyes)\b/i, 1],
  ["lips", /\b(?:full|plump|thin|defined|cupid|pink|rosy|soft)[\w\s,-]{0,24}?lips\b/i, 1],
  ["features", /\bfacial\s+(?:features|proportions|structure|symmetry)\b|\b(?:refined|delicate)[\w\s,-]{0,16}features\b/i, 1],
  ["skinTone", /\b(?:fair|ivory|porcelain|luminous|pale|tan|olive|warm|cool|neutral|peach)[\w\s,-]{0,20}?(?:skin|complexion|undertones?)\b/i, 1],
  ["marks", /\b(?:freckles?|dimples?|beauty\s+marks?|moles?)\b/i, 2],
];

const AGE = /\b(?:in\s+(?:her|his)\s+(?:early|mid|late)?\s*-?\s*(?:teens|twenties|thirties|\d0s)|(?:early|mid|late)\s*-?\s*(?:teens|twenties|thirties|\d0s))\b/i;
const ORIGIN = /\b(?:east\s+asian|korean|japanese|chinese|asian|caucasian|european|southeast\s+asian)\b/i;

/** Makeup is a style, not a face: a sentence about makeup is never taken for a description of the face. */
const MAKEUP = /\bmake-?up\b/i;

/** How many kinds of face structure a sentence describes (0 for a sentence about makeup). */
export function faceKindCount(sentence: string): number {
  if (MAKEUP.test(sentence)) return 0;
  return FACE_KINDS.reduce((count, [, pattern, weight]) => count + (pattern.test(sentence) ? weight : 0), 0);
}

export function isFaceDescription(sentence: string): boolean {
  const kinds = faceKindCount(sentence);
  if (kinds >= 3) return true;
  return kinds >= 2 && (AGE.test(sentence) || ORIGIN.test(sentence));
}

export function isReferenceDirective(sentence: string): boolean {
  return REFERENCE_PATTERNS.some((pattern) => pattern.test(sentence));
}

const stripMarks = (text: string): string => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * A name matches as a whole word. A Latin name must not run into a letter on either side; a Hangul name may be followed by a
 * particle ("아오이가"), so only what comes before it is checked.
 */
export function mentionsName(sentence: string, names: readonly string[]): boolean {
  const haystack = stripMarks(sentence);
  return names.some((raw) => {
    const name = stripMarks(raw).trim();
    if (name.length < 2) return false;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Normalized to NFD above, so a Hangul syllable is jamo here. A Latin name ends where a Latin letter or digit would continue it
    // (a Hangul particle may follow); a Hangul name is only checked on its left.
    const hangul = /\p{Script=Hangul}/u.test(name);
    const word = hangul ? "\\p{Script=Hangul}" : "\\p{Script=Latin}\\p{N}";
    return new RegExp(`(?<![${word}])${escaped}${hangul ? "" : `(?![${word}])`}`, "u").test(haystack);
  });
}

function removalReason(sentence: string, names: readonly string[]): StyleRemovalReason | null {
  if (mentionsName(sentence, names)) return "name";
  if (isReferenceDirective(sentence)) return "reference";
  return isFaceDescription(sentence) ? "face" : null;
}

const SENTENCE_BREAK = /(?<=[.!?。])\s+(?=[A-Z0-9"'“([가-힣])/;

/** A line that is only a section title ("SUBJECT & EXPRESSION"). */
const HEADING = /^[A-Z0-9][A-Z0-9 &,/'’()+.:-]{2,70}$/;
const isHeading = (line: string): boolean => HEADING.test(line.trim()) && /[A-Z]{3}/.test(line);

/**
 * A reference phrase inside a long comma list ("..., stable facial identity, plain surfaces") is cut out on its own: the rest of
 * the list is style. Null when the sentence is not such a list (too short, the phrase is its first part or most of it).
 */
function cutReferenceClauses(sentence: string): { readonly kept: string; readonly cut: readonly string[] } | null {
  const end = /[.!?。]$/.exec(sentence.trim())?.[0] ?? "";
  const parts = sentence.trim().slice(0, sentence.trim().length - end.length).split(/,\s+/);
  const hits = parts.filter((part) => isReferenceDirective(part));
  if (parts.length < 4 || hits.length === 0 || hits.length * 3 > parts.length) return null;
  if (isReferenceDirective(parts[0]!) || hits.some((part) => part.length > 90)) return null;
  return { kept: parts.filter((part) => !isReferenceDirective(part)).join(", ") + end, cut: hits };
}

function cleanLine(line: string, names: readonly string[], removed: StyleRemoval[]): string {
  if (line.trim() === "") return line;
  if (isHeading(line)) {
    // A title can carry a name or a reference too ("SUBJECT: AOI TANAKA"); then the title goes.
    const reason = mentionsName(line, names) ? "name" : isReferenceDirective(line) ? "reference" : null;
    if (reason) removed.push({ reason, text: line.trim() });
    return reason ? "" : line;
  }
  const kept: string[] = [];
  for (const sentence of line.split(SENTENCE_BREAK)) {
    const reason = removalReason(sentence, names);
    const clauses = reason === "reference" ? cutReferenceClauses(sentence) : null;
    if (clauses) {
      removed.push(...clauses.cut.map((text) => ({ reason: "reference" as const, text })));
      kept.push(clauses.kept);
    } else if (reason) removed.push({ reason, text: sentence.trim() });
    else kept.push(sentence);
  }
  return kept.join(" ");
}

/** Drops a title that no longer has text under it. */
function dropEmptyHeadings(blocks: string[][]): string[][] {
  const lines = blocks.flat();
  const keep = lines.map((line, index) => {
    if (!isHeading(line)) return line.trim() !== "";
    const next = lines.slice(index + 1).find((candidate) => candidate.trim() !== "");
    return next !== undefined && !isHeading(next);
  });
  let cursor = 0;
  return blocks.map((block) => block.filter(() => keep[cursor++]));
}

function splitBlocks(text: string): string[][] {
  return text.replace(/\r\n?/g, "\n").split(/\n\s*\n/).map((block) => block.split("\n"));
}

const VARIANT_LABEL_LINE = /^\s*\[\d+\]\s+\S.*$/;
const VARIANT_PLACEHOLDER_LINE = /^\s*\[(?:…|\.{3})\]\s*$/;

interface Variant {
  readonly labels: string;
  readonly lines: string[];
}

/** Splits at lines such as `[2] GPT Image 2.6 · [3] Grok Imagine`; the text before the first label is the first variant. */
function splitVariants(text: string): Variant[] {
  const variants: Variant[] = [{ labels: "", lines: [] }];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (VARIANT_LABEL_LINE.test(line)) variants.push({ labels: line, lines: [] });
    else variants[variants.length - 1]!.lines.push(line);
  }
  return variants.filter((variant) => variant.labels !== "" || variant.lines.some((line) => line.trim() !== ""));
}

const bodyOf = (variant: Variant): string => variant.lines.filter((line) => !VARIANT_PLACEHOLDER_LINE.test(line)).join("\n").trim();

/** The one variant to publish, or null when it cannot be told: an explicit Seedream variant, else the only one layered in `## sections`. */
function chosenVariant(variants: readonly Variant[]): string | null {
  const seedream = variants.filter((variant) => /seedream/i.test(variant.labels));
  if (seedream.length === 1) return bodyOf(seedream[0]!);
  if (seedream.length > 1) return null;
  const layered = variants.filter((variant) => /^##\s/m.test(bodyOf(variant)));
  return layered.length === 1 ? bodyOf(layered[0]!) : null;
}

/** The text to clean: the whole prompt, or the chosen variant of a labelled one (`undefined` when a labelled prompt is ambiguous). */
function promptSource(text: string): string | undefined {
  if (!/^\[\d+\]\s/m.test(text)) return text;
  return chosenVariant(splitVariants(text)) ?? undefined;
}

function ambiguityOf(original: string, prompt: string, removedChars: number): StylePromptAmbiguity | null {
  if (removedChars > original.length * MAX_REMOVED_SHARE) return "identity_dominant";
  return prompt.length < MIN_PROMPT_CHARS ? "prompt_too_short" : null;
}

/** Cleans one published prompt; `names` are the people the run itself names (characters, references). */
export function toStylePrompt(text: string, names: readonly string[] = []): StylePromptResult {
  const source = promptSource(text.trim());
  if (source === undefined) return { prompt: text.trim(), removed: [], ambiguous: "multi_variant_prompt" };
  const original = source.trim();
  const removed: StyleRemoval[] = [];
  const blocks = splitBlocks(original).map((block) => block.map((line) => cleanLine(line, names, removed)));
  const prompt = dropEmptyHeadings(blocks)
    .map((block) => block.join("\n").trim())
    .filter((block) => block !== "")
    .join("\n\n");
  const removedChars = removed.reduce((sum, entry) => sum + entry.text.length, 0);
  return { prompt, removed, ambiguous: ambiguityOf(original, prompt, removedChars) };
}
