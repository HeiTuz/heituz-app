import assert from "node:assert/strict";
import { test } from "node:test";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";

test("retired asset bookmarks open home and notify only once per route sync", async () => {
  await withJobTrackingUi(async (f) => {
    const view = window;
    view.location.hash = "#assets";
    Object.assign(view, { history: {
      replaceState(_state: unknown, _title: string, url: string) { view.location.hash = url; },
    } });
    const notices: string[] = [];
    f.runtime.useAppStore.setState({ showToast: (message) => { notices.push(message); } });
    const stop = f.runtime.installRouteSync();
    try {
      assert.equal(f.runtime.useAppStore.getState().uiMode, "home");
      assert.equal(view.location.hash, "#home");
      assert.equal(notices.length, 1);
      view.location.hash = "#library/assets";
      view.dispatchEvent(new Event("hashchange"));
      assert.equal(view.location.hash, "#home");
      assert.equal(notices.length, 1);
    } finally { stop(); }
  });
});
