import assert from "node:assert/strict";
import { beforeEach, it } from "node:test";
import { captureLaneRequest, laneCooldownRemaining, recordLaneCooldown, resetLaneCooldownUi } from "../ui/src/lib/laneCooldownUi.ts";
import { resolveErrorSpec } from "../ui/src/lib/errorCodes.ts";
import { loadUiModule } from "./_renderUi.ts";

beforeEach(resetLaneCooldownUi);
it("blocks only the requesting lane until its stated deadline", () => {
  recordLaneCooldown({ code: "LANE_COOLDOWN", retryAfterMs: 30_000 }, captureLaneRequest("grok"), 1000);
  assert.equal(laneCooldownRemaining("grok", 1000), 30_000);
  assert.equal(laneCooldownRemaining("oauth", 1000), 0);
  assert.equal(laneCooldownRemaining("grok", 31_000), 0);
});
it("an account change clears the hold and discards an old account's late answer", () => {
  const old = captureLaneRequest("oauth");
  recordLaneCooldown({ code: "OAUTH_RATE_LIMITED", retryAfterMs: 30_000 }, old, 1000);
  resetLaneCooldownUi();
  recordLaneCooldown({ code: "LANE_COOLDOWN", retryAfterMs: 50_000 }, old, 2000);
  assert.equal(laneCooldownRemaining("oauth", 2000), 0);
});
it("unknown outcomes and responses without a wait never invent a cooldown", () => {
  const identity = captureLaneRequest("grok");
  recordLaneCooldown({ code: "LANE_COOLDOWN" }, identity, 1000);
  recordLaneCooldown({ code: "LANE_COOLDOWN", retryAfterMs: 30_000, outcome: "unknown" }, identity, 1000);
  assert.equal(laneCooldownRemaining("grok", 1000), 0);
});
it("lane cooldown resolves to the existing account limit guidance", () => {
  assert.equal(resolveErrorSpec({ code: "LANE_COOLDOWN", retryAfterMs: 30_000 }).code, "ACCOUNT_LIMIT_REACHED");
});
it("known waits use the inline notice without covering the edit dialog", async () => {
  const ui = await loadUiModule<{
    handleError: (error: unknown, store: { showToast: () => void; showErrorCard: () => void }, lane: { provider: string; epoch: number }) => unknown;
    captureLaneRequest: typeof captureLaneRequest; laneCooldownRemaining: typeof laneCooldownRemaining; resetLaneCooldownUi: typeof resetLaneCooldownUi;
  }>(`export { handleError } from "./ui/src/lib/errorHandler";
    export { captureLaneRequest, laneCooldownRemaining, resetLaneCooldownUi } from "./ui/src/lib/laneCooldownUi";`);
  let cards = 0;
  const store = { showToast() {}, showErrorCard() { cards += 1; } };
  ui.handleError({ code: "LANE_COOLDOWN", retryAfterMs: 30_000 }, store, ui.captureLaneRequest("grok"));
  assert.ok(ui.laneCooldownRemaining("grok") > 0);
  assert.equal(cards, 0);
  ui.resetLaneCooldownUi();
  ui.handleError({ code: "LANE_COOLDOWN" }, store, ui.captureLaneRequest("grok"));
  assert.equal(cards, 1);
});
