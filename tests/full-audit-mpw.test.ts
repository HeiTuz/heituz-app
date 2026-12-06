import assert from "node:assert/strict";
import { test } from "node:test";
import ko from "../ui/src/i18n/ko.json" with { type: "json" };
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";

test("MPW entry stops when the first account status refresh fails", async () => {
  await withJobTrackingUi(async ({ runtime, requests, route }) => {
    const toasts: string[] = [];
    runtime.useAppStore.setState({ locale: "ko", showToast: (message) => toasts.push(message) });
    runtime.useMpwStore.setState({
      enabled: true,
      engine: "codex",
      statusKnown: false,
      statusFailed: false,
      models: { codex: "fixture-writer", claude: "", grok: "" },
      modelOptions: { codex: [], claude: [], grok: [] },
      connected: { codex: false, claude: false, grok: false },
    });
    route("GET", "/api/mpw/status", () =>
      Response.json({ error: "fixture-status-failed" }, { status: 503 }));

    const entryStopped = await runtime.mpwStopsEntry(runtime.useAppStore.getState);
    const bindingsStopped = await runtime.mpwStopsBindings({
      mpwEnabled: true, mpwEngine: "codex", mpwModel: "fixture-writer",
    }, runtime.useAppStore.getState);

    assert.deepEqual([entryStopped, bindingsStopped], [true, true]);
    assert.deepEqual(toasts, [ko.mpw.errors.generic, ko.mpw.errors.generic]);
    assert.deepEqual(requests.map(({ method, url }) => [method, new URL(url).pathname]), [
      ["GET", "/api/mpw/status"],
      ["GET", "/api/mpw/status"],
    ]);
  });
});
