/** Why a refined sentence is not offered; the panel shows a word for each. */
export type RefineRejection = "same" | "empty" | "tooLong" | "notKorean" | "multiline";
export type RefineResult = { readonly text: string } | { readonly rejected: RefineRejection };

export const REFINE_MAX_CHARS = 400;

/** Only the free sentence goes to MPW, wrapped so it stays a fragment of a prompt and not a new one. */
export const stylingRefineInput = (free: string): string =>
  `이미지 프롬프트의 한 조각입니다. 아래 문장만 한국어 한두 문장으로 다듬으세요. 인물·옷·배경·구도는 더하지 마세요.\n\n${free}`;

const normalized = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]/gu, "");

/** Accepts the answer only while it stays a short, single-line, same-language rewrite of the sentence it was sent. */
export function checkRefined(original: string, answer: string): RefineResult {
  const text = answer.trim();
  if (/[\r\n]/.test(text)) return { rejected: "multiline" };
  if (text.length > REFINE_MAX_CHARS || text.length > original.length * 3 + 100) return { rejected: "tooLong" };
  if (/[가-힣]/.test(original) && text && !/[가-힣]/.test(text)) return { rejected: "notKorean" };
  // No sentence at all is a failed call, not "nothing to fix".
  if (!text) return { rejected: "empty" };
  if (normalized(text) === normalized(original)) return { rejected: "same" };
  return { text };
}

