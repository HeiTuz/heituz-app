import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

/**
 * The one-image credit hint of a model row (P3-S): the same price table and policy a plan uses, asked for the form's default
 * request, with no network. These tests pin which models get a hint and on what basis, not any price (the table moves).
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-credit-hint-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_LOG_LEVEL = "silent";
const { config } = await import("../config.ts");
config.storage.configDir = DIR;
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { creditHintsFor, hintOfPrices, CREDIT_HINT_REQUEST } = await import("../lib/engine/creditHint.ts");
const { estimateStep } = await import("../lib/engine/estimate.ts");
const { falModelIds } = await import("../routes/models.ts");
const { FAL_PRICE_CATALOG } = await import("../lib/credits/falPriceCatalog.ts");
const { falSizeForModel } = await import("../lib/fal/size.ts");
const { FAL_IMAGE_MODELS, FAL_DEFAULT_MODEL } = await import("../lib/fal/models.ts");
const { LAYERS_MODEL_ID } = await import("../shared/workflow/splitNodes.ts");

after(() => rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const ctx = createTestRuntimeContext({ config });
const realFetch = globalThis.fetch;

/** The fal price rows that have a number at the hint's size and quality. */
function pricedModels(): string[] {
  const tier = falSizeForModel("seedream-5-5", CREDIT_HINT_REQUEST.size)!.tier;
  return FAL_PRICE_CATALOG.filter((row) => {
    const cell = row.costs[tier];
    const value = cell?.[CREDIT_HINT_REQUEST.quality] ?? cell?.any;
    return value !== undefined && value !== null;
  }).map((row) => row.modelId).filter((id) => falSizeForModel(id, CREDIT_HINT_REQUEST.size) !== null);
}

test("a row says a price only where nothing the user picks later moves it: a size, a quality, a reference image or a long prompt makes it a start", () => {
  const hints = creditHintsFor(ctx, FAL_IMAGE_MODELS);
  // The one fal row has a tier and a per-reference charge, so its hint is a start, never firm.
  for (const [model, hint] of Object.entries(hints)) assert.equal(hint.basis, "provisional", model);
  assert.equal(hints["seedream-5-5"]?.basis, "provisional", "a tier and a reference image move a fixed price");
  // The pure rule behind it: firm needs an exact price that no variant moves.
  assert.deepEqual(hintOfPrices({ amount: 8, exact: true }, [{ amount: 8, exact: true }, { amount: 8, exact: true }]), { amount: 8, basis: "firm" });
  assert.deepEqual(hintOfPrices({ amount: 8, exact: true }, [{ amount: 12, exact: true }]), { amount: 8, basis: "provisional" });
  assert.deepEqual(hintOfPrices({ amount: 8, exact: false }, [{ amount: 8, exact: false }]), { amount: 8, basis: "provisional" });
  assert.deepEqual(hintOfPrices({ amount: 8, exact: true }, [{ amount: 5, exact: true }]), { amount: 5, basis: "provisional" }, "the lowest price is the start");
});

test("a row never reads higher than the cheapest run of its model, and a run at the form's default is priced by the plan's own estimate", () => {
  const hints = creditHintsFor(ctx, FAL_IMAGE_MODELS);
  const ratioTier = (tier: string) => `fal:1:1:${tier}`;
  for (const [model, hint] of Object.entries(hints)) {
    const planned = estimateStep(ctx, { billing: "credits", provider: "fal" }, { model, ...CREDIT_HINT_REQUEST });
    assert.equal(planned.unit, "credits", model);
    assert.ok(hint.amount <= (planned.amount as number), `${model}: the hint is at most the default run's price`);
    for (const tier of ["1K", "1.5K", "2K", "4K"]) for (const quality of ["low", "medium", "high", "max"]) {
      const run = estimateStep(ctx, { billing: "credits", provider: "fal" }, { model, size: ratioTier(tier), quality, inputImages: 0, promptChars: 0 });
      if (run.amount !== null) assert.ok(hint.amount <= run.amount, `${model} ${tier} ${quality}: the hint is not above this run`);
    }
  }
  // Seedream 5.5 at 2K costs more than at 1K; its row is the 1K one, said as a start.
  const seedream = (tier: string) => estimateStep(ctx, { billing: "credits", provider: "fal" }, { model: "seedream-5-5", size: ratioTier(tier), quality: "medium", inputImages: 0, promptChars: 0 }).amount as number;
  assert.equal(hints["seedream-5-5"]?.amount, seedream("1K"));
  assert.ok(seedream("2K") > hints["seedream-5-5"]!.amount);
});

test("every hint is a finite positive amount, and a model with no price cell has no entry rather than 0", () => {
  const hints = creditHintsFor(ctx, FAL_IMAGE_MODELS);
  for (const [model, hint] of Object.entries(hints)) {
    assert.ok(Number.isFinite(hint.amount) && hint.amount > 0, `${model} amount ${hint.amount}`);
  }
  // A model the table does not have (a retired one) has no hint: unknown, not free.
  assert.equal(Object.hasOwn(hints, "gpt-image-2-5-flare"), false);
  assert.deepEqual(Object.keys(hints).sort(), pricedModels().sort());
});

test("an unknown id, the layer decomposition and an empty list give no hint", () => {
  assert.deepEqual(creditHintsFor(ctx, []), {});
  assert.deepEqual(creditHintsFor(ctx, ["no-such-model", LAYERS_MODEL_ID]), {});
});

test("asking for hints makes no outbound call", () => {
  const calls: string[] = [];
  globalThis.fetch = ((input: unknown) => { calls.push(String(input)); return realFetch(input as RequestInfo); }) as typeof fetch;
  try { creditHintsFor(ctx, FAL_IMAGE_MODELS); } finally { globalThis.fetch = realFetch; }
  assert.deepEqual(calls, []);
});

test("a product build lists only the default model, so only that model has a hint", () => {
  const product = createTestRuntimeContext({ config, distribution: "product" });
  assert.deepEqual(Object.keys(creditHintsFor(product, falModelIds(product))), [FAL_DEFAULT_MODEL]);
  const development = createTestRuntimeContext({ config, distribution: "development" });
  assert.deepEqual(Object.keys(creditHintsFor(development, falModelIds(development))), [FAL_DEFAULT_MODEL]);
});

test("an unreadable price policy gives no hints at all, and the policy is read once for the whole list, not once per model", () => {
  const broken = mkdtempSync(join(tmpdir(), "imggen2-credit-hint-broken-"));
  try {
    writeFileSync(join(broken, "pricing-policy.json"), "{ not json");
    const brokenCtx = createTestRuntimeContext({ config: { ...config, storage: { ...config.storage, configDir: broken } } });
    assert.deepEqual(creditHintsFor(brokenCtx, FAL_IMAGE_MODELS), {});
    // One read: swapping the file for a broken one while the list is walked changes nothing, because the walk holds the policy it read first.
    const models = (function* () { yield "no-such-model"; writeFileSync(join(DIR, "pricing-policy.json"), "{ not json"); yield* FAL_IMAGE_MODELS; })();
    const hints = creditHintsFor(ctx, models);
    assert.deepEqual(Object.keys(hints), [FAL_DEFAULT_MODEL], "later models are still priced from the policy read before the file changed");
  } finally {
    rmSync(broken, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(join(DIR, "pricing-policy.json"), { force: true });
  }
});
