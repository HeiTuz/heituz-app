import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { loadRealStorePage } from "./_realStorePage.ts";

/**
 * The cost line above the generate button (P5b S4, S11c): which state each model shows, in both languages, in single and
 * multimode, with and without the text step; that a credit model is told apart by what can run it (a development build with a
 * ready lane, or not); and that drawing it asks the server for nothing. The model list is the server's own list, so the fixtures
 * are what the form would really see, and the page is drawn from the real app store (the lane catalog is the real one too, filled
 * from a fake `/api/models`).
 */

const root = fileURLToPath(new URL("../", import.meta.url));
const capabilities = buildServerModelCapabilities(12).capabilities;

const formState = {
  modelCapabilities: capabilities, provider: "oauth", imageModel: "gpt-6-luna", imageToolModel: null, videoModelSelected: false,
  uiMode: "classic", quality: "medium", count: 2, multimode: false, multimodeMaxImages: 4, referenceImages: [], providerUrlReference: null,
  referenceLimit: 5, videoResolution: "720p", videoAspectRatio: "16:9", comfyWorkflow: null, comfyVideoWorkflow: null,
  sizePreset: "1024x1024",
};

type Render = (props: { locale: string; state?: Record<string, unknown>; mpw?: boolean }) => string;
interface Page {
  render: Render;
  /** The lanes the fake `/api/models` answers with, by id and status; the real lane catalog reads them. */
  setLanes(lanes: Record<string, string>): Promise<void>;
  /** What the fake `/api/credit-plan` answers (null: the read fails); the shared credit read takes it. Before the first call nothing was read: the state is `loading`. */
  setCredit(answer: Record<string, unknown> | null): Promise<void>;
  stopsRun(props: { locale: string; state: Record<string, unknown> }): boolean;
}

/** `buildEnv` is what `import.meta.env` is in the bundle: `{}` is a product build, `{"DEV":true}` a development build. */
const renderer = (buildEnv: string): Promise<Page> => loadRealStorePage<Page>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { CostLine } from "./ui/src/components/form/CostLine.tsx";
  import { costLineStopsRun } from "./ui/src/lib/costLine.ts";
  import { refreshLaneCatalog, subscribeLaneCatalog } from "./ui/src/lib/laneCatalog.ts";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { useMpwStore } from "./ui/src/store/mpwStore";
  import { useCostLine } from "./ui/src/components/form/useCostLine.ts";
  import { refreshCreditPlan } from "./ui/src/hooks/useCreditPlan.ts";
  const put = (locale, state, mpw) => { Object.assign(useAppStore.getInitialState(), { locale }, state ?? {}); Object.assign(useMpwStore.getInitialState(), { enabled: !!mpw }); };
  export function render({ locale, state, mpw }) { put(locale, state, mpw); return renderToStaticMarkup(createElement(CostLine)); }
  export function stopsRun({ locale, state }) {
    put(locale, state, false);
    let view; function Probe() { view = useCostLine(); return null; }
    renderToStaticMarkup(createElement(Probe));
    return costLineStopsRun(view);
  }
  let subscribed = false, laneAnswer = {}, creditAnswer = null;
  globalThis.fetch = async (url) => String(url).includes("credit-plan")
    ? (creditAnswer ? Response.json(creditAnswer) : new Response("{}", { status: 500 }))
    : Response.json({ ok: true, lanes: Object.fromEntries(Object.entries(laneAnswer).map(([id, status]) => [id, { status, models: { image: [], video: [] } }])) });
  export async function setLanes(lanes) {
    laneAnswer = lanes;
    // The catalog only refreshes while somebody listens, as it does while the form is on screen.
    if (!subscribed) { subscribed = true; subscribeLaneCatalog(() => {}); }
    await refreshLaneCatalog();
  }
  export async function setCredit(answer) { creditAnswer = answer; await refreshCreditPlan(); }`, buildEnv);

const decoded = (value: string | undefined) => value?.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** The line's words: a span, or the button that reads a failed credit read again. */
const text = (html: string) => decoded(html.match(/<(?:span|button)[^>]*class="[^"]*cost-line__text"[^>]*>([\s\S]*?)<\/(?:span|button)>/)?.[1]?.replace(/<[^>]*>/g, ""));
const note = (html: string) => decoded(html.match(/<span id="subscription-cost-note" hidden="">([^<]*)<\/span>/)?.[1]);
const BETA = { state: "ready-beta", accountId: "acct", paymentsOpen: false, hasGrants: true, nextExpiring: null, creditAccess: true,
  balance: { available: 70, granted: 100, held: 0, spent: 30, expired: 0, nextExpiry: null },
  view: { balance: { available: 70, granted: 100, held: 0, spent: 30, expired: 0, nextExpiry: null }, enrollment: null, plans: [], addons: [], everGranted: true, nextExpiring: null } };
const state = (patch: Record<string, unknown>) => ({ ...formState, ...patch });

test("a credit model stops the run only when it cannot be asked (no cloud, or its lane is not ready); every other credit state goes on to the plan dialog", async () => {
  const { costLineOf, costLineStopsRun, costLineText } = await import("../ui/src/lib/costLine.ts");
  const { creditsRunnable } = await import("../ui/src/lib/modelRowChips.ts");
  const line = (creditState: "loading" | "signedOut" | "betaRequired" | "readyBeta" | "ready" | "error" | "unavailable", laneReady = true, devUi = false) =>
    costLineOf({ billing: "credits", count: 1, maximum: false, mpw: false, creditState, creditsRunnable: creditsRunnable({ devUi, laneReady, creditState }) });
  const t = (key: string) => key;
  assert.deepEqual(line("ready"), { kind: "credits", price: null });
  assert.deepEqual(line("readyBeta"), { kind: "credits", price: null });
  for (const state of ["loading", "signedOut", "betaRequired", "error"] as const) {
    assert.deepEqual(line(state), { kind: "creditsState", state }, state);
    assert.equal(costLineStopsRun(line(state)), false, `${state} is answered by the plan dialog, not stopped here`);
  }
  assert.equal(costLineText(t, line("loading")), "credit.cost.loading");
  assert.equal(costLineText(t, line("signedOut")), "credit.cost.signedOut");
  assert.equal(costLineText(t, line("betaRequired")), "credit.cost.betaRequired");
  assert.equal(costLineText(t, line("error")), "credit.cost.error");
  assert.equal(costLineText(t, line("unavailable")), "cost.line.creditsNotReady");
  assert.equal(costLineStopsRun(line("unavailable")), true);
  assert.equal(costLineText(t, line("ready", false)), "cost.line.creditsLaneDown", "a lane that is not ready stops where the credit state is an answer");
  for (const state of ["ready", "readyBeta"] as const) assert.equal(costLineStopsRun(line(state, false)), true, `${state} with the lane down`);
  // The server reports a signed-out credit lane as key-missing, so a down lane in a state that is not an answer is the state itself: the plan dialog says it.
  for (const state of ["loading", "signedOut", "betaRequired", "error"] as const) {
    assert.deepEqual(line(state, false), { kind: "creditsState", state }, `${state} with the lane down is the state, not a stop`);
    assert.equal(costLineStopsRun(line(state, false)), false, `${state} with the lane down is answered by the plan dialog`);
  }
  assert.deepEqual(line("unavailable", true, true), { kind: "credits", price: null }, "a development build with a ready lane runs on the development price table");
  assert.equal(costLineStopsRun(line("unavailable", false, true)), true);
});

test("a model on the user's own account shows the account's usage, with the no-credits note, in Korean and English", async () => {
  const { render } = await renderer("{}");
  const ko = render({ locale: "ko", state: formState });
  assert.match(ko, /<div class="cost-line" data-cost="subscription">/);
  assert.equal(text(ko), "내 계정 사용 한도로 만들어요 · 크레딧은 쓰지 않아요", "the line says it in words, it is not a tooltip");
  assert.match(note(ko) ?? "", /^내 계정 · 2장 · 크레딧은 차감되지 않습니다$/, "the count and the note sit in the tip");
  const en = render({ locale: "en", state: formState });
  assert.equal(text(en), "Made within your account's usage limit · no credits used");
  assert.match(note(en) ?? "", /^My account · 2 images · No credits are used$/);
  // Grok is the other subscription lane.
  assert.equal(text(render({ locale: "en", state: state({ provider: "grok", imageModel: "grok-imagine-image", count: 1 }) })), "Made within your account's usage limit · no credits used");
});

test("the text step adds one text call, and multimode says up to (in the tip: the line itself says the account's limit is used)", async () => {
  const { render } = await renderer("{}");
  assert.match(note(render({ locale: "ko", state: formState, mpw: true })) ?? "", /^내 계정 · 2장 · 텍스트 1회 · /);
  assert.match(note(render({ locale: "en", state: state({ multimode: true }) })) ?? "", /^My account · up to 4 images · /);
  assert.match(note(render({ locale: "ko", state: state({ multimode: true }), mpw: true })) ?? "", /^내 계정 · 최대 4장 · 텍스트 1회 · /);
});

test("a credit model in a product build says what the credit state is, and stops the run only when no cloud exists or its lane is down", async () => {
  const { render, setLanes, setCredit, stopsRun } = await renderer("{}");
  const fal = state({ provider: "fal", imageModel: "seedream-5-5", count: 1 });
  await setLanes({ fal: "ready" });
  // Nothing read yet: the line says it is checking, and the button is free (the plan dialog waits for the read).
  const loading = render({ locale: "ko", state: fal });
  assert.match(loading, /data-cost="creditsState" data-credit-state="loading"/);
  assert.equal(text(loading), "확인 중");
  assert.equal(stopsRun({ locale: "ko", state: fal }), false);
  await setCredit({ state: "signedOut" });
  const signedOut = render({ locale: "ko", state: fal });
  assert.match(signedOut, /data-credit-state="signedOut"/);
  assert.equal(text(signedOut), "HeiTuz 로그인이 필요해요");
  assert.equal(text(render({ locale: "en", state: fal })), "HeiTuz sign-in needed");
  assert.equal(stopsRun({ locale: "ko", state: fal }), false, "a signed-out credit model is chosen and asked at the plan dialog");
  await setCredit({ ...BETA, creditAccess: false });
  assert.equal(text(render({ locale: "ko", state: fal })), "베타 등록이 필요해요");
  assert.equal(stopsRun({ locale: "ko", state: fal }), false);
  await setCredit(null);
  const failed = render({ locale: "ko", state: fal });
  assert.match(failed, /<button[^>]*class="[^"]*cost-line__text"[^>]*>[\s\S]*?확인하지 못했어요 · 다시 확인[\s\S]*?<\/button>/, "a failed read is a button that reads again");
  assert.equal(stopsRun({ locale: "ko", state: fal }), false);
  // Ready (beta or paid): the plain credits line, no "coming soon" anywhere, and the server's quote is the plan dialog's.
  await setCredit(BETA);
  const ready = render({ locale: "ko", state: fal });
  assert.match(ready, /data-cost="credits"/);
  assert.equal(text(ready), "크레딧");
  assert.ok(!ready.includes("준비 중"), "no 'coming soon' while the credit state can be asked");
  assert.doesNotMatch(ready.replace(/<[^>]+>/g, ""), /\$|\d+\.\d+/, "no price of any kind");
  assert.equal(stopsRun({ locale: "ko", state: fal }), false);
  // No cloud at all: that is the one state that says it cannot run, and the button stays off.
  await setCredit({ state: "unavailable" });
  const unavailable = render({ locale: "ko", state: fal });
  assert.match(unavailable, /data-cost="creditsNotReady"/);
  assert.equal(text(unavailable), "크레딧 견적 준비 전 · 지금은 실행할 수 없습니다");
  assert.equal(text(render({ locale: "en", state: fal })), "Credit quotes are not ready · cannot run yet");
  assert.equal(stopsRun({ locale: "ko", state: fal }), true, "the generate button is off on a credit row when no cloud exists");
  assert.equal(stopsRun({ locale: "ko", state: formState }), false, "and stays free on the user's own account");
  // A lane that is not ready stops where the credit state is an answer, with its own words.
  await setCredit(BETA);
  await setLanes({ fal: "key-missing" });
  assert.equal(text(render({ locale: "ko", state: fal })), "이 모델은 지금 쓸 수 없습니다");
  assert.equal(stopsRun({ locale: "ko", state: fal }), true);
  // The real signed-out combination of a product build: the server reports the fal lane as key-missing until the HeiTuz sign-in. The line says sign in; it does not say the model is down.
  await setCredit({ state: "signedOut" });
  assert.equal(text(render({ locale: "ko", state: fal })), "HeiTuz 로그인이 필요해요");
  assert.equal(stopsRun({ locale: "ko", state: fal }), false, "signed out with the lane key-missing is answered at the plan dialog");
  // The lane of the other model counts by itself: fal being ready does not run KIE.
  await setCredit(BETA);
  await setLanes({ fal: "ready" });
  assert.equal(stopsRun({ locale: "ko", state: state({ provider: "kie", imageModel: "gpt-image-2-text-to-image" }) }), true);
});

test("A.7: a failed credit read is a button on the line that reads the plan again with the shared re-read, and a read that is under way says it is checking", () => {
  const source = readFileSync(join(root, "ui/src/components/form/CostLine.tsx"), "utf8");
  assert.match(source, /import \{ refreshCreditPlan, useCreditPlan \} from "\.\.\/\.\.\/hooks\/useCreditPlan";/, "the existing re-read, no request of its own");
  assert.match(source, /view\.state === "error"[\s\S]*<Button [^>]*onClick=\{\(\) => \{ void refreshCreditPlan\(\); \}\}/);
});

test("a credit model in a development build says the server quotes it before the run, but only while its lane is ready", async () => {
  const { render, setLanes, setCredit, stopsRun } = await renderer('{"DEV":true}');
  const fal = state({ provider: "fal", imageModel: "seedream-5-5", count: 1 });
  await setCredit({ state: "unavailable" });
  // No catalog answer yet, or the lane is not ready: nothing can run, so it says so.
  assert.match(render({ locale: "ko", state: fal }), /data-cost="creditsNotReady"/);
  await setLanes({ fal: "key-missing" });
  assert.match(render({ locale: "ko", state: fal }), /data-cost="creditsNotReady"/);
  assert.equal(stopsRun({ locale: "ko", state: fal }), true);
  await setLanes({ fal: "ready" });
  const ko = render({ locale: "ko", state: fal });
  assert.match(ko, /data-cost="credits"/);
  assert.equal(text(ko), "크레딧");
  assert.equal(note(ko), undefined);
  assert.equal(text(render({ locale: "en", state: fal })), "Credits");
  assert.equal(stopsRun({ locale: "ko", state: fal }), false, "a path that has a quote to show is never stopped here");
  assert.doesNotMatch(ko.replace(/<[^>]+>/g, ""), /\$|\d+\.\d+|무료|free/i, "the displayed text has no price and is never called free");
  // The lane of the other model counts by itself: fal being ready does not run KIE.
  assert.match(render({ locale: "ko", state: state({ provider: "kie", imageModel: "gpt-image-2-text-to-image" }) }), /data-cost="creditsNotReady"/);
});

test("a development lane, an unlisted model and a missing list all read as cost unknown, never free", async () => {
  const { render } = await renderer("{}");
  const cases: Array<[string, Record<string, unknown>]> = [
    ["API-key lane (dev)", state({ provider: "api", imageModel: "gpt-5.6-luna" })],
    ["model not in the list", state({ imageModel: "not-a-model" })],
    ["list not loaded", state({ modelCapabilities: null })],
    ["video selection", state({ videoModelSelected: "grok-imagine-video" })],
  ];
  for (const [name, patch] of cases) {
    const ko = render({ locale: "ko", state: patch });
    assert.match(ko, /data-cost="unknown"/, name);
    assert.equal(text(ko), "비용 미확인 · 비용이 들 수 있습니다", name);
    assert.equal(note(ko), undefined, name);
    assert.equal(text(render({ locale: "en", state: patch })), "Cost unknown · may incur charges", name);
    assert.doesNotMatch(`${text(ko)} ${text(render({ locale: "en", state: patch }))}`, /무료|free/i, `${name}: the cost is never called free`);
  }
});

test("every state has a translation in the Chinese dictionaries with its variables filled", async () => {
  const { render } = await renderer("{}");
  const states = [formState, state({ multimode: true }), state({ provider: "kie", imageModel: "gpt-image-2-text-to-image" }), state({ provider: "api", imageModel: "gpt-5.6-luna" })];
  for (const locale of ["zh-Hans", "zh-Hant"]) {
    for (const patch of states) for (const mpw of [false, true]) {
      const shown = text(render({ locale, state: patch, mpw }));
      assert.ok(shown && !/cost\.line|\{\w+\}/.test(shown), `${locale}: ${shown}`);
    }
  }
});

test("drawing the cost line asks the server for nothing: no request is made before the generate button is pressed", async () => {
  const { render } = await renderer("{}");
  const calls: unknown[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((...args: unknown[]) => { calls.push(args); return Promise.reject(new Error("no request expected")); }) as typeof fetch;
  try {
    for (const patch of [formState, state({ provider: "kie", imageModel: "gpt-image-2-text-to-image" }), state({ modelCapabilities: null })]) render({ locale: "ko", state: patch });
  } finally { globalThis.fetch = original; }
  assert.deepEqual(calls, []);
  // And the source says why: it reads the store and the local model list only.
  for (const file of ["ui/src/components/form/CostLine.tsx", "ui/src/components/form/useCostLine.ts", "ui/src/lib/costLine.ts"]) {
    const source = readFileSync(join(root, file), "utf8");
    assert.doesNotMatch(source, /fetch|api-|jsonFetch|useBilling|\/api\//, file);
  }
});

test("the old estimate and billing bar are gone, and both places that showed a cost use the line", () => {
  for (const file of ["ui/src/components/CostEstimate.tsx", "ui/src/components/BillingBar.tsx"]) {
    assert.throws(() => readFileSync(join(root, file)), /ENOENT/, `${file} was removed`);
  }
  for (const file of ["ui/src/components/GenerationSummary.tsx", "ui/src/components/GenerationControlsPanel.tsx"]) {
    const source = readFileSync(join(root, file), "utf8");
    assert.match(source, /<CostLine \/>/, file);
    assert.doesNotMatch(source, /CostEstimate/, file);
  }
  assert.doesNotMatch(readFileSync(join(root, "ui/src/components/form/CostLine.tsx"), "utf8"), /준비 중/, "no hard-coded Korean text");
});
