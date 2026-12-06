import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The desktop rail rendered to markup (B1): the landmark's name in each language, every item as a button with its name, the section titles
 * and their order, the "needs a check" item only while something waits, and the balance button only for someone who holds credits.
 * The account status is the one read replaced here (a stand-in the test sets); the rail itself is the real component.
 */

const ACCOUNT_STAND_IN: Plugin = {
  name: "account-status-stand-in",
  setup(build) {
    build.onResolve({ filter: /hooks\/useAccountStatus(\.ts)?$/ }, () => ({ path: "account-stand-in", namespace: "account-stand-in" }));
    build.onLoad({ filter: /.*/, namespace: "account-stand-in" }, () => ({
      loader: "js",
      contents: `export const stand = { status: null };
        export function useAccountStatus() { return { status: stand.status }; }`,
    }));
  },
};

interface View {
  setState(patch: Record<string, unknown>): void;
  setAccount(patch: { imageState?: string; balance?: number | null }): void;
  rail(collapsed?: boolean): string;
}

async function load(buildEnv = "{}"): Promise<View> {
  return loadUiModule<View>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { stand } from "./ui/src/hooks/useAccountStatus.ts";
    import { DesktopNav } from "./ui/src/components/shell/DesktopNav.tsx";
    export const setState = (patch) => Object.assign(useAppStore.getState(), patch);
    export const setAccount = ({ imageState = "connected", balance = null } = {}) => {
      stand.status = { image: { state: imageState, connected: [], signedOut: false },
        credits: { state: balance === null ? "signedOut" : "ready", balance, low: false, pastDue: false, accountId: null, grantPeriodId: null }, firstRun: "unknown" };
    };
    setAccount();
    export const rail = (collapsed = true) => renderToStaticMarkup(createElement(DesktopNav, { collapsed, onCollapse() {} }));`, [ACCOUNT_STAND_IN], buildEnv);
}

const buttonsOf = (html: string) => html.match(/<button[^>]*>/g) ?? [];
const namesOf = (html: string) => buttonsOf(html).map((tag) => /aria-label="([^"]*)"/.exec(tag)?.[1]).filter((name): name is string => Boolean(name));

test("the landmark is named 'Main navigation' in English and keeps the nav-rail class and its name in every language", async () => {
  const view = await load();
  const want: Record<string, string> = { ko: "기본 내비게이션", en: "Main navigation", "zh-Hans": "主导航", "zh-Hant": "主導航" };
  for (const [locale, name] of Object.entries(want)) {
    view.setState({ locale });
    const html = view.rail();
    assert.match(html, new RegExp(`<nav[^>]*aria-label="${name}"[^>]*class="[^"]*\\bnav-rail\\b`), locale);
  }
});

test("every enabled screen is a button named by its label, in the order of the rail table, with settings last", async () => {
  const view = await load();
  view.setState({ locale: "ko" });
  assert.deepEqual(namesOf(view.rail()), ["홈", "만들기", "스타일", "에이전트", "편집", "라이브러리", "워크플로", "계정 · 연결됨", "설정"]);
  // The collapsed names are the open rail's labels: the same items, drawn with their text.
  const open = view.rail(false);
  for (const label of ["홈", "만들기", "스타일", "에이전트", "편집", "라이브러리", "워크플로", "설정"]) assert.match(open, new RegExp(`>${label}<`), label);
  assert.doesNotMatch(open, /<details|<summary/);
});

test("a build that switches the agent and the workflow off leaves them off the rail", async () => {
  const view = await load('{"VITE_IMGGEN2_AGENT_MODE":"0","VITE_IMGGEN2_NODE_MODE":"0"}');
  view.setState({ locale: "ko" });
  assert.deepEqual(namesOf(view.rail()), ["홈", "만들기", "스타일", "편집", "라이브러리", "계정 · 연결됨", "설정"]);
});

test("the open rail groups the screens under Create, Refine and collect, and Advanced; the head item and the bottom have no visible title", async () => {
  const view = await load();
  view.setState({ locale: "ko" });
  const html = view.rail(false);
  const titles = [...html.matchAll(/role="group"[^>]*aria-labelledby="([^"]+)"/g)].map((match) => match[1]!);
  assert.equal(titles.length, 5, "head, three groups and the bottom");
  const first = html.indexOf(">만들기<");
  assert.ok(html.indexOf(">홈<") < first, "home is the head");
  assert.ok(first < html.indexOf(">다듬기·모으기<") && html.indexOf(">다듬기·모으기<") < html.indexOf(">고급<"), "the groups follow the table");
  assert.ok(html.indexOf(">고급<") < html.indexOf('data-testid="rail-settings"'), "settings is at the bottom");
});

test("the screen on show is the current page, and only one is", async () => {
  const view = await load();
  view.setState({ locale: "ko", uiMode: "library", settingsOpen: false });
  const html = view.rail();
  assert.match(html, /<button[^>]*aria-label="라이브러리"[^>]*aria-current="page"/);
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
  view.setState({ settingsOpen: true });
  assert.match(view.rail(), /<button[^>]*aria-label="설정"[^>]*aria-current="page"/);
});

test("the balance button is there only for someone who holds credits, and it carries the balance", async () => {
  const view = await load();
  view.setState({ locale: "ko" });
  view.setAccount({ imageState: "connected", balance: null });
  assert.doesNotMatch(view.rail(), /rail-balance/);
  view.setAccount({ imageState: "connected", balance: 1200 });
  const html = view.rail();
  assert.match(html, /<button[^>]*aria-label="크레딧 1,200"[^>]*>/);
  assert.ok(html.indexOf('data-testid="rail-account"') < html.indexOf('data-testid="rail-balance"') && html.indexOf('data-testid="rail-balance"') < html.indexOf('data-testid="rail-settings"'));
});

test("the account item says the state of the connection in words, and a failed read is not 'not connected'", async () => {
  const view = await load();
  view.setState({ locale: "ko" });
  const expect: Record<string, string> = { connected: "계정 · 연결됨", checking: "계정 · 확인 중", notConnected: "계정, 연결 필요", unreadable: "계정, 확인 못 함" };
  for (const [state, name] of Object.entries(expect)) {
    view.setAccount({ imageState: state });
    assert.ok(namesOf(view.rail()).includes(name), `${state} -> ${name}`);
  }
});

test("the 'needs a check' item is on the rail only while something waits", async () => {
  const view = await load();
  view.setState({ locale: "ko", classicHolds: [] });
  assert.doesNotMatch(view.rail(), /rail-attention/);
  view.setState({ classicHolds: [{ attemptId: "att_1", state: "accepted", reconcilable: true, checking: false, reasonCode: null, prompt: "p", provider: "oauth", model: "m", createdAt: null, intentKey: "k" }] });
  assert.match(view.rail(), /data-testid="rail-attention"/);
  view.setState({ classicHolds: [] });
});

test("the create item keeps its name while images are being made, and draws the count", async () => {
  const view = await load();
  view.setState({ locale: "ko", activeGenerations: 0 });
  assert.doesNotMatch(view.rail(), /nav-rail__progress/);
  view.setState({ activeGenerations: 3 });
  const html = view.rail();
  assert.match(html, /<button[^>]*aria-label="만들기"[^>]*>/, "the name does not change");
  assert.match(html, /<span class="nav-rail__progress" aria-hidden="true">3<\/span>/);
  view.setState({ activeGenerations: 12 });
  assert.match(view.rail(), /nav-rail__progress" aria-hidden="true">9\+</);
  view.setState({ activeGenerations: 0 });
});

/** PageHeader and ToolHeader (B1) rendered to markup: the title level, the sentence and the toolbar are drawn only when given, and the title string is the caller's. */

interface HeadView {
  page(props: Record<string, unknown>): string;
  tool(props: Record<string, unknown>): string;
}

async function loadHeaders(): Promise<HeadView> {
  return loadUiModule<HeadView>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { PageHeader } from "./ui/src/components/shell/PageHeader.tsx";
    import { ToolHeader } from "./ui/src/components/shell/ToolHeader.tsx";
    export const page = (props) => renderToStaticMarkup(createElement(PageHeader, props));
    export const tool = (props) => renderToStaticMarkup(createElement(ToolHeader, props));`);
}

test("PageHeader is a header with one level-1 title, and the sentence and the actions only when they are given", async () => {
  const view = await loadHeaders();
  const bare = view.page({ title: "만들기" });
  assert.match(bare, /<header class="page-header"/);
  assert.equal(bare.match(/<h1\b/g)?.length, 1);
  assert.match(bare, />만들기<\/h1>/);
  assert.doesNotMatch(bare, /page-header__description|page-header__actions/);

  const full = view.page({ title: "라이브러리", description: "만든 결과를 모아 봐요", actions: "ACTIONS", titleId: "lib-title", "data-testid": "head" });
  assert.match(full, /<h1[^>]*id="lib-title"/);
  assert.match(full, /page-header__description[^>]*>만든 결과를 모아 봐요</);
  assert.match(full, /page-header__actions">ACTIONS</);
  assert.match(full, /data-testid="head"/);
});

test("ToolHeader is a level-2 title, with a named toolbar only when it has tools", async () => {
  const view = await loadHeaders();
  const bare = view.tool({ title: "모델", toolsLabel: "도구" });
  assert.match(bare, /<h2\b[^>]*>모델<\/h2>/);
  assert.doesNotMatch(bare, /role="toolbar"|tool-header__tools/);

  const full = view.tool({ title: "모델", description: "고른 모델로 만들어요", toolsLabel: "모델 도구", tools: "TOOLS", actions: "DO" });
  assert.match(full, /tool-header__description[^>]*>고른 모델로 만들어요</);
  assert.match(full, /role="toolbar"[^>]*aria-label="모델 도구"|aria-label="모델 도구"[^>]*role="toolbar"/);
  assert.match(full, />TOOLS</);
  assert.match(full, />DO</);
});

// ---- the common area (R5): the one-line notice, the continue chip, the phone's card ----

interface CommonView {
  setState(patch: Record<string, unknown>): void;
  setStatus(patch: { low?: boolean; pastDue?: boolean; balance?: number | null; period?: string | null; firstRun?: string; imageState?: string }): void;
  offer(item: Record<string, unknown> | null, from?: string): void;
  session(item: Record<string, unknown> | null, surface?: string): void;
  accepted(): number;
  tray(): string;
  chip(): string;
  inlineChip(): string;
  card(): string;
}

async function loadCommon(): Promise<CommonView> {
  return loadUiModule<CommonView>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { stand } from "./ui/src/hooks/useAccountStatus.ts";
    import { useWorkTarget } from "./ui/src/store/workTarget.ts";
    import { useEditSession } from "./ui/src/store/storeEditSession.ts";
    import { ShellTray } from "./ui/src/components/shell/ShellTray.tsx";
    import { ContinueChip } from "./ui/src/components/shell/ContinueChip.tsx";
    import { PhoneConnectCard } from "./ui/src/components/shell/PhoneConnectCard.tsx";
    let accepted = 0;
    useAppStore.getState().selectHistory = () => { accepted += 1; };
    export const accepted_ = () => accepted;
    export { accepted_ as accepted };
    export const setState = (patch) => Object.assign(useAppStore.getState(), patch);
    export const setStatus = ({ low = false, pastDue = false, balance = null, period = null, firstRun = "unknown", imageState = "connected" } = {}) => {
      stand.status = { image: { state: imageState, connected: [], signedOut: false },
        credits: { state: balance === null ? "signedOut" : "ready", balance, low, pastDue, accountId: null, grantPeriodId: period }, firstRun };
    };
    setStatus();
    // Server rendering reads a store's initial state, so the test changes that object (as the attention test does for the form-run store).
    export const offer = (item, from = "library") => { Object.assign(useWorkTarget.getInitialState(), { offer: item ? { item, from } : null }); };
    export const session = (item, surface = "photo") => { Object.assign(useEditSession.getInitialState(), { session: item ? { target: item, surface, origin: "rail", returnTo: "home" } : null }); };
    export const tray = () => renderToStaticMarkup(createElement(ShellTray));
    export const chip = () => renderToStaticMarkup(createElement(ContinueChip));
    export const inlineChip = () => renderToStaticMarkup(createElement(ContinueChip, { inline: true }));
    export const card = () => renderToStaticMarkup(createElement(PhoneConnectCard));`, [ACCOUNT_STAND_IN]);
}

test("the tray takes no room and says nothing while there is nothing to say", async () => {
  const view = await loadCommon();
  view.setState({ locale: "ko", uiMode: "home", settingsOpen: false });
  view.setStatus({ imageState: "connected", balance: 500 });
  assert.match(view.tray(), /<div class="shell-tray"[^>]*><\/div>/);
});

test("a low balance is one line with the balance and a way to the credits, and never a 'not enough' line", async () => {
  const view = await loadCommon();
  view.setState({ locale: "ko", uiMode: "create", settingsOpen: false });
  view.setStatus({ low: true, balance: 5, period: "grant:100" });
  const html = view.tray();
  assert.match(html, /data-testid="shell-notice-lowBalance"/);
  assert.match(html, /크레딧이 얼마 남지 않았어요 · 잔액 5/);
  assert.match(html, /알림 닫기/);
  assert.doesNotMatch(html, /부족|insufficient|not enough/i);
  assert.equal(html.match(/data-testid="shell-notice-/g)?.length, 1, "one line, nothing else");
  view.setStatus({ low: true, pastDue: true, balance: 5, period: "grant:100" });
  assert.match(view.tray(), /shell-notice-pastDue/);
  assert.doesNotMatch(view.tray(), /shell-notice-lowBalance/, "a failed payment goes before a low balance, and only one line shows");
});

test("a missing connection is a line only after the welcome was put away; the settings page and the phone's styles screen show none", async () => {
  const view = await loadCommon();
  view.setState({ locale: "ko", uiMode: "create", settingsOpen: false });
  view.setStatus({ imageState: "notConnected", firstRun: "unknown" });
  assert.doesNotMatch(view.tray(), /shell-notice/);
  view.setStatus({ imageState: "notConnected", firstRun: "skippedForever" });
  assert.match(view.tray(), /shell-notice-connectNeeded/);
  view.setState({ settingsOpen: true });
  assert.doesNotMatch(view.tray(), /shell-notice/, "the settings page is where it is solved");
});

test("an offered result is a chip with Continue and a close button, and nothing replaces the target by itself", async () => {
  const view = await loadCommon();
  view.setState({ locale: "ko", uiMode: "create", settingsOpen: false });
  view.offer({ image: "x", filename: "a.png", prompt: "빨간 우산을 든 고양이" });
  const html = view.chip();
  assert.match(html, /라이브러리에서 고른 빨간 우산을 든 고양이로 계속/);
  assert.match(html, />계속</);
  assert.match(html, /aria-label="그만두기"/);
  assert.equal(view.accepted(), 0, "drawing the chip does not take the target");
  view.setState({ uiMode: "library" });
  assert.equal(view.chip(), "", "the screen that offered the result does not offer it back");
  view.offer(null);
});

test("an edit session that the settings page covers is offered back, and a session on its own screen is not", async () => {
  const view = await loadCommon();
  view.setState({ locale: "ko", uiMode: "photo-edit", settingsOpen: false });
  view.session({ image: "x", filename: "b.png", prompt: "해변" }, "photo");
  assert.equal(view.chip(), "");
  view.setState({ settingsOpen: true });
  // Over the settings page it is drawn in the page's own flow (above its head), and the floating tray leaves it out: it would cover the title and the close button.
  assert.equal(view.chip(), "");
  assert.match(view.inlineChip(), /편집 중인 해변 이어서/);
  view.setState({ settingsOpen: false, uiMode: "home" });
  assert.match(view.chip(), /편집 중인 해변 이어서/);
  assert.equal(view.inlineChip(), "");
  view.session(null);
});

test("the phone's card asks for an account with one button", async () => {
  const view = await loadCommon();
  view.setState({ locale: "ko" });
  const html = view.card();
  assert.match(html, /data-testid="phone-connect-card"/);
  assert.match(html, /이미지 계정을 연결하세요/);
  assert.equal(html.match(/<button/g)?.length, 1);
  assert.match(html, />계정 연결</);
});
