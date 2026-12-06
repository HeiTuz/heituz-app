import { styleQuote } from "./styleQuote.ts";

import assert from "node:assert/strict";
import { test } from "node:test";
import { createTrialResult, initialAccount, isCurrentTrialQuote, nextTrialDayDelay, previewOffer, trialOptions,
  reserveTrial, shouldWatermark, undoTrialCharge, type TrialAccount } from "./trialCloud.ts";

const account: TrialAccount = { ...initialAccount, method: "apple", agreed: true };
const today = new Date("2026-11-27T14:59:59.999Z");
const tomorrow = new Date("2026-11-27T15:00:00.000Z");
const photo = "/input.png";

test("자정 경계에서 이전 유료 견적의 클릭을 거부한다", () => {
  const daily = createTrialResult(account, "9:16", photo, "included", today);
  assert.ok(daily);
  assert.equal(createTrialResult(daily.account, "9:16", photo, "included", today), null);
  const funded = { ...daily.account, credits: 20 };
  assert.equal(previewOffer(funded, "9:16", "included", today).amount, 12);
  assert.equal(previewOffer(funded, "9:16", "included", tomorrow).source, "daily");
  assert.equal(isCurrentTrialQuote(today, today), true);
  assert.equal(isCurrentTrialQuote(today, tomorrow), false);
  assert.equal(isCurrentTrialQuote(tomorrow, tomorrow), true);
  assert.equal(nextTrialDayDelay(today), 1);
  assert.equal(nextTrialDayDelay(tomorrow), 86_400_000);
});

test("유료 선택은 견적만큼 차감하며 오늘의 1장을 보존한다", () => {
  assert.equal(createTrialResult(account, "9:16", photo, "credits", today), null);
  const paid = createTrialResult({ ...account, credits: 20 }, "9:16", photo, "credits", today);
  assert.ok(paid);
  assert.equal(paid.account.credits, 8);
  assert.equal(previewOffer(paid.account, "9:16", "included", today).source, "daily");
});

test("표시된 비용과 실제 차감은 무료·유료·부족과 자정 갱신에서 일치한다", () => {
  for (const credits of [0, 3, 20]) {
    for (const freeUsed of [false, true]) {
      const current = { ...account, credits, freeUsed, freeDay: "2026-11-27" };
      for (const at of [today, tomorrow]) {
        const { offer, paidOffer } = trialOptions(current, "9:16", at);
        for (const choice of ["included", "credits"] as const) {
          const quote = styleQuote({ signedIn: true, hasPhoto: true, balance: credits, daily: offer.free,
            price: paidOffer.amount, pending: false }, choice);
          const result = createTrialResult(current, "9:16", photo, quote.charge, at);
          assert.equal(quote.showQuote, true);
          if (quote.price > credits) assert.equal(result, null);
          else {
            assert.ok(result);
            assert.equal(credits - result.account.credits, quote.price);
          }
        }
      }
    }
  }
});

test("워터마크는 비구독자의 오늘의 1장에만 붙고 실패하면 그 차감만 되돌린다", () => {
  assert.equal(shouldWatermark(false, true), true);
  assert.equal(shouldWatermark(true, true), false);
  assert.equal(shouldWatermark(false, false), false);
  assert.equal(shouldWatermark(true, false), false);
  const subscriber = reserveTrial({ ...account, subscription: { channel: "app_store", tier: "starter" } }, "3:4", photo, "included", today);
  assert.equal(subscriber?.watermarked, false);
  const daily = reserveTrial(account, "9:16", photo, "included", today);
  assert.equal(daily?.watermarked, true);
  assert.equal(daily?.charged.freeUsed, true);
  const paid = reserveTrial({ ...account, credits: 20 }, "9:16", photo, "credits", today);
  assert.equal(paid?.watermarked, false);
  assert.equal(paid?.charged.credits, 8);
  const during = { ...paid!.charged, credits: paid!.charged.credits + 100 };
  assert.equal(undoTrialCharge(during, paid!).credits, 120);
  assert.equal(undoTrialCharge(daily!.charged, daily!).freeUsed, false);
});
