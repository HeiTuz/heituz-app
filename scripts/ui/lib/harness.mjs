// 개편 단계가 같은 방식으로 화면을 찍고 재기 위한 공용 도구다(캡처, 키보드 탐침, 번들 실측이 함께 쓴다).
//
// 격리: 오프라인 미리보기 서버(IMGGEN2_OFFLINE_PREVIEW=1)를 빈 포트에 직접 띄우고, 브라우저는 그 출처 밖 요청을 전부 끊는다.
// 생성·로그인·과금 호출은 서버가 막고, 응답이 필요한 화면은 page.route 픽스처가 대신 낸다.
// 사용법은 각 스크립트 머리말을 본다. 항상 scripts/isolated.sh 로 감싸 돌린다.
/* global document, requestAnimationFrame -- 이 파일의 page.evaluate 콜백은 브라우저 안에서 돈다 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const defaultRepo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** 3개 해상도. 폰은 375x812다. */
export const SIZES = [
  { id: "1280x800", width: 1280, height: 800 },
  { id: "960x600", width: 960, height: 600 },
  { id: "375x812", width: 375, height: 812 },
];
export const THEMES = ["light", "dark"];

/** 모든 캡처가 같은 시각을 본다(상대 시각 표시와 날짜 문구가 실행마다 흔들리지 않게). 2026-11-13 12:00 KST. */
export const FIXED_NOW = Date.UTC(2026, 10, 13, 3, 0, 0);

export function loadPlaywright(repo) {
  const require = createRequire(join(repo, "ui", "package.json"));
  return require("@playwright/test");
}

export function loadSharp(repo) {
  const require = createRequire(join(repo, "package.json"));
  return require("sharp");
}

async function portFree(port) {
  return await new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
}

/** start부터 위로 올라가며 비어 있는 포트를 찾는다. 다른 에이전트의 서버가 쓰는 포트는 건드리지 않는다. */
export async function findFreePort(start = 34410, span = 80) {
  for (let port = start; port < start + span; port += 1) if (await portFree(port)) return port;
  throw new Error(`빈 포트가 없습니다(${start}~${start + span - 1})`);
}

/**
 * 오프라인 미리보기 서버를 띄운다. repo에 server.js와 ui/dist가 이미 빌드돼 있어야 한다
 * (scripts/isolated.sh npm run build:server, npm run ui:build).
 * 미리보기는 <repo>/.offline-preview-data 만 데이터 폴더로 받는다. 이 스크립트가 만든 폴더만 끝에 지운다.
 */
export async function startPreviewServer({ repo = defaultRepo, port } = {}) {
  for (const needed of ["server.js", join("ui", "dist", "index.html")]) {
    if (!existsSync(join(repo, needed))) throw new Error(`${needed} 가 없습니다. 먼저 빌드하세요(build:server, ui:build).`);
  }
  const data = join(repo, ".offline-preview-data");
  // 테스트가 남긴 빈 폴더(파일이 하나도 없는 디렉터리 트리)는 쓰고 지운다. 파일이 있으면 다른 미리보기의 것일 수 있어 멈춘다.
  const hasFiles = (dir) => readdirSync(dir, { withFileTypes: true }).some((e) => (e.isDirectory() ? hasFiles(join(dir, e.name)) : true));
  if (existsSync(data) && hasFiles(data)) throw new Error(`${data} 에 파일이 있습니다. 다른 미리보기가 쓰는 폴더일 수 있어 멈춥니다.`);
  mkdirSync(join(data, "generated"), { recursive: true });
  const usePort = port ?? await findFreePort();
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    TMPDIR: process.env.TMPDIR ?? "",
    LANG: process.env.LANG ?? "en_US.UTF-8",
    ...(process.env.NODE_OPTIONS ? { NODE_OPTIONS: process.env.NODE_OPTIONS } : {}),
    IMGGEN2_NO_DEFAULT_SERVER: "1",
    IMGGEN2_OFFLINE_PREVIEW: "1",
    IMGGEN2_CONFIG_DIR: data,
    IMGGEN2_PORT: String(usePort),
  };
  const logs = [];
  const child = spawn(process.execPath, ["server.js"], { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => logs.push(String(chunk)));
  child.stderr.on("data", (chunk) => logs.push(String(chunk)));
  let exited = false;
  child.on("exit", () => { exited = true; });
  const origin = `http://127.0.0.1:${usePort}`;
  let health = null;
  for (let attempt = 0; attempt < 240 && !health; attempt += 1) {
    if (exited) throw new Error(`서버가 일찍 끝났습니다.\n${logs.join("").slice(-2000)}`);
    try {
      const body = await (await fetch(`${origin}/api/health`)).json();
      if (body.app === "imggen2" && body.offlinePreview === true && body.root === repo) health = body;
    } catch { /* 아직 뜨는 중 */ void 0; }
    if (!health) await new Promise((r) => setTimeout(r, 250));
  }
  if (!health) { child.kill(); throw new Error(`서버가 정상으로 뜨지 않았습니다.\n${logs.join("").slice(-2000)}`); }
  return {
    origin,
    port: usePort,
    health,
    /** 서버가 /api/health 로 알려 준 pid 의 프로세스, 곧 이 스크립트가 띄운 것만 끈다. */
    async stop() {
      if (!exited) { child.kill(); await new Promise((r) => { child.once("exit", r); setTimeout(r, 4000); }); }
      rmSync(data, { recursive: true, force: true });
    },
  };
}

/** 앱이 가정하는 첫 실행 이후의 브라우저 저장값. 테마는 앱의 저장 키(imggen2.themeMode)로 정한다. */
export function storageInit(theme) {
  return `(() => {
    try {
      localStorage.setItem("imggen2.locale", "ko");
      localStorage.setItem("imggen2.onboardingDismissed", "1");
      localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
      localStorage.setItem("imggen2.themeMode", ${JSON.stringify(theme)});
    } catch {}
  })();`;
}

/** 앱이 macOS 창 모드를 켜는 유일한 경로(isMacDesktop: window.imggen2Desktop.platform === "darwin")를 브라우저에서 켠다. */
export const MACOS_SHELL_INIT = `window.imggen2Desktop = { platform: "darwin" };`;

/** 루트(html) 글자 크기를 퍼센트로 건다. 문서가 만들어진 직후 한 번 걸고, 앱이 늦게 지우면 다시 건다. */
export function rootFontInit(percent) {
  return `(() => { const set = () => { if (document.documentElement) document.documentElement.style.fontSize = "${Number(percent)}%"; }; set(); document.addEventListener("DOMContentLoaded", set); })();`;
}

/** cdp 방식: 브라우저의 기본 글꼴 크기 설정과 같은 경로(Page.setFontSizes). 페이지마다 건다. */
export async function applyCdpRootFont(page, percent) {
  const session = await page.context().newCDPSession(page);
  await session.send("Page.setFontSizes", { fontSizes: { standard: (16 * Number(percent)) / 100 } });
}

/**
 * 크기·테마 하나를 위한 브라우저 컨텍스트. 해상도 배율 1, 모션 줄임, 고정 시각·시간대·언어,
 * 서비스 워커 차단, 서버 출처 밖 요청 전부 차단.
 */
export async function newContext(browser, { origin, size, theme, rootFont, macos, extra = {} }) {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 1,
    colorScheme: theme,
    reducedMotion: "reduce",
    locale: "ko-KR",
    timezoneId: "Asia/Seoul",
    serviceWorkers: "block",
    ...extra,
  });
  await context.addInitScript(storageInit(theme));
  // macos: 데스크톱 셸이 preload 로 내주는 다리(desktop/preload.cjs 의 platform)만 흉내 내 macOS 창 모드(.app--macos)로 그린다. 신호등은 창이 그려서 캡처에는 없다.
  if (macos) await context.addInitScript(MACOS_SHELL_INIT);
  // rootFont(퍼센트): 루트 글자 크기를 키워 rem 이 따라가는지 본다. style 방식은 html 에 직접 건다(앱이 루트 font-size 를 정하지 않아 덮이지 않는다).
  if (rootFont) await context.addInitScript(rootFontInit(rootFont));
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
    return new URL(url).origin === origin ? route.continue() : route.abort();
  });
  return context;
}

export async function newPage(context) {
  const page = await context.newPage();
  await page.clock.setFixedTime(FIXED_NOW);
  return page;
}

/**
 * 글꼴과 이미지 로딩, 두 번의 프레임, 스크롤 위치가 5번 연달아(100ms 간격) 같아질 때까지 기다린다(최대 6초).
 * 고정 sleep 이 아니라 "가라앉았다"는 조건을 기다린다. 대화가 이미지 로딩 뒤 맨 아래로 스크롤되는 화면이 있어서 스크롤 위치도 본다.
 */
export async function settle(page) {
  // networkidle 은 쓰지 않는다: 앱이 /api/events(SSE)를 계속 열어 두어 영영 오지 않는다.
  await page.waitForLoadState("load").catch(() => {});
  await page.evaluate(async () => {
    await document.fonts.ready;
    // 이미지가 그려지기를 최대 5초 기다린다(깨진 이미지는 complete 가 true 라 막지 않는다).
    const pending = [...document.images].filter((img) => !img.complete);
    await Promise.race([Promise.all(pending.map((img) => new Promise((r) => { img.addEventListener("load", r, { once: true }); img.addEventListener("error", r, { once: true }); }))), new Promise((r) => setTimeout(r, 5000))]);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const signature = () => [...document.querySelectorAll("*")].filter((el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1).map((el) => `${Math.round(el.scrollTop)},${Math.round(el.scrollLeft)}`).join("|") + `#${document.images.length}:${[...document.images].filter((i) => i.complete).length}`;
    let last = signature();
    let same = 0;
    const deadline = performance.now() + 6000;
    while (same < 5 && performance.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
      const next = signature();
      same = next === last ? same + 1 : 0;
      last = next;
    }
  });
}

// ---- 픽스처: 응답이 필요한 화면에 가짜 서버 응답을 낸다(원본 데이터는 쓰지 않는다) ----

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
async function deflate(buf) { const { deflateSync } = await import("node:zlib"); return deflateSync(buf); }
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}
/** 한 색으로 채운 PNG. 결과마다 다른 색을 줘서 어떤 칸인지 캡처에서 구별한다. */
export async function solidPng(width, height, [r, g, b]) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", await deflate(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const colourOf = (i) => [(i * 53) % 200 + 40, (i * 91) % 200 + 40, (i * 37) % 200 + 40];

/** 생성·편집·실행 POST 는 어떤 경우에도 서버까지 가지 않게 끊고 기록한다. */
export async function refuseGenerations(page, sink = []) {
  await page.route("**/api/**", (route) => {
    const request = route.request();
    if (request.method() === "POST" && /\/(generate|edit|mpw\/prepare|runs|login|node\/generate|video\/generate)(?:$|[/?])/.test(request.url())) {
      sink.push(request.url());
      return route.fulfill({ status: 400, json: { error: "capture fixture refuses generation" } });
    }
    return route.fallback();
  });
  return sink;
}

/** 라이브러리: 저장된 결과 count 개(최신순)와 색이 다른 썸네일. */
export async function serveLibraryResults(page, count = 12, sessionSize = 4) {
  const items = Array.from({ length: count }, (_, i) => ({
    filename: `lib-${i}.png`, url: `/generated/lib-${i}.png`, thumb: `/generated/thumb-lib-${i}.png`,
    prompt: `라이브러리 결과 ${i}`, userPrompt: `라이브러리 결과 ${i}`, provider: "oauth", model: "gpt-6-luna",
    size: "1024x1024", createdAt: FIXED_NOW - i * 60_000,
  }));
  await page.route("**/api/history?*", (route) => route.fulfill({ json: route.request().url().includes("groupBy=session")
    ? { sessions: [{ sessionId: "session-one", title: "첫 세션", label: null, items: items.slice(0, sessionSize), lastUsedAt: FIXED_NOW }],
      loose: items.slice(sessionSize), total: count, nextCursor: null }
    : { items } }));
  await page.route("**/generated/*.png", async (route) => {
    const url = route.request().url();
    const index = Number(/lib-(\d+)\.png/.exec(url)?.[1] ?? 0);
    const thumb = /thumb-lib-/.test(url);
    return route.fulfill({ contentType: "image/png", body: await solidPng(thumb ? 256 : 640, thumb ? 256 : 480, colourOf(index)) });
  });
}

/**
 * 세그먼트 부분 수정 대화상자의 픽스처: 첫 결과의 조각 네 개(사람, 코, 나무, 배경)와 두 계정 연결 응답. 조각 그림은 단색 사각형이라 겹침과 잘림을 보는 용도다.
 * e2e 의 segmentEditFixture 와 같은 모양의 응답이지만 이 스크립트는 TS 를 읽지 못해 필요한 만큼만 옮겨 놓았다.
 */
export async function serveSegmentEdit(page) {
  const frame = { width: 640, height: 480 };
  const shapes = [
    { index: 1, name: "woman", x: 200, y: 60, width: 240, height: 400, areaRatio: 0.25 },
    { index: 2, name: "nose", x: 305, y: 190, width: 30, height: 36, areaRatio: 0.0028 },
    { index: 3, name: "tree", x: 24, y: 170, width: 110, height: 270, areaRatio: 0.07 },
    { index: 4, name: "background", x: 0, y: 0, width: 640, height: 480, areaRatio: 0.7 },
  ];
  const view = { state: "ready", sourceHash: "f".repeat(64), createdAt: "2026-11-13T00:00:00.000Z", frame, source: frame, placementVersion: 1,
    items: shapes.map((shape) => ({ index: shape.index, name: shape.name, width: shape.width, height: shape.height, file: `segments/fake/${shape.index}.png`,
      url: `/generated/segments/fake/${shape.index}.png`, place: { x: shape.x, y: shape.y, method: "exact", score: 1 }, areaRatio: shape.areaRatio })) };
  await page.route("**/generated/segments/**", async (route) => {
    const shape = shapes.find((entry) => entry.index === Number(/\/(\d+)\.png/.exec(route.request().url())?.[1] ?? 0));
    return shape ? route.fulfill({ contentType: "image/png", body: await solidPng(shape.width, shape.height, [128, 132, 140]) }) : route.fulfill({ status: 404 });
  });
  await page.route(/\/api\/oauth\/status$/, (route) => route.fulfill({ json: { status: "ready" } }));
  await page.route(/\/api\/grok\/status$/, (route) => route.fulfill({ json: { status: "ready" } }));
  await page.route(/\/api\/segments\/locate$/, (route) => route.fulfill({ json: view }));
  await page.route(/\/api\/segments(\?.*)?$/, (route) => route.fulfill({ json: view }));
}

/** 노드 화면: 텍스트 입력 → 이미지 생성 둘 → 영상 노드로 이어진 세션. 노드 id 와 연결은 e2e 의 영상 노드 픽스처를 따른다. */
export const NODE_SESSION_ID = "p0-capture-session";
export function nodeSessionFixture() {
  const imageData = (prompt) => ({ provider: "grok", model: "grok-imagine-image-2.0", prompt, status: "empty" });
  const nodes = [
    { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: "등대 위로 지는 해, 천천히 다가가는 카메라" } },
    { id: "a", x: 0, y: 300, data: imageData("a") },
    { id: "b", x: 0, y: 600, data: imageData("b") },
    { id: "vid", x: 420, y: 120, data: { nodeType: "video-generate", prompt: "", videoImageRole: "reference", inputCount: 2 } },
  ];
  const link = (source, target, sourceHandle, targetHandle) => ({ id: `${source}-${targetHandle}`, source, target, data: { sourceHandle, targetHandle } });
  const edges = [link("text", "vid", "prompt-out", "prompt-in"), link("a", "vid", "image-out", "img1"), link("b", "vid", "image-out", "img2")];
  const session = { id: NODE_SESSION_ID, title: "캡처 기준선 세션", graphVersion: 0, createdAt: 1, updatedAt: 1, nodes, edges };
  return { session, nodes, edges };
}
export async function serveNodeSession(page, { plan = true } = {}) {
  const { session, nodes } = nodeSessionFixture();
  await page.addInitScript((id) => { try { localStorage.setItem("imggen2.activeSessionId", id); } catch { void 0; } }, NODE_SESSION_ID);
  await page.route("**/api/sessions**", (route) => {
    if (route.request().method() === "PUT") return route.fulfill({ json: { ok: true, graphVersion: 1 } });
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path === "/api/sessions" ? { sessions: [{ ...session, nodeCount: nodes.length }] } : { session } });
  });
  await page.route("**/api/grok/status", (route) => route.fulfill({ json: { status: "ready", auth: { health: "ok" } } }));
  if (plan) {
    const lane = { provider: "grok", model: "grok-imagine-image-2.0", billing: "subscription" };
    const step = (nodeId, requestId, ordinal) => ({ stepId: `stp_${nodeId}`, ordinal, nodeId, nodeType: "image.generate", requestId, attemptId: `att_${nodeId}`,
      disposition: "run", dependsOn: [], inputsFinal: true, inputHash: "h", estimate: { unit: "images", amount: 1, source: "subscription-image-count" }, lane,
      reuse: { policy: "if-same-input", candidate: null, applied: false }, inputs: [] });
    const dryRunPlan = (requestId) => ({ requestId, mode: "upstream", planHash: "plan-1", unchanged: [], spendCap: null, accounts: [{ account: "grok", ready: true }],
      summary: { run: 2, reuse: 0, unchanged: 0, estimate: { byUnit: { images: 2 }, spend: 2, unavailableSteps: 0 } },
      steps: [step("a", requestId, 0), step("b", `${requestId}.1`, 1)] });
    for (const pattern of ["**/api/runs**", "**/api/generate**"]) {
      await page.route(pattern, (route) => {
        const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
        if (body?.dryRun === true) return route.fulfill({ json: dryRunPlan(String(body.requestId)) });
        return route.abort();
      });
    }
  }
}

/** 프롬프트 라이브러리: 저장된 프롬프트 몇 개. */
export async function servePromptLibrary(page) {
  const prompts = [
    { id: "pr-1", name: "비 오는 골목", text: "비 오는 밤의 좁은 골목, 젖은 아스팔트에 비치는 네온 간판, 35mm 필름 질감", tags: [], isFavorite: true, folderId: null, createdAt: FIXED_NOW - 86_400_000, updatedAt: FIXED_NOW - 86_400_000, usageCount: 3 },
    { id: "pr-2", name: "제품 컷 기본", text: "흰 배경 위의 유리병 제품 사진, 부드러운 스튜디오 조명, 그림자 약하게", tags: [], isFavorite: false, folderId: null, createdAt: FIXED_NOW - 2 * 86_400_000, updatedAt: FIXED_NOW - 2 * 86_400_000, usageCount: 1 },
    { id: "pr-3", name: "", text: "새벽 바다 위를 나는 갈매기 떼", tags: [], isFavorite: false, folderId: null, createdAt: FIXED_NOW - 3 * 86_400_000, updatedAt: FIXED_NOW - 3 * 86_400_000, usageCount: 0 },
  ];
  await page.route(/\/api\/prompts(?:\?.*)?$/, (route) => route.request().method() === "GET"
    ? route.fulfill({ json: { prompts, items: prompts, folders: [], nextCursor: null, total: prompts.length, warnings: [] } }) : route.fallback());
}

/**
 * 프리셋 피드: 프리셋 셋을 서버가 주는 모양으로 낸다(GET /api/presets/feed 와 썸네일). 홈의 프리셋 카드와 프리셋 상세가 이걸로 열린다.
 * ui/e2e/preset-feed.spec.ts 의 fakeFeed 와 같은 모양이고, 쓰기 요청은 없다.
 */
export async function servePresetFeed(page, count = 3) {
  const presets = Array.from({ length: count }, (_, index) => {
    const n = count - index;
    const images = [1, 2, 3, 4].map((k) => `/api/presets/feed/thumb/${String(n).padStart(8, "0")}${String(k).repeat(8)}.webp`);
    return {
      id: `2026-10-0${n}-p${n}`, title: `프리셋 ${n}번 필름 느낌`, family: "필름 느낌", date: `2026-10-0${n}`, slot: "lunch",
      publishedAt: `2026-10-0${n}T03:00:00.000Z`, cover: images[0], images,
      prompt: `35mm 필름으로 찍은 거리 사진 ${n}, 부드러운 빛.\n\n두 번째 문단: 낮은 채도와 작은 입자.`,
      aspect: "4:5", modelLabel: "Test Model", source: { kind: "threads", permalink: `https://www.threads.com/@someone/post/p${n}` },
    };
  });
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="200"><rect width="100%" height="100%" fill="#8aa"/><circle cx="50%" cy="50%" r="48" fill="#fff"/></svg>');
  const feed = { ok: true, status: "ready", feedVersion: "0123456789abcdef", generatedAt: presets[0].publishedAt, total: presets.length, families: [{ family: "필름 느낌", count: presets.length }], presets, nextCursor: null };
  await page.route("**/api/presets/feed?*", (route) => route.fulfill({ json: feed }));
  await page.route("**/api/presets/feed", (route) => route.fulfill({ json: feed }));
  await page.route("**/api/presets/feed/thumb/*", (route) => route.fulfill({ contentType: "image/svg+xml", body: svg }));
}

/**
 * 에이전트(말로 만들기): 저장된 대화 하나(요청 셋과 그림 넷)를 읽기 전용으로 낸다. ui/e2e/_agentFixture.ts 의 TALK 와 같은 모양이다.
 * 쓰기 요청(대화 만들기, 큐 넣기 등)은 전부 끊는다.
 */
export async function serveAgentConversation(page) {
  const drawn = (id, width, height) => ({ id, filename: `${id}-drawn-${width}x${height}.png`, url: `/generated/${id}-drawn-${width}x${height}.png`, prompt: `request ${id}`, createdAt: 1 });
  const images = [drawn("i1", 1024, 1024), drawn("i2", 1024, 1536), drawn("i3", 1024, 1024), drawn("i4", 1024, 1024)];
  const said = (id, role, createdAt, more = {}) => ({ id, role, text: `${role} ${id}`, status: "complete", createdAt, ...more });
  const options = { provider: "oauth", model: "gpt-6-sol", generationStrategy: "auto", variants: 1, maxAutoVariants: 4 };
  const queued = (id, createdAt, resultImageIds) => ({ id, sessionId: "fixture", requestId: `r-${id}`, prompt: id, status: "succeeded", position: 1, resultImageIds, createdAt, startedAt: createdAt + 1, finishedAt: createdAt + 51,
    options, plan: { mode: "single", prompts: [id], requestedVariants: 1, plannedVariants: 1, plannedParallelism: 1, source: "auto-default", reason: "" } });
  const body = {
    allowedTools: [], manifest: null,
    sessions: [{ id: "fixture", title: "패널 검수", imageCount: images.length, compacted: false, webSearchEnabled: false, updatedAt: 1, generationSettings: {} }],
    turnsBySession: { fixture: [said("u1", "user", 100), said("a1", "assistant", 150, { imageIds: ["i1"] }), said("u2", "user", 200), said("a2", "assistant", 250, { imageIds: ["i2"] }), said("u3", "user", 300), said("a3", "assistant", 350, { imageIds: ["i3", "i4"] })] },
    imagesById: Object.fromEntries(images.map((image) => [image.id, image])),
    imageIdsBySession: { fixture: images.map((image) => image.id) },
    selectedSessionId: "fixture", currentImageId: "i1",
    queueBySession: { fixture: [queued("q1", 100, ["i1"]), queued("q2", 200, ["i2"]), queued("q3", 300, ["i3", "i4"])] }, runSummaryBySession: {},
  };
  await page.route("**/api/oauth/status", (route) => route.fulfill({ json: { status: "ready" } }));
  await page.route("**/generated/**", (route) => {
    const size = /drawn-(\d+)x(\d+)/.exec(route.request().url());
    if (!size) return route.fallback();
    return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${size[1]}" height="${size[2]}"><rect width="100%" height="100%" fill="#7a9"/></svg>` });
  });
  await page.route("**/api/agent/queue/**", (route) => route.abort());
  await page.route("**/api/agent/sessions**", (route) => route.request().method() === "GET" ? route.fulfill({ json: body }) : route.abort());
}

/**
 * 서버는 클라이언트당 분당 600건(변경 요청은 120건)까지만 받고 넘으면 429 를 낸다(config.ts API_REQUEST_POLICY).
 * 한 서버에 대상 수십 개를 이어서 찍으면 뒤쪽 화면이 못 뜬다. 컨텍스트의 /api 요청을 세어 두었다가,
 * 다음 대상을 시작하기 전에 지난 60초 안의 요청이 한도의 60%(요청 360, 변경 70)를 넘으면 창이 비기를 기다린다(시간 자체를 기다리는 곳이라 대기가 맞다).
 */
const budgetStamps = new Map(); // 서버 출처별로 컨텍스트가 바뀌어도 같은 기록을 쓴다(서버의 한도는 클라이언트 전체에 걸린다)
export function trackApiBudget(context, origin) {
  if (!budgetStamps.has(origin)) budgetStamps.set(origin, []);
  const stamps = budgetStamps.get(origin); // { at, mutation }
  context.on("request", (request) => {
    if (!request.url().startsWith(`${origin}/api/`)) return;
    stamps.push({ at: Date.now(), mutation: request.method() !== "GET" && request.method() !== "HEAD" });
  });
  const live = () => { const cutoff = Date.now() - 60_000; while (stamps.length && stamps[0].at < cutoff) stamps.shift(); return stamps; };
  return {
    count: () => live().length,
    async waitForRoom({ requests = 360, mutations = 70 } = {}) {
      for (;;) {
        const now = live();
        if (now.length <= requests && now.filter((s) => s.mutation).length <= mutations) return;
        await new Promise((r) => setTimeout(r, 1000));
      }
    },
  };
}
