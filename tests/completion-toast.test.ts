import assert from "node:assert/strict";
import test from "node:test";
import { alternativeLabelOf, completionToastOf, imagesOfState, isCreateScreen, limitAlternativeOf } from "../ui/src/lib/completionToast.ts";
import { loadUiModule } from "./_renderUi.ts";

/**
 * What a finished generation says (flow brief A.8 and S5): the first result ever says where results are kept, a result finished on another screen
 * carries a "view", a result finished in front of the user is the old line. The decision is pure; the store (feedbackToasts.ts) reads the screen and
 * the saved flag and acts on it, which the second half checks with a stand-in for the app store.
 */

const decide = (over: Partial<Parameters<typeof completionToastOf>[0]> = {}) => completionToastOf({ firstResultShown: false, earlierResults: false, onCreateScreen: true, ...over });

test("the first result ever is the first-result toast, whichever screen shows, and it goes to the library", () => {
  for (const onCreateScreen of [true, false]) {
    assert.deepEqual(decide({ onCreateScreen }), { kind: "first", view: "library", markShown: true });
  }
});

test("after it has been shown the first-result toast never comes again: a result in front of the user is the plain line, one finished elsewhere has a view that opens the create screen", () => {
  assert.deepEqual(decide({ firstResultShown: true, onCreateScreen: true }), { kind: "plain", view: null, markShown: false });
  assert.deepEqual(decide({ firstResultShown: true, onCreateScreen: false }), { kind: "elsewhere", view: "classic", markShown: false });
});

test("a user who already had results is not told where results are kept, and is not owed the toast later (the flag is written without showing anything)", () => {
  assert.deepEqual(decide({ earlierResults: true, onCreateScreen: true }), { kind: "plain", view: null, markShown: true });
  assert.deepEqual(decide({ earlierResults: true, onCreateScreen: false }), { kind: "elsewhere", view: "classic", markShown: true });
});

test("the create screen is the one in front when it is the create mode and the settings page is not over it", () => {
  assert.equal(isCreateScreen({ uiMode: "classic", settingsOpen: false }), true);
  assert.equal(isCreateScreen({ uiMode: "classic", settingsOpen: true }), false);
  for (const uiMode of ["home", "library", "node", "agent", "styles", "photo-edit", "asset-gen"]) assert.equal(isCreateScreen({ uiMode, settingsOpen: false }), false, uiMode);
});

// ---- the store acts on the decision (a stand-in for the app store, a map for the device's storage) ----

const shown = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => shown.get(key) ?? null, setItem: (key: string, value: string) => void shown.set(key, value), removeItem: (key: string) => void shown.delete(key) } });
// The real store needs the build's `import.meta.env`; the store module is bundled with a stand-in for the app store, as the render tests do.
const { notifyGenerated, useFeedbackToasts, FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY } = await loadUiModule<{
  notifyGenerated: (app: never, message: string, filename: string | null, added?: number) => void;
  useFeedbackToasts: { getState(): { queue: ReadonlyArray<{ message: string; action: { label: string } }> }; setState(state: unknown): void };
  FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY: string;
}>(`
  export { notifyGenerated, useFeedbackToasts } from "./ui/src/store/feedbackToasts.ts";
  export { FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY } from "./ui/src/store/persistenceRegistry.ts";
`);

function host(over: Record<string, unknown> = {}) {
  const lines: Array<[string, boolean | undefined]> = [];
  const selected: string[] = [];
  const app = {
    locale: "ko", uiMode: "classic", settingsOpen: false, history: [{ filename: "a.png" }],
    showToast: (message: string, error?: boolean) => void lines.push([message, error]),
    selectHistory: (item: { filename: string }) => void selected.push(item.filename),
    ...over,
  };
  return { app: app as never, lines, selected };
}
const queue = () => useFeedbackToasts.getState().queue;
function reset(): void { shown.clear(); useFeedbackToasts.setState({ queue: [] }); }

test("the first result becomes one toast with a view button (the old line plus where results are kept), the flag is written, and no second toast goes to the plain log", () => {
  reset();
  const { app, lines } = host();
  notifyGenerated(app, "5.0초 만에 생성했습니다.", "a.png");
  assert.deepEqual(lines, [], "one toast for the event, not two");
  assert.equal(queue().length, 1);
  assert.match(queue()[0]!.message, /5\.0초 만에 생성했습니다\. · 라이브러리에 저장됨/);
  assert.equal(queue()[0]!.action.label, "보기");
  assert.equal(shown.get(FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY), "1");
});

test("the second result is the plain line, and a reload (a fresh store, the same storage) does not bring the first-result toast back", () => {
  reset();
  const first = host();
  notifyGenerated(first.app, "1", "a.png");
  useFeedbackToasts.setState({ queue: [] });
  const second = host();
  notifyGenerated(second.app, "2", "b.png");
  assert.deepEqual(second.lines, [["2", undefined]]);
  assert.deepEqual(queue(), []);
});

test("a result finished on another screen is one toast with a view; on the create screen it is the plain line", () => {
  reset();
  shown.set(FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY, "1");
  const away = host({ uiMode: "library" });
  notifyGenerated(away.app, "done", "a.png");
  assert.deepEqual(away.lines, []);
  assert.equal(queue().length, 1);
  assert.equal(queue()[0]!.message, "done");
  assert.equal(queue()[0]!.action.label, "보기");
  const here = host();
  notifyGenerated(here.app, "done here", "a.png");
  assert.deepEqual(here.lines, [["done here", undefined]]);
  assert.equal(queue().length, 1, "the plain line adds no toast with a button");
});

test("a result with no file to open is the plain line, and does not use up the first-result toast", () => {
  reset();
  const { app, lines } = host({ uiMode: "library" });
  notifyGenerated(app, "done", null);
  assert.deepEqual(lines, [["done", undefined]]);
  assert.deepEqual(queue(), []);
  assert.equal(shown.has(FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY), false);
});

test("a user who already had results gets no first-result toast, and the flag is written so it does not come later", () => {
  reset();
  const { app, lines } = host({ history: [{ filename: "old.png" }, { filename: "a.png" }] });
  notifyGenerated(app, "done", "a.png");
  assert.deepEqual(lines, [["done", undefined]]);
  assert.deepEqual(queue(), []);
  assert.equal(shown.get(FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY), "1");
});

test("a first generation of several images (the batch adds them all to the history before it says so) is still the first result", () => {
  reset();
  const { app, lines } = host({ history: [{ filename: "a.png" }, { filename: "b.png" }, { filename: "c.png" }, { filename: "d.png" }] });
  notifyGenerated(app, "4장 생성", "a.png", 4);
  assert.deepEqual(lines, []);
  assert.equal(queue().length, 1);
  assert.match(queue()[0]!.message, /라이브러리에 저장됨/);
  assert.equal(shown.get(FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY), "1");
  // The same four images with earlier results behind them are not the first.
  reset();
  const later = host({ history: [{ filename: "old.png" }, { filename: "a.png" }, { filename: "b.png" }] });
  notifyGenerated(later.app, "2장 생성", "a.png", 2);
  assert.deepEqual(queue(), []);
});

test("the first-result words speak every language of the app", () => {
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    reset();
    const { app } = host({ locale });
    notifyGenerated(app, "done", "a.png");
    assert.match(queue()[0]!.message, / · \S/, locale);
    assert.ok(queue()[0]!.action.label.length > 0, locale);
  }
});

// ---- the credit model an account limit may offer (4.3-2) ----

const capability = (lane: string, model: string, billing: string, kind = "image") => ({ lane, model, billing, kind }) as never;
const catalog = (hints: Record<string, { amount: number; basis: "firm" | "provisional" }> | undefined, status = "ready") =>
  ({ fal: { status, models: { image: [], video: [] }, ...(hints ? { creditHints: hints } : {}) }, oauth: { status: "ready", models: { image: [], video: [] } } }) as never;
const capabilities = [capability("oauth", "gpt-6-luna", "subscription"), capability("fal", "flare", "credits"), capability("fal", "sunburst", "credits"), capability("fal", "clip", "credits", "video")];
const ask = (over: Record<string, unknown> = {}) => limitAlternativeOf({ catalog: catalog({ flare: { amount: 6, basis: "firm" }, sunburst: { amount: 9, basis: "provisional" } }), capabilities, provider: "oauth", model: "gpt-6-luna", onCreateScreen: true, imageRun: true, credits: { state: "ready", balance: 100 }, ...over } as never);

test("the credit model offered is the ready one with the firmest, then the lowest price, and it names the lane to switch to", () => {
  assert.deepEqual(ask(), { provider: "fal", modelId: "flare", credits: 6, basis: "firm" });
  assert.deepEqual(ask({ catalog: catalog({ flare: { amount: 6, basis: "provisional" }, sunburst: { amount: 9, basis: "firm" } }) }), { provider: "fal", modelId: "sunburst", credits: 9, basis: "firm" }, "a price beats a start");
});

test("a credit lane runs one image per request whatever the form's count is, so the offer is priced and covered at one image", () => {
  assert.deepEqual(ask({ images: 4 }), { provider: "fal", modelId: "flare", credits: 6, basis: "firm" });
  assert.deepEqual(ask({ images: 4, credits: { state: "ready", balance: 6 } }), { provider: "fal", modelId: "flare", credits: 6, basis: "firm" }, "6 credits cover the one image fal makes, so the offer is not hidden");
  assert.equal(ask({ images: 4, credits: { state: "ready", balance: 5 } }), null);
});

test("a fractional price is rounded up per image, so the covering check and the shown credits are one sum", () => {
  const cheap = catalog({ flare: { amount: 1.5, basis: "firm" } });
  assert.equal(ask({ catalog: cheap, credits: { state: "ready", balance: 1 } }), null, "1.5 shows as 2 per image: 1 credit does not cover it");
  const offer = ask({ catalog: cheap, images: 3, credits: { state: "ready", balance: 2 } });
  assert.equal(offer?.credits, 2);
  assert.equal(alternativeLabelOf(offer!, "en").includes("2"), true);
});

test("the count the entry, limit toast and result CTA pass is the multimode cap in multimode and the count otherwise", () => {
  assert.equal(imagesOfState({ multimode: false, multimodeMaxImages: 6, count: 3 }), 3);
  assert.equal(imagesOfState({ multimode: true, multimodeMaxImages: 6, count: 3 }), 6);
});

test("nothing is offered when the card is not on the create screen, the run was not an image, the credit lane is not ready, or no credit model has a price", () => {
  assert.equal(ask({ onCreateScreen: false }), null);
  assert.equal(ask({ imageRun: false }), null);
  assert.equal(ask({ catalog: catalog({ flare: { amount: 6, basis: "firm" } }, "disconnected") }), null);
  assert.equal(ask({ catalog: catalog(undefined) }), null);
  assert.equal(ask({ catalog: catalog({}) }), null);
  assert.equal(ask({ catalog: null }), null);
  assert.equal(ask({ capabilities: null }), null);
  assert.equal(ask({ capabilities: [capability("oauth", "gpt-6-luna", "subscription")] }), null, "no credit model exists");
});

test("a request that was already on the credit lane is offered no credit model (it is not an account's limit)", () => {
  assert.equal(ask({ provider: "fal", model: "flare" }), null);
});

test("a credit model is offered only to someone who can run it: signed in or registered, with at least its price available", () => {
  for (const state of ["signedOut", "betaRequired", "unavailable", "checking"]) assert.equal(ask({ credits: { state, balance: null } }), null, state);
  assert.equal(ask({ credits: { state: "readyBeta", balance: 0 } }), null, "nothing available");
  assert.equal(ask({ credits: { state: "ready", balance: 5 } }), null, "less than the cheapest price");
  assert.equal(ask({ credits: { state: "ready", balance: null } }), null, "balance not read yet");
  assert.deepEqual(ask({ credits: { state: "readyBeta", balance: 6 } }), { provider: "fal", modelId: "flare", credits: 6, basis: "firm" }, "the price is covered");
  // The firm one is out of reach, a cheaper start is within it: that one is the way on.
  assert.deepEqual(ask({ catalog: catalog({ flare: { amount: 20, basis: "firm" }, sunburst: { amount: 9, basis: "provisional" } }), credits: { state: "ready", balance: 10 } }), { provider: "fal", modelId: "sunburst", credits: 9, basis: "provisional" });
});

test("the button says about N credits, or from about N credits where the price is a start, in every language", () => {
  assert.equal(alternativeLabelOf({ credits: 6, basis: "firm" }, "ko"), "크레딧 모델로 이어서 만들기 · 약 6 크레딧");
  assert.equal(alternativeLabelOf({ credits: 5.2, basis: "provisional" }, "ko"), "크레딧 모델로 이어서 만들기 · 약 6 크레딧부터");
  assert.match(alternativeLabelOf({ credits: 6, basis: "firm" }, "en"), /about 6 credits/);
  assert.match(alternativeLabelOf({ credits: 6, basis: "provisional" }, "en"), /from about 6 credits/);
  for (const locale of ["zh-Hans", "zh-Hant"] as const) for (const basis of ["firm", "provisional"] as const) assert.match(alternativeLabelOf({ credits: 6, basis }, locale), /6/, `${locale} ${basis}`);
});
