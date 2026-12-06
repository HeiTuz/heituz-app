#!/usr/bin/env node
// 화면 캡처 기준선. 해시 화면 10개, 대화상자 6개, 폰 시트 2개를 3해상도(1280x800, 960x600, 375x812) x 라이트·다크로 찍는다.
// 이후 단계가 같은 스크립트로 다시 찍고 scripts/ui/compare-captures.mjs 로 픽셀 차이를 센다.
//
//   scripts/isolated.sh npm run build:server && scripts/isolated.sh npm run ui:build      # 먼저 빌드(서버와 ui/dist 가 있어야 한다)
//   scripts/isolated.sh node scripts/ui/capture-baseline.mjs --out ~/results/imggen2-astryx/p0
//
//   --out <dir>        저장 디렉터리(기본 ./capture-out). 파일명: <screen|dialog|sheet>-<id>__<크기>__<테마>.png
//   --only <id,id>     대상 id 만(예: home,WorkSettings). 생략하면 전부.
//   --sizes <a,b>      크기 id 만(예: 1280x800,375x812).
//   --themes <a,b>     light,dark 중 일부.
//   --port <n>         서버 포트(기본은 34410 이상의 빈 포트; 34333·34334 는 쓰지 않는다).
//   --repo <dir>       다른 워크트리를 찍는다(기본: 이 스크립트가 있는 레포).
//   --root-font <n>    루트 글자 크기를 n%로 키워 찍는다(예: 125). 생략하면 지금과 같다.
//   --root-font-mode style|cdp   style(기본)은 html 에 font-size 를 건다. cdp 는 Page.setFontSizes(브라우저 설정과 같은 경로).
//   --macos            macOS 창 모드로 찍는다(브라우저에서 데스크톱 다리의 platform 만 darwin 으로 흉내 낸다). 생략하면 지금과 같다.
//   --probe-overflow   장마다 잘림·가로 넘침을 <out>/overflow/<이름>.json 에 남긴다. 화소는 바뀌지 않는다.
//
// 격리와 재현성: 오프라인 미리보기 서버(생성·로그인 차단)를 직접 띄우고 브라우저는 그 출처 밖 요청을 전부 끊는다.
// 해상도 배율 1, 모션 줄임, 고정 시각(2026-11-13 12:00 KST)·시간대·언어, 시스템 Chrome 채널.
// 화면이 가라앉을 때까지(글꼴, 프레임, 연속 두 장이 같을 때까지) 기다린 뒤 저장한다. 끝내 안 가라앉으면 index.json 에 stable:false 로 남긴다.
// 못 띄운 대상은 건너뛰고 index.json 의 skipped 에 이유를 적는다.
/* global document, window -- page.evaluate 콜백은 브라우저 안에서 돈다 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ALL_TARGETS, isPhone, waitForOpened, waitForScreen } from "./lib/targets.mjs";
import { probeOverflow } from "./lib/overflowProbe.mjs";
import { SIZES, THEMES, applyCdpRootFont, defaultRepo, loadPlaywright, newContext, newPage, settle, startPreviewServer, trackApiBudget } from "./lib/harness.mjs";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const list = (name) => opt(name)?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;

const repo = resolve(opt("--repo") ?? defaultRepo);
const out = resolve(opt("--out") ?? "capture-out");
const only = list("--only");
const sizes = SIZES.filter((s) => !list("--sizes") || list("--sizes").includes(s.id));
const themes = THEMES.filter((t) => !list("--themes") || list("--themes").includes(t));
const port = opt("--port") ? Number(opt("--port")) : undefined;
if (port === 34333 || port === 34334) { console.error("34333·34334 는 데스크톱 미리보기와 studio e2e 가 쓰는 포트라 쓰지 않습니다."); process.exit(2); }

const rootFont = opt("--root-font") ? Number(opt("--root-font")) : undefined;
const rootFontMode = opt("--root-font-mode") ?? "style";
const probe = args.includes("--probe-overflow");
const macos = args.includes("--macos");
if (rootFont !== undefined && !(rootFont > 0)) { console.error("--root-font 는 양수 퍼센트여야 합니다."); process.exit(2); }
if (!["style", "cdp"].includes(rootFontMode)) { console.error("--root-font-mode 는 style 또는 cdp 입니다."); process.exit(2); }

const targets = ALL_TARGETS.filter((t) => !only || only.includes(t.id));
mkdirSync(out, { recursive: true });
if (probe) mkdirSync(join(out, "overflow"), { recursive: true });

/** 연속 두 장이 같아질 때까지 찍는다(최대 attempts 장). 같아진 장을 저장한다. */
async function stableShot(page, file, attempts = 8) {
  const take = () => page.screenshot({ animations: "disabled", caret: "hide" });
  let previous = await take();
  let equal = 0;
  for (let i = 1; i <= attempts; i += 1) {
    await settle(page);
    const next = await take();
    equal = previous.equals(next) ? equal + 1 : 0;
    previous = next;
    if (equal >= 2) { writeFileSync(file, next); return { stable: true, shots: i + 1 }; } // 연속 세 장이 같아야 가라앉은 것으로 본다
  }
  writeFileSync(file, previous);
  return { stable: false, shots: attempts + 1 };
}

const index = {
  repo,
  head: execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  startedAt: new Date().toISOString(),
  sizes: sizes.map((s) => s.id), themes,
  ...(rootFont ? { rootFont, rootFontMode } : {}), ...(probe ? { probeOverflow: true } : {}), ...(macos ? { macos: true } : {}),
  phoneOnly: ALL_TARGETS.filter((t) => t.phoneOnly).map((t) => t.id),
  captured: [], skipped: [],
};

const { chromium } = loadPlaywright(repo);
const server = await startPreviewServer({ repo, port });
const browser = await chromium.launch({ channel: "chrome" });
index.browser = browser.version();
index.origin = server.origin;

try {
  for (const size of sizes) {
    for (const theme of themes) {
      const context = await newContext(browser, { origin: server.origin, size, theme, rootFont: rootFontMode === "style" ? rootFont : undefined, macos });
      const budget = trackApiBudget(context, server.origin);
      for (const target of targets) {
        const name = `${target.kind}-${target.id}__${size.id}__${theme}`;
        const where = { target: `${target.kind}:${target.id}`, size: size.id, theme };
        if (target.skip) {
          if (!index.skipped.some((s) => s.target === where.target)) index.skipped.push({ target: where.target, size: "전부", theme: "전부", reason: target.skip });
          continue;
        }
        if (target.phoneOnly && !isPhone(size)) continue; // 폰 전용 시트: 폰 크기에서만 찍는다(index.json 의 phoneOnly 에 목록이 있다)
        // 같은 기기에서 다른 에이전트의 빌드·테스트가 돌면 앱이 30초 넘게 늦게 뜰 수 있다. 새 페이지로 한 번 더 시도한다.
        let lastError = null;
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          await budget.waitForRoom();
          const page = await newPage(context);
          if (rootFont && rootFontMode === "cdp") await applyCdpRootFont(page, rootFont);
          const problems = [];
          page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
          try {
            await target.prepare?.(page);
            await page.goto(`${server.origin}/${target.hash}`);
            await waitForScreen(page, target);
            await settle(page);
            if (target.open) {
              await target.open(page);
              await waitForOpened(page, target);
              await settle(page);
            }
            const shot = await stableShot(page, join(out, `${name}.png`));
            if (probe) writeFileSync(join(out, "overflow", `${name}.json`), JSON.stringify(await probeOverflow(page), null, 2));
            index.captured.push({ ...where, file: `${name}.png`, ...shot, ...(attempt > 1 ? { attempts: attempt } : {}), ...(problems.length ? { pageErrors: problems } : {}) });
            console.log(`${shot.stable ? "ok  " : "ok* "} ${name}${shot.stable ? "" : " (끝내 안 가라앉음)"}${attempt > 1 ? " (재시도)" : ""}`);
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
            // 어디서 멈췄는지 남긴다(.app 이 없으면 연결 중·로그인 화면일 수 있다).
            lastError.pageState = await page.evaluate(() => ({ app: Boolean(document.querySelector(".app")), body: document.body.innerText.slice(0, 80), errors: window.__captureErrors ?? null })).catch(() => null);
          } finally {
            await page.close();
          }
        }
        if (lastError) {
          const reason = `${String(lastError?.message ?? lastError).split("\n")[0].slice(0, 160)} ${JSON.stringify(lastError?.pageState ?? null)}`;
          index.skipped.push({ ...where, reason });
          console.log(`skip ${name}: ${reason.slice(0, 160)}`);
        }
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
  await server.stop();
}

index.finishedAt = new Date().toISOString();
writeFileSync(join(out, "capture-index.json"), JSON.stringify(index, null, 2));
const unstable = index.captured.filter((c) => !c.stable).length;
console.log(`\n저장 ${index.captured.length}장, 건너뜀 ${index.skipped.length}건, 안 가라앉은 장 ${unstable}장 -> ${out}`);
