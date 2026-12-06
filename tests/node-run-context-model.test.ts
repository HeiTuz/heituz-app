import assert from "node:assert/strict";
import { test } from "node:test";
import { runSettingsOf } from "../ui/src/store/storeRunContext.ts";
import type { AppState, GraphNode } from "../ui/src/store/storeTypes.ts";

const state = {
  provider: "oauth",
  imageModel: "gpt-image-1",
  naiOptionOverrides: {},
  negativePrompt: "",
} as unknown as AppState;
const prefs = { engine: "codex" as const, models: { codex: "m", claude: "m", grok: "m" } };
const node = (model: string | null) => ({ data: { model } }) as unknown as GraphNode;

test("a retry plan submits the target node's model rather than the current form model", () => {
  assert.equal(runSettingsOf(state, prefs, "1024x1024", node("gpt-image-2")).model, "gpt-image-2");
  assert.equal(runSettingsOf(state, prefs, "1024x1024", node(null)).model, "gpt-image-1");
  assert.equal(runSettingsOf(state, prefs, "1024x1024", node("  ")).model, "gpt-image-1");
  assert.equal(runSettingsOf(state, prefs, "1024x1024").model, "gpt-image-1");
});
