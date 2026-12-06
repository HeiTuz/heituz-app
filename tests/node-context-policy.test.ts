import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { imageParts } from "./_imageRequestFixture.ts";
import { nodeServerSource } from "./_nodeServerSource.ts";

const route = (readFileSync("routes/nodes.ts", "utf-8") + nodeServerSource() + readFileSync("lib/nodeValidation.ts", "utf-8"));
const oauth = readFileSync("lib/oauthProxy/runtime.ts", "utf-8");
const providerOptions = readFileSync("lib/providerOptions.ts", "utf-8");

describe("node context and edit search policy", () => {
  it("defaults node context to parent-plus-refs and rejects ancestry until implemented", () => {
    assert.match(route, /contextMode: rawContextMode = "parent-plus-refs"/);
    assert.match(route, /CONTEXT_MODE_UNSUPPORTED/);
  });

  it("defaults web_search on while honoring an explicit off switch", () => {
    assert.match(route, /searchMode: rawSearchMode = "on"/);
    assert.match(route, /resolveProviderOptions/);
    assert.match(providerOptions, /rawWebSearchEnabled !== false && searchMode !== "off"/);
    assert.match(providerOptions, /apiConfig\.allowWebSearch !== false/);
    assert.match(oauth, /resolveWebSearchEnabled/);
    assert.match(oauth, /\.\.\(webSearchEnabled \? \[\{ type: "web_search" \}\] : \[\]\)/);
    assert.match(oauth, /webSearchEnabled/);
  });

  it("forwards the selected provider from Node Mode requests", () => {
    // Branch variants carry per-node overrides; the request uses them and the
    // fallback chain still lands on the globally selected provider/model.
    const own = imageParts({ provider: "grok", model: "grok-imagine-image-2.0" });
    assert.equal(own.provider, "grok");
    assert.equal(own.model, "grok-imagine-image-2.0");
    assert.equal(own.base.provider, "grok");
    const panel = imageParts({}, { provider: "api", model: "gpt-5.6-luna" });
    assert.equal(panel.provider, "api");
    assert.equal(panel.model, "gpt-5.6-luna");
    assert.equal(panel.base.provider, "api");
  });

  it("logs safe context shape instead of raw prompts or images", () => {
    assert.match(route, /inputImageCount/);
    assert.match(route, /parentImagePresent/);
    assert.match(route, /webSearchEnabled/);
  });
});
