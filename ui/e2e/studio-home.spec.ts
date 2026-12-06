import { test, expect, type Page } from "@playwright/test";
import { serveLibraryResults } from "./libraryFixture";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { serveImageAccounts } from "./fixtures/flow";
import { E2E_ORIGIN } from "./_origin";

/**
 * What the home screen, and the first steps out of it, must never send. A run starts with POST /api/runs (and a hold's
 * "generate anew" is one too); the only POST under /api/runs allowed here is a reconcile, which reads the ledger.
 */
const NO_SUBMIT = /\/(?:generate|edit|login)(?:$|[/?])|\/api\/runs(?!\/[^/]+\/reconcile(?:$|\?))(?:$|[/?])/;

/** The work defaults dialog opens from the rail's settings, in the providers section, and returns to the settings page. */
async function openWorkDefaults(page: Page): Promise<void> {
  await page.locator(".nav-rail").getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("button", { name: "작업 기본 설정 열기", exact: true }).click();
}
async function backToCreate(page: Page): Promise<void> {
  await page.locator(".nav-rail").getByRole("button", { name: "만들기", exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  // Never connect to providers, and use fresh browser preferences for each test.
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== E2E_ORIGIN) return route.abort();
    return route.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  const health = await page.request.get("/api/health");
  expect((await health.json()).offlinePreview).toBe(true);
});

// This server has no preset feed, so home's style section says there is nothing yet; the feed's cards are in preset-feed.spec.ts.
test("with no feed, home lists no style, and leaving for home and back keeps the draft without generation", async ({ page }) => {
  const generationRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && NO_SUBMIT.test(request.url())) generationRequests.push(request.url());
  });
  await page.goto("/#home");
  const styles = page.locator(".home-presets");
  await expect(styles.locator("[role=status]")).toBeVisible();
  await expect(styles).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".home-preset")).toHaveCount(0);
  await expect(styles.locator(".home-presets__more")).toHaveCount(0);
  await page.getByTestId("home-card-create").click();
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "classic");
  const prompt = page.getByRole("textbox", { name: /원하는 이미지를 설명/ });
  await prompt.fill("작업 중인 이미지 프롬프트");
  await page.getByRole("button", { name: "홈", exact: true }).click();
  await page.getByTestId("home-card-create").click();
  await expect(page).toHaveURL(/#create$/);
  await expect(prompt).toHaveValue("작업 중인 이미지 프롬프트");
  expect(generationRequests).toEqual([]);
});

test("the existing node/library/settings navigation remains reachable from home", async ({ page }) => {
  await page.goto("/#home");
  await page.locator('.nav-rail').getByRole("button", { name: "워크플로", exact: true }).click();
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "node");
  await expect(page.getByRole("heading", { name: "워크플로" })).toBeVisible();
  await expect(page.getByRole("button", { name: "멀티컷 계획", exact: true })).toHaveCount(0);
  // Every screen sits on the rail itself; the library has two tabs (results and trash), and the shelf tab is retired.
  await expect(page.locator('.nav-rail details')).toHaveCount(0);
  await page.locator('.nav-rail').getByRole("button", { name: "라이브러리", exact: true }).click();
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "library");
  await expect(page).toHaveURL(/#library$/);
  // The kit's tab holds its label twice (one hidden), so the names are read as accessible names.
  const libraryTabs = page.getByRole("tablist", { name: "라이브러리 구역" }).getByRole("tab");
  await expect(libraryTabs).toHaveCount(2);
  await expect(libraryTabs.nth(0)).toHaveAccessibleName("생성 결과");
  await expect(libraryTabs.nth(1)).toHaveAccessibleName("휴지통");
  await expect(page.getByRole("tab", { name: "보관함", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "홈", exact: true }).click();
  await expect(page.getByRole("button", { name: "작업 설정", exact: true })).toHaveCount(0);
  await openWorkDefaults(page);
  await expect(page).toHaveURL(/#work-settings$/);
  await expect(page.getByRole("dialog", { name: "작업 기본 설정" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/#settings$/);
  await expect(page.locator(".settings-workspace")).toBeVisible();
});

test("node retry is user initiated with targets, settings, unconfirmed cost and preserved prior output", async ({ page }) => {
  const session = { id: 'consent-fixture', title: 'Consent fixture', createdAt: 1, updatedAt: 1, graphVersion: 0,
    nodes: [{ id: 'source', x: 200, y: 150, data: { prompt: 'Editable source prompt', provider: 'oauth', model: 'gpt-6.1-sol',
      size: '1024x1024', status: 'ready', serverNodeId: 'old-result', imageUrl: '/generated/old-result.png' } }], edges: [] };
  await page.addInitScript(() => localStorage.setItem('imggen2.activeSessionId', 'consent-fixture'));
  await page.route('**/api/sessions**', route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    // "To a new workflow" makes a session of its own: the server answers a new id for each one.
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/sessions') {
      return route.fulfill({ status: 201, json: { session: { ...session, id: `flow-session-new-${++session.graphVersion}`, title: 'New fixture session' } } });
    }
    if (request.method() === 'PUT') return route.fulfill({ json: { ok: true, graphVersion: ++session.graphVersion } });
    return route.fulfill({ json: path === '/api/sessions' ? { sessions: [{ ...session, nodeCount: 1 }] } : { session } });
  });
  await page.route('**/generated/old-result.png', route => route.fulfill({ contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVlsAAAAASUVORK5CYII=', 'base64') }));
  const requests: Array<{ requestId: string; mode: string; targets: string[]; settings: Record<string, unknown> }> = [];
  await page.route('**/api/runs', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 500, json: { error: { code: 'FAKE_FAILURE', message: 'fixture failure' } } });
  });
  await page.goto('/#node');
  const node = page.locator('.image-node');
  await expect(node).toHaveCount(1);
  await expect(page.getByRole('button', { name: '멀티컷 계획', exact: true })).toHaveCount(0);
  const retry = node.getByRole('button', { name: '현재 노드 이미지를 제자리에서 다시 생성', exact: true });
  const plan = page.getByRole('dialog', { name: '이렇게 실행합니다' });
  await retry.click();
  await expect(plan).toContainText('실행 대상 1개');
  await expect(plan).toContainText('oauth · gpt-6.1-sol · 1024x1024');
  await expect(plan).toContainText('Editable source prompt');
  await expect(plan).toContainText('예상 비용: 미확인');
  await plan.getByRole('button', { name: '취소', exact: true }).click();
  await expect(plan).toBeHidden();
  expect(requests, 'nothing is sent until the user says yes').toHaveLength(0);
  await retry.click();
  await plan.getByRole('button', { name: /^실행/ }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toMatchObject({ mode: 'node', targets: ['source'], settings: { provider: 'oauth', model: 'gpt-6.1-sol', size: '1024x1024' } });
  await expect(node.locator('.image-node__retry')).toBeVisible();
  await expect(node.locator('img').first()).toHaveAttribute('src', /old-result\.png/);
  await node.locator('.image-node__retry').click();
  await plan.getByRole('button', { name: /^실행/ }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[0].requestId).not.toBe(requests[1].requestId);
  await expect(node.locator('.image-node__retry')).toBeVisible();
  await expect(node.locator('img').first()).toHaveAttribute('src', /old-result\.png/);
  await page.screenshot({ path: 'output/user-execution/node-retry.png' });
});

/** One saved result in the library and an empty session; any POST that would start a generation is refused and recorded. */
async function serveLibraryResult(page: Page): Promise<string[]> {
  const fixturePng = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#d9e9e4'; context.fillRect(0, 0, 320, 240);
    context.fillStyle = '#31584b'; context.font = '20px sans-serif'; context.fillText('ORIGINAL RESULT', 60, 125);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const result = { filename: 'flow-original.png', url: '/generated/flow-original.png', prompt: 'Final used prompt',
    userPrompt: 'Editable original input', composerPrompt: 'Original composer', provider: 'api', model: 'gpt-5.4', size: '1024x1024', createdAt: 1 };
  await page.route('**/api/history?*', route => route.fulfill({ json: { items: [result] } }));
  await page.route('**/generated/flow-original.png', route => route.fulfill({ contentType: 'image/png',
    body: Buffer.from(fixturePng, 'base64') }));
  const session = { id: 'flow-session', title: 'Flow fixture', createdAt: 1, updatedAt: 1, graphVersion: 0, nodes: [], edges: [] };
  await page.addInitScript(() => localStorage.setItem('imggen2.activeSessionId', 'flow-session'));
  await page.route('**/api/sessions**', route => {
    const request = route.request();
    // "To a new workflow" makes a session of its own: the server answers a new id for each one.
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/sessions') {
      return route.fulfill({ status: 201, json: { session: { ...session, id: `flow-session-new-${++session.graphVersion}`, title: 'New fixture session' } } });
    }
    if (request.method() === 'PUT') return route.fulfill({ json: { ok: true, graphVersion: ++session.graphVersion } });
    return route.fulfill({ json: new URL(request.url()).pathname === '/api/sessions' ? { sessions: [{ ...session, nodeCount: 0 }] } : { session } });
  });
  const generations: string[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    if (request.method() === 'POST' && /\/(generate|edit|mpw\/prepare)(?:$|[/?])/.test(request.url())) {
      generations.push(request.url()); return route.fulfill({ status: 400, json: { error: 'Unexpected generation' } });
    }
    return route.fallback();
  });
  return generations;
}

test('library result opens the existing editor and node input without starting generation', async ({ page }) => {
  const generations = await serveLibraryResult(page);
  await page.goto('/#create');
  const composer = page.getByRole('textbox', { name: /원하는 이미지를 설명/ });
  await composer.fill('Keep my current draft');
  await page.getByRole('button', { name: '라이브러리 열기', exact: true }).first().click();
  const tile = page.locator('.gallery__tile-wrap').filter({ has: page.locator('img[src*="flow-original.png"]') }).first();
  await expect(tile).toBeVisible();
  await expect(tile.locator('.gallery__tile')).toHaveAttribute('title', 'Final used prompt');
  await tile.hover();
  // A library tile's "edit" is the photo editor, on exactly that result.
  await tile.getByRole('button', { name: '편집', exact: true }).click();
  await expect(page.locator('.app')).toHaveAttribute('data-ui-mode', 'photo-edit');
  await expect(page.locator('.photo-edit-stage__img')).toHaveAttribute('src', /flow-original\.png/);
  await page.screenshot({ path: 'output/result-flow/library-editor.png' });
  await page.locator('.nav-rail').getByRole('button', { name: '만들기', exact: true }).click();
  await expect(composer).toHaveValue('Keep my current draft');
  await page.locator('.result-actions').getByRole('button', { name: '더보기', exact: true }).click();
  await page.getByRole('menuitem', { name: '새 워크플로로', exact: true }).click();
  await expect(page.locator('.app')).toHaveAttribute('data-ui-mode', 'node');
  await expect(page.locator('.image-node img').first()).toHaveAttribute('src', /flow-original\.png/);
  await expect(page.locator('.image-node textarea')).toHaveValue('Editable original input');
  expect(generations).toEqual([]);
  await page.screenshot({ path: 'output/result-flow/library-node.png' });
});

const NO_KEYS = { gemini: { configured: false }, vertex: { configured: false } };

test("home asks for an account above the start card, says why in one line, and points at no plan that is not there", async ({ page }) => {
  // The key list answers (no key), so "no account" is an answer and not a failed read (a failed read is the next test).
  await page.route("**/api/keys/status", (route) => route.fulfill({ json: NO_KEYS }));
  await page.goto("/#home");
  const connect = page.locator(".home-connect");
  const start = page.getByTestId("home-card-create");
  await expect(connect).toBeVisible();
  // An account is the first step: the strip precedes the start card.
  await expect(connect).toHaveText(/계정 필요/);
  expect((await connect.boundingBox())!.y).toBeLessThan((await start.boundingBox())!.y);
  await expect(connect.locator(".home-connect__reason"), "why, in one line").toContainText("사용 한도로 이미지를 만들어요");
  // The offline preview answers no credit plan, so nothing on the strip points at one.
  await expect(connect.getByRole("button", { name: "크레딧 플랜", exact: true })).toHaveCount(0);
  await expect(connect).not.toContainText("크레딧 플랜");
});

test("a server that cannot read the key list: the card and the phone's chip both say 'could not check', and checking again asks the server again", async ({ page }) => {
  let keyReads = 0;
  await page.route("**/api/keys/status", (route) => { keyReads += 1; return route.fulfill({ status: 500, json: { error: "down" } }); });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/#home");
  const card = page.locator(".home-connect");
  await expect(card).toContainText("확인 못 함");
  await expect(card.getByRole("button", { name: "계정 연결" })).toHaveCount(0);
  const chip = page.getByTestId("phone-account-chip");
  await expect(chip).toContainText("확인 못 함");
  expect(await page.locator(".page-header").getByTestId("phone-account-chip").count(), "the chip sits in the home head, not in the floating tray").toBe(1);
  await expect(page.getByTestId("shell-tray").getByTestId("phone-account-chip")).toHaveCount(0);
  expect((await chip.locator(".shell-chip__press").first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const before = keyReads;
  await card.getByRole("button", { name: "다시 확인" }).click();
  await expect.poll(() => keyReads).toBeGreaterThan(before);
});

test("home leads with four cards, editing needs no account, the balance is a button into the credit block, and asset generation is a link", async ({ page }) => {
  await page.route("**/api/keys/status", (route) => route.fulfill({ json: NO_KEYS }));
  await page.route("**/api/oauth/status", (route) => route.fulfill({ json: { status: "ready" } }));
  // The answer names its account (without one the credit read is "signed out", for the rail and the phone chip as for this card).
  await page.route("**/api/credit-plan", (route) => route.fulfill({ json: { state: "ready", accountId: "acct-1", view: {
    enrollment: null, plans: [], addons: [], balance: { available: 120, held: 0, spent: 0, expired: 0, granted: 120, nextExpiry: null },
    nextExpiring: null, everGranted: true, paymentPageUrl: "https://pay.example.test/account/plan",
  } } }));
  await page.goto("/#home");
  const cards = page.getByTestId(/^home-card-/);
  await expect(cards).toHaveCount(4);
  await expect(page.getByTestId("home-card-edit")).toContainText("계정 불필요");
  await expect(page.getByTestId("home-card-create")).toHaveClass(/is-primary/);
  await expect(page.locator(".is-primary")).toHaveCount(1);
  await page.getByRole("button", { name: "에셋 생성", exact: true }).click();
  await expect(page).toHaveURL(/#asset-gen$/);
  await page.goto("/#home");
  // The rail holds a balance item of the same name; this is the card's button.
  const balance = page.locator(".home-account-balance");
  await expect(balance).toBeVisible();
  // The form language (V2): an astryx button, 32px high, the control corner.
  expect(await balance.evaluate((node) => ({ height: Math.round(node.getBoundingClientRect().height), radius: Math.round(Number.parseFloat(getComputedStyle(node).borderTopLeftRadius)) }))).toEqual({ height: 32, radius: 10 });
  await balance.click();
  await expect(page).toHaveURL(/#settings$/);
  await expect(page.locator("#settings-account-plan")).toBeFocused();
  await page.goto("/#home");
  await page.getByTestId("home-card-styles").click();
  await expect(page).toHaveURL(/#styles$/);
  await page.goto("/#home");
  await page.getByTestId("home-card-edit").click();
  await expect(page).toHaveURL(/#photo-edit$/);
  await page.goto("/#home");
  await page.getByTestId("home-card-agent").click();
  await expect(page).toHaveURL(/#agent$/);
});

test("create: the generate button is off with its reason in words until there is a prompt and an account, and the empty results say where they will show", async ({ page }) => {
  let oauth = "ready";
  // Grok and the keys answer "not signed in" (the offline preview cannot read them, which the form would call "could not check"); ChatGPT is the one that changes, registered last so it is asked first.
  await serveImageAccounts(page, "none");
  await page.route("**/api/oauth/status", (route) => route.fulfill({ json: { status: oauth } }));
  // The offline preview answers no capability list (503), and an unknown billing never holds the button. The list the server
  // builds says the GPT models bill the user's own account, which is what makes a missing account hold it.
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(5) }));
  const sent: unknown[] = [];
  await page.route("**/api/generate", (route) => { sent.push(route.request().postData()); return route.fulfill({ status: 400, json: { error: "fixture stop" } }); });
  await page.goto("/#create");
  await expect(page.locator(".create-empty")).toContainText("결과가 여기에 나와요");
  const button = page.locator(".generate-btn");
  const reason = page.locator("#generate-reason");
  await expect(button).toBeDisabled();
  await expect(reason).toHaveText("프롬프트를 입력하세요.");
  await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill("a red apple on a table");
  await expect(button).toBeEnabled();
  await expect(reason).toHaveCount(0);
  // The Codex account answers that a login is needed: the GPT model cannot run, and the line says what to do.
  oauth = "auth_required";
  await page.reload();
  await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill("a red apple on a table");
  // Where the account is what pays and none is connected, the generate slot holds the one step that frees it, with the line that says why.
  await expect(button).toHaveText("계정 연결");
  await expect(reason).toHaveText("먼저 계정을 연결하세요");
  await button.click();
  await expect(page.locator(".settings-workspace")).toBeVisible();
  expect(sent).toEqual([]);
});

test("home fits desktop and narrow layouts with visible keyboard focus", async ({ page }, testInfo) => {
  await page.goto("/#home");
  await expect(page.getByRole("heading", { name: "홈", level: 1 })).toBeVisible();
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(page.getByTestId("home-card-create")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const header = await page.locator(".page-header").boundingBox();
    expect(header!.x + header!.width).toBeLessThanOrEqual(width);
    if (width <= 768) expect((await page.locator(".home-workspace").boundingBox())!.x).toBe(0);
    await page.screenshot({ path: testInfo.outputPath(`home-${width}.png`) });
  }
  // The card's press target is the button inside it (ClickableCard), so that is what takes the keyboard.
  const start = page.getByRole("button", { name: "새로 만들기", exact: true });
  await start.focus();
  await expect(start).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#create$/);
});

test("home recent result opens the saved original with keyboard and preserves composer draft", async ({ page }, testInfo) => {
  const original = { filename: "recent-original.png", url: "/generated/recent-original.png", prompt: "저장된 결과",
    userPrompt: "저장된 결과", model: "gpt-6-luna", provider: "oauth", size: "1024x1024", createdAt: Date.now() };
  await page.route("**/api/history?*", route => route.fulfill({ json: { items: [
    { ...original, filename: "hidden-edit.png", url: "/generated/hidden-edit.png", canvasVersion: true }, original,
  ] } }));
  await page.route("**/generated/*.png", route => route.fulfill({ contentType: "image/png",
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVlsAAAAASUVORK5CYII=", "base64") }));
  const generations: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && NO_SUBMIT.test(request.url())) generations.push(request.url());
  });
  await page.goto("/#create");
  const prompt = page.getByRole("textbox", { name: /원하는 이미지를 설명/ });
  await prompt.fill("아직 작성 중인 초안");
  await page.getByRole("button", { name: "홈", exact: true }).click();
  const recent = page.getByRole("button", { name: "최근 결과 열기: 저장된 결과", exact: true });
  await expect(recent).toHaveCount(1);
  await page.keyboard.press("Tab");
  await recent.focus();
  expect(await recent.evaluate(button => getComputedStyle(button).outlineStyle)).toBe("solid");
  await page.screenshot({ path: testInfo.outputPath("home-recent-keyboard.png") });
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#create$/);
  await expect(prompt).toHaveValue("아직 작성 중인 초안");
  await expect(page.locator(".result-meta").first()).toContainText("요청 크기");
  await expect(page.locator(".canvas img").first()).toHaveAttribute("src", /recent-original\.png/);
  expect(await page.evaluate(() => localStorage.getItem("imggen2.selectedFilename"))).toBe("recent-original.png");
  expect(generations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("home-recent-open.png") });
});

/** One saved result the server holds, so the studio restores it at launch (history[0]) without the user picking it. */
async function serveRestoredResult(page: Page): Promise<void> {
  const saved = { filename: "restored-original.png", url: "/generated/restored-original.png", prompt: "복원된 결과",
    userPrompt: "복원된 결과", model: "gpt-6-luna", provider: "oauth", size: "1024x1024", createdAt: Date.now() };
  await page.route("**/api/history?*", route => route.fulfill({ json: { items: [saved] } }));
  await page.route("**/generated/*.png", route => route.fulfill({ contentType: "image/png",
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVlsAAAAASUVORK5CYII=", "base64") }));
}
/** The create screen shows its fallback (the styles section, empty on this server), no result and no result actions. */
async function expectNoResultShown(page: Page): Promise<void> {
  await expect(page.locator(".history-thumb img").first()).toBeVisible();
  await expect(page.locator(".create-workspace__stage .home-presets")).toBeVisible();
  await expect(page.locator(".canvas img")).toHaveCount(0);
  await expect(page.locator(".result-actions")).toHaveCount(0);
  // The history strip under it draws neither the result chain nor a highlighted thumbnail for the hidden result.
  await expect(page.locator(".history-strip__chain")).toHaveCount(0);
  await expect(page.locator(".history-thumb.active")).toHaveCount(0);
}

test("a reload does not bring the last saved result back into the create screen", async ({ page }) => {
  await serveRestoredResult(page);
  await page.goto("/#create");
  await expectNoResultShown(page);
  await page.reload();
  await expectNoResultShown(page);
});

test("after a reload, starting a generation does not bring the restored result back", async ({ page }) => {
  await serveRestoredResult(page);
  // Hold the request so the generation stays in flight: the create screen then draws its result area.
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.addInitScript(() => localStorage.setItem("imggen2.mpw.settings.v1",
    JSON.stringify({ enabled: false, engine: "codex", models: { codex: "fake-codex", claude: "fake-claude" } })));
  const generations: string[] = [];
  await page.route("**/api/generate", async route => {
    generations.push(route.request().url());
    await held;
    await route.fulfill({ status: 400, json: { error: "Synthetic generation stop: no model called" } });
  });
  await page.goto("/#create");
  await expectNoResultShown(page);
  await page.reload();
  await expect(page.locator(".history-thumb img").first()).toBeVisible();
  await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill("새로고침 뒤 만드는 이미지");
  await page.getByRole("combobox", { name: "개수", exact: true }).selectOption("2");
  await page.locator(".generate-btn").click();
  await expect.poll(() => generations.length).toBe(1);
  await expect(page.locator(".canvas .progress-bar.active")).toBeAttached();
  await expect(page.locator(".canvas img")).toHaveCount(0);
  await expect(page.locator(".result-actions")).toHaveCount(0);
  release();
});

test("a result picked from the home recent row shows in the create screen, and a reload hides it again", async ({ page }) => {
  await serveRestoredResult(page);
  await page.goto("/#home");
  await page.getByRole("button", { name: "최근 결과 열기: 복원된 결과", exact: true }).click();
  await expect(page).toHaveURL(/#create$/);
  await expect(page.locator(".canvas img").first()).toHaveAttribute("src", /restored-original\.png/);
  await expect(page.locator(".result-actions").first()).toBeVisible();
  await expect(page.locator(".history-thumb.active")).toHaveCount(1);
  await page.reload();
  await expectNoResultShown(page);
});


/**
 * The work defaults dialog takes the MPW reasoning model from a list the connected account serves, so these tests connect a fake
 * Codex account whose list holds every model they pick. The dialog's image model and MPW model are both selects.
 */
const MPW_MODELS = ["fake-codex", "discard-me", "not-saved", "offline-text-default", "initial-offline-default"];
const MPW_MODEL = "프롬프트 다듬기 모델";
async function connectFakeMpwAccount(page: Page): Promise<void> {
  await page.route("**/api/mpw/status", route => route.fulfill({ json: {
    connected: { codex: true, claude: false, grok: false }, defaults: { codex: "fake-codex" }, models: { codex: MPW_MODELS }, offline: true } }));
}
const settingOf = (page: Page, key: string) => page.evaluate((name) => localStorage.getItem(name), key);

test("starting from home goes straight to create; the work defaults open from the settings and can be canceled and backed out", async ({ page }, testInfo) => {
  await connectFakeMpwAccount(page);
  await page.goto("/#home");
  await page.evaluate(() => localStorage.removeItem("imggen2.workSettingsSeen.v1"));
  const dialog = page.getByRole("dialog", { name: "작업 기본 설정" });
  const before = await settingOf(page, "imggen2.mpw.settings.v1");
  // The first-create confirmation is the plan dialog's now (flow-first-run.spec.ts): nothing stands in front of the form.
  await page.getByTestId("home-card-create").click();
  await expect(page).toHaveURL(/#create$/);
  await expect(dialog).toHaveCount(0);
  expect(await settingOf(page, "imggen2.workSettingsSeen.v1")).toBeNull();
  await openWorkDefaults(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox", { name: MPW_MODEL }).selectOption("discard-me");
  await page.screenshot({ path: testInfo.outputPath("initial-work-settings.png") });
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/#settings$/);
  expect(await settingOf(page, "imggen2.mpw.settings.v1")).toBe(before);
  expect(await settingOf(page, "imggen2.workSettingsSeen.v1")).toBeNull();
  await page.getByRole("button", { name: "작업 기본 설정 열기", exact: true }).click();
  await expect(dialog.getByRole("combobox", { name: MPW_MODEL })).not.toHaveValue("discard-me");
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/#settings$/);
  expect(await settingOf(page, "imggen2.workSettingsSeen.v1")).toBeNull();
});

test("work defaults from settings save and reopen using existing preferences while keeping the draft", async ({ page }, testInfo) => {
  await connectFakeMpwAccount(page);
  const writes: string[] = [];
  page.on("request", request => { if (request.method() === "POST" && /\/(generate|edit|login|mpw\/prepare)(?:$|[/?])/.test(request.url())) writes.push(request.url()); });
  await page.goto("/#create");
  const prompt = page.getByRole("textbox", { name: /원하는 이미지를 설명/ });
  await prompt.fill("보존할 작업 초안");
  const dialog = page.getByRole("dialog", { name: "작업 기본 설정" });
  const mpwModel = dialog.getByRole("combobox", { name: MPW_MODEL });
  await openWorkDefaults(page);
  await mpwModel.selectOption("not-saved");
  await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog", { name: "설정 변경을 버릴까요?" });
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "계속 편집", exact: true }).click();
  await expect(mpwModel).toHaveValue("codex:not-saved");
  await page.keyboard.press("Escape");
  await discard.getByRole("button", { name: "변경 버리고 나가기", exact: true }).click();
  await expect(page).toHaveURL(/#settings$/);
  await backToCreate(page);
  await expect(prompt).toHaveValue("보존할 작업 초안");
  await openWorkDefaults(page);
  await expect(mpwModel).not.toHaveValue("not-saved");
  await dialog.getByRole("combobox", { name: "이미지 모델" }).selectOption({ label: "GPT-6 Sol" });
  await mpwModel.selectOption("offline-text-default");
  await dialog.getByRole("button", { name: "모델 설정 저장", exact: true }).click();
  await backToCreate(page);
  await expect(prompt).toHaveValue("보존할 작업 초안");
  expect(await settingOf(page, "imggen2.imageModel")).toBe("gpt-6-sol");
  await openWorkDefaults(page);
  await expect(mpwModel).toHaveValue("codex:offline-text-default");
  await expect(dialog.getByRole("combobox", { name: "이미지 모델" }).locator("option:checked")).toHaveText("GPT-6 Sol");
  await page.screenshot({ path: testInfo.outputPath("work-settings-reopened.png") });
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await page.reload();
  await backToCreate(page);
  await expect(prompt).toHaveValue("보존할 작업 초안");
  await openWorkDefaults(page);
  await expect(mpwModel).toHaveValue("codex:offline-text-default");
  await expect(dialog.getByRole("combobox", { name: "이미지 모델" }).locator("option:checked")).toHaveText("GPT-6 Sol");
  expect(writes).toEqual([]);
});

test("saving the work defaults marks them seen, and starting to create stays simple", async ({ page }) => {
  await connectFakeMpwAccount(page);
  await page.goto("/#home");
  await page.evaluate(() => localStorage.removeItem("imggen2.workSettingsSeen.v1"));
  await openWorkDefaults(page);
  const dialog = page.getByRole("dialog", { name: "작업 기본 설정" });
  await dialog.getByRole("combobox", { name: MPW_MODEL }).selectOption("initial-offline-default");
  await dialog.getByRole("button", { name: "모델 설정 저장", exact: true }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("imggen2.mpw.settings.v1") || "{}").models.codex)).toBe("initial-offline-default");
  expect(await settingOf(page, "imggen2.workSettingsSeen.v1")).toBe("1");
  await page.getByRole("button", { name: "홈", exact: true }).click();
  await page.getByTestId("home-card-create").click();
  await expect(page).toHaveURL(/#create$/);
  await expect(dialog).toHaveCount(0);
});
