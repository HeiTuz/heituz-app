import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The preset feed's answers, as the screens read them (S9): a feed that is not there is "empty" (nothing to retry), a feed the server holds
 * but cannot read, like a request that failed, is "error" (try again). Home and the styles screen used to fold the unreadable one into "empty".
 */
type Status = "loading" | "ready" | "empty" | "error";
interface Model { feedStatusOf(page: { status: "ready" | "none" | "invalid"; presets: readonly unknown[] }): Status }

const load = () => loadUiModule<Model>(`export { feedStatusOf } from "./ui/src/components/presets/usePresetFeed.ts";`);
const preset = { id: "2026-11-01-lunch" };

test("a ready feed with presets is ready, and a feed with none set up is empty", async () => {
  const { feedStatusOf } = await load();
  assert.equal(feedStatusOf({ status: "ready", presets: [preset] }), "ready");
  assert.equal(feedStatusOf({ status: "none", presets: [] }), "empty");
  assert.equal(feedStatusOf({ status: "ready", presets: [] }), "empty", "a feed whose filters match nothing says there is nothing yet");
});

test("a feed the server cannot read is an error with a retry, never the empty state", async () => {
  const { feedStatusOf } = await load();
  assert.equal(feedStatusOf({ status: "invalid", presets: [] }), "error");
  assert.equal(feedStatusOf({ status: "invalid", presets: [preset] }), "error", "nothing from an unreadable feed is shown as if it were a list");
});
