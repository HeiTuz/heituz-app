import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { loadUiModule } from "./_renderUi.ts";

const capabilities = buildServerModelCapabilities(12).capabilities;

/**
 * The create form's own pieces (P5b S7), rendered to markup: the MPW switch, the note that a request left the template, and the
 * steps behind the form. The whole screen is exercised in a browser by tests/create-workspace-ui.test.ts.
 */

interface Rendered {
  setLocale(locale: string): void;
  setMpw(patch: Record<string, unknown>): void;
  toggle(): string;
  notice(): string;
  badge(): string;
  steps(): string;
  header(): string;
  setModelList(list: unknown): void;
  connectHint(provider: string, connection: { state: string; lanes?: readonly string[] }, imageModel?: string): string;
  /** What the credit read answers (null: not read yet). */
  setCredit(answer: Record<string, unknown> | null): void;
}

/** The home screen's connection hook and the credit read ask the server; the test says what they answered. */
const connectionStandIn: Plugin = { name: "connection-stand-in", setup(b) {
  b.onResolve({ filter: /home\/HomeAccount$/ }, () => ({ path: "account", namespace: "stand-in-account" }));
  b.onResolve({ filter: /useCreditPlan$/ }, () => ({ path: "credit", namespace: "stand-in-account" }));
  b.onLoad({ filter: /.*/, namespace: "stand-in-account" }, (args) => ({ loader: "js", contents: args.path === "credit"
    ? "export const useCreditPlan = () => globalThis.__credit ?? null;"
    : "export const useSubscriptionConnection = () => globalThis.__connection;" }));
} };

/** `devBuild`: a development build (`IS_DEV_UI`); the default is a product build. */
async function load(devBuild = false): Promise<Rendered> {
  return loadUiModule<Rendered>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { useMpwStore } from "./ui/src/store/mpwStore";
    import { MpwToggle } from "./ui/src/components/composer/MpwToggle.tsx";
    import { MpwBlockedNotice } from "./ui/src/components/composer/MpwBlockedNotice.tsx";
    import { ClassicRouteBadge, FormConnectHint, FormTemplateHeader, StepsPreview } from "./ui/src/components/form/FormSections.tsx";
    export const setLocale = (locale) => { Object.assign(useAppStore.getState(), { locale }); };
    // Server rendering reads a store's initial state, so the test changes that object.
    export const setMpw = (patch) => { Object.assign(useMpwStore.getInitialState(), patch); };
    export const toggle = () => renderToStaticMarkup(createElement(MpwToggle));
    export const notice = () => renderToStaticMarkup(createElement(MpwBlockedNotice));
    export const badge = () => renderToStaticMarkup(createElement(ClassicRouteBadge, { id: "badge" }));
    export const steps = () => renderToStaticMarkup(createElement(StepsPreview));
    export const header = () => renderToStaticMarkup(createElement(FormTemplateHeader));
    export const setModelList = (modelCapabilities) => { Object.assign(useAppStore.getState(), { modelCapabilities }); };
    export const setCredit = (answer) => { globalThis.__credit = answer; };
    export const connectHint = (provider, connection, imageModel = null) => { Object.assign(useAppStore.getState(), { provider, imageModel }); globalThis.__connection = connection; return renderToStaticMarkup(createElement(FormConnectHint)); };`, [connectionStandIn], devBuild ? '{"DEV":true}' : "{}");
}

test("MPW is a real switch: named by its label, off and unavailable until an engine is connected, and it asks for no connection while it is off", async () => {
  const view = await load();
  view.setLocale("ko");
  view.setMpw({ enabled: false, connected: { codex: false, claude: false, grok: false } });
  const html = view.toggle();
  const button = html.match(/<input[^>]*role="switch"[^>]*>/)?.[0] ?? "";
  assert.ok(button && !/\schecked=/.test(button), "off");
  assert.match(button, /aria-disabled="true"/, "off, and cannot be switched on while nothing is connected");
  assert.match(html, /다듬기/);
  assert.match(html, /<p class="mpw-switch__hint">계정 연결 필요<\/p>/, "MPW runs on a connected account, said once");
  const ways = html.match(/<button[^>]*>[^<]*<\/button>/g)?.filter((tag) => !tag.includes('role="switch"')) ?? [];
  assert.deepEqual(ways, [], "A.6: the connect button and the credit way belong to the blocked notice (refining on); the form's one connect button is the image account's");
  assert.doesNotMatch(html, /크레딧으로 다듬기/);
  assert.doesNotMatch(html, /OFF|ON</, "no on/off words pretending to be a state");
  view.setLocale("en");
  const en = view.toggle();
  assert.match(en, /Account connection needed<\/p>/);
  assert.doesNotMatch(en, /Refine with credits/);
});

test("A.6: the way to connect a refining account, and the credit way ('refine with credits · coming soon'), show only where the refining is on and stopped", async () => {
  const view = await load();
  view.setLocale("ko");
  view.setCredit({ state: "ready", accountId: "a", paymentsOpen: true, view: {} });
  const none = { codex: false, claude: false, grok: false };
  const base = { engine: "codex", models: { codex: "gpt-6-luna", claude: "", grok: "" }, modelOptions: { codex: ["gpt-6-luna"], claude: [], grok: [] }, connected: none, statusKnown: true, phase: "idle" };
  const buttonsOf = (html: string) => (html.match(/<button[^>]*>[^<]*<\/button>/g) ?? []).filter((tag) => !tag.includes('role="switch"'));
  // Off: neither the switch nor the notice offers anything, even where credit payments are open.
  view.setMpw({ ...base, enabled: false });
  assert.deepEqual(buttonsOf(view.toggle()), []);
  assert.equal(view.notice(), "");
  // On and stopped: the notice carries both ways, the credit one kept (off, with its reason) and nowhere else.
  view.setMpw({ ...base, enabled: true });
  const notice = view.notice();
  assert.match(notice, /<button[^>]*disabled[^>]*>크레딧으로 다듬기 · 준비 중<\/button>/);
  assert.match(notice, />계정 연결<\/button>/);
  assert.equal(buttonsOf(view.toggle()).length, 0, "the switch itself offers no connect button while the notice is up");
  view.setMpw({ enabled: false });
  view.setCredit(null);
});

test("switched on, the engine and the model that refine the prompt are chosen right there", async () => {
  const view = await load();
  view.setLocale("ko");
  view.setMpw({ enabled: true, engine: "codex", models: { codex: "gpt-6-luna", claude: "", grok: "" }, connected: { codex: true, claude: false, grok: false },
    modelOptions: { codex: ["gpt-6-luna"], claude: [], grok: [] } });
  const html = view.toggle();
  assert.match(html.match(/<input[^>]*role="switch"[^>]*>/)?.[0] ?? "", /\schecked=""/);
  assert.match(html, /aria-label="프롬프트 다듬기 계정"/);
  assert.match(html, /aria-label="프롬프트 다듬기 모델"/);
  assert.doesNotMatch(html, /계정 연결 필요/, "connected, so nothing to connect");
  view.setMpw({ enabled: false, connected: { codex: false, claude: false, grok: false }, modelOptions: { codex: [], claude: [], grok: [] } });
});

test("a request that left the template says so in words in a development build only, and the form names its template", async () => {
  const view = await load(true);
  view.setLocale("ko");
  assert.match(view.badge(), /<p id="badge" role="status" class="form-classic-badge">이 구성은 기존 생성 경로로 실행됩니다 · 워크플로로 옮길 수 없음<\/p>/);
  assert.match(view.header(), /기본 이미지<\/span><span class="form-template__version">v1</);
  view.setLocale("en");
  assert.match(view.badge(), /existing generation path/);
  // B.6: the words name the engine's route, which is not for a person to choose, so a product build draws none (the create screen says why in its own words).
  const product = await load();
  product.setLocale("ko");
  assert.equal(product.badge(), "");
});

test("the steps behind the form show MPW as a dashed, skipped step while it is off", async () => {
  const view = await load();
  view.setLocale("ko");
  view.setMpw({ enabled: false });
  const off = view.steps();
  assert.match(off, /<summary[^>]*>단계<\/summary>/);
  assert.match(off, /data-skipped="true">프롬프트 다듬기<small>건너뜀<\/small>/);
  view.setMpw({ enabled: true });
  assert.doesNotMatch(view.steps(), /data-skipped/);
  view.setMpw({ enabled: false });
});

test("a model on the user's own account with no account connected says to connect one; nothing is claimed before the server has answered", async () => {
  const view = await load();
  view.setModelList(capabilities);
  view.setLocale("ko");
  const hint = view.connectHint("oauth", { state: "disconnected" }, "gpt-6-luna");
  assert.match(hint, /<p role="status" class="form-connect">먼저 계정을 연결하세요<button[^>]*>계정 연결<\/button><\/p>/);
  assert.equal(view.connectHint("oauth", { state: "unknown" }, "gpt-6-luna"), "", "not answered yet: no card flashing by");
  assert.equal(view.connectHint("oauth", { state: "connected", lanes: ["Codex"] }, "gpt-6-luna"), "");
  assert.equal(view.connectHint("api", { state: "disconnected" }, "gpt-5.6-luna"), "", "a key lane has no account to connect");
  view.setLocale("en");
  assert.match(view.connectHint("grok", { state: "disconnected" }, "grok-imagine-image"), /Connect an account first/);
});

test("a credit model never asks for a connection: it needs none, and in a product build it says the plans are not open yet only when no cloud exists", async () => {
  const view = await load();
  view.setModelList(capabilities);
  view.setLocale("ko");
  const kie = capabilities.find((capability) => capability.billing === "credits");
  assert.ok(kie, "the capability list has a credit model");
  for (const connection of [{ state: "disconnected" }, { state: "unknown" }, { state: "connected", lanes: ["Codex"] }]) {
    view.setCredit({ state: "unavailable" });
    const hint = view.connectHint(kie.lane, connection, kie.model);
    assert.doesNotMatch(hint, /먼저 계정을 연결하세요|계정 연결/, `${connection.state}: no connect request`);
    assert.match(hint, /크레딧 플랜 · 준비 중/, "no cloud: the credit plans do not exist in this build");
    // Every other credit state can be asked (the plan dialog answers), so it is never "coming soon" and never a connect request.
    for (const answer of [null, { state: "signedOut" }, { state: "error", code: "X" }, { state: "ready", accountId: "a", paymentsOpen: true, view: {} }]) {
      view.setCredit(answer);
      const open = view.connectHint(kie.lane, connection, kie.model);
      assert.equal(open, "", `${connection.state} ${JSON.stringify(answer)}: nothing to say`);
    }
  }
  assert.equal(view.connectHint("oauth", { state: "disconnected" }, "not-listed-model"), "", "a model the list does not know claims nothing");
});
