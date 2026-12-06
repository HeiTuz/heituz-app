import assert from "node:assert/strict";
import { test } from "node:test";
import { imageRequestParts } from "../lib/engine/request/imageBody.ts";
import { RequestBuildError } from "../lib/engine/request/references.ts";
import { FAL_SEEDREAM55_MODEL } from "../lib/fal/models.ts";
import { modelMaxReferences } from "../lib/modelCapabilities.ts";

/** A credit-lane node holding more references than the model takes is refused; the request is not cut down to the limit and charged. */

const partsWith = (count: number) => {
  const ctx = { config: { limits: { maxRefCount: 16 } } } as never;
  const node = { id: "n1", type: "image.generate", typeVersion: 1, params: {}, ui: { x: 0, y: 0 } } as never;
  const references = Array.from({ length: count }, (_, n) => `ref-${n}`);
  return imageRequestParts({
    ctx, node, sessionId: "s1", sessionData: {}, resultFileOf: () => null, references, elements: [], parentFromRun: false,
    workflow: { schema: "imggen2.workflow/1", nodes: [node], edges: [], exposed: [] } as never,
    settings: { provider: "fal", model: FAL_SEEDREAM55_MODEL, size: "fal:1:1:1K", quality: "low", format: "png" } as never,
  });
};

test("references up to the model's limit are all sent, one more is a 400 and nothing is dropped", () => {
  const limit = modelMaxReferences({ provider: "fal", model: FAL_SEEDREAM55_MODEL, hasSource: false, maxRefCount: 16 })!;
  assert.ok(limit > 0 && limit < 16, "the lane's own limit is the one that holds");
  assert.equal(partsWith(limit).references.length, limit);
  assert.throws(() => partsWith(limit + 1), (error: unknown) => error instanceof RequestBuildError && error.status === 400 && error.code === "ELEMENT_REFERENCE_LIMIT_EXCEEDED");
});
