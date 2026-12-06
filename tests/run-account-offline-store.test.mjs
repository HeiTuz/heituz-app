import assert from "node:assert/strict";
import { test } from "node:test";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import { subscriptionOnly } from "./fixtures/run-plan-dialog-plans.ts";

for (const expiresAtSubmit of [false, true]) {
  test(`node run ${expiresAtSubmit ? "reopens login guidance after submit refusal" : "does not submit an offline plan"}`, async () => {
    await withJobTrackingUi(async (f) => {
      const store = f.runtime.useAppStore;
      const toasts = [];
      store.setState({
        locale: "ko", activeSessionId: "session", activeSessionGraphVersion: 1, sessionLoading: false,
        graphNodes: [{ id: "img", type: "imageNode", position: { x: 0, y: 0 }, data: {
          clientId: "img", serverNodeId: null, parentServerNodeId: null, imageUrl: null,
          status: "empty", pendingRequestId: null, prompt: "harbour",
        } }], graphEdges: [], provider: "oauth", imageModel: "gpt-6-luna", quality: "low", format: "png",
        getResolvedSize: () => "1024x1024", scheduleGraphSave() {}, async flushGraphSave() {},
        showToast(message) { toasts.push(message); }, showErrorCard(code) { toasts.push(code); },
      });
      let submissions = 0;
      f.route("POST", "/api/runs", ({ body }) => {
        if (body.dryRun) return Response.json({ ...subscriptionOnly(), accounts: [{ account: "grok", ready: expiresAtSubmit }] });
        submissions++;
        return Response.json({ error: { code: "ACCOUNT_OFFLINE", details: {
          accounts: [{ account: "grok", ready: false, reason: "login_required" }],
        } } }, { status: 422 });
      });
      const asked = [];
      await f.track(f.runtime.runNodePlanImpl("img", "upstream", store.setState, store.getState, async (model) => {
        asked.push(model);
        return model.blocked ? null : { spendCap: null, dontAsk: false };
      }));
      assert.equal(submissions, expiresAtSubmit ? 1 : 0);
      assert.equal(asked.length, expiresAtSubmit ? 2 : 1);
      assert.equal(asked.at(-1).blocked, "accountOffline");
      assert.deepEqual(asked.at(-1).offlineAccounts, ["grok"]);
      assert.equal(store.getState().nodeRunPlan, null);
      assert.equal(store.getState().graphNodes[0].data.status, "empty");
      assert.deepEqual(toasts, []);
    });
  });
}
