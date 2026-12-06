import assert from "node:assert/strict";
import { test } from "node:test";
import { clearClassicPartial, setClassicPartial, useClassicPartialPreview } from "../ui/src/lib/classicPartialPreview.ts";
import { partialImageRequest } from "../ui/src/lib/imageLaneControls.ts";

test("preview requests require both the server switch and explicit selection", () => {
  const state = { provider: "oauth" as const, partialPreview: true, imageLaneControls: { partialImages: 2, outputCompression: false, batchN: false } };
  assert.deepEqual(partialImageRequest(state), { partialImages: 2 });
  assert.deepEqual(partialImageRequest({ ...state, partialPreview: false }), { partialImages: 0 });
  assert.deepEqual(partialImageRequest({ ...state, imageLaneControls: { ...state.imageLaneControls, partialImages: 0 } }), { partialImages: 0 });
  assert.deepEqual(partialImageRequest({ ...state, provider: "grok" }), { partialImages: 0 });
});
test("partial frames replace only their own job and are removed on settlement", () => {
  setClassicPartial("a", "data:image/png;base64,YQ==");
  setClassicPartial("b", "data:image/png;base64,Yg==");
  setClassicPartial("a", "https://invalid.example/image.png");
  assert.equal(useClassicPartialPreview.getState().frames.a, "data:image/png;base64,YQ==");
  clearClassicPartial("a");
  assert.deepEqual(useClassicPartialPreview.getState().frames, { b: "data:image/png;base64,Yg==" });
  clearClassicPartial("b");
});
