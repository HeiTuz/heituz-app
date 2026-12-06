import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTemplateFile, parseTemplateFile } from "../lib/nodeTemplateFile.ts";
import type { NodeTemplateRecord } from "../lib/nodeTemplateStore.ts";

function roundtrip(data: Record<string, unknown>) {
  const template: NodeTemplateRecord = { id: "options", name: "옵션 보존", description: "", tags: [], source: "user", version: 1,
    createdAt: 1, updatedAt: 1, graph: { nodes: [{ id: "image", type: "imageNode", position: { x: 0, y: 0 }, data }], edges: [] } };
  return parseTemplateFile(JSON.parse(JSON.stringify(buildTemplateFile(template)))).graph.nodes[0]?.data;
}

test("template file roundtrip retains fixed image seeds including zero", () => {
  for (const seed of [0, 42, Number.MAX_SAFE_INTEGER]) {
    const data = roundtrip({ provider: "fal", model: "nano-banana-2.1", workflowDraft: { requestOptions: { seed, format: "png" } } });
    assert.deepEqual(data?.workflowDraft, { version: 1, presetIds: [], insertedPrompts: [], promptMode: "auto", requestOptions: { seed, format: "png" } });
  }
});

test("template file discards invalid seeds without retaining unknown options", () => {
  for (const seed of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, "42", null]) {
    const data = roundtrip({ workflowDraft: { requestOptions: { seed, apiKey: "secret", format: "png" } } });
    assert.deepEqual(data?.workflowDraft, { version: 1, presetIds: [], insertedPrompts: [], promptMode: "auto", requestOptions: { format: "png" } });
  }
});

test("template file roundtrip retains each MPW spread without runtime fields", () => {
  for (const spread of ["subtle", "moderate", "wide"]) {
    const data = roundtrip({ nodeType: "mpw", mpwVariation: { spread, token: "secret" }, workflowOutput: "derived", workflowOrigin: "old" });
    assert.deepEqual(data?.mpwVariation, { spread });
    assert.equal(data?.workflowOutput, undefined);
    assert.equal(data?.workflowOrigin, undefined);
    assert.ok(!JSON.stringify(data).includes("secret"));
  }
});

test("template file keeps the default spread absent and drops invalid values", () => {
  for (const mpwVariation of [undefined, null, { spread: "unknown" }, { spread: "" }, "wide"]) {
    assert.equal(roundtrip({ nodeType: "mpw", mpwVariation })?.mpwVariation, undefined);
  }
});
