import { test } from "node:test";
import assert from "node:assert/strict";

import { buildVideoGenerationPayload } from "../lib/grokVideoAdapter.js";

// PRV-03: routes/video.ts derives reference-to-video from a preset voice alone, so the
// adapter must not reject that same request for having zero images.

function r2vPlan() {
  return { prompt: "p", mode: "reference-to-video" as const, duration: 6, resolution: "720p" as const, aspectRatio: "16:9" as const, webSearchCalls: 0 };
}

test("audio-only reference-to-video keeps the voice and sends no reference_images", () => {
  const payload = buildVideoGenerationPayload(r2vPlan(), {
    model: "grok-imagine-video-1.5",
    referenceImageUrls: [],
    referenceAudios: ["eve"],
  });
  assert.deepEqual(payload.reference_audios, [{ voice_id: "eve" }]);
  assert.equal("reference_images" in payload, false);
});

test("audio-only reference-to-video with referenceImageUrls omitted also passes", () => {
  const payload = buildVideoGenerationPayload(r2vPlan(), { model: "grok-imagine-video-1.5", referenceAudios: ["eve", "leo", "rex"] });
  assert.equal((payload.reference_audios as unknown[]).length, 3);
});

test("neither image nor voice is still rejected", () => {
  for (const opts of [
    { model: "grok-imagine-video-1.5", referenceImageUrls: [] as string[] },
    { model: "grok-imagine-video-1.5", referenceImageUrls: [] as string[], referenceAudios: [] as string[] },
    { model: "grok-imagine-video-1.5" },
  ]) {
    assert.throws(() => buildVideoGenerationPayload(r2vPlan(), opts), (e: any) => e.code === "GROK_VIDEO_INVALID_MODE");
  }
});

test("audio-only keeps the model and count limits", () => {
  assert.throws(
    () => buildVideoGenerationPayload(r2vPlan(), { model: "grok-imagine-video", referenceAudios: ["eve"] }),
    (e: any) => e.code === "GROK_VIDEO_AUDIO_UNSUPPORTED_MODEL",
  );
  assert.throws(
    () => buildVideoGenerationPayload(r2vPlan(), { model: "grok-imagine-video-1.5", referenceAudios: ["a", "b", "c", "d"] }),
    (e: any) => e.code === "GROK_VIDEO_AUDIO_TOO_MANY",
  );
});

test("images plus voice still send both", () => {
  const payload = buildVideoGenerationPayload(r2vPlan(), {
    model: "grok-imagine-video-1.5",
    referenceImageUrls: ["https://example.invalid/a.png"],
    referenceAudios: ["eve"],
  });
  assert.deepEqual(payload.reference_images, [{ url: "https://example.invalid/a.png" }]);
  assert.deepEqual(payload.reference_audios, [{ voice_id: "eve" }]);
});
