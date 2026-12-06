import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nodeModelLabel } from "../ui/src/lib/nodeModelLabel.ts";

// Fake translator: proves the label goes through a translation key, never a
// dynamic one (the key itself is the assertion).
const t = (key: string) => `T:${key}`;

describe("nodeModelLabel", () => {
  it("resolves a cataloged grok image model via its translation key", () => {
    assert.equal(nodeModelLabel(t, "grok", "grok-imagine-image-2.0"), "T:settings.imageModel.grokImagine20");
  });

  it("resolves a grok video model through VIDEO_MODEL_OPTIONS", () => {
    assert.equal(nodeModelLabel(t, "grok", "grok-imagine-video", true), "T:settings.videoModel.grokImagine");
    assert.equal(nodeModelLabel(t, "grok", "grok-imagine-video-1.5", true), "T:settings.videoModel.grokImagine15");
    // Non-grok providers have no video catalog: falls back to the raw model.
    assert.equal(nodeModelLabel(t, "api", "gpt-6.1-sol", true), "gpt-6.1-sol");
  });

  it("uses the customer-facing label for managed providers", () => {
    assert.equal(nodeModelLabel(t, "kie", "gpt-image-2-5-sunburst-text-to-image"), "GPT Image 2.5 Sunburst");
    assert.equal(nodeModelLabel(t, "fal", "seedream-5-5"), "Seedream 5.5");
    // A retired fal model of a stored node shows as it was saved.
    assert.equal(nodeModelLabel(t, "fal", "gpt-image-2-5-flare"), "gpt-image-2-5-flare");
    assert.equal(nodeModelLabel(t, "fal", "nano-banana-2"), "nano-banana-2");
    // Managed but outside the provider's catalog: raw model string.
    assert.equal(nodeModelLabel(t, "fal", "gpt-image-2-text-to-image"), "gpt-image-2-text-to-image");
  });

  it("resolves non-managed catalog models by translation key", () => {
    assert.equal(nodeModelLabel(t, "api", "gpt-5.6-luna"), "T:settings.imageModel.gpt56Luna");
  });

  it("returns an unknown model verbatim", () => {
    assert.equal(nodeModelLabel(t, "grok", "totally-unknown-model"), "totally-unknown-model");
  });

  it("returns a non-core provider's model verbatim", () => {
    assert.equal(nodeModelLabel(t, "comfy-workflow-xyz", "some-workflow"), "some-workflow");
  });

  it("returns null when there is no model", () => {
    assert.equal(nodeModelLabel(t, "grok", null), null);
    assert.equal(nodeModelLabel(t, "grok", ""), null);
    assert.equal(nodeModelLabel(t, "grok", undefined), null);
  });
});
