import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { checkSpendCap, summarizeEstimates } from "../lib/engine/estimate.ts";
import { FAL_PRICE_CATALOG } from "../lib/credits/falPriceCatalog.ts";
import { planDialogModel, planOutcome } from "../ui/src/lib/runPlanDialogModel.ts";
import { creditsFalExact, creditsProvisional, labelOf, planOf, step } from "./fixtures/run-plan-dialog-plans.ts";
import { startRunServer, type RunServer } from "./_creditRunServer.ts";
import { buttonsOf, dialogRenderer } from "./_runPlanRender.ts";

/**
 * I4: a provisional price (the provider's example for a token-billed image, not an
 * upper bound) can never carry a spend ceiling. The server refuses a ceiling on such a plan, so the client sends none and asks the user to
 * acknowledge the estimate instead. The overhaul reworks the screen's words and the buy button's place; none of this contract moves.
 */

const ctx = { labelOf, signedIn: true, balance: { available: 500, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null } } } as const;

test("a provisional plan sends no ceiling and cannot be confirmed before the estimate is acknowledged", () => {
  const model = planDialogModel(creditsProvisional(10), ctx);
  assert.equal(model.provisional, true);
  assert.equal(model.needsSpendCap, false, "no ceiling is asked for");
  assert.equal(model.blocked, null, "nothing blocks it: the user's acknowledgement is what is missing");
  assert.equal(planOutcome(model, false), null, "not acknowledged: no outcome");
  const confirmed = planOutcome(model, false, true);
  assert.deepEqual(confirmed, { spendCap: null, dontAsk: false }, "acknowledged: the answer carries no ceiling, whatever was typed");
});

test("a plan that mixes one provisional step with firm ones is provisional as a whole", () => {
  const firm = step({ stepId: "a", nodeId: "n1", lane: { provider: "fal", model: "nano-banana-2", billing: "credits" }, estimate: { unit: "credits", amount: 6, source: "fal-price:1", basis: "exact" } });
  const provisional = step({ stepId: "b", nodeId: "n2", lane: { provider: "fal", model: "gpt-image-2-5-flare", billing: "credits" }, estimate: { unit: "credits", amount: 10, source: "fal-price:1", basis: "provisional" } });
  const model = planDialogModel(planOf([firm, provisional]), ctx);
  assert.equal(model.provisional, true);
  assert.equal(model.needsSpendCap, false);
  assert.equal(planOutcome(model, false), null);
  assert.equal(planOutcome(model, false, true)?.spendCap, null);
});

test("a firm credit price is not provisional: it sends its ceiling and ignores the acknowledgement flag", () => {
  const model = planDialogModel(creditsFalExact(8), ctx);
  assert.equal(model.provisional, false);
  assert.equal(planOutcome(model, false, true)?.spendCap, 8, "acknowledging changes nothing for a firm price: the ceiling is sent");
  assert.equal(planOutcome(model, false)?.spendCap, 8);
});

test("the server's rule: a ceiling on a provisional or unpriced plan is refused, and no ceiling passes", () => {
  const provisional = summarizeEstimates([{ unit: "credits", amount: 10, source: "fal-price:1", basis: "provisional" }]);
  assert.equal(provisional.provisionalSteps, 1);
  assert.equal(checkSpendCap(null, provisional), null);
  assert.equal(checkSpendCap(1000, provisional)?.code, "SPEND_ESTIMATE_UNAVAILABLE", "even a ceiling far above the example is refused");
  const unpriced = summarizeEstimates([{ unit: null, amount: null, source: "unavailable:x" }]);
  assert.equal(checkSpendCap(1000, unpriced)?.code, "SPEND_ESTIMATE_UNAVAILABLE");
});

test("a provisional plan renders as a start: never the short confirmation, no 'most' and no settled amount, the check and the reason under the button", async () => {
  const render = await dialogRenderer();
  const model = planDialogModel(creditsProvisional(10), ctx);
  assert.equal(model.presentation, "full", "compact is for a firm price");
  const words = { ko: { most: /최대/, sure: /크레딧으로 만들기|확정|서버 견적/, from: /약 10 크레딧부터/, reason: /체크하면 만들 수 있어요/ },
    en: { most: /\bmost\b|up to/i, sure: /for 10 credits|confirmed|server quote|final/i, from: /From about 10 credits/, reason: /Tick the box above/ },
    "zh-Hans": { most: /最多/, sure: /用 10 点数|已确认|服务器报价/, from: /约 10 点数起/, reason: /勾选上方确认框/ },
    "zh-Hant": { most: /最多/, sure: /用 10 點數|已確認|伺服器報價/, from: /約 10 點數起/, reason: /勾選上方確認框/ } };
  for (const [locale, expect] of Object.entries(words)) {
    const html = render(locale, model);
    // The dialog's total line says "estimate" in the long form, never a quote or a most; the amount the user decides on is a start.
    const text = html.replace(/<[^>]*>/g, " ");
    assert.doesNotMatch(text, expect.most, `${locale}: a start is never a most`);
    assert.match(text, expect.from, locale);
    assert.match(text, expect.reason, `${locale}: the reason the button is off is on screen`);
    const confirm = buttonsOf(html).find((button) => /data-variant="primary"/.test(button.tag) && !/aria-expanded/.test(button.tag))!;
    assert.doesNotMatch(confirm.text, expect.sure, `${locale}: the button names no settled amount`);
    assert.match(confirm.tag, /aria-disabled="true"/, `${locale}: the button waits for the check`);
    assert.match(confirm.tag, /aria-describedby="run-plan-reason"/, `${locale}: and points at the reason`);
    assert.doesNotMatch(confirm.tag, /data-run-cap/, `${locale}: no ceiling goes with it`);
  }
});

let server: RunServer;
before(async () => { server = await startRunServer(); });
after(async () => { await server.close(); });

test("over HTTP: a token-billed fal image plans as provisional; a ceiling on it is refused (422 SPEND_ESTIMATE_UNAVAILABLE); nothing is sent", async () => {
  // No row of the catalog is token-billed any more, so the one row is made provisional for this test only (the row object is restored in finally).
  const row = FAL_PRICE_CATALOG.find((entry) => entry.modelId === "seedream-5-5") as { pricing: string };
  const original = row.pricing;
  row.pricing = "token-provisional";
  try {
    await provisionalOverHttp();
  } finally {
    row.pricing = original;
  }
});

async function provisionalOverHttp() {
  const graph = server.graphOf("seedream-5-5", "fal:1:1:1K");
  const sent = server.fake.posts.length;
  const shown = await server.post(graph("prov-plan", { dryRun: true }));
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  assert.equal(shown.body.steps[0].estimate.unit, "credits");
  assert.equal(shown.body.steps[0].estimate.basis, "provisional");
  assert.ok(shown.body.summary.estimate.provisionalSteps >= 1);
  const capped = await server.post(graph("prov-capped", { dryRun: true, spendCap: 100000 }));
  assert.equal(capped.status, 422, JSON.stringify(capped.body));
  assert.equal(capped.body.error.code, "SPEND_ESTIMATE_UNAVAILABLE");
  assert.equal(server.fake.posts.length, sent, "neither the plan nor the refused ceiling reached fal");
}
