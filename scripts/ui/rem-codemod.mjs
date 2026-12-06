#!/usr/bin/env node
// px -> 토큰 변환 도구(P6 rem 설계 1.2·2.3). 값이 토큰과 같아서 루트 16px 에서 화소가 같은 선언만 자동으로 바꾼다.
//
//   node scripts/ui/rem-codemod.mjs <css…>            파일을 제자리에서 고친다
//   node scripts/ui/rem-codemod.mjs --list [<css…>]   바꿀 파일 목록(고치지 않는다)
//   node scripts/ui/rem-codemod.mjs --check [<css…>]  후보와 남은 px 를 갈래별로 센 JSON(고치지 않는다)
//   --list·--check에서 파일을 생략하면 ui/src 와 desktop/pages 의 CSS 전체(theme/built 제외)다.
//
// 자동으로 바꾸는 것(판단이 필요 없는 행):
//   padding*·margin*·gap 계열의 4·8·12·16·20·24·32px 최상위 값  -> var(--sp-N)
//   크기·트랙·line-height 속성 안의 44px(calc 안 포함)         -> var(--touch-min)
//   font-size 의 사다리 값 11·12·13·14·16·18·20·26px            -> var(--fs-*)
// 후보로만 내는 것(손으로 판정): 28·32·36px height/min-height, 정사각 28·32·36 아이콘 단추, 위치 속성의 44px.
// 건너뛰는 것: 음수, 같은 줄에 `/* px-keep` 주석이 붙은 선언, 함수 안의 간격 값, 사용자 변수.
import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const postcss = createRequire(join(root, "ui/package.json"))("postcss");

export const SPACING = new Map([[4, 1], [8, 2], [12, 3], [16, 4], [20, 5], [24, 6], [32, 8]].map(([px, n]) => [px, `var(--sp-${n})`]));
export const FONT = new Map([[11, "caption"], [12, "small"], [13, "body"], [14, "body-lg"], [16, "heading-sm"], [18, "heading"], [20, "title"], [26, "title-lg"]].map(([px, n]) => [px, `var(--fs-${n})`]));
const CONTROL = new Set([28, 32, 36]);
const SPACING_PROP = /^(padding|margin)(-|$)|^(gap|row-gap|column-gap|grid-gap)$/;
const SIZE_PROP = /^((min|max)-)?(width|height|inline-size|block-size)$|^flex-basis$|^grid-(template|auto)-(columns|rows)$|^line-height$/;
const POSITION_PROP = /^(top|right|bottom|left|inset(-|$)|translate|transform|offset)/;
const PX = /(?<![\w.-])(\d+(?:\.\d+)?)px(?![\w-])/g;
// 세기용: 음수와 .5px 도 한 개로 센다(바꾸기용 PX 는 음수·소수를 건드리지 않으려고 좁다).
const PX_COUNT = /(?<![\w.])(-?\d*\.?\d+)px(?![\w-])/g;

/** 괄호 밖에서 공백으로 나눈 낱말 조각과 그 시작 위치. 쉼표 목록(여러 값)도 낱말로 나뉜다. */
function topLevelWords(value) {
  const words = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i <= value.length; i += 1) {
    const ch = value[i];
    const boundary = i === value.length || (depth === 0 && (/\s/.test(ch) || ch === ","));
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (boundary) { if (start >= 0) words.push({ text: value.slice(start, i), start }); start = -1; }
    else if (start < 0) start = i;
  }
  return words;
}

const isPxKept = (decl) => {
  const next = decl.next();
  return next?.type === "comment" && /^\s*px-keep\b/.test(next.text) && next.source?.start?.line === decl.source?.end?.line;
};

/** 선언 하나를 읽는다. { value, kind }: kind 는 바꾼 갈래(spacing·touch·font) 또는 null. */
export function convertValue(prop, value) {
  const p = prop.toLowerCase();
  if (SPACING_PROP.test(p)) {
    let out = value;
    let changed = false;
    for (const word of topLevelWords(value).reverse()) {
      const m = /^(\d+)px$/.exec(word.text);
      const token = m && SPACING.get(Number(m[1]));
      if (!token) continue;
      out = out.slice(0, word.start) + token + out.slice(word.start + word.text.length);
      changed = true;
    }
    return changed ? { value: out, kind: "spacing" } : null;
  }
  if (SIZE_PROP.test(p)) {
    const out = value.replace(/(?<![\w.-])44px(?![\w-])/g, "var(--touch-min)");
    return out === value ? null : { value: out, kind: "touch" };
  }
  if (p === "font-size") {
    const m = /^(\d+)px$/.exec(value.trim());
    const token = m && FONT.get(Number(m[1]));
    return token ? { value: token, kind: "font" } : null;
  }
  return null;
}

/** 손 판정 후보인지. */
function handCandidate(prop, value, decl) {
  const p = prop.toLowerCase();
  if (/^(min-)?height$/.test(p) && CONTROL.has(Number.parseFloat(value)) && /^\d+px$/.test(value.trim())) return "control-height";
  if ((p === "width" || p === "height") && /^(28|32|36)px$/.test(value.trim())) {
    const other = decl.parent?.nodes?.find((n) => n.type === "decl" && n.prop === (p === "width" ? "height" : "width"));
    if (other && other.value.trim() === value.trim()) return "square-icon";
  }
  if (POSITION_PROP.test(p) && /(?<![\w.-])44px(?![\w-])/.test(value)) return "position-44";
  return null;
}

/** 남은 px 한 개가 어느 갈래인지. 설계 1.3 표와 같은 갈래다. */
function classify(prop, px) {
  const p = prop.toLowerCase();
  if (p.startsWith("--")) return "var-definition";
  if (/^(border|outline)/.test(p) && !/radius/.test(p)) return "permanent-border";
  if (/radius/.test(p)) return "permanent-radius";
  if (/shadow|^filter$|backdrop-filter/.test(p)) return "permanent-shadow";
  if (POSITION_PROP.test(p)) return "permanent-position";
  if (/^letter-spacing$/.test(p)) return "permanent-letter-spacing";
  if (SPACING_PROP.test(p)) return px < 0 ? "permanent-negative-offset" : "followup1-spacing";
  return "followup2-size-or-other";
}

function walkCss(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "built" || name === "generated") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walkCss(path, out);
    else if (name.endsWith(".css")) out.push(path);
  }
  return out;
}

export function defaultFiles() { return [...walkCss(join(root, "ui/src")), ...walkCss(join(root, "desktop/pages"))].sort(); }

/** CSS 문자열을 변환한다. { css, changes: { spacing, touch, font }, hand: [...] } */
export function transform(css, from = "<input>") {
  const ast = postcss.parse(css, { from });
  const changes = { spacing: 0, touch: 0, font: 0 };
  const hand = [];
  ast.walkDecls((decl) => {
    if (isPxKept(decl)) return;
    const converted = convertValue(decl.prop, decl.value);
    if (converted) { changes[converted.kind] += (decl.value.match(PX) ?? []).length - (converted.value.match(PX) ?? []).length; decl.value = converted.value; return; }
    const kind = handCandidate(decl.prop, decl.value, decl);
    if (kind) hand.push({ kind, prop: decl.prop, value: decl.value, line: decl.source?.start?.line });
  });
  return { css: ast.toString(), changes, hand };
}

/** --check: 후보와 남은 px, rem, em, px-keep 를 센다. 파일은 고치지 않는다. */
export function aggregate(files) {
  const count = { files: files.length, pxTotal: 0, remTotal: 0, emTotal: 0, media: 0, pxKeep: 0, pxKeepPx: 0, pxKeepList: [], auto: { spacing: 0, touch: 0, font: 0 }, hand: {}, remaining: {} };
  for (const file of files) {
    const rel = relative(root, file);
    const ast = postcss.parse(readFileSync(file, "utf8"), { from: file });
    ast.walkAtRules((rule) => { if (/^(media|container)$/.test(rule.name)) count.media += (rule.params.match(PX_COUNT) ?? []).length; });
    ast.walkDecls((decl) => {
      const px = [...decl.value.matchAll(PX_COUNT)].map((m) => Number(m[1]));
      count.remTotal += (decl.value.match(/(?<![\w.-])\d*\.?\d+rem(?![\w-])/g) ?? []).length;
      count.emTotal += (decl.value.match(/(?<![\w.-])\d*\.?\d+em(?![\w-])/g) ?? []).length;
      if (!px.length) return;
      count.pxTotal += px.length;
      if (isPxKept(decl)) { count.pxKeepPx += px.length; count.pxKeep += 1; count.pxKeepList.push(`${rel}:${decl.source?.start?.line} ${decl.prop}: ${decl.value} ${decl.next().text.trim()}`); return; }
      const converted = convertValue(decl.prop, decl.value);
      if (converted) { const after = (converted.value.match(PX_COUNT) ?? []).length; count.auto[converted.kind] += px.length - after; }
      const stillPx = converted ? [...converted.value.matchAll(PX_COUNT)].map((m) => Number(m[1])) : px;
      if (!stillPx.length) return;
      const hand = handCandidate(decl.prop, converted?.value ?? decl.value, decl);
      if (hand) count.hand[hand] = (count.hand[hand] ?? 0) + 1;
      for (const n of stillPx) { const key = classify(decl.prop, n); count.remaining[key] = (count.remaining[key] ?? 0) + 1; }
    });
  }
  return count;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.length === 0) {
    console.log(`사용법:
  node scripts/ui/rem-codemod.mjs <css…>            파일을 제자리에서 고친다
  node scripts/ui/rem-codemod.mjs --list [<css…>]   바꿀 파일 목록(고치지 않는다)
  node scripts/ui/rem-codemod.mjs --check [<css…>]  후보와 남은 px 를 센 JSON(고치지 않는다)
  node scripts/ui/rem-codemod.mjs --help           사용법(고치지 않는다)

--list·--check에서 파일을 생략하면 ui/src 와 desktop/pages 의 CSS 전체(theme/built 제외)다.`);
    process.exitCode = args.includes("--help") ? 0 : 1;
    return;
  }
  const flag = (name) => args.includes(name);
  const paths = args.filter((a) => !a.startsWith("--")).map((a) => resolve(a));
  const files = paths.length ? paths : defaultFiles();
  if (flag("--check")) { console.log(JSON.stringify(aggregate(files), null, 2)); return; }
  const changed = [];
  const totals = { spacing: 0, touch: 0, font: 0 };
  for (const file of files) {
    const before = readFileSync(file, "utf8");
    const { css, changes } = transform(before, file);
    if (css === before) continue;
    changed.push(relative(root, file));
    for (const k of Object.keys(totals)) totals[k] += changes[k];
    if (!flag("--list")) writeFileSync(file, css);
  }
  if (flag("--list")) { console.log(changed.join("\n")); return; }
  console.log(JSON.stringify({ filesChanged: changed.length, ...totals }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
