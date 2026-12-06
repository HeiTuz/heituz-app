// e2e 와 시험이 기대는 CSS 클래스·data-testid 목록을 뽑고, 앱 소스가 그것을 내는지 본다(계획 v2 1i, 6.3 ui-dom-contract-freeze).
// 추출 방식은 P0 인벤토리(dom_contract.py)와 같다:
//   클래스: locator·querySelector(All)·closest·matches·waitForSelector·$·$$·$eval·$$eval 의 첫 문자열 인자 안의 `.이름`(`button.active` 처럼 태그 바로 뒤도 센다. P0 스크립트는 놓쳤다),
//          toHaveClass·hasClass·classList.contains 의 문자열 인자의 이름들.
//   testid: getByTestId 의 첫 인자, 위 호출의 문자열 안 `data-testid=값`.
// `${}` 가 든 문자열은 건너뛴다. 소스에서 이름이 "나온다"는 판정은 두 가지다. provided: ui/src·desktop/pages·ui/index.html 어디든(CSS 규칙 포함) 그 토큰이 있다.
// emitted: 그중 CSS 를 뺀 스크립트·마크업(주석 제외)에 있다. CSS 규칙만 남은 이름은 DOM 에 안 나오는데 provided 로는 참이라, 클래스를 TSX 에서 걷어내고 죽은 CSS 를 남긴 회귀는 emitted 가 잡는다.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export const SCAN_DIRS = ["ui/e2e", "tests"];
export const SCAN_EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"];
export const SOURCE_DIRS = ["ui/src", "desktop/pages"];
export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".css", ".html", ".js", ".mjs"];
const EMITTER_EXTENSIONS = [".ts", ".tsx", ".html", ".js", ".mjs"];
/** 추출 규칙을 보이려고 일부러 가짜 선택자를 담은 시험은 계약에서 뺀다. */
export const EXCLUDED_FILES = ["tests/ui-dom-contract-freeze.test.mjs"];
/** 라이브러리가 내는 클래스는 앱 소스에서 찾지 않는다. */
export const VENDOR_CLASS_PREFIXES = ["react-flow"];

const STR = String.raw`(?:'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|\`((?:\\.|[^\`\\])*)\`)`;
const SEL_CALL = new RegExp(String.raw`(?<![\w$])(?:locator|querySelector|querySelectorAll|closest|matches|waitForSelector|\$\$eval|\$eval|\$\$|\$)\(\s*` + STR, "g");
const CLASS_LIST_CALL = new RegExp(String.raw`(?<![\w$])(?:toHaveClass|hasClass|classList\.contains)\(\s*` + STR, "g");
const TESTID_CALL = new RegExp(String.raw`getByTestId\(\s*` + STR, "g");
const TESTID_IN_SEL = /data-testid\\?["']?\s*[=\]]?\s*\\?["']?([A-Za-z0-9_][\w.:/-]*)/g;
// A class selector starts a token (`.a`, `.a .b`, `.a>.b`) or follows a bare tag name (`button.active`). P0's script missed the second form.
const CLASS_TOKEN = /(?:(?<![\w\\-])|(?<=(?:^|[\s>+~,(])[a-z][a-z0-9]*))\.(-?[A-Za-z_][\w-]*)/g;

const value = (match) => match[1] ?? match[2] ?? match[3] ?? "";

function walk(root, dir, extensions, out) {
  const base = join(root, dir);
  let entries;
  try {
    entries = readdirSync(base, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(base, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      walk(root, relative(root, path), extensions, out);
    } else if (extensions.some((ext) => entry.name.endsWith(ext)) && !entry.name.endsWith(".d.ts") && statSync(path).size < 4_000_000) {
      out.push(relative(root, path));
    }
  }
}

export function listFiles(root, dirs, extensions) {
  const out = [];
  for (const dir of dirs) walk(root, dir, extensions, out);
  return out.sort();
}

/** 한 파일의 텍스트에서 { classes: Set, testids: Set } 를 뽑는다. */
export function extractFromText(text) {
  const classes = new Set();
  const testids = new Set();
  for (const match of text.matchAll(SEL_CALL)) {
    const selector = value(match);
    if (selector.includes("${")) continue;
    for (const cls of selector.matchAll(CLASS_TOKEN)) classes.add(cls[1]);
    for (const id of selector.matchAll(TESTID_IN_SEL)) testids.add(id[1]);
  }
  for (const match of text.matchAll(CLASS_LIST_CALL)) {
    const literal = value(match);
    if (literal.includes("${")) continue;
    for (const name of literal.split(/\s+/)) if (/^-?[A-Za-z_][\w-]*$/.test(name)) classes.add(name);
  }
  for (const match of text.matchAll(TESTID_CALL)) {
    const name = value(match);
    if (!name.includes("${")) testids.add(name);
  }
  return { classes, testids };
}

/** root 아래 시험·e2e 전체에서 이름 → 참조 파일 목록. */
export function collectReferences(root) {
  const classes = new Map();
  const testids = new Map();
  const add = (map, name, file) => map.set(name, [...(map.get(name) ?? []), file]);
  for (const file of listFiles(root, SCAN_DIRS, SCAN_EXTENSIONS)) {
    if (EXCLUDED_FILES.includes(file)) continue;
    const found = extractFromText(readFileSync(join(root, file), "utf8"));
    for (const name of found.classes) add(classes, name, file);
    for (const name of found.testids) add(testids, name, file);
  }
  return { classes, testids };
}

/** 주석(블록, 줄 앞쪽 `//`, 공백 뒤 `//`)을 걷어낸다. 문자열 안의 `//`(URL)는 앞이 공백이 아니라서 남는다. */
function withoutComments(text, file) {
  if (file.endsWith(".html")) return text.replace(/<!--[\s\S]*?-->/g, "");
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");
}

/** 앱 소스에서 클래스 토큰 집합과 전체 텍스트를 읽는다(testid 는 텍스트에서 찾는다). emitted* 는 CSS 와 주석을 뺀 쪽이다. */
export function readSources(root) {
  const tokens = new Set();
  const emittedTokens = new Set();
  const chunks = [];
  const emittedChunks = [];
  const read = (file) => {
    const text = readFileSync(join(root, file), "utf8");
    chunks.push(text);
    for (const token of text.matchAll(/[A-Za-z_][\w-]*/g)) tokens.add(token[0]);
    if (EMITTER_EXTENSIONS.some((extension) => file.endsWith(extension))) {
      const code = withoutComments(text, file);
      emittedChunks.push(code);
      for (const token of code.matchAll(/[A-Za-z_][\w-]*/g)) emittedTokens.add(token[0]);
    }
  };
  for (const file of listFiles(root, SOURCE_DIRS, SOURCE_EXTENSIONS)) {
    if (file.startsWith("ui/src/theme/built/")) continue;
    read(file);
  }
  try {
    read("ui/index.html");
  } catch {
    /* no ui/index.html in this checkout */
  }
  return { tokens, emittedTokens, text: chunks.join("\n"), emittedText: emittedChunks.join("\n") };
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function classProvided(sources, name) {
  return VENDOR_CLASS_PREFIXES.some((prefix) => name.startsWith(prefix)) || sources.tokens.has(name);
}

export function classEmitted(sources, name) {
  return VENDOR_CLASS_PREFIXES.some((prefix) => name.startsWith(prefix)) || (sources.emittedTokens ?? sources.tokens).has(name);
}

const testidPattern = (name) => new RegExp(`(?<![\\w.:/-])${escapeRegExp(name)}(?![\\w.:/-])`);

export function testidProvided(sources, name) {
  return testidPattern(name).test(sources.text);
}

export function testidEmitted(sources, name) {
  return testidPattern(name).test(sources.emittedText ?? sources.text);
}

/** 지금 트리의 계약: 이름 목록과 각 이름을 앱 소스가 내는지. 이름 순. */
export function buildContract(root) {
  const references = collectReferences(root);
  const sources = readSources(root);
  const entries = (map, provided, emitted) => [...map.keys()].sort().map((name) => ({ name, provided: provided(sources, name), emitted: emitted(sources, name) }));
  return { classes: entries(references.classes, classProvided, classEmitted), testids: entries(references.testids, testidProvided, testidEmitted), references };
}

/**
 * 기준 fixture 와 지금을 비교한다.
 *   regressions  기준에서는 소스가 냈고 지금도 시험이 참조하는데 소스가 더는 안 낸다(깨진 계약). provided 와 emitted 를 따로 본다: CSS 규칙만 남은 이름은 provided 지만 emitted 가 아니다.
 *   unprovided   지금 시험이 새로 참조하는데 소스가 아직 안 내는 이름(새 spec 이 먼저 쓰였을 수 있다: 경고).
 *   dropped / added  시험이 더는 참조하지 않는 이름 / 새로 참조하는 이름(정보).
 */
export function compareContract(baseline, current) {
  const result = { regressions: [], unprovided: [], dropped: [], added: [] };
  for (const kind of ["classes", "testids"]) {
    const before = new Map(baseline[kind].map((entry) => [entry.name, entry]));
    const now = new Map(current[kind].map((entry) => [entry.name, entry]));
    for (const [name, was] of before) {
      const is = now.get(name);
      if (!is) result.dropped.push({ kind, name });
      else if ((was.provided && !is.provided) || (was.emitted === true && is.emitted === false)) result.regressions.push({ kind, name });
    }
    for (const [name, entry] of now) {
      if (!before.has(name)) {
        result.added.push({ kind, name });
        if (!entry.provided) result.unprovided.push({ kind, name });
      }
    }
  }
  return result;
}

/** fixture 텍스트: 한 이름이 한 줄이라 병합 충돌이 줄 단위로 난다. */
export function formatFixture(contract) {
  const lines = (entries) => entries.map((entry) => `    ${JSON.stringify({ name: entry.name, provided: entry.provided, emitted: entry.emitted })}`).join(",\n");
  return `{
  "version": 1,
  "scope": ${JSON.stringify({ dirs: SCAN_DIRS, extensions: SCAN_EXTENSIONS, sources: SOURCE_DIRS })},
  "method": "strict: first-argument string literals of locator/querySelector/closest/matches/waitForSelector/$ calls, toHaveClass/hasClass/classList.contains args, getByTestId args; provided = the token appears in ui/src, desktop/pages or ui/index.html (react-flow* is vendor); emitted = it appears in their script or markup outside comments, not only in a CSS rule. Regenerate with node scripts/ui/dom-contract.mjs --write (integrator only).",
  "classes": [
${lines(contract.classes)}
  ],
  "testids": [
${lines(contract.testids)}
  ]
}
`;
}
