// Decides with regular expressions whether a request asks for a video. This runs whenever the LLM planner
// is off or fails, and a video costs far more than a still, so a word about video counts only when the
// video is the thing being asked for: not what a still is for (유튜브 영상 썸네일), not a look (뮤직비디오
// 스타일), not a subject (영상 통화하는 여자, video game character) and not a question about the app.

const KO_VIDEO_NOUN = "(?:동영상|비디오|영상)";
// 영상 and 클립 also sit inside words about a still (영상미, 영상통화, 헤어클립), so the noun has to end there.
const KO_VIDEO_NOUN_END = "(?=으로|로|을|를|이|은|는|도|만|과|랑|요|화\\s*(?:해|하|시)|[^\\p{L}\\p{N}]|$)";
// The next word can still turn the video into a subject or a look: 영상 통화, 비디오 게임, 영상 속, 영상 같은.
const KO_VIDEO_NOT_SUBJECT = "(?!\\s*(?:통화|게임|스타일|느낌|감성|분위기|(?:속|풍|톤|같은|같이|처럼)(?![\\p{L}])))";
const KO_VIDEO_PATTERN = new RegExp(
  [
    `${KO_VIDEO_NOUN}${KO_VIDEO_NOUN_END}${KO_VIDEO_NOT_SUBJECT}`,
    // 클립 needs a making verb close by (클립보드를 든 의사, 헤어 클립을 한 소녀).
    "(?<!\\p{L})클립(?:으로|로|을|를)?\\s*(?:(?:하나|한\\s*개|한\\s*편|좀)\\s*)?(?:만들|생성|제작|뽑|부탁)",
    "애니메이트",
    // 움직이 counts only as a request to make something move (바람에 움직이는 머리카락 is a still).
    "움직이(?:게|도록)\\s*(?:해|만들)",
    "움직여\\s*(?:줘|주)",
  ].join("|"),
  "gu",
);
// "영상으로 사진 바꿔줘": the still is what gets converted.
const KO_VIDEO_CONVERT_PATTERN = new RegExp(`${KO_VIDEO_NOUN}(?:으로|로)\\s[^.!?\\n]*(?:바꿔|변환|전환)`, "u");
const KO_STILL_PATTERN = /(?:이미지|사진|그림|썸네일|섬네일|포스터|일러스트|배너|로고|아이콘|표지)/gu;
// 그려 asks for a drawing whatever the subject is.
const KO_DRAW_PATTERN = /그려(?:\s*(?:줘|주|봐|줄|달라|라)|[\s\p{P}]*$)|그릴래/u;
// A verb in a form that asks. 제작용, 제작 회사 and 만들 때 only describe what comes next.
const KO_ASK_VERB_PATTERN = /(?:만들어|만들기|만들자|만드세요|생성\s*해|제작\s*해|뽑아|바꿔|변환\s*해|부탁|해\s*(?:줘|주))/u;
// "영상도 만들 수 있어?" asks about the app. With 줄 before it ("만들어 줄 수 있어?") it is a polite request.
const KO_ABILITY_QUESTION_PATTERN = /(?:(?<!(?:줄|주실|드릴)\s*)수\s*있(?:어요?|니|나요?|을까요?|습니까)|가능(?:해요?|하니|한가요?|할까요?|합니까|하나요)|(?:되나요?|되니|돼요?|됩니까)(?=\s*[?？]))\s*[?？]*\s*$/u;

const EN_STILL = "(?:image|photo|picture|poster|logo|thumbnail|illustration|portrait|icon|banner|art|artwork|drawing|painting|wallpaper|cover|sticker|still|screenshot|frame|sketch|mockup)s?";
const EN_VIDEO_WORD_PATTERN = /(?<!\p{L})(video|animation)(?!\p{L})/giu;
const EN_ANIMATE_PATTERN = /(?<!\p{L})animate(?!\p{L})/iu;
// "video game", "video call", "animation style": the word after makes the video a subject or a look.
const EN_NOT_SUBJECT_PATTERN = /^[\s-]+(?:game|call|chat|style|styled|look|aesthetic|vibe|feel|editor|camera|player|store|tape|conference|studio|platform)s?(?!\p{L})/iu;
// "video thumbnail image": the noun phrase runs on to a still. A preposition or determiner ends the phrase,
// so "a video of this photo" stays a video.
const EN_STILL_PHRASE_PATTERN = new RegExp(
  `^(?:[\\s-]+(?!(?:of|from|with|for|in|on|to|and|this|that|the|a|an|my)(?!\\p{L}))[\\p{L}-]+){0,3}?[\\s-]+${EN_STILL}(?!\\p{L})`,
  "iu",
);
// "a thumbnail for my youtube video": the video is what the still is for.
const EN_PURPOSE_PATTERN = /(?<!\p{L})for\s+(?:[\p{L}'-]+\s+){0,3}$/iu;
// "in the style of a Pixar animation", "like a Disney animation".
const EN_LIKENESS_PATTERN = /(?<!\p{L})(?:style\s+of|like|as\s+in)\s+(?:[\p{L}'-]+\s+){0,3}$/iu;

export function isVideoIntent(prompt: string): boolean {
  if (KO_ABILITY_QUESTION_PATTERN.test(prompt.trim())) return false;
  return isEnglishVideoIntent(prompt) || isKoreanVideoIntent(prompt);
}

function isEnglishVideoIntent(text: string): boolean {
  if (EN_ANIMATE_PATTERN.test(text)) return true;
  for (const match of text.matchAll(EN_VIDEO_WORD_PATTERN)) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (EN_NOT_SUBJECT_PATTERN.test(after) || EN_STILL_PHRASE_PATTERN.test(after)) continue;
    if (EN_PURPOSE_PATTERN.test(before)) continue;
    if (match[1]?.toLowerCase() === "animation" && EN_LIKENESS_PATTERN.test(before)) continue;
    if (!asksForStill(after)) return true;
  }
  return false;
}

function isKoreanVideoIntent(text: string): boolean {
  if (KO_VIDEO_CONVERT_PATTERN.test(text)) return true;
  let videoEnd = -1;
  for (const match of text.matchAll(KO_VIDEO_PATTERN)) videoEnd = match.index + match[0].length;
  return videoEnd >= 0 && !asksForStill(text.slice(videoEnd));
}

// Korean puts the thing being asked for last, before the verb: in "유튜브 영상 썸네일 이미지 만들어줘" the
// video is only what the still is for, while in "영상 만들어줘, 사진은 첨부했어" the order was already given.
function asksForStill(rest: string): boolean {
  const still = firstStillOutput(rest);
  if (still < 0) return false;
  const verb = rest.search(KO_ASK_VERB_PATTERN);
  return verb < 0 || still < verb;
}

function firstStillOutput(rest: string): number {
  const draw = rest.search(KO_DRAW_PATTERN);
  for (const match of rest.matchAll(KO_STILL_PATTERN)) {
    const before = rest.slice(0, match.index);
    const after = rest.slice(match.index + match[0].length);
    if (isStillOutput(before, after)) return draw >= 0 ? Math.min(draw, match.index) : match.index;
  }
  return draw;
}

// A still named after the video word is the output unless it is the source (이 사진), a look (사진처럼)
// or something the user does not want (썸네일은 필요 없어).
function isStillOutput(before: string, after: string): boolean {
  if (/(?:^|[^\p{L}])(?:이|그|저|방금|현재|위의?|첨부한?|올린|아까|해당|기존|원본)\s*$/u.test(before)) return false;
  if (/^\s*(?:처럼|같이|같은|풍|느낌|스타일)/u.test(after)) return false;
  if (/^(?:은|는|이|가|도)?\s*(?:필요\s*없|없이|없어|말고|빼고|제외|아니)/u.test(after)) return false;
  return true;
}
