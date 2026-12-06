#!/usr/bin/env node
// 키보드 탐침: 화면마다 Tab 을 15번 누르며 포커스를 받은 요소의 outline·box-shadow 계산값을 JSON 으로 남긴다.
// 이후 단계(P1 포커스 링 탐침, P5 모노 전환)가 같은 스크립트로 다시 재서 계산값 변화를 비교한다.
//
//   scripts/isolated.sh node scripts/ui/focus-probe.mjs --out ~/results/imggen2-astryx/p0
//
//   --out <dir>        저장 디렉터리. 파일: focus-<id>__<크기>__<테마>.json 과 focus-summary.json
//   --only <id,id>     대상 id 만(화면 id, 또는 --dialogs 와 함께 대화상자 id).
//   --size <id>        크기 하나(기본 1280x800). 폰 크기도 줄 수 있다.
//   --themes <a,b>     기본 light,dark.
//   --tabs <n>         Tab 횟수(기본 15).
//   --dialogs          대화상자 대상도 탐침한다(열린 상태에서 Tab. 기본은 화면만).
//   --port, --repo     capture-baseline.mjs 와 같다.
//
// 요소마다 기록: 태그, role, 이름, testid, 클래스, 위치와 크기, :focus-visible 일치 여부, 계산된 outline(style·width·color·offset),
// box-shadow, 표시 판정(indicator: outline | box-shadow | both | ancestor | stroke | none). none 은 포커스가 보이지 않는 요소다.
/* global document, getComputedStyle, requestAnimationFrame, innerWidth, innerHeight -- 이 파일의 page.evaluate 콜백은 브라우저 안에서 돈다 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DIALOGS, SCREENS, waitForOpened, waitForScreen } from "./lib/targets.mjs";
import { SIZES, THEMES, defaultRepo, loadPlaywright, newContext, newPage, settle, startPreviewServer, trackApiBudget } from "./lib/harness.mjs";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const list = (name) => opt(name)?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;
const repo = resolve(opt("--repo") ?? defaultRepo);
const out = resolve(opt("--out") ?? "focus-out");
const size = SIZES.find((s) => s.id === (opt("--size") ?? "1280x800"));
if (!size) { console.error(`알 수 없는 크기: ${opt("--size")}`); process.exit(2); }
const themes = THEMES.filter((t) => !list("--themes") || list("--themes").includes(t));
const tabs = Number(opt("--tabs") ?? 15);
const only = list("--only");
const port = opt("--port") ? Number(opt("--port")) : undefined;
if (port === 34333 || port === 34334) { console.error("34333·34334 는 쓰지 않습니다."); process.exit(2); }
const targets = [
  ...SCREENS.map((t) => ({ kind: "screen", ...t })),
  ...(args.includes("--dialogs") ? DIALOGS.map((t) => ({ kind: "dialog", ...t })) : []),
].filter((t) => !only || only.includes(t.id));
mkdirSync(out, { recursive: true });

/** 브라우저 안에서 도는 함수: 지금 포커스를 가진 요소의 정보와 계산된 포커스 표시. */
async function describeFocus() {
  let el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return { none: true, tag: el?.tagName?.toLowerCase() ?? null };
  // 포커스 직후의 계산값은 전환(transition) 중간값일 수 있다. 요소의 애니메이션이 끝나고, 위치와 outline 이 3프레임 연달아 같아질 때까지 기다린다(최대 1.5초).
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const snap = () => { const c = getComputedStyle(el), r = el.getBoundingClientRect(); return [c.outlineStyle, c.outlineWidth, c.outlineColor, c.outlineOffset, c.boxShadow, Math.round(r.x), Math.round(r.y)].join("|"); };
  const start = performance.now();
  await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {})));
  let last = snap(), same = 0;
  while (same < 3 && performance.now() - start < 1500) { await frame(); const next = snap(); same = next === last ? same + 1 : 0; last = next; }
  el = document.activeElement;
  const css = getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const label = el.getAttribute("aria-label") ?? el.getAttribute("title") ?? (el.innerText || el.value || el.getAttribute("placeholder") || "");
  let focusVisible = null;
  try { focusVisible = el.matches(":focus-visible"); } catch { /* 지원하지 않는 엔진 */ }
  const outlineVisible = css.outlineStyle !== "none" && parseFloat(css.outlineWidth) > 0;
  const shadowVisible = css.boxShadow !== "none";
  // 표시가 요소 자신이 아니라 포커스를 품은 조상(3단계 안)의 outline 이거나, 엣지 path 의 굵은 선(3 이상)일 수 있다.
  let ancestor = false;
  for (let p = el.parentElement, depth = 0; p && depth < 3 && !ancestor; p = p.parentElement, depth += 1) {
    const pc = getComputedStyle(p);
    ancestor = p.matches(":focus-within") && pc.outlineStyle !== "none" && parseFloat(pc.outlineWidth) > 0;
  }
  const edgePath = el.classList.contains("react-flow__edge") ? el.querySelector(".react-flow__edge-path") : null;
  const stroke = edgePath ? parseFloat(getComputedStyle(edgePath).strokeWidth) >= 3 : false;
  const own = outlineVisible && shadowVisible ? "both" : outlineVisible ? "outline" : shadowVisible ? "box-shadow" : null;
  return {
    tag: el.tagName.toLowerCase(),
    role: el.getAttribute("role"),
    name: String(label).trim().replace(/\s+/g, " ").slice(0, 60),
    testid: el.getAttribute("data-testid"),
    id: el.id || null,
    classes: typeof el.className === "string" ? el.className.trim().slice(0, 120) : null,
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
    inViewport: rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth,
    focusVisible,
    outline: { style: css.outlineStyle, width: css.outlineWidth, color: css.outlineColor, offset: css.outlineOffset },
    boxShadow: css.boxShadow,
    borderColor: css.borderTopColor,
    backgroundColor: css.backgroundColor,
    indicator: own ?? (ancestor ? "ancestor" : stroke ? "stroke" : "none"),
  };
}

const { chromium } = loadPlaywright(repo);
const server = await startPreviewServer({ repo, port });
const { origin, port: actualPort } = server;
const browser = await chromium.launch({ channel: "chrome" });
const summary = { repo, size: size.id, tabs, port: actualPort, browser: browser.version(), results: [] };

try {
  for (const theme of themes) {
    const context = await newContext(browser, { origin, size, theme });
    const budget = trackApiBudget(context, origin);
    for (const target of targets) {
      const name = `focus-${target.id}__${size.id}__${theme}`;
      await budget.waitForRoom();
      const page = await newPage(context);
      try {
        await target.prepare?.(page);
        await page.goto(`${origin}/${target.hash}`);
        await waitForScreen(page, target);
        await settle(page);
        if (target.open) { await target.open(page); await waitForOpened(page, target); await settle(page); }
        const steps = [];
        for (let step = 1; step <= tabs; step += 1) {
          await page.keyboard.press("Tab");
          steps.push({ step, ...(await page.evaluate(describeFocus)) });
        }
        const withFocus = steps.filter((s) => !s.none);
        const styles = new Map();
        for (const s of withFocus) {
          const key = `${s.outline.style} ${s.outline.width} ${s.outline.color} offset ${s.outline.offset} | ${s.boxShadow}`;
          styles.set(key, (styles.get(key) ?? 0) + 1);
        }
        const record = {
          target: `${target.kind}:${target.id}`, theme, size: size.id, steps,
          focused: withFocus.length,
          noIndicator: withFocus.filter((s) => s.indicator === "none").map((s) => ({ step: s.step, tag: s.tag, name: s.name, classes: s.classes })),
          distinctStyles: [...styles].map(([style, count]) => ({ style, count })),
        };
        writeFileSync(join(out, `${name}.json`), JSON.stringify(record, null, 2));
        summary.results.push({ target: record.target, theme, focused: record.focused, noIndicator: record.noIndicator.length, distinctStyles: record.distinctStyles });
        console.log(`ok   ${name} 포커스 ${record.focused}/${tabs}, 표시 없음 ${record.noIndicator.length}, 서로 다른 스타일 ${record.distinctStyles.length}`);
      } catch (error) {
        summary.results.push({ target: `${target.kind}:${target.id}`, theme, error: String(error?.message ?? error).split("\n")[0].slice(0, 240) });
        console.log(`skip ${name}: ${String(error?.message ?? error).split("\n")[0].slice(0, 160)}`);
      } finally {
        await page.close();
      }
    }
    await context.close();
  }
} finally {
  await browser.close();
  await server.stop();
}
writeFileSync(join(out, "focus-summary.json"), JSON.stringify(summary, null, 2));
