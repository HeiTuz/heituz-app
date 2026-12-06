// Reads "how many" out of a request with regular expressions. Together with agentVideoIntent.ts this is
// the whole plan whenever the LLM planner is off or fails, so each rule here prefers one still image over
// guessing a batch from a number that describes the picture (카드 52장이 흩날리는 장면, a 16:9 image).

export const AMBIGUOUS_MULTI_VARIANTS = 3;

const KO_ONES: Record<string, number> = {
  한: 1, 하나: 1, 두: 2, 둘: 2, 세: 3, 셋: 3, 네: 4, 넷: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9,
};
const KO_TENS: Record<string, number> = { 열: 10, 스물: 20 };
// Round guesses (두세 장) take the larger number: asking for "two or three" is content with three.
const KO_WHOLE: Record<string, number> = {
  스무: 20, 십이: 12, 이십사: 24, 한두: 2, 두어: 2, 두세: 3, 서너: 4, 세네: 4, 네다섯: 5, 너댓: 5, 대여섯: 6,
};
const EN_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, twentyfour: 24,
};

// A making verb in a form that asks for something; 만들어진, 생성된 and 제작사 describe instead.
const KO_MAKE = "(?:그려|그릴|만들어(?!진|져|지)|만들기|만들자|만드세요|뽑아|뽑기|생성(?!된|되)|제작(?!된|되|자|사|소|용)|출력(?!된|되|물)|부탁|보여\\s*(?:줘|주)|필요|원해|줘|주세요|주라|줄래|해\\s*(?:줘|주))";
const KO_FILLER = "(?:(?:더|다시|새로|각각|다르게|다양하게|좀|추가로|빨리)\\s+){0,2}";
const KO_SENTENCE_END = "(?:이?요|입니다|이야)?(?:\\s*[.!?。！？~…\\n]|[\\s\\p{P}\\p{S}]*$)";
// 장 and 시안 count sheets of anything (지폐 20장을 쥔 손), so the count is an order only when an amount
// particle, a making verb or the end of the sentence follows.
const KO_SHEET_UNIT = `(?:장|시안)(?=씩|만|쯤|까지|\\s*정도|(?:을|를|이|도|으로|로)?\\s*${KO_FILLER}${KO_MAKE}|${KO_SENTENCE_END})`;
const KO_KIND = "(?:스타일|버전|시안|느낌|분위기|컨셉|콘셉트|구도|방식|종류|타입)";
// 개, 가지 and 컷 mostly count things in the picture (두 개의 달, 4컷 만화, 3개월), so the making verb has to
// come straight after, or after a word for kinds of the picture itself (3가지 스타일로 그려줘).
function koItemUnit(units: string): string {
  const order = `\\s*${KO_FILLER}${KO_MAKE}`;
  return `(?:${units})(?=(?:씩|만|쯤|\\s*정도)?(?:을|를|로|으로)?${order}|${KO_SENTENCE_END}|\\s*${KO_KIND}씩?(?:으로|로|을|를)?(?:${order}|${KO_SENTENCE_END}))`;
}

// The lookbehind keeps a number word from matching the tail of another word (진열장, 그네 장면, 구두 가지고),
// and the unit is required so 열 alone (열대, 열심히) is not ten.
const KO_COUNT_PATTERN = new RegExp(
  `(?:(?<total>총)\\s*)?(?<![\\p{L}\\p{N}])(?:(?<whole>${Object.keys(KO_WHOLE).join("|")})|(?<tens>${Object.keys(KO_TENS).join("|")})\\s*(?<tensOnes>${Object.keys(KO_ONES).join("|")})?|(?<ones>${Object.keys(KO_ONES).join("|")}))\\s*(?:${KO_SHEET_UNIT}|${koItemUnit("개|가지|컷|버전")})`,
  "gu",
);
// A digit after a letter, 제 (제3장 is a chapter) or one of : . / , belongs to a name, an ordinal, a ratio or a
// decimal (윈도우11, 9:16, f/2.8). 버전 after a digit is a product version (윈도우 11 버전), so it is not a unit here.
const NUMERIC_COUNT_PATTERN = new RegExp(
  `(?:(?<total>총)\\s*)?(?<![A-Za-z0-9_제:./,])(?<digits>\\d{1,3})\\s*(?:${KO_SHEET_UNIT}|${koItemUnit("개|가지|컷")})`,
  "gu",
);

const EN_NUMBER = `\\d{1,3}|twenty[-\\s]?four|twelve|ten|one|two|three|four|five|six|seven|eight|nine`;
// The number has to stand alone: 16:9, 4K, 3D, two-tone and f/2.8 are not amounts.
const EN_NUMBER_END = "(?![\\p{L}\\p{N}:./%-])";
const EN_ORDER = "(?:make|generate|create|draw|render|produce|design|paint|give|show|get|send|want|need|like|do)(?:\\s+(?:me|us))?";
const EN_QUANTIFIER = "(?:(?:another|about|around|exactly|up\\s+to|at\\s+least|a\\s+set\\s+of|a\\s+total\\s+of)\\s+)?";
// At most two words between the number and the unit ("make 5 different logo options").
const EN_GAP = "(?:\\s+[\\p{L}-]+){0,2}?\\s+";
// An English count is an order only right after an asking verb or at the start of a sentence, with a plural
// unit: "ISO 100 shot", "top 10 image" and "a ten year old boy" describe the picture. A sentence may open
// with shots or renders of something (two shots of espresso), so those units need the verb.
const EN_COUNT_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])${EN_ORDER}\\s+${EN_QUANTIFIER}(?<ordered>${EN_NUMBER})${EN_NUMBER_END}${EN_GAP}(?:image|variant|version|option|candidate|shot|render)s\\b` +
    `|(?:^|[.!?\\n]\\s*)(?<leading>${EN_NUMBER})${EN_NUMBER_END}${EN_GAP}(?:image|variant|version|option|candidate)s\\b`,
  "giu",
);
// 버전 after a number or a ratio names one thing (윈도우 11 버전, 세로 9:16 버전), not several.
const AMBIGUOUS_MULTI_PATTERN = /(?:여러|몇\s*가지|시안|후보|(?<!\d\s*)버전|다양하게|several|multiple|options|variants|versions|candidates|alternatives)/iu;

type CountCandidate = { index: number; total: boolean; count: number };

export function inferRequestedVariantCount(prompt: string): { count: number; reason: string } {
  const text = prompt.trim();
  const count = readExplicitCount(text);
  if (count != null) {
    return { count, reason: `User request explicitly implies ${count} variant${count === 1 ? "" : "s"}.` };
  }
  if (AMBIGUOUS_MULTI_PATTERN.test(text)) {
    return { count: AMBIGUOUS_MULTI_VARIANTS, reason: `User request asks for multiple options; planning ${AMBIGUOUS_MULTI_VARIANTS} variants.` };
  }
  if (/(?:비교|대안|a\/b|compare|comparison)/iu.test(text)) {
    return { count: 2, reason: "User request implies comparison; planning 2 variants." };
  }
  return { count: 1, reason: "Defaulting to one image because the request did not ask for multiple variants." };
}

// The first count in the sentence is the order, unless one is marked as the total (각각 2장씩 총 4장).
function readExplicitCount(text: string): number | null {
  const candidates = [
    ...collectCounts(text, NUMERIC_COUNT_PATTERN, (groups) => parseDigits(groups.digits)),
    ...collectCounts(text, KO_COUNT_PATTERN, readKoreanNumber),
    ...collectCounts(text, EN_COUNT_PATTERN, (groups) => readEnglishNumber(groups.ordered ?? groups.leading)),
  ].sort((a, b) => a.index - b.index);
  return (candidates.find((candidate) => candidate.total) ?? candidates[0])?.count ?? null;
}

function collectCounts(
  text: string,
  pattern: RegExp,
  read: (groups: Record<string, string | undefined>) => number | null,
): CountCandidate[] {
  const candidates: CountCandidate[] = [];
  for (const match of text.matchAll(pattern)) {
    const groups = match.groups ?? {};
    const count = read(groups);
    if (count != null) candidates.push({ index: match.index, total: groups.total != null, count });
  }
  return candidates;
}

function parseDigits(digits: string | undefined): number | null {
  const value = Number.parseInt(digits ?? "", 10);
  return Number.isFinite(value) ? Math.max(1, value) : null;
}

function readKoreanNumber(groups: Record<string, string | undefined>): number | null {
  if (groups.whole) return KO_WHOLE[groups.whole] ?? null;
  if (groups.tens) return (KO_TENS[groups.tens] ?? 0) + (groups.tensOnes ? KO_ONES[groups.tensOnes] ?? 0 : 0);
  return groups.ones ? KO_ONES[groups.ones] ?? null : null;
}

function readEnglishNumber(value: string | undefined): number | null {
  if (!value) return null;
  if (/^\d/.test(value)) return parseDigits(value);
  return EN_WORDS[value.toLowerCase().replace(/[-\s]/g, "")] ?? null;
}
