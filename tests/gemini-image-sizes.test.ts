import assert from "node:assert/strict";
import { test } from "node:test";
import { GEMINI_RATIO_TO_SIZE } from "../shared/geminiImageSizes.ts";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openGeminiFixture, success, vertexUrl } from "./_geminiTransportFixture.ts";

if (executionTestProcess(import.meta.url)) {
  test("공유 Gemini 프리셋은 서버 파싱 후 비율과 해상도 등급을 유지한다", async (t) => {
    const fixture = await openGeminiFixture();
    t.after(() => fixture.close());
    Object.assign(fixture.ctx, { hasVertexKey: true, geminiAuthMode: "vertex" });
    fixture.vertex.ready = true;
    fixture.respond(() => success(), vertexUrl());

    for (const [aspectRatio, sizes] of Object.entries(GEMINI_RATIO_TO_SIZE)) {
      for (const [imageSize, size] of Object.entries(sizes)) {
        await fixture.run("preset round trip", { size });
        const call = fixture.calls.at(-1);
        assert.ok(call);
        const body = JSON.parse(call.body);
        assert.deepEqual(body.generationConfig.imageConfig, { aspectRatio, imageSize }, size);
      }
    }
    const [width, height] = GEMINI_RATIO_TO_SIZE["21:9"]["512"].split("x").map(Number);
    assert.ok(Math.abs(width / height - 2.357) < 0.001);
  });
}
