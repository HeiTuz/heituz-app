import assert from "node:assert/strict";
import test from "node:test";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { loadRealStorePage } from "./_realStorePage.ts";

/**
 * The create form with the fal lane selected (P5b S11c), drawn from the real app store: the lane in the settings list, the size
 * picker, the one-image count, the quality that only the GPT model has, the notice that stops a form the template cannot carry,
 * and the queue facts in the details. Nothing here sends anything.
 */

const capabilities = buildServerModelCapabilities(12).capabilities;

interface Page {
  panel(state: Record<string, unknown>): string;
  button(state: Record<string, unknown>): string;
  select(state: Record<string, unknown>): string;
  facts(state: Record<string, unknown>): string;
  setLanes(lanes: Record<string, string>): Promise<void>;
  /** What the fake `/api/credit-plan` answers (null: the read fails). Before the first call nothing was read: the credit state is `loading`. */
  setCredit(answer: Record<string, unknown> | null): Promise<void>;
}
const loadPage = (buildEnv: string): Promise<Page> => loadRealStorePage<Page>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { GenerationControlsPanel } from "./ui/src/components/GenerationControlsPanel.tsx";
  import { GenerateButton } from "./ui/src/components/GenerateButton.tsx";
  import { ProviderStatusSelect } from "./ui/src/components/settings/ProviderStatusSelect.tsx";
  import { CapabilityFacts } from "./ui/src/components/form/CapabilityFacts.tsx";
  import { activeCapabilityOf } from "./ui/src/lib/capabilityFacts.ts";
  import { refreshLaneCatalog, subscribeLaneCatalog } from "./ui/src/lib/laneCatalog.ts";
  import { refreshCreditPlan } from "./ui/src/hooks/useCreditPlan.ts";
  import { useAppStore } from "./ui/src/store/useAppStore";
  const put = (state) => Object.assign(useAppStore.getInitialState(), state);
  export const panel = (state) => { put(state); return renderToStaticMarkup(createElement(GenerationControlsPanel, { providerStatus: false })); };
  export const button = (state) => { put(state); return renderToStaticMarkup(createElement(GenerateButton, {})); };
  export const select = (state) => { put(state); return renderToStaticMarkup(createElement(ProviderStatusSelect)); };
  // The details open on a click; a server render of the open state is the same markup.
  export const facts = (state) => { put(state); return renderToStaticMarkup(createElement(CapabilityFacts, { capability: activeCapabilityOf(useAppStore.getInitialState()), defaultOpen: true })); };
  let subscribed = false, laneAnswer = {}, creditAnswer = null;
  globalThis.fetch = async (url) => String(url).includes("credit-plan")
    ? (creditAnswer ? Response.json(creditAnswer) : new Response("{}", { status: 500 }))
    : Response.json({ ok: true, lanes: Object.fromEntries(Object.entries(laneAnswer).map(([id, status]) => [id, { status, models: { image: [], video: [] } }])) });
  export async function setLanes(lanes) {
    laneAnswer = lanes;
    if (!subscribed) { subscribed = true; subscribeLaneCatalog(() => {}); }
    await refreshLaneCatalog();
  }
  export async function setCredit(answer) { creditAnswer = answer; await refreshCreditPlan(); }`, buildEnv);

const fal = (over: Record<string, unknown> = {}) => ({
  locale: "ko", modelCapabilities: capabilities, provider: "fal", imageModel: "seedream-5-5", sizePreset: "fal:3:2:2K", uiMode: "classic",
  quality: "low", format: "png", count: 3, multimode: true, insertedPrompts: [], storyboardActive: false, selectedElementIds: [],
  providerUrlReference: null, videoModelSelected: false, referenceImages: [], trayItems: [], prompt: "a harbour", ...over,
});
const options = (html: string, label: string): string[] => {
  const select = html.match(new RegExp(`<select[^>]*aria-label="${label}"[^>]*>([\\s\\S]*?)</select>`));
  return [...(select?.[1] ?? "").matchAll(/<option value="([^"]*)"/g)].map((match) => match[1]!);
};
const generateButton = (html: string): string => html.match(/<button[^>]*generate-btn[^>]*>/)?.[0] ?? "";

test("the settings list offers fal as a lane that can be picked, next to the others", async () => {
  const { select } = await loadPage('{"DEV":true}');
  const html = select(fal());
  const option = (value: string) => html.match(new RegExp(`<option value="core:${value}"[^>]*>`))?.[0];
  assert.ok(option("fal"), "fal is listed");
  assert.doesNotMatch(option("fal")!, /disabled/, "and can be picked: the old rule disabled it because its classic surface is refused");
  assert.match(option("fal")!, /selected/);
  assert.doesNotMatch(option("oauth")!, /disabled/);
  assert.match(html, /크레딧 모델 \(개발 키\)/, "a development build names what it is");
});

test("the fal panel: a ratio and a tier (the KIE table), no quality, the count locked at one, no multimode", async () => {
  const { panel } = await loadPage("{}");
  const html = panel(fal());
  assert.deepEqual(options(html, "종횡비"), ["1:1", "4:3", "3:4", "16:9", "9:16", "2:3", "3:2", "21:9"], "only the ratios KIE takes");
  assert.deepEqual(options(html, "해상도"), ["1K", "1.5K", "2K"]);
  assert.match(html, /<option value="3:2" selected="">/);
  assert.match(html, /<option value="2K" selected="">/);
  assert.deepEqual(options(html, "품질"), [], "Seedream 5.5 has no quality to choose");
  assert.deepEqual(options(html, "개수"), ["1"], "one image, whatever the saved count is");
  assert.match(html, /<select[^>]*aria-label="개수"[^>]* disabled=""/);
  assert.match(html, /이 모델은 한 번에 1장씩 만듭니다/);
  assert.doesNotMatch(html, /multimode-toggle/, "fal has no multimode");
  assert.doesNotMatch(html, /검열|moderation/i, "and reads no moderation");
  assert.doesNotMatch(html, /kie-size-options|KIE/);
  assert.match(html, /요청 크기는 비율 기준이며/, "the size is a ratio, and the note says the pixels are the model's");
  for (const locale of ["en", "zh-Hans", "zh-Hant"]) {
    const other = panel(fal({ locale }));
    assert.doesNotMatch(other, /form\.templateOnly|count\.fixedOne|provider\.falCompatBody/, `${locale}: no key left bare`);
    assert.deepEqual(options(other, locale === "en" ? "Count" : locale === "zh-Hans" ? "数数" : "數數"), ["1"], `${locale}: locked at one`);
  }
});

test("KIE keeps its own picker with its background choices, and a GPT lane keeps the counts and the multimode switch", async () => {
  const { panel } = await loadPage('{"DEV":true}');
  const kie = panel(fal({ provider: "kie", imageModel: "gpt-image-2-text-to-image", sizePreset: "kie:16:9:2K" }));
  assert.match(kie, /kie-size-options/);
  assert.deepEqual(options(kie, "해상도"), ["1K", "2K", "4K"]);
  assert.match(kie, /<option value="16:9" selected="">/);
  assert.doesNotMatch(kie, /ratio-tier-size-options/);
  const gpt = panel(fal({ provider: "oauth", imageModel: "gpt-6-luna", sizePreset: "1024x1024", multimode: false }));
  assert.ok(options(gpt, "개수").length > 5, "the picker offers the whole range");
  assert.match(gpt, /multimode-toggle/);
});

test("the button is off and says why while the form carries something the template cannot; it clears when that is removed", async () => {
  const { button, setLanes } = await loadPage('{"DEV":true}');
  await setLanes({ fal: "ready", oauth: "ready" });
  const plain = button(fal());
  assert.doesNotMatch(generateButton(plain), /disabled/, "a plain fal form on a ready lane can be sent");
  assert.doesNotMatch(plain, /template-only-notice/);
  const blocked = button(fal({ insertedPrompts: [{ id: "a", text: "x" }], storyboardActive: true }));
  assert.match(generateButton(blocked), /disabled/);
  assert.match(blocked, /<div class="mpw-blocked" role="alert" id="template-only-notice">/);
  const notice = blocked.slice(blocked.indexOf('id="template-only-notice"'));
  assert.equal((notice.slice(0, notice.indexOf("</ul>")).match(/<li>/g) ?? []).length, 2, "one line for each thing in the way");
  for (const locale of ["en", "zh-Hans", "zh-Hant"] as const) {
    const html = button(fal({ locale, storyboardActive: true }));
    assert.match(html, /id="template-only-notice"/, `${locale}: the notice is shown`);
    assert.doesNotMatch(html, /form\.templateOnly/, `${locale}: the reason is said in words, not as a key`);
  }
  // The same switches on a lane that has a classic request stop nothing: it falls back to that request.
  const gpt = button(fal({ provider: "oauth", imageModel: "gpt-6-luna", sizePreset: "1024x1024", storyboardActive: true }));
  assert.doesNotMatch(gpt, /template-only-notice/);
  // Nothing has asked the accounts here, so the slot is the "checking" step (its own state, flow brief A.7): the template's rule does not stop it, the answer pending does.
  assert.match(generateButton(gpt), /generate-btn--entry/);
});

test("a credit row is off in a product build with no cloud whatever its lane says, free to ask in any other credit state, and in a development build off until its lane is ready", async () => {
  const product = await loadPage("{}");
  await product.setLanes({ fal: "ready" });
  await product.setCredit({ state: "unavailable" });
  const html = product.button(fal());
  assert.match(generateButton(html), /disabled/);
  assert.match(html, /data-cost="creditsNotReady"/);
  assert.match(html, /크레딧 견적 준비 전 · 지금은 실행할 수 없습니다/);
  // Signed out (or any state but "no cloud"): the button is free, and the plan dialog answers at the press.
  await product.setCredit({ state: "signedOut" });
  const signedOut = product.button(fal());
  assert.doesNotMatch(generateButton(signedOut), /disabled/);
  assert.match(signedOut, /data-credit-state="signedOut"/);
  assert.match(signedOut, /HeiTuz 로그인이 필요해요/);
  const dev = await loadPage('{"DEV":true}');
  await dev.setCredit({ state: "unavailable" });
  await dev.setLanes({ fal: "key-missing" });
  assert.match(generateButton(dev.button(fal())), /disabled/, "the lane has no key");
  await dev.setLanes({ fal: "ready" });
  const ready = dev.button(fal());
  assert.doesNotMatch(generateButton(ready), /disabled/);
  assert.match(ready, /data-cost="credits"/);
  assert.match(ready, /크레딧/);
  assert.match(ready, /장수: 1장/, "the summary says one image whatever the picker saved");
  assert.match(ready, /요청 크기: 3:2 · 2K/);
  // The user's own account is never stopped by this rule.
  const own = product.button(fal({ provider: "oauth", imageModel: "gpt-6-luna", sizePreset: "1024x1024" }));
  assert.doesNotMatch(own, /data-cost="creditsNotReady"/);
  assert.doesNotMatch(own, /template-only-notice/);
});

test("the details of a queued credit model say a lost result can be looked up and that cancel works only while waiting; an own-account model says neither", async () => {
  const { facts } = await loadPage("{}");
  const expected: Record<string, [string, string]> = {
    ko: ["결과를 받지 못해도 나중에 다시 조회할 수 있습니다.", "취소는 대기 중일 때만 됩니다. 이미 시작된 작업은 끝까지 진행되어 비용이 청구될 수 있습니다."],
    en: ["If a result does not come back, it can be looked up again later.", "Canceling works only while the request is waiting. Work that has started can finish and may be charged."],
    "zh-Hans": ["即使未收到结果，之后也可以重新查询。", "仅在排队等待时可以取消。已开始的任务可能会继续完成并产生费用。"],
    "zh-Hant": ["即使未收到結果，之後也可以重新查詢。", "僅在排隊等待時可以取消。已開始的任務可能會繼續完成並產生費用。"],
  };
  for (const [locale, [lookup, cancel]] of Object.entries(expected)) {
    const html = facts(fal({ locale }));
    assert.ok(html.includes(`${lookup} ${cancel}`), `${locale}: both sentences, in one row`);
    assert.doesNotMatch(html, /capability\.|\{\w+\}/, `${locale}: no key left bare`);
    // What the two sentences must not do: promise credits back, or call the result final.
    assert.doesNotMatch(`${lookup}${cancel}`, /돌려|환불|refund|returned|退还|退款|返还|返還/i, locale);
    const own = facts(fal({ locale, provider: "oauth", imageModel: "gpt-6-luna" }));
    assert.ok(!own.includes(lookup) && !own.includes(cancel), `${locale}: an own-account model has no queue to speak of`);
  }
});

test("the provider select of the right panel names no sign-in route in a product build: the lane and who pays, not OAuth, API or MCP", async () => {
  const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const product = await loadPage("{}");
  const own = text(product.select(fal({ provider: "oauth", imageModel: "gpt-6-luna" })));
  assert.doesNotMatch(own, /OAuth|API|MCP|agy|개발/i, "the options, the status line and the chip say none of the routes, nor a development key");
  assert.match(own, /GPT/);
  assert.match(own, /내 계정/, "the chip says whose account pays");
  assert.match(text(product.select(fal())), /크레딧 모델.*크레딧/, "a credit lane says credits");
  assert.doesNotMatch(product.select(fal({ provider: "oauth", imageModel: "gpt-6-luna", modelCapabilities: null })), /provider-auth-chip/, "no capability and no active state: no empty pill");
  const dev = await loadPage('{"DEV":true}');
  const html = text(dev.select(fal({ provider: "oauth", imageModel: "gpt-6-luna" })));
  assert.match(html, /GPT OAuth/, "a development build names the route in the option");
  assert.match(html, /OAuth\s*$/, "and in the chip");
});
