import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildModelCapabilities } from "../shared/capability/build.ts";
import { ModelCapabilityListSchema, type ModelCapability } from "../shared/capability/schema.ts";
import { ModelControlSpecSchema } from "../shared/capability/controls.ts";
import { laneControlTable } from "../lib/modelControls.ts";
import { canPromiseOutputSize, describeOutputSize, maxReferences, selectModelCapability, selectRenderers } from "../shared/capability/select.ts";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { buildImggen2Capabilities } from "../lib/capabilities.ts";
import { REGISTRY } from "../lib/providers/registry.ts";
import { registerCapabilitiesRoutes } from "../routes/capabilities.ts";
import { capabilityForSelection } from "../ui/src/lib/modelCapabilitySelectors.ts";

const list = buildServerModelCapabilities(5);
const find = (lane: string, model: string, renderer?: string | null): ModelCapability => {
  const found = selectModelCapability(list.capabilities, { lane, model, ...(renderer === undefined ? {} : { renderer }) });
  assert.ok(found, `${lane}/${model}/${String(renderer)}`);
  return found;
};

test("the served list satisfies its schema", () => {
  assert.ok(ModelCapabilityListSchema.safeParse(list).success);
  assert.equal(list.schema, "imggen2.model-capabilities/1");
});

test("every registry model appears, and ComfyUI is a runtime lane with no static entry", () => {
  for (const provider of REGISTRY) {
    for (const model of provider.models) {
      assert.ok(list.capabilities.some((c) => c.lane === provider.id && c.model === model.id), `${provider.id}/${model.id}`);
    }
  }
  assert.deepEqual(list.runtimeLanes, ["comfy"]);
  assert.equal(list.capabilities.some((c) => c.lane === "comfy"), false);
  const keys = list.capabilities.map((c) => `${c.lane}|${c.model}|${c.renderer}`);
  assert.equal(new Set(keys).size, keys.length, "(lane, model, renderer) is unique");
});

test("option contracts are the ones lib/capabilities.ts already serves", () => {
  const served = buildImggen2Capabilities({ packageVersion: "0", source: "local" }).imageOptions as unknown as Record<string, { fields: readonly string[]; size: string }>;
  for (const entry of list.capabilities) {
    assert.deepEqual(entry.options, { fields: [...served[entry.lane]!.fields], sizeContract: served[entry.lane]!.size }, entry.lane);
  }
});

test("Codex OAuth output size is unverified, without attributing an old renderer's measurement", () => {
  const luna = find("oauth", "gpt-6-luna");
  assert.equal(luna.outputSize, "unverified");
  assert.equal(luna.outputSizeEvidence, undefined);
  assert.equal(luna.renderer, "gpt-image-2.6-sunburst");
  assert.equal(luna.billing, "subscription");
  assert.deepEqual(luna.operations, { generate: true, edit: true, mask: true, streaming: false });
  assert.deepEqual(luna.referenceLimits, { image: 5, edit: 5, video: 0 });
  assert.equal(luna.supportsReconcile, false);
  assert.equal(luna.supportsCancel, false);
});

test("the OAuth reference limit follows the configured cap but never passes the 16 the Images endpoints take (live matrix A40)", () => {
  const oauth = (cap: number) => buildServerModelCapabilities(cap).capabilities.find((c) => c.lane === "oauth")!.referenceLimits;
  assert.deepEqual(find("oauth", "gpt-6-sol").referenceLimits, { image: 5, edit: 5, video: 0 }, "a user who set the cap to 5 keeps 5");
  assert.deepEqual(oauth(3), { image: 3, edit: 3, video: 0 });
  assert.deepEqual(oauth(16), { image: 16, edit: 16, video: 0 }, "the app default");
  assert.deepEqual(oauth(20), { image: 16, edit: 16, video: 0 });
  assert.deepEqual(buildServerModelCapabilities(20).capabilities.find((c) => c.lane === "api")!.referenceLimits, { image: 20, edit: 20, video: 0 });
});

test("at the app default of 16 each lane keeps the smaller limit it declares", () => {
  const limits = (lane: string) => buildServerModelCapabilities(16).capabilities.find((c) => c.lane === lane && c.kind === "image" && c.referenceLimits.image > 0)!.referenceLimits;
  assert.deepEqual(limits("oauth"), { image: 16, edit: 16, video: 0 });
  assert.deepEqual(limits("grok"), { image: 5, edit: 5, video: 0 });
  assert.deepEqual(limits("gemini-api"), { image: 3, edit: 3, video: 0 });
  assert.deepEqual(limits("agy"), { image: 3, edit: 3, video: 0 });
  assert.deepEqual(limits("fal"), { image: 10, edit: 10, video: 0 }); // the cloud job's ten references
});

test("no lane claims an exact output size; unmeasured lanes say unverified", () => {
  assert.equal(list.capabilities.some((c) => c.outputSize === "exact"), false);
  assert.equal(find("api", "gpt-5.5").outputSize, "unverified");
  assert.equal(find("nai", "nai-diffusion-5-full").outputSize, "unverified");
  assert.equal(find("grok", "grok-imagine-image").outputSize, "ratio-only");
  assert.equal(find("kie", "gpt-image-2-text-to-image").outputSize, "ratio-only");
});

test("ratio-only fixes the aspect ratio of the request and never promises a pixel size", () => {
  const ratioOnly = find("grok", "grok-imagine-image");
  assert.equal(ratioOnly.outputSize, "ratio-only");
  assert.equal(canPromiseOutputSize(ratioOnly), false);
  assert.match(describeOutputSize("ratio-only"), /aspect ratio requested/);
  assert.match(describeOutputSize("ratio-only"), /pixel size not guaranteed/);
  assert.doesNotMatch(describeOutputSize("ratio-only"), /honou?red|kept|preserved/i, "no claim about what comes back");
  assert.equal(describeOutputSize("unverified"), "not verified");
  assert.equal(describeOutputSize("exact"), "exact");
  assert.equal(canPromiseOutputSize(find("oauth", "gpt-6-luna")), false);
});

test("billing: subscriptions, KIE and fal credits, everything else development", () => {
  const billing = Object.fromEntries([...new Set(list.capabilities.map((c) => c.lane))].map((lane) => [lane, list.capabilities.find((c) => c.lane === lane)!.billing]));
  assert.deepEqual(billing, {
    oauth: "subscription", api: "dev", grok: "subscription", "grok-api": "dev", agy: "dev",
    "gemini-api": "dev", atlascloud: "dev", minimax: "dev", nai: "dev", kie: "credits", fal: "credits",
  });
});

test("reconcile and provider-side cancel are claimed only where the code does them", () => {
  const reconcile = list.capabilities.filter((c) => c.supportsReconcile).map((c) => c.lane);
  assert.deepEqual([...new Set(reconcile)], ["kie", "fal"]);
  assert.equal(list.capabilities.some((c) => c.supportsCancel), false, "ComfyUI is the only canceller and has no static models");
});

test("reference limits per mode: Grok edits take 5 and video takes 14, KIE and NAI take none", () => {
  assert.deepEqual(find("grok", "grok-imagine-image").referenceLimits, { image: 5, edit: 5, video: 0 });
  assert.deepEqual(find("grok", "grok-imagine-video").referenceLimits, { image: 0, edit: 0, video: 14 });
  assert.deepEqual(find("kie", "gpt-image-2-text-to-image").referenceLimits, { image: 0, edit: 0, video: 0 });
  assert.deepEqual(find("nai", "nai-diffusion-5-full").referenceLimits, { image: 0, edit: 0, video: 0 });
  assert.deepEqual(find("minimax", "image-01").referenceLimits, { image: 1, edit: 1, video: 0 });
  assert.deepEqual(find("gemini-api", "nano-banana-2").referenceLimits, { image: 3, edit: 3, video: 0 });
});

test("the API lane lists its default renderer first, then the image tool models", () => {
  assert.deepEqual(selectRenderers(list.capabilities, "api", "gpt-5.5"), [null, "gpt-image-2.5-sunburst", "gpt-image-2.5-flare"]);
  assert.equal(find("api", "gpt-5.5").renderer, null, "no renderer asked: the lane default");
  assert.equal(find("api", "gpt-5.5", "gpt-image-2.5-flare").renderer, "gpt-image-2.5-flare");
  assert.equal(find("api", "gpt-5.5", null).renderer, null);
  assert.equal(selectModelCapability(list.capabilities, { lane: "api", model: "gpt-5.5", renderer: "nope" }), undefined);
  assert.equal(selectModelCapability(list.capabilities, { lane: "oauth", model: "gpt-5.5" }), undefined);
});

test("maxReferences: an edit source takes one slot of the edit limit", () => {
  const grok = find("grok", "grok-imagine-image");
  assert.equal(maxReferences(grok, false), 5);
  assert.equal(maxReferences(grok, true), 4);
  assert.equal(maxReferences(find("kie", "gpt-image-2-text-to-image"), true), 0);
});

test("the served controls satisfy the control schema, and expose no server-only key", () => {
  const specKeys = Object.keys(ModelControlSpecSchema.shape).sort();
  for (const entry of list.capabilities) {
    assert.ok(ModelControlSpecSchema.safeParse(entry.controls).success, `${entry.lane}/${entry.model}`);
    // Which fal endpoint serves a model, how a payload is shaped and what it costs stay server side.
    assert.deepEqual(Object.keys(entry.controls).sort(), specKeys, `${entry.lane}/${entry.model} controls key set`);
  }
});

test("the OAuth controls follow the mask field the config selects, and default to guide; the API lane always sends a guide", () => {
  const oauth = (built: ReturnType<typeof buildServerModelCapabilities>) => built.capabilities.find((c) => c.lane === "oauth")!;
  assert.equal(oauth(buildServerModelCapabilities(5)).controls.mask, "guide");
  assert.equal(oauth(buildServerModelCapabilities(5, { oauthMaskField: "native" })).controls.mask, "native");
  assert.equal(buildServerModelCapabilities(5).capabilities.find((c) => c.lane === "api")!.controls.mask, "guide");
  assert.equal(buildServerModelCapabilities(5).capabilities.find((c) => c.lane === "nai")!.controls.mask, "none");
});

test("the API lane's renderer widens the qualities, and the spec's reference limits repeat the capability's", () => {
  const defaultRenderer = find("api", "gpt-5.5", null);
  assert.deepEqual(defaultRenderer.controls.qualities, ["low", "medium", "high"]);
  const sunburst = find("api", "gpt-5.5", "gpt-image-2.5-sunburst");
  for (const quality of ["xhigh", "max"]) assert.ok(sunburst.controls.qualities!.includes(quality), quality);
  for (const entry of list.capabilities) {
    assert.deepEqual(entry.controls.referenceLimits, entry.referenceLimits, `${entry.lane}/${entry.model}/${String(entry.renderer)}`);
  }
});

test("a lane added to the registry without facts fails loudly", () => {
  const provider = { id: "new-lane", referenceLimits: {}, models: [{ id: "m", kind: "image" as const, supports: { generate: true, edit: false, mask: false, streaming: false } }] };
  const controls = { "new-lane": laneControlTable().oauth };
  assert.throws(
    () => buildModelCapabilities({ providers: [provider], laneFacts: {}, laneControls: controls, defaultReferenceLimit: 5 }),
    /MODEL_CAPABILITY_FACTS_MISSING:new-lane/,
  );
});

test("a lane without a control table fails loudly, and so does an unsound model restatement", () => {
  const provider = { id: "new-lane", referenceLimits: {}, models: [{ id: "m", kind: "image" as const, supports: { generate: true, edit: false, mask: false, streaming: false } }] };
  const facts = { "new-lane": { billing: "dev" as const, supportsReconcile: false, supportsCancel: false } };
  assert.throws(
    () => buildModelCapabilities({ providers: [provider], laneFacts: facts, laneControls: {}, defaultReferenceLimit: 5 }),
    /MODEL_CAPABILITY_CONTROLS_MISSING:new-lane/,
  );
  const bad = { ...provider, models: [{ ...provider.models[0]!, controls: { ratios: [] } }] };
  assert.throws(
    () => buildModelCapabilities({ providers: [bad], laneFacts: facts, laneControls: { "new-lane": laneControlTable().oauth }, defaultReferenceLimit: 5 }),
    /MODEL_CONTROLS_INVALID:new-lane\/m:.*empty list/,
  );
});

test("a model's own reference limit is lowered by the app's cap, and reaches both the capability and its controls", () => {
  const provider = { id: "cap-lane", referenceLimits: {}, models: [{ id: "m", kind: "image" as const, supports: { generate: true, edit: true, mask: true, streaming: false },
    controls: { referenceLimits: { image: 9, edit: 9 } } }] };
  const facts = { "cap-lane": { billing: "dev" as const, supportsReconcile: false, supportsCancel: false } };
  const built = buildModelCapabilities({ providers: [provider], laneFacts: facts, laneControls: { "cap-lane": laneControlTable().oauth }, defaultReferenceLimit: 3 });
  const entry = built.capabilities[0]!;
  assert.deepEqual(entry.referenceLimits, { image: 3, edit: 3, video: 0 });
  assert.deepEqual(entry.controls.referenceLimits, entry.referenceLimits);
  const raised = buildModelCapabilities({ providers: [provider], laneFacts: facts, laneControls: { "cap-lane": laneControlTable().oauth }, defaultReferenceLimit: 20 }).capabilities[0]!;
  assert.deepEqual(raised.referenceLimits, { image: 9, edit: 9, video: 0 }, "the model's own 9 is below the cap of 20, so it is the one that holds");
});

test("a mode the model's reference limit leaves out keeps the lane's value", () => {
  const provider = { id: "cap-lane", referenceLimits: { image: 7, edit: 4 }, models: [{ id: "m", kind: "image" as const,
    supports: { generate: true, edit: true, mask: true, streaming: false }, controls: { referenceLimits: { image: 2 } } }] };
  const facts = { "cap-lane": { billing: "dev" as const, supportsReconcile: false, supportsCancel: false } };
  const entry = buildModelCapabilities({ providers: [provider], laneFacts: facts, laneControls: { "cap-lane": laneControlTable().oauth }, defaultReferenceLimit: 10 }).capabilities[0]!;
  assert.deepEqual(entry.referenceLimits, { image: 2, edit: 4, video: 0 });
});

test("a mask mode that contradicts the mask flag fails loudly, either way round", () => {
  const facts = { "mask-lane": { billing: "dev" as const, supportsReconcile: false, supportsCancel: false } };
  const build = (mask: boolean, controls: Record<string, unknown>) => buildModelCapabilities({
    providers: [{ id: "mask-lane", referenceLimits: {}, models: [{ id: "m", kind: "image" as const, supports: { generate: true, edit: true, mask, streaming: false }, controls }] }],
    laneFacts: facts, laneControls: { "mask-lane": laneControlTable().grok }, defaultReferenceLimit: 5 });
  assert.throws(() => build(true, {}), /MODEL_CONTROLS_INVALID:mask-lane\/m:mask none with supports.mask true/);
  assert.throws(() => build(false, { mask: "native" }), /MODEL_CONTROLS_INVALID:mask-lane\/m:mask native with supports.mask false/);
  assert.equal(build(true, { mask: "native" }).capabilities[0]!.controls.mask, "native");
});

test("the form and the node inspector resolve through one UI selector", () => {
  const form = capabilityForSelection(list.capabilities, { provider: "oauth", model: "gpt-6-luna" }, "oauth");
  const inspector = capabilityForSelection(list.capabilities, { provider: null, model: "gpt-6-luna" }, "oauth");
  assert.equal(form, inspector);
  assert.equal(form?.outputSize, "unverified");
  assert.equal(capabilityForSelection(list.capabilities, { provider: "api", model: "gpt-5.5", imageToolModel: "gpt-image-2.5-sunburst" }, "oauth")?.renderer, "gpt-image-2.5-sunburst");
  assert.equal(capabilityForSelection(list.capabilities, { provider: "oauth" }, "oauth"), undefined);
});

let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
  server = undefined;
});

/** Serves the list from one config and returns the parsed body (the server is closed in afterEach). */
async function served(config: Record<string, unknown>) {
  const app = express();
  registerCapabilitiesRoutes(app, { config } as never);
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/capabilities/models`);
  assert.equal(res.status, 200);
  return ModelCapabilityListSchema.parse(await res.json());
}

test("GET /api/capabilities/models serves the list with the configured reference cap", async () => {
  const body = await served({ limits: { maxRefCount: 3 } });
  assert.deepEqual(body.capabilities.find((c) => c.lane === "oauth")!.referenceLimits, { image: 3, edit: 3, video: 0 });
  assert.deepEqual(body.capabilities.find((c) => c.lane === "api")!.referenceLimits, { image: 3, edit: 3, video: 0 });
  for (const entry of body.capabilities) assert.deepEqual(entry.controls.referenceLimits, entry.referenceLimits, `${entry.lane}/${entry.model}`);
});

test("the route passes the configured OAuth mask field through to the controls", async () => {
  const defaulted = await served({ limits: { maxRefCount: 5 } });
  assert.equal(defaulted.capabilities.find((c) => c.lane === "oauth")!.controls.mask, "guide", "no imageLane in the config");
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  server = undefined;
  const native = await served({ limits: { maxRefCount: 5 }, imageLane: { maskField: "native" } });
  assert.equal(native.capabilities.find((c) => c.lane === "oauth")!.controls.mask, "native", "the OAuth lane follows the config");
  assert.equal(native.capabilities.find((c) => c.lane === "api")!.controls.mask, "guide", "only the OAuth lane's mask field follows the config");
  for (const entry of native.capabilities.filter((c) => c.kind === "image" && c.lane !== "oauth" && c.lane !== "api")) {
    assert.equal(entry.controls.mask, "none", `${entry.lane}/${entry.model}: a lane with no mask operation takes none`);
  }
});
