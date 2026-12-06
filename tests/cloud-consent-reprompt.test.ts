import assert from "node:assert/strict";
import test from "node:test";
import { loadUiModule } from "./_renderUi.ts";

type Ui = {
  handleError: (error: unknown, store: object) => unknown;
  isCloudConsentOpen: () => boolean;
  closeCloudConsent: () => void;
};
const load = () => loadUiModule<Ui>(`
  export { handleError } from "./ui/src/lib/errorHandler.ts";
  export { isCloudConsentOpen, closeCloudConsent } from "./ui/src/lib/cloudConsentPrompt.ts";`);

test("a refused-for-consent request opens the consent screen and shows the card; other failures leave it shut", async () => {
  const ui = await load();
  const cards: string[] = [];
  const store = { showToast() {}, showErrorCard(code: string, params: { cardKey?: string }) { cards.push(`${code}:${params.cardKey}`); } };
  ui.handleError(Object.assign(new Error("x"), { code: "INVALID_REQUEST" }), store);
  assert.equal(ui.isCloudConsentOpen(), false);
  ui.handleError(Object.assign(new Error("Cloud refused the request (HTTP 403): CLOUD_CONSENT_REQUIRED"), { code: "CLOUD_CONSENT_REQUIRED", status: 403 }), store);
  assert.equal(ui.isCloudConsentOpen(), true);
  assert.deepEqual(cards.at(-1), "CLOUD_CONSENT_REQUIRED:errorCard.cloudConsentRequired");
  ui.closeCloudConsent();
  assert.equal(ui.isCloudConsentOpen(), false);
});

test("a run plan step refused for consent is found from its last attempt; other steps are not", async () => {
  const { runNeedsCloudConsent } = await loadUiModule<{ runNeedsCloudConsent: (run: unknown) => boolean }>(`
    export { runNeedsCloudConsent } from "./ui/src/lib/nodeRunPlan.ts";`);
  const run = (state: string, reasonCode: string) => ({ steps: [{ state, attempts: [{ reasonCode: "OTHER" }, { reasonCode }] }] });
  assert.equal(runNeedsCloudConsent(run("failed", "CLOUD_CONSENT_REQUIRED")), true);
  assert.equal(runNeedsCloudConsent(run("failed", "INVALID_REQUEST")), false);
  assert.equal(runNeedsCloudConsent(run("succeeded", "CLOUD_CONSENT_REQUIRED")), false);
});
