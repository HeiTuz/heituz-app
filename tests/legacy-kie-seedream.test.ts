import assert from "node:assert/strict";
import { test } from "node:test";
import { falSizeOfLegacyKieSeedream, isLegacyKieSeedreamData, migrateLegacyKieSeedreamData, LEGACY_KIE_SEEDREAM_MODEL } from "../shared/workflow/legacyKieSeedream.ts";
import { canvasGraphToWorkflow } from "../shared/workflow/fromCanvas.ts";
import { falSizeForModel } from "../lib/fal/size.ts";
import { templateNodeInput } from "../lib/templateNodeInput.ts";
import { imageParts } from "./_imageRequestFixture.ts";
import { RequestBuildError } from "../lib/engine/request/references.ts";

/**
 * Seedream 5.5 moved from the KIE lane to fal. A node saved on the KIE lane is moved onto the fal model where a graph is read
 *, and a request that still names the KIE model is refused instead of being read as another KIE model.
 */

const legacy = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ provider: "kie", model: LEGACY_KIE_SEEDREAM_MODEL, prompt: "a harbour", ...extra });

test("a KIE Seedream size becomes the fal size of the same ratio, with the tier the lane has", () => {
  for (const [from, to] of [
    ["kie-seedream:16:9:2K", "fal:16:9:2K"],
    ["kie-seedream:1:1:1K", "fal:1:1:1K"],
    ["kie-seedream:3:4:1.5K", "fal:3:4:1.5K"],
    ["kie-seedream:21:9:2K:transparent", "fal:21:9:2K"],
    ["kie:2:3:1K", "fal:2:3:1K"],
    ["kie-seedream:auto:2K", "fal:1:1:2K"],
  ] as const) {
    assert.equal(falSizeOfLegacyKieSeedream(from), to, from);
    assert.ok(falSizeForModel("seedream-5-5", to), `${to} is a size the fal model takes`);
  }
  for (const other of ["fal:1:1:1K", "1024x1024", "grok:1:1:1k", "", null, undefined, 5]) assert.equal(falSizeOfLegacyKieSeedream(other), null, String(other));
});

test("node data on the KIE Seedream model moves to fal in its size and its draft; anything else is the very same object", () => {
  const data = legacy({ size: "kie-seedream:16:9:1.5K", workflowDraft: { version: 1, promptMode: "direct", requestOptions: { size: "kie-seedream:16:9:1.5K", quality: "medium" } } });
  const moved = migrateLegacyKieSeedreamData(data);
  assert.deepEqual(moved, { ...data, provider: "fal", model: "seedream-5-5", size: "fal:16:9:1.5K",
    workflowDraft: { version: 1, promptMode: "direct", requestOptions: { size: "fal:16:9:1.5K", quality: "medium" } } });
  assert.equal(data.provider, "kie", "the input is not changed");
  assert.equal(migrateLegacyKieSeedreamData(moved), moved, "a second pass changes nothing");
  assert.equal(migrateLegacyKieSeedreamData(legacy({ size: null })).size, null, "a node with no size keeps none");
  for (const other of [{ provider: "kie", model: "gpt-image-2-text-to-image", size: "kie:1:1:1K" }, { provider: "fal", model: "seedream-5-0-pro", size: "fal:1:1:1K" },
    { provider: "fal", model: LEGACY_KIE_SEEDREAM_MODEL }, {}, undefined]) {
    assert.equal(migrateLegacyKieSeedreamData(other), other);
    assert.equal(isLegacyKieSeedreamData(other), false);
  }
});

test("a node that stores no provider (the KIE lane's own nodes do not) moves too, and a bare auto size starts at 1:1", () => {
  for (const provider of [undefined, null, ""]) {
    const data: Record<string, unknown> = { model: LEGACY_KIE_SEEDREAM_MODEL, size: "kie-seedream:16:9:2K", prompt: "p" };
    if (provider !== undefined) data.provider = provider;
    assert.equal(isLegacyKieSeedreamData(data), true, String(provider));
    assert.deepEqual(migrateLegacyKieSeedreamData(data), { ...data, provider: "fal", model: "seedream-5-5", size: "fal:16:9:2K" }, String(provider));
  }
  assert.equal(migrateLegacyKieSeedreamData({ provider: "kie", model: LEGACY_KIE_SEEDREAM_MODEL, size: "auto" }).size, "fal:1:1:1K");
  const drafted = migrateLegacyKieSeedreamData({ model: LEGACY_KIE_SEEDREAM_MODEL, workflowDraft: { requestOptions: { size: "auto" } } }) as { workflowDraft: { requestOptions: { size: string } } };
  assert.equal(drafted.workflowDraft.requestOptions.size, "fal:1:1:1K");
  const noLane = migrateLegacyKieSeedreamData<Record<string, unknown>>({ model: LEGACY_KIE_SEEDREAM_MODEL, size: "kie-seedream:4:3:1K" });
  assert.deepEqual([noLane.provider, noLane.model, noLane.size], ["fal", "seedream-5-5", "fal:4:3:1K"]);
  for (const other of [{ provider: "oauth", model: LEGACY_KIE_SEEDREAM_MODEL }, { provider: "grok", model: LEGACY_KIE_SEEDREAM_MODEL, size: "auto" }]) {
    assert.equal(migrateLegacyKieSeedreamData(other), other, "another lane's node is left alone");
  }
  const graph = canvasGraphToWorkflow({ nodes: [{ id: "n", x: 0, y: 0, data: { model: LEGACY_KIE_SEEDREAM_MODEL, size: "kie-seedream:16:9:2K", prompt: "x" } }], edges: [] });
  assert.deepEqual([graph.nodes[0]!.params.provider, graph.nodes[0]!.params.model, graph.nodes[0]!.params.size], ["fal", "seedream-5-5", "fal:16:9:2K"]);
});

test("a saved session graph is planned on the fal model, and a graph already on fal is untouched", () => {
  const saved = { nodes: [{ id: "a", x: 0, y: 0, data: legacy({ size: "kie-seedream:4:3:2K", status: "idle" }) },
    { id: "b", x: 10, y: 0, data: { provider: "fal", model: "seedream-5-5", prompt: "x", size: "fal:1:1:1K" } }], edges: [] };
  const workflow = canvasGraphToWorkflow(saved);
  assert.deepEqual(workflow.nodes.map((node) => [node.params.provider, node.params.model, node.params.size]),
    [["fal", "seedream-5-5", "fal:4:3:2K"], ["fal", "seedream-5-5", "fal:1:1:1K"]]);
  assert.equal(saved.nodes[0]!.data.provider, "kie", "the stored graph is not rewritten by reading it");
  assert.deepEqual(canvasGraphToWorkflow({ nodes: workflow.nodes.map((node) => ({ id: node.id, x: node.ui?.x ?? 0, y: node.ui?.y ?? 0, data: node.params })), edges: [] }).nodes
    .map((node) => node.params.model), ["seedream-5-5", "seedream-5-5"]);
});

test("a template opens on the fal model", () => {
  const input = templateNodeInput({ ...legacy({ size: "kie-seedream:9:16:2K" }), status: "ready", serverNodeId: "x" });
  assert.equal(input.provider, "fal");
  assert.equal(input.model, "seedream-5-5");
  assert.equal(input.size, "fal:9:16:2K");
  assert.equal(input.status, "idle");
  assert.equal("serverNodeId" in input, false);
});

test("a request that still names the KIE model is refused, not run as the lane's default model", () => {
  assert.throws(() => imageParts({ provider: "kie", model: LEGACY_KIE_SEEDREAM_MODEL, size: "kie-seedream:1:1:1K" }),
    (error: unknown) => error instanceof RequestBuildError && error.code === "KIE_MODEL_MOVED" && error.status === 400);
  const fal = imageParts({ provider: "fal", model: "seedream-5-5", size: "fal:3:2:2K" });
  assert.deepEqual([fal.provider, fal.model, fal.size], ["fal", "seedream-5-5", "fal:3:2:2K"]);
});

test("a node that inherits its model and still carries a kie-seedream size is refused on the KIE lane, not read as 1:1 1K after the charge", () => {
  for (const [params, settings] of [
    [{ provider: "kie", model: "gpt-image-2-text-to-image", size: "kie-seedream:16:9:2K" }, {}],
    [{ size: "kie-seedream:16:9:2K" }, { provider: "kie", model: "gpt-image-2-text-to-image" }],
  ] as const) {
    assert.throws(() => imageParts({ ...params }, { ...settings }),
      (error: unknown) => error instanceof RequestBuildError && error.code === "KIE_SIZE_INVALID" && error.status === 400);
  }
  const kept = imageParts({ provider: "kie", model: "gpt-image-2-text-to-image", size: "kie:16:9:2K" });
  assert.equal(kept.size, "kie:16:9:2K", "a size the lane reads is carried as it was");
});

test("the refusal codes of the move are shown by code, in every locale, without naming a service", async () => {
  const { resolveErrorSpec } = await import("../ui/src/lib/errorCodes.ts");
  const { refusalMessageKey } = await import("../ui/src/lib/nodeErrorInfo.ts");
  const { readFileSync } = await import("node:fs");
  for (const [code, key] of [["KIE_MODEL_MOVED", "kieModelMoved"], ["KIE_RECOVERY_MODEL_MOVED", "kieRecoveryModelMoved"]] as const) {
    // The server wording names the lane; the customer text policy would turn that into "the service is unavailable" if the code were not registered.
    const resolved = resolveErrorSpec({ code, message: "Seedream 5.5는 fal 레인으로 옮겼습니다.", requestId: "r1" });
    assert.equal(resolved.code, code);
    assert.equal(resolved.spec.toastKey, `provider.${key}`);
    assert.equal(refusalMessageKey(code), `provider.${key}`, "the node card shows the app's wording, not the server's sentence with the lane's name in it");
    for (const locale of ["en", "ko", "zh-Hans", "zh-Hant"]) {
      const text = (JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), "utf8")) as { provider: Record<string, string> }).provider[key];
      assert.ok(text && text.length > 10, `${locale} has ${key}`);
      assert.equal(/\b(?:kie|fal)\b/i.test(text), false, `${locale} ${key} names no service`);
    }
  }
});
