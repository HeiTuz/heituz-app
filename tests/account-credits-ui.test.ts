import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";
import { len, touchLen } from "./_cssLength.ts";

/**
 * The screens of P5b S11 rendered to markup: the first-run welcome, the account-and-credits section of the settings, and the
 * notice that stops a generation when MPW is on and has no account. Product and development builds are bundled separately,
 * because what they offer differs.
 */

const PRODUCT = "{}";
const DEVELOPMENT = '{"DEV":true}';

const root = fileURLToPath(new URL("../", import.meta.url));

/**
 * The welcome reads the account status (`useAccountStatus`, which reads three statuses from the server); the test says what they answered and the
 * real `accountStatusOf` turns them into the status the welcome decides on, with a first run that has decided nothing yet. The brand mark is a
 * stylesheet and an image the bundler has no use for.
 */
const statusStandIns: Plugin = { name: "status-stand-ins", setup(b) {
  const stubs: Record<string, string> = {
    useAccountStatus: `import { accountStatusOf } from "./ui/src/lib/accountStatus.ts";
      export const useAccountStatus = () => ({ status: accountStatusOf({ oauth: globalThis.__status.oauth, grok: globalThis.__status.grok,
        keyStatus: globalThis.__status.keys, credit: null, firstRun: "unknown" }) });`,
    useModalFocus: "export const useModalFocus = () => ({ current: null });",
    BrandMark: "export const BrandMark = () => null;",
  };
  b.onResolve({ filter: /(hooks\/(useAccountStatus|useModalFocus)|\.\/BrandMark)$/ }, (args) => ({ path: args.path.split("/").pop()!, namespace: "status-stub" }));
  b.onLoad({ filter: /.*/, namespace: "status-stub" }, (args) => ({ loader: "js", contents: stubs[args.path]!, resolveDir: root }));
} };

interface Welcome {
  setLocale(locale: string): void;
  welcome(status?: { oauth: unknown; grok: unknown; keys: unknown }): string;
}

async function loadWelcome(buildEnv: string): Promise<Welcome> {
  return loadUiModule<Welcome>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { OnboardingPopup } from "./ui/src/components/OnboardingPopup.tsx";
    export const setLocale = (locale) => { Object.assign(useAppStore.getState(), { locale }); };
    const signedOut = { oauth: { status: "auth_required" }, grok: { status: "offline" }, keys: { gemini: { configured: false }, vertex: { configured: false } } };
    export const welcome = (status = signedOut) => { globalThis.__status = status; return renderToStaticMarkup(createElement(OnboardingPopup)); };`, [statusStandIns], buildEnv);
}

// A choice is a full-width Button whose content is a head: the title, then its badge.
const choiceTitles = (html: string): string[] => [...html.matchAll(/<span class="onboarding__choice-head"><span>([^<]*)<\/span>/g)].map((match) => match[1]!);

test("the welcome is two steps with no choice of how to pay: connect an account, then make the first image", async () => {
  const view = await loadWelcome(PRODUCT);
  view.setLocale("ko");
  const html = view.welcome();
  assert.match(html, /두 단계면 바로 만들 수 있어요/);
  assert.equal((html.match(/class="onboarding__step[ "]/g) ?? []).length, 2, "two steps");
  assert.match(html, /onboarding__step-title" title="이미 쓰는 AI 계정을 연결해요">계정 연결</);
  assert.match(html, /onboarding__step-title" title="프롬프트를 쓰고 생성을 누르세요">첫 이미지</);
  assert.doesNotMatch(html, /무료|크레딧으로 시작|세 단계/, "no free path, no second way to start");
  assert.match(html, /브라우저 로그인으로 ChatGPT 계정을 연결해요\. 그 계정의 사용 한도로 만들어요\./);
  assert.match(html, /나중에 할게요/);
  for (const [locale, lead] of [["en", "Two steps and you are making images"], ["zh-Hans", "两步即可开始生成"], ["zh-Hant", "兩個步驟就能開始生成"]] as const) {
    view.setLocale(locale);
    assert.match(view.welcome(), new RegExp(lead), locale);
  }
});

test("the welcome offers ChatGPT and Grok accounts in a product build, and the API key choice only in a development build", async () => {
  const product = await loadWelcome(PRODUCT), development = await loadWelcome(DEVELOPMENT);
  product.setLocale("ko"); development.setLocale("ko");
  assert.deepEqual(choiceTitles(product.welcome()), ["ChatGPT", "Grok"], "the Grok choice stays (decision 19)");
  assert.deepEqual(choiceTitles(development.welcome()), ["ChatGPT", "Grok", "API 키"]);
  assert.match(product.welcome(), /Grok 계정을 연결해요/);
  assert.doesNotMatch(product.welcome(), /API 키|OpenAI|Gemini/);
});

test("the welcome stays away while any account is connected, while a status is unread, and while the account service starts", async () => {
  const view = await loadWelcome(PRODUCT);
  view.setLocale("ko");
  const keys = { gemini: { configured: false }, vertex: { configured: false } };
  assert.equal(view.welcome({ oauth: { status: "ready" }, grok: { status: "offline" }, keys }), "");
  assert.equal(view.welcome({ oauth: { status: "auth_required" }, grok: { status: "ready" }, keys }), "");
  assert.equal(view.welcome({ oauth: { status: "starting" }, grok: { status: "offline" }, keys }), "");
  assert.equal(view.welcome({ oauth: null, grok: { status: "offline" }, keys }), "");
});

interface Section {
  setLocale(locale: string): void;
  section(): string;
  blocked(state: Record<string, unknown>): string;
  toggle(state: Record<string, unknown>): string;
  storedEngine(raw: string): string;
  mpwNode(data: Record<string, unknown>): string;
}

async function loadSection(buildEnv: string): Promise<Section> {
  return loadUiModule<Section>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { useMpwStore } from "./ui/src/store/mpwStore";
    import { AccountCreditsSection } from "./ui/src/components/settings/AccountCreditsSection.tsx";
    import { MpwBlockedNotice } from "./ui/src/components/composer/MpwBlockedNotice.tsx";
    import { MpwToggle } from "./ui/src/components/composer/MpwToggle.tsx";
    import { ReactFlowProvider } from "@xyflow/react";
    import { PromptWorkflowNode } from "./ui/src/components/node-canvas/PromptWorkflowNode.tsx";
    import { readMpwPreferences } from "./ui/src/lib/mpwPreferences.ts";
    export const setLocale = (locale) => { Object.assign(useAppStore.getState(), { locale }); };
    export const section = () => renderToStaticMarkup(createElement(AccountCreditsSection));
    export const blocked = (state) => { Object.assign(useMpwStore.getInitialState(), state); return renderToStaticMarkup(createElement(MpwBlockedNotice)); };
    export const toggle = (state) => { Object.assign(useMpwStore.getInitialState(), state); return renderToStaticMarkup(createElement(MpwToggle)); };
    export const mpwNode = (data) => renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(PromptWorkflowNode, { id: "mpw", selected: false,
      data: { nodeType: "mpw", prompt: "", clientId: "c", serverNodeId: null, parentServerNodeId: null, imageUrl: null, status: "idle", pendingRequestId: null, ...data } })));
    export const storedEngine = (raw) => { globalThis.localStorage = { getItem: () => raw }; return readMpwPreferences().engine; };`, [], buildEnv);
}

test("settings > Account & credits: connect an account first, then the credit plan card that says 'coming soon' and offers nothing to press", async () => {
  const view = await loadSection(PRODUCT);
  view.setLocale("ko");
  const html = view.section();
  const connections = html.indexOf('id="settings-account-connections"'), prompt = html.indexOf('id="settings-account-prompt"'), plan = html.indexOf('id="settings-account-plan"');
  assert.ok(connections >= 0 && plan > connections && prompt > plan, "image accounts block, the plan right under it (so it is on the first screen), then the prompt polishing accounts block, all at one level");
  assert.match(html, /<h4 id="settings-account-connections-title"[^>]*>이미지 계정\(ChatGPT·Grok\)<\/h4>/);
  assert.match(html, /크레딧은 차감되지 않습니다\. 사용량은 연결한 계정의 한도에서 빠집니다\./, "said in the page, not folded behind a tip");
  assert.match(html, /<h4 id="settings-account-prompt-title"[^>]*>프롬프트 다듬기 계정<\/h4>/, "the prompt polishing accounts are their own block");
  assert.doesNotMatch(html, /Codex · ChatGPT|Grok · xAI/, "the accounts are named ChatGPT and Grok");
  assert.match(html, /<legend>ChatGPT<\/legend>/);
  assert.match(html, /<h4 id="settings-account-plan-title"[^>]*>크레딧 플랜<\/h4>/);
  assert.match(html, /<h4 id="settings-account-prompt-title"[^>]*>/, "the three blocks share the h4 level");
  assert.match(html, /data-plan-phase="loading"/, "before the first read answers; no cloud is 'coming soon', see credit-plan-ui");
  const planHtml = html.slice(plan);
  assert.doesNotMatch(planHtml, /<button[^>]*>크레딧 플랜 보기<\/button>/, "the unavailable plan has no action button");
  assert.match(planHtml, /크레딧은 HeiTuz 안에서만 쓰며 다른 사람에게 넘길 수 없습니다\./);
  assert.match(planHtml, /정책에 걸리는 요청은 크레딧이 불필요하게 소모될 수 있습니다\./);
  assert.doesNotMatch(planHtml, /[$₩]|\d+\s*원|\d+\s*크레딧|플랜 이름|Starter|Pro\b|잔액|다음 지급일|만료 예정/, "no plan name, price, balance or date before P6a");
  assert.doesNotMatch(html, /settings-account-imggen2|HeiTuz 로그인/, "the HeiTuz sign-in block stays hidden until it exists");
  assert.doesNotMatch(html, /무료|구독|앱 크레딧/);
  assert.doesNotMatch(html, /<details/, "no development routes in a product build");
  assert.match(html, /Claude Code/, "Claude Code is a text AI account in every build");
  assert.doesNotMatch(html, /settings-account-cli|Codex CLI|codex login/, "connected accounts do not require a separate CLI login");
  assert.deepEqual(html.match(/<button[^>]*>(?:<[^>]+>)*(?:ChatGPT|Grok) 연결(?:<[^>]+>)*<\/button>/g)?.length, 2, "one login button per account (ChatGPT, Grok) while their state is not read, not a second card repeating them");
  assert.equal(html.match(/data-account-state="unknown"/g)?.length, 2, "and both say the state is being checked until the server has answered");
  assert.doesNotMatch(html, /OAuth|API 키|xAI Images API|OAUTH/i, "no development route words in the product");
});

test("settings > Account & credits: a development build adds a folded developer-routes block with the key and local-tool cards", async () => {
  const view = await loadSection(DEVELOPMENT);
  view.setLocale("ko");
  const html = view.section();
  assert.match(html, /<details class="account-block account-block--dev"><summary class="account-block__title">개발자 경로<\/summary>/);
  assert.ok(html.indexOf("<details") > html.indexOf('id="settings-account-plan"'), "after the plan block");
  assert.doesNotMatch(html, /<details[^>]*\sopen/, "folded until asked for");
  assert.match(html, /Claude Code/);
  assert.ok(html.indexOf("<h4>ChatGPT</h4>") > html.indexOf("<details"), "the OAuth session cards moved into the developer block");
  view.setLocale("en");
  assert.match(view.section(), /Developer routes/);
});

test("the notice for MPW with no usable account has connect and turn-off buttons, no credit way in the beta, and nothing shows otherwise", async () => {
  const view = await loadSection(PRODUCT);
  view.setLocale("ko");
  const none = { codex: false, claude: false, grok: false };
  const base = { enabled: true, engine: "codex", models: { codex: "gpt-6-luna", claude: "", grok: "" }, modelOptions: { codex: ["gpt-6-luna"], claude: [], grok: [] } };
  const html = view.blocked({ ...base, connected: none, statusKnown: true });
  assert.match(html, /<div class="mpw-blocked" role="alert">/);
  assert.match(html, /프롬프트 다듬기 연결 안 됨 · 생성 전 연결 필요/);
  const buttons = html.match(/<button[^>]*>[^<]*<\/button>/g) ?? [];
  assert.match(html, /크레딧은 차감되지 않습니다/, "the account way says no credits are charged");
  assert.equal(buttons.length, 2, "no credit plan answers here, so the credit way is not drawn");
  assert.match(buttons[0]!, /mpw-switch__action--primary[^>]*>계정 연결<\/button>/, "connecting is the main action");
  assert.doesNotMatch(buttons[0]!, /disabled/);
  assert.doesNotMatch(html, /크레딧으로 다듬기/);
  assert.match(buttons[1]!, />프롬프트 다듬기 끄기<\/button>/);
  assert.doesNotMatch(buttons[1]!, /disabled/);
  assert.equal(view.blocked({ ...base, connected: none, statusKnown: false }), "", "not read yet: nothing is said");
  assert.equal(view.blocked({ ...base, connected: { ...none, codex: true }, statusKnown: true }), "", "connected: nothing to say");
  assert.equal(view.blocked({ ...base, enabled: false, connected: none, statusKnown: true }), "", "MPW off: nothing to stop");
  view.setLocale("en");
  const en = view.blocked({ ...base, connected: none, statusKnown: true });
  assert.doesNotMatch(en, /Refine with credits/);
  assert.match(en, />Turn off prompt polishing<\/button>/);
  view.blocked({ ...base, enabled: false, connected: none, statusKnown: false });
});

test("the generate button is off while MPW is stopped, and the settings list the account section first", () => {
  const button = readFileSync("ui/src/components/GenerateButton.tsx", "utf8");
  assert.match(button, /const mpwBlocked = useMpwRunBlocked\(\)/);
  assert.match(button, /disabled=\{entryBlocked \|\| missingBlocked \|\| refsOver \|\| preparing \|\| blocked \|\| mpwBlocked \|\| creditsStopped \|\| templateOnlyStopped \|\| cooldown > 0\}/);
  assert.ok(button.indexOf("<MpwBlockedNotice />") < button.indexOf('className={`generate-btn'), "the reason sits above the button");
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    const dictionary = JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf8"));
    assert.equal(typeof dictionary.settings.sections.account.title, "string", `${locale} title`);
    assert.equal(Object.keys(dictionary.settings.sections)[0], "account", `${locale}: the section list starts with the account section`);
  }
});

test("every connect button opens the account block and every credit-plan link opens the plan block", () => {
  for (const file of ["components/home/HomeAccount.tsx", "components/form/FormSections.tsx", "components/composer/MpwBlockedNotice.tsx", "components/OnboardingPopup.tsx", "components/Toast.tsx"]) {
    assert.match(readFileSync(`ui/src/${file}`, "utf8"), /openAccountSettings\("connections"\)/, file);
  }
  // A.6: the two ways are the notice's alone (refining on and stopped); the switch draws none, so the create form has one connect button.
  assert.match(readFileSync("ui/src/components/composer/MpwBlockedNotice.tsx", "utf8"), /<MpwWays \/>/);
  assert.doesNotMatch(readFileSync("ui/src/components/composer/MpwToggle.tsx", "utf8"), /<MpwWays \/>/);
  for (const file of ["components/home/HomeAccount.tsx", "components/run-plan/CreditsBlocked.tsx"]) {
    assert.match(readFileSync(`ui/src/${file}`, "utf8"), /openAccountSettings\("plan"\)/, file);
  }
  const section = readFileSync("ui/src/components/settings/AccountCreditsSection.tsx", "utf8");
  assert.match(section, /id="settings-account-connections"[^>]*tabIndex=\{-1\}/, "a block that takes focus can be focused");
  assert.match(section, /id="settings-account-plan"[^>]*tabIndex=\{-1\}/);
  assert.match(readFileSync("ui/src/lib/settingsFocus.ts", "utf8"), /navigateTo\("settings", "account"\)/);
});

test("no screen reaches a provider or the server to show these states: opening them is reading only", () => {
  for (const file of ["ui/src/components/home/HomeAccount.tsx", "ui/src/components/settings/AccountCreditsSection.tsx", "ui/src/components/composer/MpwBlockedNotice.tsx",
    "ui/src/lib/homeAccountState.ts", "ui/src/lib/onboardingGate.ts", "ui/src/lib/mpwGate.ts", "ui/src/lib/settingsFocus.ts", "ui/src/lib/settingsFocusRequest.ts"]) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /fetch\(|jsonFetch|planTemplateRun|submitTemplateRun|postRun|\/api\//, file);
  }
});

const mpwBase = { enabled: true, engine: "codex", models: { codex: "gpt-6-luna", claude: "", grok: "" }, modelOptions: { codex: ["gpt-6-luna"], claude: [], grok: [] } };
const noAccounts = { codex: false, claude: false, grok: false };

test("a connected account whose saved model is not served is told apart from no account: its own reason, and no connect button", async () => {
  const view = await loadSection(PRODUCT);
  view.setLocale("ko");
  const html = view.blocked({ ...mpwBase, models: { ...mpwBase.models, codex: "retired-model" }, connected: { ...noAccounts, codex: true }, statusKnown: true });
  assert.match(html, /<div class="mpw-blocked" role="alert">/);
  assert.match(html, /선택한 계정은 연결됐지만 고른 프롬프트 다듬기 모델을 쓸 수 없습니다/);
  assert.doesNotMatch(html, /프롬프트 다듬기 연결 안 됨/);
  const buttons = html.match(/<button[^>]*>[^<]*<\/button>/g) ?? [];
  assert.equal(buttons.length, 1, "connecting again does not help: only turning MPW off is offered");
  assert.match(buttons[0]!, />프롬프트 다듬기 끄기<\/button>/);
});

test("the switch does not say the same thing as the notice: a stopped run is explained once, a usable account says so, an unread one says nothing", async () => {
  const view = await loadSection(PRODUCT);
  view.setLocale("ko");
  const hint = (state: Record<string, unknown>) => view.toggle({ ...mpwBase, phase: "idle", ...state }).match(/<p role="status" class="mpw-switch__hint">([^<]*)<\/p>/)?.[1] ?? null;
  assert.equal(hint({ connected: noAccounts, statusKnown: true }), null, "stopped: the notice above the button says why");
  assert.equal(hint({ connected: noAccounts, statusKnown: false }), null, "not read yet: nothing is said about the connection");
  assert.equal(hint({ connected: { ...noAccounts, codex: true }, statusKnown: true, models: { ...mpwBase.models, codex: "retired-model" } }), null, "a model that is not served is the notice's too");
  assert.equal(hint({ connected: { ...noAccounts, codex: true }, statusKnown: true }), "선택한 연결 사용 가능");
  assert.equal(hint({ connected: noAccounts, statusKnown: true, phase: "preparing" }), "프롬프트를 향상하는 중");
});

test("a saved engine is read back in every build, and an unknown one becomes Codex", async () => {
  const product = await loadSection(PRODUCT), development = await loadSection(DEVELOPMENT);
  const saved = (engine: string) => JSON.stringify({ enabled: true, engine, models: {} });
  assert.equal(product.storedEngine(saved("claude")), "claude");
  assert.equal(product.storedEngine(saved("unknown")), "codex");
  assert.equal(product.storedEngine(saved("grok")), "grok");
  assert.equal(product.storedEngine("not json"), "codex");
  assert.equal(development.storedEngine(saved("claude")), "claude");
});

test("the node canvas offers the engines the other screens offer: one MPW node picks the account inside, Claude in every build, and a saved one still shows what it is", async () => {
  const product = await loadSection(PRODUCT), development = await loadSection(DEVELOPMENT);
  // The first select of an MPW node is its AI account; "" inherits the default engine.
  const accounts = (html: string) => [...html.match(/<select[^>]*>(.*?)<\/select>/)![1]!.matchAll(/<option value="([^"]*)"/g)].map((match) => match[1]);
  assert.deepEqual(accounts(product.mpwNode({})), ["", "codex", "grok", "claude"]);
  assert.deepEqual(accounts(development.mpwNode({})), ["", "codex", "grok", "claude"]);
  assert.deepEqual(accounts(product.mpwNode({ mpwEngine: "claude", authModelNode: true })), ["", "codex", "grok", "claude"], "a saved Claude account model node keeps its account");
  // The quick add has no account model picker of its own: MPW is added from the node list like every other node.
  const panel = readFileSync("ui/src/components/node-canvas/NodeStudioSidebarPanels.tsx", "utf8");
  assert.doesNotMatch(panel, /AuthModelNodePicker|auth-/);
  const node = readFileSync("ui/src/components/node-canvas/PromptWorkflowNode.tsx", "utf8");
  assert.match(node, /<option value="claude" disabled=\{!connected\.claude\}>/, "the account list of an MPW node");
});

test("a video run is not held by MPW: the button and the notice leave out video, as the entry does", () => {
  const button = readFileSync("ui/src/components/GenerateButton.tsx", "utf8");
  assert.match(button, /const video = useAppStore\(\(s\) => effectiveCoreGenerationMode\(s\) === "video"\)/);
  assert.match(button, /const mpwBlocked = useMpwRunBlocked\(\) && !video/);
  assert.match(button, /\{video \? null : <MpwBlockedNotice \/>\}/);
  const entry = readFileSync("ui/src/store/storeGenerateEntryImpl.ts", "utf8");
  assert.ok(entry.indexOf('mode === "video"') < entry.indexOf("mpwStopsEntry(get)"), "the entry goes to the video path before the MPW check");
});

test("every template run passes the MPW stop, and the settings page lands on the section it was opened at", () => {
  const run = readFileSync("ui/src/store/storeFormRun.ts", "utf8");
  assert.match(run, /export async function submitFormRunImpl\([^)]*\): Promise<void> \{\n  if \(await mpwStopsBindings\(bindings, get\)\) return;/);
  const entry = readFileSync("ui/src/store/storeGenerateEntryImpl.ts", "utf8");
  assert.equal((entry.match(/useMpwStore\.getState\(\)\.enabled && await mpwStopsEntry\(get\)/g) ?? []).length, 3, "the press, and both continuations after the size dialog");
  const scroll = readFileSync("ui/src/components/settings/useSettingsScroll.ts", "utf8");
  // A layout effect: it runs before the passive effect of a block that was asked for focus, so the scroll to the section's top cannot undo the block's scrollIntoView.
  assert.match(scroll, /useLayoutEffect\(\(\) => \{\n    if \(chosenHere\.current === active\) return;\n    setActiveTab\(tabOfSection\(active\)\);\n    jumpTo\(active\);\n  \}, \[active, jumpTo\]\);/);
});

test("the notice and its buttons are styled, and the buttons are full-size touch targets", () => {
  const css = readFileSync("ui/src/styles/form-run.css", "utf8");
  for (const selector of [".mpw-blocked", ".mpw-blocked__reason", ".mpw-blocked__actions"]) assert.ok(css.includes(`${selector} {`), selector);
  assert.match(css, new RegExp(String.raw`\.mpw-blocked__actions \{[^}]*flex-wrap: wrap;[^}]*gap: ${len(8)};`));
  assert.match(css, new RegExp(String.raw`\.mpw-switch__action \{\n  min-height: ${touchLen()};`));
});

test("the connection card and the MPW settings hold no hardcoded Korean, and their dictionary keys exist in all four languages", () => {
  for (const file of ["ui/src/components/settings/MpwAccountConnections.tsx", "ui/src/components/settings/MpwSettings.tsx", "ui/src/components/settings/AccountCreditsSection.tsx"]) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /[가-힣]/, file);
  }
  const keys = ["modelUnavailable", "connect.title", "connect.refresh", "connect.refreshing", "connect.claudeHelp", "connect.claudeStart",
    "connect.claudeWaiting", "connect.cancel", "connect.claudeComplete", "connect.claudeCanceled", "connect.claudeError", "accountLabel.codex", "accountLabel.claude", "accountLabel.grok",
    "settings.flow", "settings.flowNote", "settings.modelTitle", "settings.modelBody", "settings.modelNote", "settings.statusOk", "settings.statusNeed", "settings.accountLabel", "settings.modelLabel", "settings.saved"];
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    const mpw = JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf8")).mpw;
    for (const key of keys) {
      const value = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], mpw);
      assert.ok(typeof value === "string" && value.length > 0, `${locale}: mpw.${key}`);
    }
  }
});

test("a settings action that cannot be pressed is drawn as unavailable, and the notice under the selects is not the effort marker", () => {
  const css = readFileSync("ui/src/styles/canvas-viewer.css", "utf8");
  assert.match(css, /\.settings-action-btn:hover:not\(:disabled\) \{/);
  assert.match(css, /\.settings-action-btn:disabled \{[^}]*border: 1px dashed var\(--border-strong\);[^}]*color: var\(--text-faint\);[^}]*cursor: not-allowed;/);
  const notice = readFileSync("ui/src/components/genModelSelect/ModelSelectNotice.tsx", "utf8");
  assert.match(notice, /"gen-provider-model__catalog-state"/);
  assert.doesNotMatch(notice, /trigger-effort/);
});
