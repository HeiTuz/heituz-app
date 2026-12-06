import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buttonsOf, dialogRenderer } from "./_runPlanRender.ts";

/**
 * The "generate anew" variant of the plan dialog (P5b S1), rendered to markup against a small stand-in for the app store. The
 * click paths are the queue's (tests/confirm-queue.test.ts); this is what the dialog says and where focus starts.
 */

const model = { variant: "anew", prompt: "a harbour at dawn", attemptIds: ["att_1", "att_2"], count: 2, provider: "oauth", model: "gpt-6-luna", createdAt: 1_700_000_000_000 };

async function renderer(): Promise<(locale: string, over?: Record<string, unknown>) => string> {
  const render = await dialogRenderer();
  return (locale, over = {}) => render(locale === "host" ? "ko" : locale, { ...model, ...over } as never);
}

test("the anew dialog is a modal that names the billing risk, the request and the count, and starts on cancel", async () => {
  const render = await renderer();
  const html = render("en");
  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-labelledby="run-plan-title"/);
  assert.match(html, /Confirm generating anew/);
  assert.match(html, /may already have been billed/);
  assert.match(html, /a harbour at dawn/);
  assert.match(html, /Generates 2 image\(s\) anew/);
  const buttons = buttonsOf(html);
  assert.equal(buttons.length, 2, "cancel and the decision, nothing else");
  assert.match(buttons[0]!.tag, /data-modal-initial-focus/);
  assert.equal(buttons[0]!.text, "Cancel");
  assert.doesNotMatch(buttons[1]!.tag, /data-modal-initial-focus/, "the decision never takes the first focus");
  assert.equal(buttons[1]!.text, "Generate anew (may cost)");
  assert.match(buttons[0]!.tag, /data-size="lg"/);
  assert.match(buttons[1]!.tag, /data-size="lg"/, "no is as big as yes");
  assert.match(buttons[0]!.tag, /data-variant="secondary"/);
  assert.doesNotMatch(html, /retry|<input/i);
});

test("the Korean text of the warning is the one the classic notice always had", async () => {
  const render = await renderer();
  const html = render("ko");
  assert.match(html, /새로 생성 확인/);
  assert.match(html, /이전 작업이 이미 과금됐을 수 있고, 새로 생성하면 같은 비용이 한 번 더 들 수 있습니다\. 이전 작업이 나중에 끝나면 그 결과는 기록에 따로 남습니다\./);
  assert.match(html, /이미지 2장을 새로 생성합니다/);
  assert.deepEqual(buttonsOf(html).map((button) => button.text), ["취소", "새로 생성(비용이 들 수 있음)"]);
  assert.equal(render("ko", { prompt: "" }).includes("(프롬프트 없음)"), true, "an empty prompt is said to be empty");
});

test("a credits model is named in the anew dialog with its chip and the credits line, in every language; other models get no line", async () => {
  const render = await renderer();
  const expected: Record<string, RegExp> = { en: /This setup uses credits/, ko: /이 설정은 크레딧을 씁니다/, "zh-Hans": /此设置会消耗点数/, "zh-Hant": /此設定會消耗點數/ };
  for (const [locale, line] of Object.entries(expected)) {
    const html = render(locale, { billing: "credits" });
    assert.match(html, /data-billing="credits"/, `${locale}: chip`);
    assert.match(html, line, `${locale}: line`);
    const policy = JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf8")).credits.policyNotice as string;
    assert.ok(html.includes(policy), `${locale}: the policy line of decision 21 goes with the credits line`);
  }
  const plain = render("en", { billing: "subscription" });
  assert.match(plain, /data-billing="subscription"/);
  assert.doesNotMatch(plain, /uses credits|content policies/);
  assert.doesNotMatch(render("en"), /data-billing|uses credits|content policies/, "an unknown model gets neither");
});

test("the dialog speaks every language of the app, with no key left untranslated", async () => {
  const render = await renderer();
  for (const locale of ["en", "ko", "zh-Hans", "zh-Hant"]) {
    const html = render(locale);
    assert.doesNotMatch(html, /\b(hold|runPlan)\.[a-zA-Z]+/, `${locale}: no missing key`);
    assert.doesNotMatch(html, /\{(n|count|model|time)\}/, `${locale}: no unfilled variable`);
  }
});

test("the host shows nothing while no ask is open", async () => {
  const { ConfirmHostProbe } = await import("./_runPlanHost.ts");
  assert.equal(await ConfirmHostProbe(), "");
});

test("the dialog is the Modal primitive (named through its title, no focus hook or key listener of its own), mounted once in the app", () => {
  const dialog = readFileSync("ui/src/components/run-plan/RunPlanDialog.tsx", "utf8");
  assert.match(dialog, /<Modal\b[^>]*labelledBy="run-plan-title"/);
  assert.doesNotMatch(dialog, /useModalFocus|addEventListener\(\s*"keydown"|<dialog\b/, "focus, Escape and the scrim belong to the primitive");
  assert.match(readFileSync("ui/src/App.tsx", "utf8"), /<ConfirmHost \/>/, "the host is mounted in the app");
});
