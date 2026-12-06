import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../config.ts";
import { checkCreditEstimate, checkSpendCap, estimateStep, summarizeEstimates } from "../lib/engine/estimate.ts";
import { FAL_PRICE_CATALOG, FAL_PRICE_VERIFIED_DATE, falCatalogCost, falPriceVersion } from "../lib/credits/falPriceCatalog.ts";
import { buildDevelopmentPolicy, developmentPrice, priceFromCost } from "../lib/credits/developmentPolicy.ts";
import { FAL_SEEDREAM55_MODEL } from "../lib/fal/models.ts";

/** The price of a fal step: the table's cell, through the same policy KIE's prices go through; a cell that is not known is no price. */

const ctx = { config };
const fal = { billing: "credits" as const, provider: "fal" };

test("a fixed-price cell becomes credits through the development policy, and says where the number came from", () => {
  const estimate = estimateStep(ctx, fal, { model: FAL_SEEDREAM55_MODEL, size: "fal:16:9:2K", quality: "medium", inputImages: 2 });
  const expected = priceFromCost(buildDevelopmentPolicy(), falCatalogCost({ modelId: FAL_SEEDREAM55_MODEL, tier: "2K", quality: "medium", inputImages: 2 })).chargeCredits;
  assert.equal(estimate.unit, "credits");
  assert.equal(estimate.amount, expected);
  assert.ok(expected > 0);
  assert.equal(estimate.source, `fal-price:${falPriceVersion(buildDevelopmentPolicy().config)}`);
  assert.equal(estimate.basis, "exact");
  assert.match(estimate.source, /^fal-price:FAL-DEV-[0-9a-f]{20}$/);
});

test("prices rise with the tier (1.5K is in the 1K band), and the table's own rates are what the page lists", () => {
  const amount = (tier: string) => estimateStep(ctx, fal, { model: FAL_SEEDREAM55_MODEL, size: `fal:1:1:${tier}` }).amount!;
  assert.ok(amount("1K") === amount("1.5K") && amount("1.5K") < amount("2K"));
  assert.equal(falCatalogCost({ modelId: FAL_SEEDREAM55_MODEL, tier: "1K", quality: "low", inputImages: 0 }).amountMicros, 30_000);
  assert.equal(falCatalogCost({ modelId: FAL_SEEDREAM55_MODEL, tier: "2K", quality: "low", inputImages: 0 }).amountMicros, 40_500);
  assert.equal(falCatalogCost({ modelId: FAL_SEEDREAM55_MODEL, tier: "1K", quality: "low", inputImages: 1 }).amountMicros, 42_000, "each input image adds its own charge");
  assert.equal(falCatalogCost({ modelId: FAL_SEEDREAM55_MODEL, tier: "1K", quality: "low", inputImages: 0 }).basis, "exact");
});

test("a cell the table does not have (the 4K tier, an unknown model, another lane's size) has no price (null, never zero)", () => {
  for (const request of [{ size: "fal:1:1:4K" }, { size: "kie:1:1:1K" }]) {
    const estimate = estimateStep(ctx, fal, { model: FAL_SEEDREAM55_MODEL, ...request });
    assert.equal(estimate.amount, null);
    assert.equal(estimate.unit, null);
    assert.match(estimate.source, /^unavailable:/);
  }
  assert.equal(estimateStep(ctx, fal, { model: "no-such-model", size: "fal:1:1:1K" }).amount, null);
});

test("a credits step without a price is refused whether or not there is a spend cap; a priced one, and other billing kinds, are not", () => {
  const unpriced = estimateStep(ctx, fal, { model: FAL_SEEDREAM55_MODEL, size: "fal:1:1:4K" });
  assert.equal(checkCreditEstimate(fal, unpriced)?.code, "CREDIT_ESTIMATE_UNAVAILABLE");
  const priced = estimateStep(ctx, fal, { model: FAL_SEEDREAM55_MODEL, size: "fal:1:1:1K" });
  assert.equal(checkCreditEstimate(fal, priced), null);
  assert.equal(checkCreditEstimate({ billing: "dev" }, unpriced), null, "a development lane has no price source and is not refused for it");
  assert.equal(checkCreditEstimate({ billing: "subscription" }, estimateStep(ctx, { billing: "subscription" }, { model: "x", size: "1024x1024" })), null);
});

test("the KIE prices are unchanged by the generalised conversion", () => {
  const policy = buildDevelopmentPolicy();
  const viaPolicy = developmentPrice(policy, { modelId: "gpt-image-2", resolution: "1K" });
  const estimate = estimateStep(ctx, { billing: "credits", provider: "kie" }, { model: "gpt-image-2-text-to-image", size: "kie:1:1:1K" });
  assert.equal(estimate.amount, viaPolicy.chargeCredits);
  assert.match(estimate.source, /^development-policy:KIE-DEV-/);
});

test("the price version names the table: a changed cell is a new version", () => {
  const config = buildDevelopmentPolicy().config;
  const version = falPriceVersion(config);
  assert.equal(falPriceVersion(config), version);
  assert.notEqual(falPriceVersion({ ...config, usdKrw: config.usdKrw + 1 }), version);
  assert.equal(FAL_PRICE_VERIFIED_DATE, "2026-10-12");
  assert.ok(FAL_PRICE_CATALOG.every((row) => row.source.startsWith("https://fal.ai/models/")));
});

test("a provisional price is shown and counted, but a spend cap cannot be checked against it: it is refused, not assumed to fit", () => {
  // No catalog row is token-billed any more: the provisional estimate is stated outright.
  const provisional = { unit: "credits" as const, amount: 10, source: "fal-price:test", basis: "provisional" as const };
  const exact = estimateStep(ctx, fal, { model: FAL_SEEDREAM55_MODEL, size: "fal:1:1:1K" });
  assert.equal(provisional.basis, "provisional");
  assert.ok(provisional.amount !== null && provisional.amount > 0);
  const summary = summarizeEstimates([provisional, exact]);
  assert.equal(summary.provisionalSteps, 1);
  assert.equal(summary.spend, provisional.amount! + exact.amount!, "it is still part of the plan's total");
  assert.equal(checkSpendCap(1_000_000, summary)?.code, "SPEND_ESTIMATE_UNAVAILABLE", "however generous the cap");
  assert.match(checkSpendCap(1_000_000, summary)!.message, /provisional/);
  assert.equal(checkSpendCap(null, summary), null, "no cap, nothing to check");
  const onlyExact = summarizeEstimates([exact]);
  assert.equal("provisionalSteps" in onlyExact, false);
  assert.equal(checkSpendCap(exact.amount!, onlyExact), null);
  assert.equal(checkSpendCap(exact.amount! - 1, onlyExact)?.code, "SPEND_CAP_EXCEEDED");
});

test("every credit price the table can produce is a positive whole number, so a spend cap is always compared with an integer", () => {
  let priced = 0;
  for (const row of FAL_PRICE_CATALOG) {
    for (const [tier, costs] of Object.entries(row.costs)) {
      for (const [quality, micros] of Object.entries(costs!)) {
        if (micros === null) continue;
        const request = { model: row.modelId, size: `fal:1:1:${tier}`, quality: quality === "any" ? "low" : quality, promptChars: 0 };
        const estimate = estimateStep(ctx, fal, request);
        assert.ok(Number.isSafeInteger(estimate.amount) && estimate.amount! > 0, `${row.modelId} ${tier} ${quality}: ${estimate.amount}`);
        priced += 1;
      }
    }
  }
  assert.ok(priced >= 3, "the table still has priced cells to check");
});

test("through the cloud a fixed fal price is a limit, not an exact price; the amount, the other bases and the other lanes stay as they are", () => {
  const cloud = { config, cloudSession: { loggedIn: () => true } as never, cloudPort: {} as never };
  const signedOut = { ...cloud, cloudSession: { loggedIn: () => false } as never };
  const request = { model: FAL_SEEDREAM55_MODEL, size: "fal:1:1:1K" };
  const direct = estimateStep(ctx, fal, request);
  const viaCloud = estimateStep(cloud, fal, request);
  assert.deepEqual([direct.basis, viaCloud.basis], ["exact", "upper-bound"]);
  assert.deepEqual({ ...viaCloud, basis: "exact" }, direct, "only the basis differs");
  assert.equal(estimateStep(signedOut, fal, request).basis, "exact", "a cloud port without a sign-in is not the route");
  assert.deepEqual(estimateStep(cloud, { billing: "subscription" }, { model: "gpt-6-luna", size: "1024x1024" }), { unit: "images", amount: 1, source: "subscription-image-count" });
  const kie = { model: "gpt-image-2-text-to-image", size: "kie:1:1:1K" };
  assert.deepEqual(estimateStep(cloud, { billing: "credits" }, kie), estimateStep(ctx, { billing: "credits" }, kie));
  // A limit is spent in full by a cap: the same amount, counted whole.
  assert.equal(checkSpendCap(viaCloud.amount! - 1, summarizeEstimates([viaCloud]))?.code, "SPEND_CAP_EXCEEDED");
  assert.equal(checkSpendCap(viaCloud.amount!, summarizeEstimates([viaCloud])), null);
});
