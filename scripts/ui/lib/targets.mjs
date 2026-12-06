// 캡처와 키보드 탐침이 함께 쓰는 대상 목록. 화면 11개(사진 편집은 고르기와 편집기 둘, 노드는 고르기 전과 뒤 둘), 대화상자 6개, 폰 시트 2개.
// 대상마다 prepare(page)가 goto 전에 픽스처를 걸고, open(page)가 goto 뒤에 대화상자·시트를 연다.
// 새 대상을 더하거나 열기 방법이 바뀌면 이 파일만 고치면 된다. id 는 파일 이름에 들어가므로 바꾸지 않는다.
/* global document, getComputedStyle, requestAnimationFrame -- 이 파일의 page.evaluate 콜백은 브라우저 안에서 돈다 */
import { refuseGenerations, serveAgentConversation, serveLibraryResults, serveNodeSession, servePresetFeed, servePromptLibrary, serveSegmentEdit, settle, solidPng } from "./harness.mjs";

/**
 * 에이전트 대화는 이미지가 로드된 뒤 맨 아래로 자동 스크롤되는데 그 시점이 실행마다 달라, 두 번 찍으면 스크롤 위치가 다른 장이 나왔다.
 * 위치를 직접 고정한다: 대화 안의 스크롤 영역을 전부 맨 아래로 내린다.
 */
async function scrollChatToEnd(page) {
  for (let pass = 0; pass < 3; pass += 1) {
    await page.evaluate(async () => {
      for (const el of document.querySelectorAll(".agent-chat *")) if (el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== "visible") el.scrollTop = el.scrollHeight;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
  }
}

/** 화면 10개: 해시로 들어가는 화면. 데이터가 있어야 의미가 있는 화면(노드, 라이브러리, 사진 편집)은 픽스처를 건다. */
export const SCREENS = [
  { id: "home", hash: "#home", ready: ".home-workspace" },
  { id: "create", hash: "#create", ready: ".create-workspace" },
  { id: "node", hash: "#node", ready: ".node-canvas .react-flow__node", prepare: async (page) => { await serveNodeSession(page); } },
  // 노드를 하나 고른 화면(툴박스 ②가 더했다): node 와 같은 픽스처에서 첫 이미지 노드의 id 단추를 눌러 선택 툴박스를 띄운다.
  {
    id: "node-selected", hash: "#node", ready: ".node-canvas .react-flow__node", prepare: async (page) => { await serveNodeSession(page); },
    after: async (page) => {
      await page.locator(".image-node__id").first().click();
      await page.locator(".node-selection-toolbox").waitFor({ state: "visible" });
      await settle(page);
    },
  },
  { id: "agent", hash: "#agent", ready: ".agent-chat", after: scrollChatToEnd, prepare: async (page) => { await serveAgentConversation(page); } },
  { id: "library", hash: "#library", ready: ".library", prepare: async (page) => { await serveLibraryResults(page, 12, 4); } },
  { id: "asset-gen", hash: "#asset-gen", ready: ".assetgen-results" },
  { id: "photo-edit", hash: "#photo-edit", ready: ".photo-edit", prepare: async (page) => { await serveLibraryResults(page, 6, 0); } },
  // 사진 편집기(B8이 머리를 ToolHeader 한 줄 더한 두 줄로 바꾸고 보정 표시를 Notice로 옮겼다): 고르기 화면에서 첫 사진을 연 뒤를 찍는다.
  {
    id: "photo-edit-editor", hash: "#photo-edit", ready: ".photo-edit", prepare: async (page) => { await serveLibraryResults(page, 6, 0); },
    after: async (page) => {
      await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
      await page.locator('[data-photo-edit-step="editor"]').waitFor({ state: "visible" });
      await settle(page);
    },
  },
  { id: "styles", hash: "#styles", ready: ".styles-studio" },
  { id: "settings", hash: "#settings", ready: ".settings-workspace" },
];

const dialogOf = (page, name) => page.getByRole("dialog", name ? { name } : undefined);

/** 폰 너비(<=480)에서는 하단 바와 모바일 앱바가 대신 나온다. */
export const isPhone = (size) => size.width <= 480;

/**
 * 만들기 화면의 입력 폼을 연다. 폰(<=800)에서는 폼이 '프롬프트 고치기' 바가 여는 시트 안에 있고, 결과가 없는 첫 실행에서는 모델·프롬프트·첨부·생성 말고는
 * '더 보기' 접힘 안에 있다(B3b). 프롬프트 라이브러리와 파일 입력 같은 부품을 쓰는 대상이 이걸 먼저 부른다.
 */
async function openCreateForm(page) {
  const bar = page.getByTestId("create-bar");
  if (await bar.count()) {
    await bar.getByRole("button").click();
    await page.locator('[data-testid="create-prompt-sheet"]').waitFor({ state: "visible" });
  }
  const more = page.getByRole("button", { name: "더 보기", exact: true });
  if (await more.count() && (await more.first().getAttribute("aria-expanded")) === "false") await more.first().click();
}

/** 대화상자 6개. open 이 끝났을 때 대화상자가 보여야 한다. */
export const DIALOGS = [
  {
    // 세그먼트 부분 수정(B8이 ui/Modal과 고정 높이로 옮겼다): 홈의 최근 결과로 결과 화면에 들어가 조각 패널의 '부분 수정'으로 연다.
    id: "SegmentEdit", hash: "#home", screenReady: ".home-workspace",
    prepare: async (page) => { await serveLibraryResults(page, 2, 0); await serveSegmentEdit(page); },
    open: async (page) => {
      await page.getByRole("button", { name: "최근 결과 열기: 라이브러리 결과 0", exact: true }).click({ position: { x: 4, y: 4 } });
      const panel = page.locator(".segments-panel");
      await panel.waitFor({ state: "visible" });
      const unfold = panel.getByRole("button", { name: "세그먼트 펼치기", exact: true });
      if (await unfold.count()) await unfold.click();
      await panel.getByRole("button", { name: "부분 수정", exact: true }).click();
      await dialogOf(page, "부분 수정").waitFor({ state: "visible" });
      await page.locator(".segment-edit__body[aria-busy=false]").waitFor({ state: "visible" });
    },
    ready: (page) => dialogOf(page, "부분 수정"),
  },
  {
    id: "WorkSettings", hash: "#settings", screenReady: ".settings-workspace",
    open: async (page) => {
      await page.getByRole("button", { name: "작업 기본 설정 열기", exact: true }).click();
      await dialogOf(page, "작업 기본 설정").waitFor({ state: "visible" });
    },
    ready: (page) => dialogOf(page, "작업 기본 설정"),
  },
  {
    id: "RunPlan", hash: "#node", screenReady: ".node-canvas .react-flow__node",
    prepare: async (page) => { await serveNodeSession(page); },
    open: async (page) => {
      await page.getByTestId("video-node-run").click();
      await page.locator(".run-plan").waitFor({ state: "visible" });
    },
    ready: (page) => page.locator(".run-plan"),
  },
  {
    id: "MetadataRestore", hash: "#create", screenReady: ".create-workspace",
    prepare: async (page) => {
      await refuseGenerations(page);
      await page.route("**/api/metadata/read", (route) => route.fulfill({ json: {
        source: "xmp",
        metadata: { userPrompt: "비 오는 밤의 좁은 골목, 젖은 아스팔트에 비치는 네온 간판", size: "1024x1024", quality: "high", model: "gpt-6-luna" },
      } }));
    },
    open: async (page) => {
      const png = await solidPng(320, 240, [90, 120, 150]);
      await openCreateForm(page);
      await page.locator('input[type="file"]').first().setInputFiles({ name: "metadata-fixture.png", mimeType: "image/png", buffer: png });
      await page.locator(".metadata-restore").waitFor({ state: "visible" });
    },
    ready: (page) => page.locator(".metadata-restore"),
  },
  {
    id: "PromptDetail", hash: "#create", screenReady: ".create-workspace",
    prepare: async (page) => { await servePromptLibrary(page); },
    open: async (page) => {
      await openCreateForm(page);
      await page.locator("summary", { hasText: "프롬프트 라이브러리" }).first().click();
      await page.locator(".prompt-library-row").first().click();
      await page.locator(".prompt-detail-modal, [role=dialog]").last().waitFor({ state: "visible" });
    },
    ready: (page) => page.locator("[role=dialog]").last(),
  },
  {
    // 프리셋 상세: 폰에서는 시트, 데스크톱에서는 서랍으로 열린다(둘 다 role=dialog).
    id: "PresetDetail", hash: "#home", screenReady: ".home-workspace",
    prepare: async (page) => { await servePresetFeed(page); },
    open: async (page) => {
      await page.locator(".home-preset--feed").first().click();
      await page.getByRole("dialog").first().waitFor({ state: "visible" });
      await page.locator(".preset-detail__images img").first().waitFor({ state: "visible" });
    },
    ready: (page) => page.getByRole("dialog").first(),
  },
];

/** 폰 시트 2개. 폰 크기에서만 의미가 있다. */
export const SHEETS = [
  {
    id: "NavRailMoreSheet", hash: "#home", screenReady: ".home-workspace", phoneOnly: true,
    open: async (page) => {
      await page.locator(".nav-rail").getByRole("button", { name: /^더보기/ }).click();
      await page.locator('[data-testid="nav-more-sheet"]').waitFor({ state: "visible" });
    },
    ready: (page) => page.locator('[data-testid="nav-more-sheet"]'),
  },
  {
    // 폰 만들기: 입력은 화면 아래 '프롬프트 고치기' 바가 여는 시트에 있다(B3b).
    id: "PromptSheet", hash: "#create", screenReady: ".create-workspace", phoneOnly: true,
    open: async (page) => {
      await page.getByTestId("create-bar").getByRole("button").click();
      await page.locator('[data-testid="create-prompt-sheet"]').waitFor({ state: "visible" });
    },
    ready: (page) => page.locator('[data-testid="create-prompt-sheet"]'),
  },
];

export const ALL_TARGETS = [
  ...SCREENS.map((t) => ({ kind: "screen", ...t })),
  ...DIALOGS.map((t) => ({ kind: "dialog", ...t })),
  ...SHEETS.map((t) => ({ kind: "sheet", ...t })),
];

/** 대상의 화면이 그려질 때까지 기다린다: 앱 루트(.app)가 보이고, 그 화면의 루트 요소가 보일 때까지. 로그인·연결 중 화면은 .app 이 아니다. */
export async function waitForScreen(page, target) {
  await page.locator(".app").waitFor({ state: "visible", timeout: 30_000 });
  const selector = target.screenReady ?? (typeof target.ready === "string" ? target.ready : null);
  if (selector) await page.locator(selector).first().waitFor({ state: "visible", timeout: 30_000 });
  if (target.after) { await settle(page); await target.after(page); } // 이미지가 자리를 잡은 뒤에 위치를 고정한다
}
/** 열린 대화상자·시트가 보일 때까지. 화면 대상은 이미 waitForScreen 으로 끝났다. */
export async function waitForOpened(page, target) {
  if (target.open && typeof target.ready === "function") await target.ready(page).waitFor({ state: "visible", timeout: 10_000 });
}
