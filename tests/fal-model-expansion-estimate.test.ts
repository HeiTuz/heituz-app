import assert from "node:assert/strict";
import { test } from "node:test";
import { falCatalogCost, falPriceRequestFor } from "../lib/credits/falPriceCatalog.ts";
import { buildDevelopmentPolicy, priceFromCost } from "../lib/credits/developmentPolicy.ts";
import { checkSpendCap, summarizeEstimates } from "../lib/engine/estimate.ts";
import { buildFalRequest } from "../lib/fal/payload.ts";
import { FAL_SIZE_RULES } from "../lib/fal/size.ts";

const cost = (model: string, size = "fal:1:1:1K", inputImages = 0, promptChars = 0, quality = "medium") =>
  falCatalogCost(falPriceRequestFor({ model, size, quality, inputImages, promptChars }));

test("a provisional estimate refuses any spend cap, while the fixed Seedream 5.5 row can be bounded", () => {
  const policy = buildDevelopmentPolicy();
  const quote = cost("seedream-5-5");
  const amount = priceFromCost(policy, quote).chargeCredits;
  assert.ok(Number.isSafeInteger(amount) && amount > 0);
  const fixed = summarizeEstimates([{ unit: "credits", amount, source: quote.source, basis: quote.basis }]);
  assert.equal(checkSpendCap(null, fixed), null);
  assert.equal(checkSpendCap(1_000_000, fixed), null);
  // No catalog row is token-billed any more: the provisional step is stated outright.
  const provisional = summarizeEstimates([{ unit: "credits", amount, source: quote.source, basis: "provisional" }]);
  assert.equal(checkSpendCap(null, provisional), null);
  assert.equal(checkSpendCap(1_000_000, provisional)?.code, "SPEND_ESTIMATE_UNAVAILABLE");
});

test("a spend cap on one Seedream 5.5 step (1.5K, no reference) is compared with the price, not refused as unavailable", () => {
  const policy = buildDevelopmentPolicy();
  const quote = cost("seedream-5-5", "fal:3:4:1.5K");
  const amount = priceFromCost(policy, quote).chargeCredits;
  const summary = summarizeEstimates([{ unit: "credits", amount, source: quote.source, basis: quote.basis }]);
  assert.equal(summary.provisionalSteps, undefined);
  assert.equal(checkSpendCap(amount, summary), null);
  assert.equal(checkSpendCap(amount - 1, summary)?.code, "SPEND_CAP_EXCEEDED");
});

test("Seedream 5.5 is priced by tier plus every input image, as a fixed price measured against a bill, and its tier names the rate line for every offered size", async () => {
  for (const [tier, amount] of [["1K", 30_000], ["1.5K", 30_000], ["2K", 40_500]] as const) {
    for (const refs of [0, 1, 2, 10]) {
      const quote = cost("seedream-5-5", `fal:1:1:${tier}`, refs);
      assert.equal(quote.amountMicros, amount + refs * 12_000, "fal charges $0.012 for each input image, none free");
      assert.equal(quote.basis, "exact", "x-fal-billable-units matched the row on 2026-11-18 (1.5K 1.0 unit, 2K 1.35, 1.5K edit with one reference 1.4)");
    }
  }
  assert.throws(() => cost("seedream-5-5", "fal:1:1:4K"), /CREDIT_PRICING_UNAVAILABLE/);
  // fal's rule: the lower rate up to and including 2,610,000 pixels. The tier alone decides it only if every offered ratio stays on its side.
  const rule = FAL_SIZE_RULES["seedream-5-5"];
  assert.ok(rule);
  for (const ratio of rule.ratios) for (const tier of rule.tiers) {
    const built = await buildFalRequest({ model: "seedream-5-5", size: `fal:${ratio}:${tier}`, prompt: "p", quality: "medium", format: "png",
      images: [], referenceMaxB64Bytes: 1000, maxBodyBytes: 1000 });
    const { width, height } = built.payload.image_size as { width: number; height: number };
    const pixels = width * height;
    assert.ok(pixels >= 921_600 && pixels <= 4_624_220, `${ratio} ${tier}: ${pixels} is inside the endpoint's range`);
    assert.equal(pixels <= 2_610_000, tier !== "2K", `${ratio} ${tier}: ${pixels} pixels are on the ${tier} side of the price line`);
  }
});
