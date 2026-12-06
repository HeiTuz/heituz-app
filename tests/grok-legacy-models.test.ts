import assert from "node:assert/strict";
import test from "node:test";
import { normalizeGrokImageModel } from "../lib/imageModels.ts";
import { normalizeAgentGenerationSettings } from "../lib/agentSettings.ts";
import { resolveTarget, type ModelCatalog } from "../bin/lib/modelResolver.ts";
import {
  filterCoreSelectionMemory, reconcileCoreSelection, selectCoreProvider,
} from "../ui/src/lib/coreSelection.ts";

const retired = "grok-imagine-image-quality";
const replacement = "grok-imagine-image-2.0";

test("폐기된 Grok 요청과 에이전트 저장 설정은 현재 모델로 복원된다", () => {
  assert.deepEqual(normalizeGrokImageModel(retired), { model: replacement });
  assert.deepEqual(normalizeGrokImageModel("grok-imagine-image"), { model: "grok-imagine-image" });
  assert.equal(normalizeGrokImageModel("unknown").code, "INVALID_GROK_IMAGE_MODEL");
  for (const provider of ["grok", "grok-api"]) {
    const settings = normalizeAgentGenerationSettings({ provider, model: retired, quality: "low" });
    assert.equal(settings.model, replacement);
    assert.equal(settings.quality, "low");
  }
});

test("폐기된 UI 선택과 공급자별 기억은 인증 경로를 유지하며 복원된다", () => {
  const current = reconcileCoreSelection({ provider: "oauth" });
  for (const provider of ["grok", "grok-api"] as const) {
    assert.equal(reconcileCoreSelection({ provider, imageModel: retired }).imageModel, replacement);
    const memory = filterCoreSelectionMemory({ [provider]: { kind: "image", image: retired } });
    const restored = selectCoreProvider(current, provider, memory[provider]);
    assert.deepEqual(memory, { [provider]: { kind: "image", image: replacement } });
    assert.equal(restored.provider, provider);
    assert.equal(restored.imageModel, replacement);
  }
  assert.equal(reconcileCoreSelection({ imageModel: retired }).provider, "grok");
  assert.equal(reconcileCoreSelection({ provider: "api", imageModel: retired }).imageModel, "gpt-6.2-sol");
});

test("CLI의 폐기된 저장 기본값은 해당 Grok 경로의 현재 모델로 해석된다", () => {
  for (const lane of ["grok", "grok-api"] as const) {
    const catalog: ModelCatalog = { lanes: {
      [lane]: { status: "ready", defaults: { image: retired },
        models: { image: [{ id: replacement }], video: [] } },
    } };
    const expected = { ok: true, lane, model: replacement };
    assert.deepEqual(resolveTarget("image", {}, catalog, { image: `${lane}/${retired}` }), expected);
    assert.deepEqual(resolveTarget("image", { provider: lane }, catalog, {}), expected);
    assert.deepEqual(resolveTarget("image", { provider: lane, model: retired }, catalog, {}), expected);
  }
});
