#!/usr/bin/env node
// 번들 스냅샷: 청크별 raw·gzip 크기와 로그인 진입, 앱 첫 로드 합계를 잰다. ui/dist 는 덮지 않는다.
//
//   scripts/isolated.sh node scripts/ui/bundle-snapshot.mjs --build --out <스크래치 디렉터리> [--json 파일] [--measure]
//
//   --build           vite build 를 --outDir <out>/dist 로 돌린다(생략하면 <out>/dist 의 기존 빌드를 읽는다).
//   --dist <dir>      이미 빌드된 dist 를 직접 읽는다(--out 대신).
//   --json <file>     결과 JSON 저장.
//   --measure         실제 서버로 #home 을 열어 로드된 JS·CSS 를 실측한다(오프라인 미리보기 서버를 직접 띄움; ui/dist 가 서빙되므로
//                     이 옵션은 --build 로 만든 스냅샷이 아니라 repo 의 ui/dist 를 잰다).
//
// 정의(.vite/manifest.json 기준):
//   로그인 진입   = 진입 청크(isEntry) + 그 정적 import 폐포 + 이들이 단 CSS. index.html 이 처음 받는 것이다.
//   앱 첫 로드    = 로그인 진입 + 진입 청크가 부팅 때 동적 import 하는 App 청크와 RenderBoundary 청크(크레딧 픽스처 화면 제외) + 각각의 정적 import 폐포와 CSS.
//                  (정적 폐포 기준이다. --measure 는 #home 에서 실제로 받은 JS·CSS 합계를 따로 낸다.)
//   그 밖의 청크는 화면에 들어갈 때 지연 로드된다(청크별 표에만 나온다).
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { defaultRepo, loadPlaywright, startPreviewServer, newContext, newPage, settle, SIZES } from "./lib/harness.mjs";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const flag = (name) => args.includes(name);
const repo = defaultRepo;

const out = resolve(opt("--out") ?? join(tmpdir(), "imggen2-bundle-snapshot"));
const dist = resolve(opt("--dist") ?? join(out, "dist"));

if (flag("--build")) {
  mkdirSync(out, { recursive: true });
  const built = spawnSync(process.execPath, [join(repo, "ui", "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", dist, "--emptyOutDir"], {
    cwd: join(repo, "ui"), env: process.env, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
  });
  if (built.status !== 0) { console.error(built.stdout, built.stderr); process.exit(built.status ?? 1); }
}

const manifestPath = join(dist, ".vite", "manifest.json");
if (!existsSync(manifestPath)) { console.error(`${manifestPath} 가 없습니다. --build 로 만들거나 --dist 를 확인하세요.`); process.exit(2); }
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

const sizeOf = (rel) => {
  const body = readFileSync(join(dist, rel));
  return { raw: body.length, gzip: gzipSync(body, { level: 9 }).length };
};

// 청크별 표: assets 아래 js/css 전부.
const files = readdirSync(join(dist, "assets")).filter((f) => /\.(js|css)$/.test(f)).sort();
const chunks = files.map((f) => ({ file: `assets/${f}`, kind: f.endsWith(".css") ? "css" : "js", ...sizeOf(`assets/${f}`) }));
const byFile = new Map(Object.entries(manifest).map(([key, v]) => [v.file, { key, ...v }]));
for (const c of chunks) { const m = byFile.get(c.file); if (m) { c.key = m.key; c.entry = Boolean(m.isEntry); } }

function closure(roots) {
  const seen = new Set();
  const take = (key) => {
    if (!key || seen.has(key) || !manifest[key]) return;
    seen.add(key);
    for (const dep of manifest[key].imports ?? []) take(dep);
  };
  roots.forEach(take);
  const js = [...seen].map((k) => manifest[k].file);
  const css = [...new Set([...seen].flatMap((k) => manifest[k].css ?? []))];
  return { files: [...js, ...css], keys: [...seen] };
}
const sum = (list) => list.reduce((a, f) => { const s = sizeOf(f); return { raw: a.raw + s.raw, gzip: a.gzip + s.gzip }; }, { raw: 0, gzip: 0 });

const entryKeys = Object.keys(manifest).filter((k) => manifest[k].isEntry);
const login = closure(entryKeys);
// 진입 청크가 동적 import 하는 것 중 크레딧 픽스처 화면을 뺀 나머지(App 청크는 매니페스트에서 "_App-<해시>.js" 키를 갖는다).
const appKeys = entryKeys.flatMap((k) => manifest[k].dynamicImports ?? []).filter((k) => !/CreditFixture/.test(k));
const appClosure = closure([...entryKeys, ...appKeys]);
const result = {
  generatedAt: new Date().toISOString(),
  dist,
  entryKeys, appKeys,
  loginEntry: { files: login.files, ...sum(login.files) },
  appFirstLoad: { files: appClosure.files, ...sum(appClosure.files) },
  chunks,
};

if (flag("--measure")) {
  const { chromium } = loadPlaywright(repo);
  const server = await startPreviewServer({ repo });
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const context = await newContext(browser, { origin: server.origin, size: SIZES[0], theme: "light" });
    const page = await newPage(context);
    const loaded = [];
    page.on("response", async (response) => {
      const url = new URL(response.url());
      if (url.origin !== server.origin || !/\.(js|css)$/.test(url.pathname)) return;
      try { const body = await response.body(); loaded.push({ path: url.pathname, raw: body.length, gzip: gzipSync(body, { level: 9 }).length }); } catch { /* 취소된 요청 */ }
    });
    await page.goto(`${server.origin}/#home`);
    await settle(page);
    const total = loaded.reduce((a, r) => ({ raw: a.raw + r.raw, gzip: a.gzip + r.gzip }), { raw: 0, gzip: 0 });
    result.measuredHome = { note: "repo 의 ui/dist 를 오프라인 미리보기 서버로 서빙해 #home 에서 받은 JS·CSS", count: loaded.length, ...total, files: loaded.sort((a, b) => b.gzip - a.gzip) };
    await context.close();
  } finally { await browser.close(); await server.stop(); }
}

const kb = (n) => `${(n / 1024).toFixed(2)} kB`;
console.log("청크별 (gzip 내림차순)");
for (const c of [...chunks].sort((a, b) => b.gzip - a.gzip)) console.log(`${c.file.padEnd(52)} raw ${kb(c.raw).padStart(11)}  gzip ${kb(c.gzip).padStart(10)}${c.entry ? "  [entry]" : ""}`);
console.log(`\n로그인 진입 합계   raw ${kb(result.loginEntry.raw)}  gzip ${kb(result.loginEntry.gzip)}  (${result.loginEntry.files.length}개: ${result.loginEntry.files.join(", ")})`);
console.log(`앱 첫 로드 합계    raw ${kb(result.appFirstLoad.raw)}  gzip ${kb(result.appFirstLoad.gzip)}  (${result.appFirstLoad.files.length}개)`);
if (result.measuredHome) console.log(`#home 실측 합계    raw ${kb(result.measuredHome.raw)}  gzip ${kb(result.measuredHome.gzip)}  (${result.measuredHome.count}개)`);
const jsonOut = opt("--json");
if (jsonOut) { mkdirSync(dirname(resolve(jsonOut)), { recursive: true }); writeFileSync(resolve(jsonOut), JSON.stringify(result, null, 2)); }
