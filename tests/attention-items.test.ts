import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClassicHold } from "../ui/src/lib/classicHold.ts";
import { subscriptionConnectionOf } from "../ui/src/lib/subscriptionConnection.ts";
import { loadUiModule } from "./_renderUi.ts";

/**
 * What waits on the user's check, and where it shows (P5b S5): the rail's badge (with the count in its accessible name), the
 * hold sheet, and the card on the home screen. Only requests whose outcome is in doubt are listed so far.
 */

const hold = (n: number, over: Partial<ClassicHold> = {}): ClassicHold => ({
  runId: `run_${n}`, requestId: `req-${n}`, attemptId: `att_${n}`, state: "unknown", stage: "settled", reconcilable: true, reasonCode: "NETWORK_FAILED",
  reason: null, surface: "generate", intentKey: `gi-${n}`, sessionId: null, prompt: `prompt ${n}`, provider: "oauth", model: "gpt-6-luna",
  createdAt: 1_700_000_000_000 + n, supersedes: null, ...over,
});

const templateHold = (n: number, over: Partial<ClassicHold> = {}) => ({
  hold: hold(n, { surface: null, intentKey: `template:wf-${n}`, prompt: `form prompt ${n}`, ...over }),
  context: { runId: `run_${n}`, template: { id: "basic-image", version: 1 }, bindings: { prompt: `form prompt ${n}` } },
  anewRunning: false,
});

interface Rendered {
  attentionItemsOf(holds: readonly ClassicHold[], templateHolds?: unknown[]): Array<{ key: string; source: string; origin: string; anewRunning: boolean }>;
  setTemplateHolds(holds: unknown[]): void;
  setState(patch: Record<string, unknown>): void;
  rail(): string;
  sheet(): string;
  homeCard(): string;
  notice(): string;
  holdActions(): { recheck(attemptId: string): void; anew(attemptId: string): void };
  account(connection: unknown, credits?: unknown): string;
}

async function load(): Promise<Rendered> {
  return loadUiModule<Rendered>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    export { attentionItemsOf } from "./ui/src/lib/attentionItems.ts";
    import { useFormRunStore } from "./ui/src/store/formRunState.ts";
    // Server rendering reads the store's initial state, so the test changes that object (the same way it changes the app store's stand-in).
    export const setTemplateHolds = (templateHolds) => { Object.assign(useFormRunStore.getInitialState(), { templateHolds }); };
    import { NavRail } from "./ui/src/components/NavRail.tsx";
    import { HoldCenter } from "./ui/src/components/hold/HoldCenter.tsx";
    import { HomeHoldCard } from "./ui/src/components/home/HomeHoldCard.tsx";
    import { ClassicHoldNotice } from "./ui/src/components/ClassicHoldNotice.tsx";
    import { useHoldActions } from "./ui/src/components/hold/useHoldActions.ts";
    import { HomeConnectCards } from "./ui/src/components/home/HomeAccount.tsx";
    import { statusOfConnection } from "./tests/_homeStatus.ts";
    export const setState = (patch) => Object.assign(useAppStore.getState(), patch);
    export const rail = () => renderToStaticMarkup(createElement(NavRail));
    export const sheet = () => renderToStaticMarkup(createElement(HoldCenter));
    export const homeCard = () => renderToStaticMarkup(createElement(HomeHoldCard));
    export const notice = () => renderToStaticMarkup(createElement(ClassicHoldNotice));
    export const holdActions = () => useHoldActions();
    export const account = (connection, credits = null) => renderToStaticMarkup(createElement("div", null,
      createElement(HomeConnectCards, { connection, credits, status: statusOfConnection(connection) })));`);
}

const buttonsOf = (html: string) => html.match(/<button[^>]*>/g) ?? [];
/** The two verbs of a row: "remove from the list" and "remove all" are decisions of their own and are counted apart. */
const verbsOf = (html: string) => buttonsOf(html).filter((tag) => /hold-row__action/.test(tag) && !/hold-row__dismiss|hold-center__dismiss-all/.test(tag));
const dismissOf = (html: string) => buttonsOf(html).filter((tag) => /hold-row__dismiss/.test(tag));

test("every hold is an item, in the ledger's order, and one under replacement is marked", async () => {
  const { attentionItemsOf } = await load();
  assert.deepEqual(attentionItemsOf([]), []);
  const first = hold(1);
  const second = hold(2, { supersedes: "att_1", state: "accepted" });
  const items = attentionItemsOf([first, second, hold(3)]);
  assert.deepEqual(items.map((item) => item.key), ["att_1", "att_2", "att_3"]);
  assert.deepEqual(items.map((item) => item.anewRunning), [true, false, false]);
  assert.ok(items.every((item) => item.source === "create"));
});

test("the form's requests in doubt are items too, after the classic ones, marked as template requests", async () => {
  const { attentionItemsOf } = await load();
  const items = attentionItemsOf([hold(1)], [templateHold(7), templateHold(8, { supersedes: "att_7", state: "accepted" })]);
  assert.deepEqual(items.map((item) => [item.key, item.origin]), [["att_1", "classic"], ["att_7", "template"], ["att_8", "template"]]);
  assert.ok(items.every((item) => item.source === "create"), "both are the create screen's");
});

test("the rail counts the form's requests with the classic ones, and the sheet lists them with the same two verbs", async () => {
  const view = await load();
  view.setState({ locale: "ko", holdCenterOpen: false, classicHolds: [hold(1)] });
  view.setTemplateHolds([templateHold(7), templateHold(8)]);
  assert.match(view.rail(), /aria-label="확인 필요 · 작업 3개"/);
  view.setState({ holdCenterOpen: true });
  const html = view.sheet();
  assert.equal((html.match(/hold-center__source">만들기</g) ?? []).length, 3);
  assert.match(html, /form prompt 7/);
  assert.match(html, /form prompt 8/);
  assert.doesNotMatch(html, /재시도|다시 시도|retry/i);
  assert.equal(verbsOf(html).length, 6, "two verbs for each of the three");
  assert.equal(dismissOf(html).length, 3, "and each can be removed from the list");
  view.setTemplateHolds([]);
  view.setState({ holdCenterOpen: false, classicHolds: [] });
});

test("the rail has no item while nothing waits; with holds its name carries the count, in every language", async () => {
  const view = await load();
  view.setState({ locale: "ko", classicHolds: [] });
  assert.doesNotMatch(view.rail(), /rail-attention|확인 필요/);

  view.setState({ classicHolds: [hold(1), hold(2), hold(3)] });
  const html = view.rail();
  const button = buttonsOf(html).find((tag) => /data-testid="rail-attention"/.test(tag));
  assert.ok(button, "the item is there");
  // The item is named by its label and its count, as before; the count is also drawn on the icon.
  assert.match(button, /aria-label="확인 필요 · 작업 3개"/);
  assert.doesNotMatch(button, /title=/, "no native tooltip on a rail item");
  assert.match(html, /<span class="nav-rail__progress" aria-hidden="true">3<\/span>/);

  view.setState({ classicHolds: Array.from({ length: 12 }, (_, i) => hold(i)) });
  assert.match(view.rail(), /aria-label="확인 필요 · 작업 12개"/, "the name has the real number");

  const want: Record<string, RegExp> = { en: /aria-label="Needs a check · 2 task\(s\)"/, "zh-Hans": /aria-label="需要确认 · 2 个任务"/, "zh-Hant": /aria-label="需要確認 · 2 個任務"/ };
  view.setState({ classicHolds: [hold(1), hold(2)] });
  for (const [locale, pattern] of Object.entries(want)) {
    view.setState({ locale });
    assert.match(view.rail(), pattern, locale);
  }
});

test("the rail keeps its other items and orders the attention item above settings", async () => {
  const view = await load();
  view.setState({ locale: "ko", holdCenterOpen: false, classicHolds: [hold(1)] });
  const html = view.rail();
  for (const name of ["홈", "만들기", "라이브러리", "워크플로", "설정"]) assert.match(html, new RegExp(`aria-label="${name}"`), name);
  assert.ok(html.indexOf('data-testid="rail-attention"') < html.indexOf('data-testid="rail-settings"'), "the item sits above settings");
});

test("the hold sheet lists every request with where it was made and the two verbs; closed it renders nothing", async () => {
  const view = await load();
  view.setState({ locale: "ko", holdCenterOpen: false, classicHolds: [hold(1)] });
  assert.equal(view.sheet(), "");

  view.setState({ holdCenterOpen: true, classicHolds: [hold(1), hold(2, { reconcilable: false })] });
  const html = view.sheet();
  assert.match(html, /<aside id="hold-center"[^>]*aria-labelledby="hold-center-title"/);
  assert.doesNotMatch(html, /role="dialog"|aria-modal/, "a sheet, not a modal");
  assert.match(html, /<h2 id="hold-center-title"[^>]*tabindex="-1"[^>]*>확인이 필요한 작업<\/h2>/);
  assert.match(html, /aria-label="닫기"/);
  assert.equal((html.match(/hold-center__source">만들기</g) ?? []).length, 2);
  assert.equal((html.match(/hold-row--full/g) ?? []).length, 2);
  assert.match(html, /prompt 1/);
  assert.match(html, /prompt 2/);
  assert.doesNotMatch(html, /재시도|다시 시도|retry/i, "no retry anywhere");
  const verbs = verbsOf(html);
  assert.equal(verbs.length, 3, "check again and generate anew for the one that can be looked up, only generate anew for the other");
  assert.equal(verbs.filter((tag) => /disabled/.test(tag)).length, 0, "a request that cannot be looked up has no 다시 확인 to press, and the sheet says why instead");
  assert.equal((html.match(/hold-row__guide/g) ?? []).length, 1, "only the request that cannot be looked up is explained");
  assert.equal(dismissOf(html).length, 2, "every request can be removed from the list, whether or not it can be looked up");
  assert.equal((html.match(/hold-center__dismiss-all/g) ?? []).length, 1, "with two to remove there is a way to remove them all");
});

test("an open sheet with nothing waiting says so", async () => {
  const view = await load();
  view.setState({ locale: "ko", holdCenterOpen: true, classicHolds: [] });
  assert.match(view.sheet(), /role="status">확인이 필요한 작업이 없습니다</);
});

test("the home card shows nothing without holds, otherwise the first three and the way to all of them", async () => {
  const view = await load();
  view.setState({ locale: "ko", classicHolds: [] });
  assert.equal(view.homeCard(), "");

  view.setState({ classicHolds: [hold(1), hold(2), hold(3), hold(4), hold(5)] });
  const html = view.homeCard();
  assert.match(html, /<h2[^>]*>확인 필요 5건<\/h2>/);
  assert.equal((html.match(/hold-row--compact/g) ?? []).length, 3);
  assert.doesNotMatch(html, /prompt 4|prompt 5/);
  assert.match(html, /home-attention__all[^>]*>[\s\S]*모두 보기</);
  view.setState({ locale: "en" });
  assert.match(view.homeCard(), /5 need attention/);
});

const heldNode = (id: string, attemptId: string, prompt: string) => ({
  id, type: "imageNode", position: { x: 0, y: 0 },
  data: { prompt, status: "error", provider: null, model: "gpt-6-luna",
    ledgerHold: { requestId: `req-${id}`, runId: `run_${id}`, attemptId, state: "unknown", stage: null, reasonCode: null, reconcilable: true } },
});

test("a node the ledger holds is an item too: the rail counts it, the sheet and the home card list it, the create screen does not", async () => {
  const view = await load();
  view.setState({ locale: "ko", holdCenterOpen: true, classicHolds: [hold(1)], graphNodes: [heldNode("a", "att_node", "node prompt"), { ...heldNode("b", "x", "free"), data: { prompt: "free" } }] });
  assert.match(view.rail(), /aria-label="확인 필요 · 작업 2개"/, "the classic request and the held node; the node with no hold is not counted");
  const sheet = view.sheet();
  assert.match(sheet, /hold-center__source">워크플로</);
  assert.match(sheet, /node prompt/);
  assert.equal((sheet.match(/hold-row--full/g) ?? []).length, 2);
  assert.doesNotMatch(sheet, /hold-center__empty/, "the sheet is not empty");
  assert.match(view.homeCard(), /node prompt/);
  const notice = view.notice();
  assert.match(notice, /prompt 1/);
  assert.doesNotMatch(notice, /node prompt/, "the create screen lists its own requests");
  view.setState({ holdCenterOpen: false, classicHolds: [], graphNodes: [] });
});

test("a held node's verbs go to the node's own actions, found by its attempt; any other attempt keeps its path", async () => {
  const view = await load();
  const calls: string[] = [];
  view.setState({ graphNodes: [heldNode("a", "att_node", "node prompt")],
    reconcileNodeHold: (id: string) => { calls.push(`recheck-node:${id}`); }, generateNodeAnew: (id: string) => { calls.push(`anew-node:${id}`); },
    reconcileClassicHold: (id: string) => { calls.push(`recheck-classic:${id}`); }, generateClassicAnew: (id: string) => { calls.push(`anew-classic:${id}`); } });
  const actions = view.holdActions();
  actions.recheck("att_node");
  actions.anew("att_node");
  actions.recheck("att_1");
  actions.anew("att_1");
  assert.deepEqual(calls, ["recheck-node:a", "anew-node:a", "recheck-classic:att_1", "anew-classic:att_1"]);
  view.setState({ graphNodes: [] });
});

test("the account is judged from the Codex answer first: connected, not connected, or not known yet", () => {
  assert.deepEqual(subscriptionConnectionOf(null, null), { state: "unknown" });
  assert.deepEqual(subscriptionConnectionOf(null, { status: "offline" }), { state: "unknown" }, "an unreachable server claims nothing");
  assert.deepEqual(subscriptionConnectionOf({ status: "auth_required" }, { status: "offline" }), { state: "disconnected" });
  assert.deepEqual(subscriptionConnectionOf({ status: "starting" }, null), { state: "unknown" }, "an account service that is still starting claims nothing, so no connect card flashes by");
  assert.deepEqual(subscriptionConnectionOf({ status: "starting" }, { status: "offline" }), { state: "unknown" });
  assert.deepEqual(subscriptionConnectionOf({ status: "starting" }, { status: "ready" }), { state: "connected", lanes: ["Grok"] });
  assert.deepEqual(subscriptionConnectionOf({ status: "ready" }, { status: "offline" }), { state: "connected", lanes: ["Codex"] });
  assert.deepEqual(subscriptionConnectionOf({ status: "auth_required" }, { status: "ready" }), { state: "connected", lanes: ["Grok"] });
  assert.deepEqual(subscriptionConnectionOf(null, { status: "ready" }), { state: "connected", lanes: ["Grok"] });
  assert.deepEqual(subscriptionConnectionOf({ status: "ready" }, { status: "ready" }), { state: "connected", lanes: ["Codex", "Grok"] });
});

test("home: the pill says which account is connected; one connect card appears only while nothing is", async () => {
  const view = await load();
  view.setState({ locale: "ko" });

  const connected = view.account({ state: "connected", lanes: ["ChatGPT"] });
  assert.match(connected, /home-account-pill">내 계정 연결됨 · ChatGPT</);
  assert.doesNotMatch(connected, /home-connect/);

  const unknown = view.account({ state: "unknown" });
  assert.equal(unknown, "<div></div>", "nothing is claimed before the server answers");

  const open = view.account({ state: "disconnected" });
  assert.doesNotMatch(open, /home-account-pill/);
  assert.doesNotMatch(open, /<h2/, "the strip has no heading of its own");
  assert.match(open, /<section class="home-connect" aria-labelledby="home-connect-title" data-account-state="needed">/);
  assert.match(open, /<span id="home-connect-title" class="home-connect__title">계정 필요<\/span>/);
  // The reason is one line, shown rather than hidden: the same sentence is not said twice behind an (i).
  assert.match(open, /home-connect__reason">ChatGPT·Grok 계정의 사용 한도로 이미지를 만들어요. 크레딧은 쓰지 않아요.</);
  assert.doesNotMatch(open, /info-tip__button/, "the reason is not also hidden behind an (i)");
  const buttons = buttonsOf(open).filter((tag) => !/info-tip__button/.test(tag));
  assert.equal(buttons.length, 1, "one strip: the connect button; the plan is not offered yet");
  assert.ok(buttons.every((tag) => !/disabled/.test(tag)));
  assert.match(open, /home-connect__action[^>]*>[\s\S]*계정 연결</);
  // No credit plan answers in this build (`useCreditPlan()` is null): nothing points at a plan that cannot be opened.
  assert.doesNotMatch(open, /크레딧 플랜/, "no link and no text for a plan that is not there");
  assert.doesNotMatch(open, /무료|구독|준비 중|앱 크레딧/, "no free path, no subscription word, no card that is not open");
});

test("home: an expired account shows why to log in again in the same line, not behind (i)", async () => {
  const view = await load();
  view.setState({ locale: "ko" });
  const expired = view.account({ state: "disconnected", expired: ["ChatGPT"] });
  assert.match(expired, /home-connect__title">ChatGPT 만료</);
  assert.match(expired, /home-connect__reason">다시 로그인하면 바로 만들 수 있어요. 크레딧은 차감되지 않습니다.</);
  assert.match(expired, /home-connect__action[^>]*>[\s\S]*다시 로그인</);
});

test("home: credits held without a connection make the balance a chip and the connect card a quiet hint; connected adds the chip", async () => {
  const view = await load();
  view.setState({ locale: "ko" });
  const credits = { available: 120, activePlan: true };

  const only = view.account({ state: "disconnected" }, credits);
  assert.match(only, /home-account-balance[^>]*>[\s\S]*크레딧 120</, "the balance is a button now");
  assert.doesNotMatch(only, /home-account-pill/, "and no pill says a connection that is not there");
  assert.doesNotMatch(only, /home-connect-title|내 계정 연결됨/);
  assert.match(only, /home-connect__link">내 계정 모델<\/button><span class="info-tip">/);
  assert.match(only, /aria-label="내 계정 모델 설명"/);

  const both = view.account({ state: "connected", lanes: ["ChatGPT", "Grok"] }, credits);
  assert.match(both, /내 계정 연결됨 · ChatGPT · Grok</);
  assert.match(both, /home-account-balance[^>]*>[\s\S]*크레딧 120</);
  assert.doesNotMatch(both, /home-connect/);

  assert.match(view.account({ state: "disconnected" }, { available: 0, activePlan: false }), /home-connect-title/, "no credits and no plan is the first state");
  assert.match(view.account({ state: "disconnected" }, { available: 0, activePlan: true }), /home-account-balance[^>]*>[\s\S]*크레딧 0</, "an active plan with nothing left still counts as credits held");
  assert.equal(view.account({ state: "unknown" }, credits), "<div></div>", "an unknown connection shows nothing even with credits");
});

test("'remove all' is offered only when two or more can be removed; a request being checked or replaced is not counted, and a review step has nothing to remove", async () => {
  const view = await load();
  view.setState({ locale: "ko", holdCenterOpen: true, classicHolds: [hold(1)] });
  assert.equal((view.sheet().match(/hold-center__dismiss-all/g) ?? []).length, 0, "one request: its own button is enough");
  view.setState({ classicHolds: [hold(1), hold(2, { state: "accepted" })] });
  assert.equal((view.sheet().match(/hold-center__dismiss-all/g) ?? []).length, 0, "the one being checked is not removable");
  view.setState({ classicHolds: [hold(1), hold(2), hold(3, { supersedes: "att_1", state: "accepted" })] });
  assert.equal((view.sheet().match(/hold-center__dismiss-all/g) ?? []).length, 0, "att_1 is under replacement and att_3 is being checked: att_2 alone is removable, so no all-button");
  view.setState({ classicHolds: [hold(1), hold(2), hold(3)] });
  assert.equal((view.sheet().match(/hold-center__dismiss-all/g) ?? []).length, 1, "three that can be removed: one button for all of them");
  view.setState({ holdCenterOpen: false, classicHolds: [] });
});

test("the home card is a summary: it has no remove button, the sheet and the create notice do", async () => {
  const view = await load();
  view.setState({ locale: "ko", holdCenterOpen: false, classicHolds: [hold(1)] });
  assert.equal(dismissOf(view.homeCard()).length, 0);
  assert.equal(dismissOf(view.notice()).length, 1);
  view.setState({ classicHolds: [] });
});
