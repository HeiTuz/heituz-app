import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planDialogModel, type PlanDialogContext } from "../ui/src/lib/runPlanDialogModel.ts";
import {
  credits, creditsFalExact, creditsProvisional, creditsUnpriced, dirtyWithUnchanged, labelOf, subscriptionOnly, subscriptionWithMpw, withReuse, withReview,
} from "./fixtures/run-plan-dialog-plans.ts";
import { buttonsOf, dialogRenderer, type ButtonView } from "./_runPlanRender.ts";

/**
 * The plan variant of the confirmation rendered to markup, one case per kind of plan: what the table says, what the totals say, which buttons exist and
 * whether the confirm button is live. A plan at one firm credit price is drawn short (the amount in the title, the table folded); every other plan lists
 * its steps. Clicks and answers are the model's (planOutcome, tested in run-plan-dialog-model.test.ts); this is what the screen shows.
 */

const ctx: PlanDialogContext = { labelOf, showPlanInfo: true, template: { id: "basic-image", version: 1 } };

/** The cancel button and the confirm button of a plan dialog (the folded "details" trigger is neither). */
function answersOf(html: string): { cancel: ButtonView | undefined; confirm: ButtonView | undefined; all: ButtonView[] } {
  const all = buttonsOf(html).filter((button) => !/aria-expanded/.test(button.tag));
  return { cancel: all.find((button) => /data-modal-initial-focus/.test(button.tag)), confirm: all.find((button) => /data-variant="primary"/.test(button.tag) && !/data-credit-exit|data-cloud-login|data-account-copy|data-credit-reread/.test(button.tag)), all };
}
const off = (button: ButtonView | undefined): boolean => Boolean(button && /aria-disabled="true"|\sdisabled/.test(button.tag));

test("a plan on the user's own account: the table, the account's usage, no credits, a live run button after a cancel that has the first focus", async () => {
  const render = await dialogRenderer();
  const html = render("en", planDialogModel(subscriptionOnly(), ctx));
  assert.match(html, /role="dialog"/);
  assert.match(html, /This is what will run/);
  assert.match(html, /data-presentation="full"/);
  assert.match(html, /Run 1 · reuse 0 · skip 0/);
  assert.match(html, /role="table"/);
  for (const head of ["Step", "Kind", "Lane", "Action", "Estimate"]) assert.match(html, new RegExp(`role="columnheader">${head}<`));
  assert.match(html, />Image<\/span>[\s\S]*>oauth · gpt-6-luna</);
  assert.match(html, /1 image\(s\) \(your account\)/);
  assert.match(html, /My account · 1 images/);
  assert.match(html, /No credits are used/);
  assert.doesNotMatch(html, /Spend cap|server quote|Up to .* credits/i);
  assert.doesNotMatch(html, /Requests that run into content policies/, "the policy line belongs to credit steps only");
  const { cancel, confirm, all } = answersOf(html);
  assert.equal(all.length, 2);
  assert.equal(cancel?.text, "Cancel");
  assert.equal(off(confirm), false);
  assert.equal(confirm?.text, "Run (1 step(s))", "a plan that spends no credits keeps the run button the first-run flow looks for");
  assert.doesNotMatch(confirm!.tag, /data-modal-initial-focus/);
  assert.doesNotMatch(html, /Steps that run are sent to the provider/, "the graph warning is for a run on the canvas graph only");
});

test("a plan on the user's own account with a prompt-writing step counts the text call separately and says it is the user's account", async () => {
  const render = await dialogRenderer();
  const html = render("en", planDialogModel(subscriptionWithMpw(), ctx));
  assert.match(html, />Prompt polishing</);
  assert.match(html, /1 text call\(s\) \(your account\)/);
  assert.match(html, /My account · 1 images · 1 text calls/);
  assert.match(html, /codex · gpt-6\.1-sol/);
  assert.match(html, /Run \(2 step\(s\)\)/);
});

test("a firm credit plan is the short confirmation: the amount in the title and on the button, the one read-only 'up to', the table folded, and no field to type a ceiling", async () => {
  const render = await dialogRenderer();
  const model = planDialogModel(credits(12), { ...ctx, signedIn: true, balance: { available: 50, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null } } });
  assert.equal(model.presentation, "compact");
  const html = render("en", model);
  assert.match(html, /<h2 id="run-plan-title"[^>]*>Use 12 credits to make this\?<\/h2>/);
  assert.match(html, /data-presentation="compact"/);
  assert.match(html, /Balance 50 → 38/);
  assert.match(html, /Up to 12 credits for this run/);
  assert.match(html, /aria-expanded="false"/, "the table and steps are folded under 'Details'");
  assert.match(html, /Credits · server quote 12 credits/);
  assert.match(html, /Development quote/);
  assert.match(html, /<li class="run-plan__policy">Requests that run into content policies may use up credits unnecessarily\.<\/li>/, "one line under the cost, the same for every credit model");
  assert.doesNotMatch(html, /id="run-plan-cap"|<input[^>]*type="(text|number)"|Spend cap/);
  assert.doesNotMatch(html, /Don.t ask again/);
  const { cancel, confirm } = answersOf(html);
  assert.equal(confirm?.text, "Make it for 12 credits");
  assert.match(confirm!.tag, /data-run-cap="12"/, "the button approves the ceiling the server compares");
  assert.equal(off(confirm), false);
  assert.match(cancel!.tag, /data-size="lg"/);
  assert.match(confirm!.tag, /data-size="lg"/, "cancel is as big as the confirm");
  assert.match(cancel!.tag, /data-variant="secondary"/);
});

test("a provisional price is not the short confirmation: 'from', a check to tick, a reason under the button, and never 'most', 'up to' or a final amount", async () => {
  const render = await dialogRenderer();
  const words: Record<string, { from: RegExp; more: RegExp; balance: RegExp; ack: RegExp; reason: RegExp; confirm: string; banned: RegExp }> = {
    en: { from: /From about 10 credits/, more: /It can cost more depending on the length of the prompt/, balance: /Balance 500 · estimated 10 or more/,
      ack: /I understand it can use more credits depending on the length of the prompt/, reason: /Tick the box above to go ahead/, confirm: "Make it from about 10 credits", banned: /\bmost\b|up to|server quote|confirmed|final/i },
    ko: { from: /약 10 크레딧부터/, more: /프롬프트 길이에 따라 더 들 수 있어요/, balance: /잔액 500 · 예상 10 이상/, ack: /프롬프트 길이에 따라 크레딧이 더 들 수 있다는 것을 알아요/,
      reason: /위 확인란을 체크하면 만들 수 있어요/, confirm: "약 10 크레딧부터 만들기", banned: /최대|서버 견적|확정/ },
    "zh-Hans": { from: /约 10 点数起/, more: /视提示词的长度/, balance: /余额 500 · 预计 10 以上/, ack: /我知道视提示词的长度/, reason: /勾选上方确认框/, confirm: "约 10 点数起生成", banned: /最多|服务器报价|已确认/ },
    "zh-Hant": { from: /約 10 點數起/, more: /視提示詞的長度/, balance: /餘額 500 · 預計 10 以上/, ack: /我知道視提示詞的長度/, reason: /勾選上方確認框/, confirm: "約 10 點數起產生", banned: /最多|伺服器報價|已確認/ },
  };
  const model = planDialogModel(creditsProvisional(10), { ...ctx, signedIn: true, balance: { available: 500, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null } } });
  assert.equal(model.presentation, "full", "a start is never confirmed in one short line");
  for (const [locale, expect] of Object.entries(words)) {
    const html = render(locale, model);
    const text = html.replace(/<[^>]*>/g, " ");
    assert.match(html, /data-presentation="full"/, locale);
    assert.match(text, expect.from, locale);
    assert.match(text, expect.more, locale);
    assert.match(text, expect.balance, locale);
    assert.match(html, /<input[^>]*type="checkbox"/, `${locale}: the acknowledgement is a checkbox`);
    assert.match(text, expect.ack, locale);
    assert.match(text, expect.reason, locale);
    assert.doesNotMatch(html, /id="run-plan-cap"/, `${locale}: no ceiling to type`);
    assert.doesNotMatch(text, expect.banned, `${locale}: a start is not a most, a quote or a settled amount`);
    assert.doesNotMatch(text, /→/, `${locale}: no balance after: the final price is not known`);
    const { confirm } = answersOf(html);
    assert.equal(confirm?.text, expect.confirm, locale);
    assert.equal(off(confirm), true, `${locale}: the run waits for the acknowledgement`);
    assert.match(confirm!.tag, /aria-describedby="run-plan-reason"/, `${locale}: the reason is attached to the button`);
    assert.doesNotMatch(confirm!.tag, /data-run-cap/, `${locale}: no ceiling is sent`);
  }
  const firm = render("en", planDialogModel(creditsFalExact(8), ctx));
  assert.match(firm, /Credits · server quote 8 credits/);
  assert.doesNotMatch(firm, /run-plan__ack|checkbox/);
});

test("a plan of one subscription image and credits is the full dialog: the amount first, 'up to' counts credits only, and the confirm names the amount", async () => {
  const render = await dialogRenderer();
  const html = render("en", planDialogModel(mixedPlan(), ctx));
  assert.match(html, /data-presentation="full"/);
  assert.match(html, /This run uses 6 credits/);
  assert.match(html, /Up to 6 credits for this run/);
  const { confirm } = answersOf(html);
  assert.equal(confirm?.text, "Make it for 6 credits");
  assert.match(confirm!.tag, /data-run-cap="7"/, "what the server compares also counts the image of my account");
});

function mixedPlan() {
  const subscription = credits(6).steps[0]!;
  return credits(6) && { ...credits(6), steps: [{ ...subscriptionOnly().steps[0]!, nodeId: "n1" }, subscription], summary: { ...credits(6).summary, run: 2,
    estimate: { byUnit: { images: 1, credits: 6 }, spend: 7, unavailableSteps: 0 } } };
}

test("a credit step with no price has no confirm button and says why; it is never shown as free", async () => {
  const render = await dialogRenderer();
  const html = render("en", planDialogModel(creditsUnpriced(), ctx));
  assert.equal(answersOf(html).confirm, undefined);
  assert.match(html, /role="alert">A credit step cannot be priced, so this cannot run/);
  assert.match(html, /1 step\(s\) cannot be priced/);
  assert.match(html, /Cost unknown · may incur charges/);
  assert.doesNotMatch(html, /nothing is sent|No credits are used|free/i);
});

test("a blocked plan puts the reason before the table, and offers no spend cap to type", async () => {
  const render = await dialogRenderer();
  const html = render("en", planDialogModel(creditsUnpriced(), ctx));
  const at = (needle: string): number => html.indexOf(needle);
  assert.ok(at('class="run-plan__blocked"') >= 0 && at('class="run-plan__blocked"') < at('class="run-plan__table"'), "the reason comes before the table");
  assert.doesNotMatch(html, /id="run-plan-cap"/, "nothing to cap while the plan cannot run");
});

test("a reused step and a step a dirty run leaves alone get their own labels and no price", async () => {
  const render = await dialogRenderer();
  const reuse = render("en", planDialogModel(withReuse(), ctx));
  assert.match(reuse, /run-plan__action--reuse">Reuse</);
  assert.match(reuse, /Run 1 · reuse 1 · skip 0/);
  const dirty = render("en", planDialogModel(dirtyWithUnchanged(), { ...ctx, kindOf: () => "mpw" }));
  assert.match(dirty, /run-plan__action--unchanged">Skip \(unchanged\)</);
  assert.match(dirty, /Run 1 · reuse 0 · skip 1/);
});

test("a plan held by a request in doubt has no run button, only the way to what needs a check", async () => {
  const render = await dialogRenderer();
  const model = planDialogModel(withReuse(), { ...ctx, heldNodeIds: ["n2"] });
  const html = render("en", model, { withHoldsHandler: true });
  assert.match(html, /run-plan__action--held">Held \(upstream needs a check\)</);
  assert.match(html, /role="alert">Check the result above first/);
  const list = answersOf(html).all;
  assert.equal(list.length, 2);
  assert.equal(list[0]!.text, "Cancel");
  assert.equal(list[1]!.text, "Show what needs a check");
  assert.doesNotMatch(list[1]!.tag, /data-modal-initial-focus/);
  assert.equal(answersOf(render("en", model)).all.length, 1, "without a way to open the list there is only cancel, never a dead button");
});

test("a review step says it costs nothing and that the run waits there", async () => {
  const render = await dialogRenderer();
  const html = render("en", planDialogModel(withReview(), ctx));
  assert.match(html, />Review</);
  assert.match(html, /No cost · the run waits here/);
  assert.doesNotMatch(html, /cannot be priced|Cost unknown/);
  assert.doesNotMatch(html, /type="checkbox"/);
});

test("'don't ask again' is a checkbox only where the model offers it, and plan details only in development", async () => {
  const render = await dialogRenderer();
  const offered = render("en", planDialogModel(subscriptionOnly(), ctx));
  assert.match(offered, /<input[^>]*type="checkbox"/);
  assert.match(offered, /Don&#x27;t ask again for this setup while the app is open/);
  assert.match(offered, /<summary>Plan details<\/summary>[\s\S]*0123456789ab[\s\S]*basic-image@1/);
  const product = render("en", planDialogModel(subscriptionOnly(), { labelOf }));
  assert.doesNotMatch(product, /Plan details|0123456789ab/);
  assert.doesNotMatch(render("en", planDialogModel(credits(), ctx)), /type="checkbox"/);
});

test("settings and server warnings are folded away until opened", async () => {
  const render = await dialogRenderer();
  const html = render("en", planDialogModel(subscriptionOnly(), { ...ctx, settings: [{ label: "Prompt", value: "a harbour at dawn" }], warnings: ["Reference 2 is ignored"] }));
  assert.match(html, /<details[^>]*><summary>Warnings<\/summary>[\s\S]*Reference 2 is ignored/);
  assert.match(html, /<details[^>]*><summary>Settings to send<\/summary>[\s\S]*<dt>Prompt<\/dt><dd>a harbour at dawn<\/dd>/);
  assert.doesNotMatch(html, /<details[^>]*open/);
});

test("the Korean text is the spec's, and every language shows no missing key or unfilled variable", async () => {
  const render = await dialogRenderer();
  const ko = render("ko", planDialogModel(subscriptionWithMpw(), ctx));
  assert.match(ko, /이렇게 실행합니다/);
  assert.match(ko, /실행 2단계 · 재사용 0단계 · 건너뜀 0단계/);
  assert.match(ko, /내 계정 · 1장 · 텍스트 1회/);
  assert.match(ko, /크레딧은 차감되지 않습니다/);
  assert.doesNotMatch(ko, /구독|무료|앱 크레딧/);
  assert.equal(answersOf(ko).confirm?.text, "실행 (2단계)");
  const koCredits = render("ko", planDialogModel(credits(), ctx));
  assert.match(koCredits, /12 크레딧을 사용해 만들까요\?/);
  assert.match(koCredits, /크레딧 · 서버 견적 12 크레딧/);
  assert.match(koCredits, /정책에 걸리는 요청은 크레딧이 불필요하게 소모될 수 있습니다\./);
  assert.equal(answersOf(koCredits).confirm?.text, "12 크레딧으로 만들기");
  const models = [subscriptionOnly(), subscriptionWithMpw(), credits(), creditsProvisional(), creditsUnpriced(), withReuse(), withReview(), dirtyWithUnchanged(), mixedPlan()]
    .map((plan) => planDialogModel(plan, { ...ctx, settings: [{ label: "a", value: "b" }], warnings: ["w"], heldNodeIds: [], signedIn: true,
      balance: { available: 50, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null } } }));
  models.push(planDialogModel(withReuse(), { ...ctx, heldNodeIds: ["n2"] }));
  for (const locale of ["en", "ko", "zh-Hans", "zh-Hant"]) {
    for (const model of models) {
      const html = render(locale, model, { withHoldsHandler: true });
      assert.doesNotMatch(html, /\b(runPlan|cost\.line|nodeRun)\.[a-zA-Z.]+/, `${locale}: no missing key`);
      assert.doesNotMatch(html, /\{(n|m|run|reuse|unchanged|have|after|model)\}/, `${locale}: no unfilled variable`);
    }
  }
});

test("a full dialog carries the plan's own numbers next to the run button, and the button points at them; the short one says it on the button", async () => {
  const render = await dialogRenderer();
  const ko = render("ko", planDialogModel(subscriptionWithMpw(), ctx));
  assert.match(ko, /<p id="run-plan-summary" class="run-plan__summary">이미지 1회, 텍스트 1회<\/p>/);
  const koRun = answersOf(ko).confirm!;
  assert.match(koRun.tag, /title="이미지 1회, 텍스트 1회"|aria-description="이미지 1회, 텍스트 1회"/, "the hint is the same line");
  assert.match(koRun.tag, /aria-describedby="run-plan-summary"/);
  const review = render("en", planDialogModel(withReview(), ctx));
  assert.match(review, />1 image calls, 1 review steps<\/p>/);
  const short = render("en", planDialogModel(credits(12), ctx));
  assert.doesNotMatch(short, /run-plan-summary/, "the short drawing has no summary line: the button says the amount");
});

test("the plan dialog follows the modal contract: the primitive owns focus, Escape and the scrim; the plan has no key listener or native dialog of its own", () => {
  const content = ["PlanContent.tsx", "PlanParts.tsx", "CreditsBlocked.tsx", "DialogActions.tsx", "PaymentStatus.tsx"].map((name) => readFileSync(`ui/src/components/run-plan/${name}`, "utf8")).join("\n");
  const frame = readFileSync("ui/src/components/run-plan/RunPlanDialog.tsx", "utf8");
  assert.doesNotMatch(content + frame, /addEventListener\(\s*"keydown"|onKeyDown/);
  assert.doesNotMatch(content + frame, /window\.(confirm|prompt|alert)|<dialog\b/);
  assert.doesNotMatch(content + frame, /useModalFocus/, "the Modal primitive owns focus and Escape for every variant");
  assert.equal((readFileSync("ui/src/components/run-plan/DialogActions.tsx", "utf8").match(/data-modal-initial-focus=\{/g) ?? []).length, 1, "cancel is the first focus of every answer pair");
});

const balance = (available: number, over: Record<string, unknown> = {}) => ({ available, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null }, ...over });
const viewPlansButton = (html: string): ButtonView | undefined => buttonsOf(html).find((b) => /View credit plans|크레딧 플랜 보기/.test(b.text));

test("credits with a balance that covers the quote: the balance before and after, and the confirm is live", async () => {
  const render = await dialogRenderer();
  const en = render("en", planDialogModel(credits(12), { ...ctx, signedIn: true, balance: balance(50) }));
  assert.match(en, /Balance 50 → 38/);
  assert.equal(off(answersOf(en).confirm), false);
  assert.doesNotMatch(en, /Not enough credits|role="alert"/);
  assert.match(render("ko", planDialogModel(credits(12), { ...ctx, signedIn: true, balance: balance(50) })), /잔액 50 → 38/);
  // No source for a balance: no line, and no zero.
  const unknown = render("en", planDialogModel(credits(12), ctx));
  assert.doesNotMatch(unknown, /Balance|→|잔액/);
});

test("credits below the quote: no confirm, the alert says need and have, and the way out is adding credits or the credit plan", async () => {
  const render = await dialogRenderer();
  const model = planDialogModel(credits(12), { ...ctx, signedIn: true, balance: balance(7, { nextExpiry: { at: Date.UTC(2026, 11, 1), amount: 5 }, plan: { active: true, everGranted: true, nextGrantAt: Date.UTC(2026, 10, 20) } }) });
  const en = render("en", model);
  assert.equal(answersOf(en).confirm, undefined, "a plan that cannot go ahead has no confirm");
  assert.match(en, /role="alert"[^>]*><p>Not enough credits · need 12, have 7<\/p>/);
  assert.match(en, /Next credits on 2026-11-20/);
  assert.match(en, /5 credits expire on 2026-12-01/);
  assert.ok(viewPlansButton(en), "the exit is the credit plan block");
  assert.doesNotMatch(en, /Balance 7|→/);
  const ko = render("ko", model);
  assert.match(ko, /크레딧이 부족합니다 · 필요 12 \/ 잔액 7/);
  assert.ok(viewPlansButton(ko));
});

test("credits with nothing left and no plan say so without a zero balance; signed out says HeiTuz sign-in without any balance wording", async () => {
  const render = await dialogRenderer();
  const none = render("ko", planDialogModel(credits(12), { ...ctx, signedIn: true, balance: balance(0, { plan: null }) }));
  assert.match(none, /크레딧 플랜이 없습니다/);
  assert.doesNotMatch(none, /잔액 0|0 크레딧|필요 12/);
  assert.equal(answersOf(none).confirm, undefined);
  assert.ok(viewPlansButton(none));
  const signedOut = render("ko", planDialogModel(credits(12), { ...ctx, signedIn: false }));
  assert.match(signedOut, /HeiTuz에 로그인하면 베타 크레딧을 쓸 수 있어요/);
  assert.doesNotMatch(signedOut, /잔액|필요 12|크레딧이 부족/);
  assert.equal(answersOf(signedOut).confirm, undefined);
  assert.match(signedOut, /data-cloud-login-start/);
  assert.match(render("en", planDialogModel(credits(12), { ...ctx, signedIn: false })), /Sign in to HeiTuz/);
});

test("the policy line is the same one line for every credit plan, in every language, and never on a plan with no credit step", async () => {
  const render = await dialogRenderer();
  const lines = { en: "Requests that run into content policies may use up credits unnecessarily.", ko: "정책에 걸리는 요청은 크레딧이 불필요하게 소모될 수 있습니다.",
    "zh-Hans": "触及内容政策的请求可能会白白消耗点数。", "zh-Hant": "觸及內容政策的請求可能會白白消耗點數。" };
  for (const [locale, line] of Object.entries(lines)) {
    for (const plan of [credits(12), creditsUnpriced()]) assert.equal((render(locale, planDialogModel(plan, ctx)).match(new RegExp(line.replace(/[.\\]/g, "\\$&"), "g")) ?? []).length, 1, `${locale}: once`);
    for (const plan of [subscriptionOnly(), subscriptionWithMpw(), withReuse()]) assert.doesNotMatch(render(locale, planDialogModel(plan, ctx)), new RegExp(line.slice(0, 6)), `${locale}: not on a plan without a credit step`);
  }
  const source = readFileSync("ui/src/components/run-plan/PlanParts.tsx", "utf8") + readFileSync("ui/src/lib/runPlanDialogModel.ts", "utf8");
  assert.doesNotMatch(source, /\b(kie|fal|nano-banana|gpt-image|flare)\b/i, "no model id is named where the line is decided");
});
