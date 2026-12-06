import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { dictionaryText, i18nModuleText, isProseText, moduleText } from "./_i18nUserText.ts";

/**
 * The words the screens do not use (p5b-ui-rev1 section 3, "terminology gate"). There is no free path, no free mode and no
 * "app credits"; what HeiTuz sells is credits ("HeiTuz credits"),
 * never points or "积分". The check reads what a user can see: every value of the four dictionaries, and the text of the
 * screens' source (JSX text and string literals that are prose). Keys, identifiers, types, billing values such as
 * `billing === "subscription"` and comments are not what a user sees and are not looked at. `skill/` is a public subtree with
 * its own boundary and is not looked at either.
 */

const root = new URL("../", import.meta.url).pathname;

/** Words that are never used for any of the three: the old paths, the old credit names, and the Chinese word for "points". */
const CREDIT_WORDS: ReadonlyArray<readonly [string, RegExp]> = [
  ["무료", /무료/], ["免费", /免费/], ["免費", /免費/],
  ["free mode", /free mode/i], ["for free", /for free/i], ["free path", /free path/i],
  ["앱 크레딧", /앱 크레딧/], ["app credits", /app credits?/i], ["应用点数", /应用点数/], ["應用點數", /應用點數/], ["應用程式點數", /應用程式點數/],
  ["积分", /积分/], ["積分", /積分/],
];

/**
 * The names the redesign retired (plan v2 2.4 and the P2 gate list). They are checked in every locale: the Korean word, and where
 * a locale spells it its own way, that spelling. A word that only means this when it is about credits (a reservation of credits, as
 * opposed to a cancellation booked for the end of a period) is looked at only in a credit context, see `inCreditContext`.
 */
const RETIRED_NAMES: ReadonlyArray<readonly [string, RegExp]> = [
  ["cr 단위", /[\d}]\s*cr\b/],
  ["추가 모델", /추가 모델/], ["More models", /\bmore models\b/i], ["Add-on models", /\badd-on models?\b/i], ["更多模型", /更多模型/], ["附加模型", /附加模型/],
  ["충전", /충전|充值|儲值|top[- ]?up/i],
  ["GPT OAuth", /GPT OAuth/i],
  ["텍스트 AI", /텍스트 AI/], ["Text AI", /\btext AI\b/i], ["文本 AI", /文本 AI/], ["文字 AI", /文字 AI/],
  ["다시 굽기", /다시 굽기|re-?bake/i],
  ["노드 그래프", /노드 그래프/], ["Node graph", /\bnode graph\b/i],
  ["개발 가격표", /개발(용)? 가격표|development price table|开发用?价格表|開發用?價格表/i],
  ["캔버스에서 열기·편집", /캔버스에서 (열기|편집)|(open|edit) in canvas|在画布中(打开|编辑)|在畫布中(開啟|編輯)/i],
];

/** Pressure and scarcity words are never used to sell credits (flow brief I6). */
const PRESSURE_WORDS: ReadonlyArray<readonly [string, RegExp]> = [
  ["지금만", /지금만/], ["한정", /한정/], ["마감 임박", /마감 임박/], ["限时", /(?<!上)限[时時]|限量/],
  ["limited time", /limited[- ]time|act now|last chance|ends soon|today only/i],
];

/** Words that are about holding credits back only when the text is about credits. */
const CREDIT_HOLD_WORDS: ReadonlyArray<readonly [string, RegExp]> = [
  ["예약", /예약/], ["reserve", /reserv(e|ed|ation)\b/i], ["预留/预约", /[预預][留约約]/],
];

/** What the dictionaries and the i18n modules may not say. The screens' own source is held to the credit words only (see the source test). */
const BANNED: ReadonlyArray<readonly [string, RegExp]> = [...CREDIT_WORDS, ...RETIRED_NAMES, ...PRESSURE_WORDS];

/** The credits a text talks about: a key that is about credits, holds, costs or spend (its last segment), or a value that names credits. */
const CREDIT_KEY = /credit|hold|held|cost|spend/i;
const CREDIT_TEXT = /크레딧|\bcredits?\b|点数|點數|[\d}]\s*cr\b/i;
const inCreditContext = (key: string, text: string): boolean => CREDIT_KEY.test(key.split(".").pop() ?? "") || CREDIT_TEXT.test(text);

/**
 * Exceptions, one entry each, keyed by the exact dictionary key or module path and the word. Empty today. An entry needs a reason
 * that a reviewer can check, never a blanket pattern.
 */
const EXCEPTIONS: ReadonlyArray<{ key: string; word: string; reason: string }> = [];

function violations(text: string, key: string, banned: ReadonlyArray<readonly [string, RegExp]> = BANNED): string[] {
  const found: string[] = [];
  for (const [name, pattern] of banned) if (pattern.test(text)) found.push(name);
  if (banned === BANNED && inCreditContext(key, text)) for (const [name, pattern] of CREDIT_HOLD_WORDS) if (pattern.test(text)) found.push(name);
  return found.filter((word) => !EXCEPTIONS.some((entry) => entry.key === key && entry.word === word));
}

test("the four dictionaries use none of the banned words in anything a user reads", () => {
  const hits: string[] = [];
  for (const entry of dictionaryText()) {
    for (const word of violations(entry.text, entry.key)) hits.push(`${entry.locale} ${entry.key}: ${word} -> ${entry.text}`);
  }
  assert.deepEqual(hits, []);
});

test("the i18n TypeScript modules use none of the banned words in anything a user reads", () => {
  const hits: string[] = [];
  const entries = i18nModuleText();
  assert.ok(entries.some((entry) => entry.file === "ui/src/i18n/uiStatus.ts" && entry.key === "uiStatusError.ko"), "a Record<Locale, string> table of a module is collected");
  assert.ok(entries.some((entry) => entry.file === "ui/src/i18n/agentMcp.ts" && entry.key === "labels.ko.title"), "a per-locale label object of a module is collected");
  assert.ok(entries.some((entry) => entry.file === "ui/src/i18n/segmentEdit.ts" && entry.key === "ko.title"), "a per-locale table of a module is collected");
  for (const entry of entries) {
    for (const word of violations(entry.text, entry.key)) hits.push(`${entry.file}:${entry.line} ${entry.key}: ${word} -> ${entry.text}`);
  }
  assert.deepEqual(hits, []);
});

test("every exception names a real value and says why", () => {
  const known = new Set([...dictionaryText().map((entry) => entry.key), ...i18nModuleText().map((entry) => entry.key)]);
  for (const entry of EXCEPTIONS) {
    assert.ok(known.has(entry.key), `exception for a key that does not exist: ${entry.key}`);
    assert.ok(entry.reason.trim().length > 0, `exception without a reason: ${entry.key}`);
  }
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "generated" || name === "i18n" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Prose is text with a space in it or a Korean/Chinese character; a bare token (`"subscription"`, `"settings.account.plan"`) is a value, not a sentence. */
const isProse = isProseText;

function isNameOrType(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isLiteralTypeNode(parent) || ts.isExternalModuleReference(parent)) return true;
  // Markup that is not read: class lists, ids, roles and data-* attributes.
  if (ts.isJsxAttribute(parent) && /^(className|class|id|htmlFor|role|type|name|href|src|key|data-.*)$/.test(parent.name.getText())) return true;
  if ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent) || ts.isEnumMember(parent)) && parent.name === node) return true;
  return ts.isCallExpression(parent) && parent.expression.getText() === "require";
}

function proseOf(file: string): Array<{ line: number; text: string }> {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Array<{ line: number; text: string }> = [];
  const add = (node: ts.Node, text: string) => {
    if (isProse(text)) out.push({ line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: text.trim() });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) add(node, node.text);
    else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && !isNameOrType(node)) add(node, node.text);
    else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) add(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

test("the screens' own source uses none of the banned words in text a user reads", () => {
  const hits: string[] = [];
  for (const file of sourceFiles(join(root, "ui/src"))) {
    for (const { line, text } of proseOf(file)) {
      for (const word of violations(text, "", CREDIT_WORDS)) hits.push(`${relative(root, file)}:${line}: ${word} -> ${text}`);
    }
  }
  assert.deepEqual(hits, []);
});

test("the gate itself catches what it is meant to catch", () => {
  // A sample source of its own, so the check does not depend on which screen happens to hold a literal today.
  const dir = mkdtempSync(join(tmpdir(), "terminology-gate-"));
  let read: string[];
  try {
    const sample = join(dir, "Sample.tsx");
    writeFileSync(sample, 'export const Sample = () => <label className="settings-row copy" aria-label="계정 선택 안내">텍스트 안내 문구</label>;\n');
    read = proseOf(sample).map((entry) => entry.text);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  assert.ok(read.includes("텍스트 안내 문구"), "JSX text in the screens' source is read");
  assert.ok(read.includes("계정 선택 안내"), "string attributes in the screens' source are read");
  assert.ok(!read.some((text) => text.includes("settings-row")), "class lists are not read");
  assert.deepEqual(violations("내 구독으로 무료 사용", "x.y"), ["무료"]);
  assert.deepEqual(violations("Use my subscription for free", "x.y"), ["for free"]);
  assert.deepEqual(violations("Start in free mode", "x.y"), ["free mode"]);
  assert.deepEqual(violations("应用点数与积分", "x.y"), ["应用点数", "积分"]);
  assert.deepEqual(violations("Your account · 2 image(s)", "x.y"), []);
  assert.deepEqual(violations("크레딧 플랜은 정기 구독으로 지급됩니다", "x.y"), [], "the credit plan may be called a monthly subscription");
  assert.deepEqual(violations("Credit plan (monthly subscription)", "x.y"), []);
  assert.deepEqual(violations("A NovelAI subscription is required", "errorCard.naiSubscriptionRequired.body"), [], "a provider's own plan notice");
  assert.deepEqual(violations("구독 계정 연결", "onboarding.accountChoices"), [], "the user's AI subscription may be named");
  // The names the redesign retired, in every shape they were written in.
  assert.deepEqual(violations("{credits}cr 보류", "x.y"), ["cr 단위"], "a placeholder in front of cr is the old unit too");
  assert.deepEqual(violations("실패 · 12cr 해제", "x.y"), ["cr 단위"]);
  assert.deepEqual(violations("실패 · 12 cr 해제", "x.y"), ["cr 단위"]);
  assert.deepEqual(violations("추가 모델", "x.y"), ["추가 모델"]);
  assert.deepEqual(violations("크레딧 충전", "x.y"), ["충전"]);
  assert.deepEqual(violations("需要充值", "x.y"), ["충전"], "the Chinese spellings");
  assert.deepEqual(violations("需要儲值", "x.y"), ["충전"]);
  assert.deepEqual(violations("Top up now", "x.y"), ["충전"], "the English spelling");
  assert.deepEqual(violations("잔액이 부족합니다", "x.y"), [], "the name for it is not banned");
  assert.deepEqual(violations("Switch to GPT OAuth", "x.y"), ["GPT OAuth"]);
  assert.deepEqual(violations("텍스트 AI 계정", "x.y"), ["텍스트 AI"]);
  assert.deepEqual(violations("다시 굽기", "x.y"), ["다시 굽기"]);
  assert.deepEqual(violations("Re-bake this result", "x.y"), ["다시 굽기"]);
  assert.deepEqual(violations("노드 그래프를 저장했습니다", "x.y"), ["노드 그래프"]);
  assert.deepEqual(violations("개발 가격표의 예상치", "x.y"), ["개발 가격표"]);
  assert.deepEqual(violations("개발용 가격표 기준입니다.", "x.y"), ["개발 가격표"], "the spelling with a suffix");
  assert.deepEqual(violations("Based on a development price table.", "x.y"), ["개발 가격표"]);
  assert.deepEqual(violations("基于开发用价格表。", "x.y"), ["개발 가격표"]);
  assert.deepEqual(violations("캔버스에서 열기", "x.y"), ["캔버스에서 열기·편집"]);
  assert.deepEqual(violations("Open in canvas", "x.y"), ["캔버스에서 열기·편집"]);
  assert.deepEqual(violations("영역 편집", "x.y"), [], "the name that replaced it");
  assert.deepEqual(violations("지금만 크레딧 한정", "x.y"), ["지금만", "한정"]);
  assert.deepEqual(violations("마감 임박", "x.y"), ["마감 임박"]);
  assert.deepEqual(violations("限时优惠", "x.y"), ["限时"]);
  assert.deepEqual(violations("限時特價", "x.y"), ["限时"]);
  assert.deepEqual(violations("仅限已注册的测试用户", "x.y"), [], "Chinese 仅限 only means 'only', it is not scarcity");
  assert.deepEqual(violations("达到上限时可能还有未拆分的元素", "x.y"), [], "'at the upper limit' is not 'limited time'");
  // A reservation is about credits only in a credit context: a held amount, or a text that names credits.
  assert.deepEqual(violations("예약 유지", "workflow.creditHeld"), ["예약"], "a credit key is a credit context");
  assert.deepEqual(violations("처리 중 예약 3", "credits.held"), ["예약"]);
  assert.deepEqual(violations("크레딧 3을 예약합니다", "x.y"), ["예약"], "a value that names credits is a credit context");
  assert.deepEqual(violations("해지 예약됨", "credits.plan.title.canceled"), [], "a cancellation booked for the period end is not a credit hold");
  assert.deepEqual(violations("Reserved while processing", "credits.held"), ["reserve"]);
  assert.deepEqual(violations("임시 보류", "credits.held"), [], "the name for a credit hold is not banned");
  assert.equal(isProse("subscription"), false, "a billing value is not prose");
  assert.equal(isProse("settings.account.plan"), false, "a key is not prose");
  assert.equal(isProse("내 구독"), true);
  assert.equal(isProse("Your subscription"), true);
});

test("the module collector reads the three shapes an i18n module is written in, and nothing that is not a value", () => {
  const dir = mkdtempSync(join(tmpdir(), "terminology-gate-modules-"));
  let read: Array<{ key: string; text: string }>;
  try {
    const sample = join(dir, "sample.ts");
    writeFileSync(sample, [
      'import type { Locale } from "./locale";',
      'export const table = { ko: "표 값입니다", en: "Table value", "zh-Hans": "表值", "zh-Hant": "表值" } satisfies Record<Locale, string>;',
      'const labels = { ko: { title: "묶음 값입니다", kind: "token" }, en: { title: "Group value" } } as const;',
      'const ko = { open: "표 하나", nested: ["목록 값"] };',
      'export const pick = (locale: string) => (locale === "ko" ? ko.open : labels.en.title);',
    ].join("\n"));
    read = moduleText(sample).map((entry) => ({ key: entry.key, text: entry.text }));
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  const byKey = new Map(read.map((entry) => [entry.key, entry.text]));
  assert.equal(byKey.get("table.ko"), "표 값입니다", "a Record<Locale, string> table is read");
  assert.equal(byKey.get("labels.ko.title"), "묶음 값입니다", "a per-locale label object is read");
  assert.equal(byKey.get("ko.open"), "표 하나", "a per-locale const table is read");
  assert.ok(read.some((entry) => entry.text === "목록 값"), "an array element is read");
  assert.ok(!byKey.has("labels.ko.kind"), "a bare token is a value, not prose");
  assert.ok(!read.some((entry) => entry.text === "./locale" || entry.text === "ko"), "an import path and a comparison are not text a user reads");
});
