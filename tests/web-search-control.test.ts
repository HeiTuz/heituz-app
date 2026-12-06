import assert from "node:assert/strict";
import { test } from "node:test";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { imageRequestOptions } from "../ui/src/lib/imageOptionSupport.ts";
import { webSearchControlShown } from "../ui/src/lib/webSearchControl.ts";

/**
 * The Grok lanes' web search is a step inside the image planner, so its control follows `grokProvider.planner` through the
 * capability list the server serves. The value itself is never touched: a request still carries a saved toggle.
 */

const off = buildServerModelCapabilities(12).capabilities;
const on = buildServerModelCapabilities(12, { grokPlanner: true }).capabilities;

const state = (provider: string, imageModel: string, modelCapabilities: typeof off | null, extra: Record<string, unknown> = {}) =>
  ({ provider, imageModel, modelCapabilities, ...extra });

test("Grok lanes: the web search control is hidden while the planner is off, and shown when it is on", () => {
  for (const [provider, model] of [["grok", "grok-imagine-image-2.0"], ["grok", "grok-imagine-image"], ["grok-api", "grok-imagine-image-2.0"]] as const) {
    assert.equal(webSearchControlShown(state(provider, model, off)), false, `${provider}/${model} planner off`);
    assert.equal(webSearchControlShown(state(provider, model, on)), true, `${provider}/${model} planner on`);
    assert.equal(webSearchControlShown(state(provider, model, null)), false, `${provider}/${model} list not loaded yet: the default, off`);
  }
});

test("other lanes keep their control, whatever the Grok planner says", () => {
  for (const list of [off, on, null]) {
    assert.equal(webSearchControlShown(state("oauth", "gpt-6-luna", list)), true);
    assert.equal(webSearchControlShown(state("api", "gpt-5.6-luna", list)), true);
    assert.equal(webSearchControlShown(state("fal", "gpt-image-2-5-flare", list)), false, "a lane without the option never had one");
  }
});

test("a saved web search value is neither cleared nor dropped from the request while its control is hidden", () => {
  for (const enabled of [true, false]) {
    const sent = imageRequestOptions("grok", "grok-imagine-image-2.0", { quality: "medium", webSearchEnabled: enabled });
    assert.equal(sent.webSearchEnabled, enabled);
  }
});
