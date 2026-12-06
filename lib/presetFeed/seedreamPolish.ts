import { hasHighIdentityFinding, lintIdentity } from "../../shared/preset/identityLint.js";
import { SEEDREAM_ENGLISH, SEEDREAM_KEEP_TOKENS } from "./seedreamLexicon.js";

/**
 * A layered MPW prompt (`## Pose`, `token — sentence`) written as one English paragraph for Seedream through ModelArk, as
 * resources/mpw/.../image/engine-levers.md section 3 to 5 describe it: the headings and the `token — ` heads are taken off, the
 * original-language words become English (the look names stay), one identity sentence (the style feed's R-ID sentence) names the
 * reference's role, a head-count proportion sentence is left out (it would reshape the person in the reference), `FRAME:` lines are
 * left out (the ratio is the call's `size`), the text stays under 600 English words, and it ends with the Seedream closing sentence.
 * A word the lexicon does not know is taken out; where that leaves a phrase without its noun ("a small on the rug"), the sentence is
 * reported as broken (`seedreamPolishDetailed`), never repaired.
 * Pure: no node modules, so the app and the exporter both use it.
 */

export const SEEDREAM_MAX_WORDS = 600;
const WORD_BUDGET = SEEDREAM_MAX_WORDS - 10;

/** The R-ID sentence of the style feed rules (results/heituz-style-prompts/decisions.md): no image number, no gender. */
export const SEEDREAM_IDENTITY = "Use the attached reference only for who this person is: keep their own face, facial features, natural skin tone and body build exactly as shown there, and take no clothing, hairstyle, background, pose or lighting from it.";
const CLOSER_TAIL = "not an illustration, anime, 3D render or plastic CGI, with no on-screen text, watermark, collage border or extra fingers.";
const REALISM = "Ultra-realistic photographic detail with real skin pores and fine fabric weave.";

const CJK = "\\p{Script=Hangul}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u30fc";
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Sentence {
  readonly text: string;
  /** Taking out an unknown word left a phrase without its noun. */
  readonly broken: boolean;
}

interface Section {
  readonly rank: number;
  readonly lines: Sentence[][];
}

const FINISH_RANK = 12;
/** The order the Seedream row unfolds the layers in; the first word of a heading that names one of them decides. */
const RANKS: ReadonlyArray<readonly [RegExp, number]> = [
  [/identity/, 1], [/pose/, 2], [/expression/, 3], [/prop/, 4], [/hair|makeup/, 5], [/outfit|legwear|wardrobe/, 6],
  [/style/, 7], [/scene|setting|background/, 8], [/light/, 9], [/optic/, 10], [/camera/, 11], [/finish/, FINISH_RANK],
];

function headingRank(heading: string): number {
  const text = heading.toLowerCase();
  let best: { at: number; rank: number } | null = null;
  for (const [pattern, rank] of RANKS) {
    const at = text.search(pattern);
    if (at >= 0 && (best === null || at < best.at)) best = { at, rank };
  }
  return best?.rank ?? 0;
}

const TOKENS: ReadonlyArray<readonly [string, string | null]> = [
  ...SEEDREAM_KEEP_TOKENS.map((token): readonly [string, string | null] => [token, null]),
  ...Object.entries(SEEDREAM_ENGLISH),
].sort((a, b) => b[0].length - a[0].length);
const KNOWN_RE = new RegExp(`(?<![${CJK}])(${TOKENS.map(([token]) => escapeRe(token)).join("|")})(?![${CJK}])`, "gu");
const UNKNOWN_RE = new RegExp(`[${CJK}][${CJK}0-9\\s]*[${CJK}]|[${CJK}]`, "gu");
const DASH_HEAD = /^([^—\n.!?]{1,40}?)\s+—\s+(?=[A-Z"'(])/u;
const INLINE_COLON = new RegExp(`(^|[.!?]\\s+)([${CJK}][^:\\n.!?]{0,24}):\\s+(\\p{L})`, "gu");
const ECHOED_TOKEN = new RegExp(`,\\s*[${CJK}][${CJK}0-9]*(?:\\s+[${CJK}][${CJK}0-9]*)*\\s*\\.?\\s*$`, "u");
const SENTENCE_BREAK = new RegExp(`(?<=[.!?])\\s+(?=[A-Z0-9"'(${CJK}])`, "u");
const VOWEL_START = /^(?!one|uni|use|eu)[aeiou]/i;

/** `token — Sentence.` loses its head; the palette line reads as a sentence of its own. */
function stripHead(line: string): string {
  const match = DASH_HEAD.exec(line);
  if (!match || match[1]!.trim().split(/\s+/).length > 6) return line;
  const head = match[1]!.trim();
  const rest = line.slice(match[0].length);
  const lowered = `${rest.charAt(0).toLowerCase()}${rest.slice(1)}`;
  if (/^palette$/i.test(head)) return `The palette is ${lowered}`;
  // A look name stays in its own language, so the line keeps it as its subject.
  return SEEDREAM_KEEP_TOKENS.includes(head) ? `${head}: ${lowered}` : rest;
}

/** The word a sentence ends with after its name (", 바닥 앉기.") only repeats the line head. */
function stripEcho(line: string): string {
  return line.replace(ECHOED_TOKEN, ".").replace(/,\s*$/, ".");
}

const GAP = "\u0005";
/** A gap after a word (not at a sentence or clause start) followed by punctuation or a preposition: the gap was the noun. */
const ORPHAN = new RegExp(`[\\p{L}\\d]\\s*${GAP}\\s*(?:[,.;:!?]|$|(?:on|in|at|of|with|only|and|or|over|under|from|to|by|into|onto|near|beside)\\b)`, "u");

function resolveTokens(text: string): { readonly text: string; readonly broken: boolean } {
  const kept: string[] = [];
  const marked = text.replace(KNOWN_RE, (_all, token: string) => {
    const english = SEEDREAM_ENGLISH[token];
    if (english === undefined) return `\u0002${kept.push(token) - 1}\u0003`;
    return english === "" ? "" : `\u0004${english}`;
  });
  const gapped = marked.replace(UNKNOWN_RE, GAP);
  const broken = ORPHAN.test(gapped.replace(/[\u0002\u0003\u0004]/g, ""));
  const resolved = gapped
    .replace(new RegExp(GAP, "g"), "")
    .replace(/\b(an?)(\s+)\u0004(\w)/giu, (_all, article: string, space: string, first: string) => {
      const next = VOWEL_START.test(first) ? "an" : "a";
      return `${article.startsWith("A") ? next.replace(/^./, (c) => c.toUpperCase()) : next}${space}${first}`;
    })
    .replace(/\u0004/g, "")
    .replace(/\u0002(\d+)\u0003/g, (_all, index: string) => kept[Number(index)]!);
  return { text: resolved, broken };
}

function tidy(text: string): string {
  return text
    .replace(/\s\d{1,2}:\d{1,2}(?=\s+(?:frame|aspect|ratio))/g, "")
    .replace(/\b(an?\s+(?:[\w-]+\s+){0,2})highlights\b/g, "$1highlight")
    .replace(/\bhighlights(?=\s+roll-off)/g, "highlight")
    .replace(/\b(\w{3,})(\s+)\1\b/gi, "$1")
    .replace(/\s+/g, " ").replace(/\s+([,.;:!?])/g, "$1").replace(/([,;:])(?:\s*[,;:])+/g, "$1").replace(/\(\s*\)/g, "").trim();
}

const capitalise = (text: string): string => text.replace(/^(["'(]?)([a-z])/, (_all, quote: string, char: string) => quote + char.toUpperCase());

/** Only the head-count phrase is cut and the rest of its sentence stays. A head-count proportion formula ("7.5등신", "7.5-head proportions") reshapes the person in the reference. */
const HEAD_COUNT = /(?:\b(?:a|an|the|her|his)\s+)?(?:\d(?:\.\d)?\s*(?:등신|头身|頭身)|\b\d(?:\.\d)?[\s-]heads?[\s-](?:proportions?|body|figure|tall))(?:\s+(?:silhouette|proportions?|figure|frame|body|build))?/gu;

function toSentence(raw: string): Sentence | null {
  if (/\bImage\s*\d\b/.test(raw)) return null;
  const cut = raw.replace(HEAD_COUNT, "");
  if (cut !== raw && hasHighIdentityFinding(lintIdentity(cut))) return null;
  const resolved = resolveTokens(cut);
  const text = tidy(resolved.text);
  if (!/[A-Za-z]{2}/.test(text)) return null;
  const closed = /[.!?"')]$/.test(text) ? text : `${text}.`;
  return { text: capitalise(closed), broken: resolved.broken };
}

function cleanLine(line: string): Sentence[] {
  const bare = stripEcho(stripHead(line).replace(INLINE_COLON, (_all, lead: string, token: string, letter: string) => (SEEDREAM_KEEP_TOKENS.includes(token.trim()) ? `${lead}${token}: ${letter}` : `${lead}${letter.toUpperCase()}`)));
  return bare.split(SENTENCE_BREAK).map(toSentence).filter((sentence): sentence is Sentence => sentence !== null);
}

function parseSections(prompt: string): Section[] {
  const sections: Section[] = [{ rank: 0, lines: [] }];
  for (const raw of prompt.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (line === "" || /^FRAME:/i.test(line) || /^\[(?:…|\.{3})\]$/.test(line)) continue;
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) sections.push({ rank: headingRank(heading[1]!), lines: [] });
    else sections[sections.length - 1]!.lines.push(cleanLine(line));
  }
  return sections;
}

const wordsIn = (text: string): number => (text.trim() === "" ? 0 : text.trim().split(/\s+/).length);
const textOf = (sections: readonly Section[]): string => sections.flatMap((section) => section.lines.flat().map((sentence) => sentence.text)).join(" ");

const KEEP_RE = new RegExp(SEEDREAM_KEEP_TOKENS.map(escapeRe).join("|"), "u");
const isKept = (line: readonly Sentence[]): boolean => line.some((sentence) => KEEP_RE.test(sentence.text));
const TRIMMABLE = (rank: number): boolean => ![0, 1, 9, 10, FINISH_RANK].includes(rank);
const ofRanks = (...ranks: number[]) => (rank: number): boolean => ranks.includes(rank);

const EXTRA_CLAUSE = /^(?:so|with|while|leaving|but|where|which|each|then|giving|putting)\b/i;

/** Cuts a long sentence before its first trailing clause ("..., so the forehead ..."); a sentence with a look name is left alone. */
function compact(sentence: Sentence, limit: number): Sentence {
  const words = sentence.text.split(" ");
  if (words.length <= limit || KEEP_RE.test(sentence.text)) return sentence;
  const cut = words.findIndex((word, index) => index >= 8 && index < words.length - 1 && /,$/.test(word) && EXTRA_CLAUSE.test(words[index + 1]!));
  return cut < 0 ? sentence : { ...sentence, text: `${words.slice(0, cut + 1).join(" ").replace(/,$/, "")}.` };
}

type Step = (sections: readonly Section[], over: () => boolean) => void;

const dropSecondSentences = (match: (rank: number) => boolean): Step => (sections, over) => {
  for (const section of sections.filter((entry) => match(entry.rank))) {
    for (const line of section.lines) while (line.length > 1 && over() && !KEEP_RE.test(line[line.length - 1]!.text)) line.pop();
  }
};

const compactTo = (limit: number, match: (rank: number) => boolean): Step => (sections, over) => {
  for (const section of sections.filter((entry) => match(entry.rank))) {
    for (const line of section.lines) {
      for (let at = 0; at < line.length && over(); at += 1) line[at] = compact(line[at]!, limit);
    }
  }
};

const dropLines = (keepFirst: number, match: (rank: number) => boolean): Step => (sections, over) => {
  for (const section of sections.filter((entry) => match(entry.rank))) {
    for (let at = section.lines.length - 1; at >= keepFirst && over(); at -= 1) {
      if (!isKept(section.lines[at]!)) section.lines.splice(at, 1);
    }
  }
};

/** What goes first when the text runs long: makeup modifiers, second descriptions of scene and props, second sentences, then long clauses. */
const TRIM_STEPS: readonly Step[] = [
  dropSecondSentences(ofRanks(5)), dropSecondSentences(ofRanks(8, 4)), dropSecondSentences(TRIMMABLE),
  compactTo(40, TRIMMABLE), compactTo(30, TRIMMABLE), dropLines(3, ofRanks(4, 8)), compactTo(24, TRIMMABLE),
  compactTo(40, ofRanks(9, 10)), dropLines(1, ofRanks(7)), compactTo(18, TRIMMABLE), compactTo(30, ofRanks(9, 10)), dropLines(2, ofRanks(4, 5, 8)),
  dropLines(1, ofRanks(4, 5, 8)), compactTo(24, ofRanks(9, 10)), dropLines(1, TRIMMABLE), compactTo(18, ofRanks(9, 10)),
];

function trimToBudget(sections: readonly Section[], fixedWords: number): void {
  const over = (): boolean => fixedWords + wordsIn(textOf(sections)) >= WORD_BUDGET;
  for (const step of TRIM_STEPS) {
    if (!over()) return;
    step(sections, over);
  }
}

/** The medium named by the first sentence ("a 35mm film snapshot"), for the closing sentence. */
function mediumPhrase(first: string): string {
  const match = /^(?:An?|The)\s+[^,.]*?(?=\s+(?:of|taken|shot|showing|where|in|on)\b|,|\.|$)/i.exec(first);
  const phrase = match ? match[0] : "a photograph";
  return phrase.charAt(0).toLowerCase() + phrase.slice(1);
}

function closingSentence(finish: readonly string[], first: string): string {
  const where = /real person photographed\s+([^,.;]*)/i.exec(finish.join(" "))?.[1]?.replace(/\s+(?:never|not)$/i, "").trim() ?? "on location";
  return `This is a real person photographed ${/\bas\b/.test(where) ? where : `${where} as ${mediumPhrase(first)}`}, ${CLOSER_TAIL}`;
}

const LOW_RESOLUTION = /phone|camcorder|ccd|digicam|compact digital|disposable|vhs|flash/i;

export interface SeedreamPolished {
  readonly prompt: string;
  /** Sentences of `prompt` where a word the lexicon does not know was taken out and left a phrase without its noun. */
  readonly broken: readonly string[];
}

/** Turns a cleaned layered prompt into the Seedream ModelArk paragraph; a text that is already one paragraph passes through the same steps. */
export function seedreamPolishDetailed(prompt: string): SeedreamPolished {
  const sections = parseSections(prompt).sort((a, b) => a.rank - b.rank);
  const finish = sections.filter((section) => section.rank === FINISH_RANK).flatMap((section) => section.lines.flat().map((sentence) => sentence.text));
  const kept = sections.filter((section) => section.rank !== FINISH_RANK);
  const first = kept.flatMap((section) => section.lines.flat())[0]?.text ?? "";
  const realism = finish.find((text) => /\bpores\b/i.test(text)) ?? (LOW_RESOLUTION.test(first) ? null : REALISM);
  const closing = closingSentence(finish, first);
  trimToBudget(kept, wordsIn([SEEDREAM_IDENTITY, realism ?? "", closing].join(" ")));
  const sentences = kept.flatMap((section) => section.lines.flat());
  const rest = sentences.map((sentence) => sentence.text);
  const ordered = [...rest.slice(0, 1), SEEDREAM_IDENTITY, ...rest.slice(1), ...(realism ? [realism] : []), closing];
  const seen = new Set<string>();
  const text = ordered.filter((entry) => !seen.has(entry.toLowerCase()) && seen.add(entry.toLowerCase()));
  const broken = new Set(sentences.filter((sentence) => sentence.broken).map((sentence) => sentence.text));
  return { prompt: text.join(" "), broken: text.filter((entry) => broken.has(entry)) };
}

export const seedreamPolish = (prompt: string): string => seedreamPolishDetailed(prompt).prompt;

export const countSeedreamWords = (prompt: string): number => wordsIn(prompt);
