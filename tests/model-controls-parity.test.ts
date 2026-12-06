import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveModelControls } from "../shared/capability/controls.ts";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { laneControlTable } from "../lib/modelControls.ts";
import { REGISTRY } from "../lib/providers/registry.ts";
import { controlOverrideIssues } from "../shared/capability/controls.ts";
import { selectImageOptions } from "../lib/engine/request/options.ts";
import { kieModelRatios, kieModelCombinationSupported, kieImagePayload, KIE_SUNBURST_MODEL } from "../lib/kie/schema.ts";
import { KIE_RESOLUTIONS } from "../lib/kie/options.ts";
import { isFalSize, falSizeForModel, falSizeRule, FAL_TIERS } from "../lib/fal/size.ts";
import { kieTableProblem } from "../lib/cloud/kieTask.ts";
import { buildFalRequest } from "../lib/fal/payload.ts";
import { FAL_IMAGE_MODELS, falProviderRefLimit, type FalModelId } from "../lib/fal/models.ts";
import { mapSizeToGrokImageParams, SUPPORTED_GROK_ASPECTS } from "../lib/grokSizeMapper.ts";
import { SUPPORTED_MINIMAX_RATIOS } from "../lib/minimaxImageAdapter.ts";
import { MAX_GENERATION_PROMPT_CHARS } from "../lib/generationInputValidation.ts";
import { laneMaxReferences, modelMaxReferences } from "../lib/modelCapabilities.ts";
import { readNaiOptions } from "../lib/naiOptions.ts";

/**
 * The completion condition of bundle A: the control spec the
 * capability document serves is the one the request path actually enforces. Every assertion here reads the running request
 * path - `selectImageOptions`, `mapSizeToGrokImageParams`, `isFalSize`, `kieImagePayload` - and compares it with the spec,
 * for every image entry of `buildServerModelCapabilities`. Nothing about the wire format is asserted from memory.
 */

const list = buildServerModelCapabilities(5);
const wide = buildServerModelCapabilities(12);
const lane = laneControlTable();
const imageEntries = list.capabilities.filter((entry) => entry.kind === "image");
const label = (entry: { lane: string; model: string; renderer?: string | null }) => `${entry.lane}/${entry.model}/${String(entry.renderer)}`;

/**
 * Models that restate controls at the registry row: the KIE Sunburst ratio list, and fal's one model, Seedream 5.5, which restates
 * what KIE takes for it (checked against the KIE table below and the payload builder). Each entry names the only keys it may restate.
 */
const MODEL_LEVEL_EXCEPTIONS: Readonly<Record<string, readonly string[]>> = {
  "fal/seedream-5-5": ["formats", "qualities", "ratios", "tiers"],
  "kie/gpt-image-2-5-sunburst-text-to-image": ["ratios"],
};

/** The ratios of the lane's size table that the KIE table takes at the model's default tier: what the picker may offer. */
const kieRatiosOf = (model: string): string[] => (falSizeRule(model)?.ratios ?? []).filter((ratio) => kieTableProblem({ size: `fal:${ratio}:1K` }) === null).sort();

/** The renderer a request on the API lane asks for, if any (only the API lane has renderer-specific controls). */
const rendererOf = (entry: { lane: string; renderer?: string | null }): string | null => (entry.lane === "api" ? entry.renderer ?? null : null);

test("the lane table covers every lane the registry has", () => {
  for (const provider of REGISTRY) assert.ok(lane[provider.id], provider.id);
});

test("the model's effective spec is the lane's values, except for the models that restate a key", () => {
  const exceptions = new Set<string>();
  for (const entry of imageEntries) {
    const laneSpec = lane[entry.lane]!;
    const asLane = resolveModelControls(laneSpec, undefined, rendererOf(entry), entry.referenceLimits);
    if (JSON.stringify(asLane) === JSON.stringify(entry.controls)) continue;
    const key = `${entry.lane}/${entry.model}`;
    exceptions.add(key);
    const model = REGISTRY.find((provider) => provider.id === entry.lane)!.models.find((candidate) => candidate.id === entry.model)!;
    const override = (model as { controls?: Record<string, unknown> }).controls;
    assert.ok(override, `${label(entry)} differs from its lane with no model-level restatement`);
    // The raw restatement may repeat lane values verbatim (fal's FAL_IMAGE_CONTROLS spread); what matters is that only
    // the allowed keys actually differ from the lane's resolved values.
    const allowed = MODEL_LEVEL_EXCEPTIONS[key];
    assert.ok(allowed, `${label(entry)} restates without an entry in MODEL_LEVEL_EXCEPTIONS`);
    const diffKeys = (Object.keys(asLane) as Array<keyof typeof asLane>).filter(
      (name) => JSON.stringify((asLane as unknown as Record<string, unknown>)[name]) !== JSON.stringify((entry.controls as unknown as Record<string, unknown>)[name]),
    ).sort();
    assert.deepEqual(diffKeys, [...allowed].sort(), `${label(entry)} effective restatement keys`);
    if (allowed.includes("ratios")) {
      assert.deepEqual(entry.lane === "kie" ? entry.controls.ratios : [...entry.controls.ratios!].sort(), entry.lane === "kie" ? kieModelRatios(entry.model) : kieRatiosOf(entry.model), `${label(entry)} ratios`);
    }
    if (allowed.includes("tiers")) assert.deepEqual(entry.controls.tiers, falSizeRule(entry.model)?.tiers, `${label(entry)} tiers`);
    if (entry.lane === "fal") assert.equal(entry.controls.qualities, null, `${label(entry)} qualities must be null (G3)`);
  }
  assert.deepEqual([...exceptions].sort(), Object.keys(MODEL_LEVEL_EXCEPTIONS).sort(), "the exception list is exactly these models");
});

test("qualities: the spec's list is what selectImageOptions keeps, for every candidate value", () => {
  const candidates = ["low", "medium", "high", "auto", "xhigh", "max", "ultra"];
  for (const entry of imageEntries) {
    const spec = entry.controls;
    // The renderer is an input value on the API lane: the filter resolves the renderer-specific spec from it,
    // so it is passed here exactly as a request would carry it.
    const rendererValues = entry.lane === "api" && entry.renderer ? { imageToolModel: entry.renderer } : {};
    const accepted = candidates.filter((candidate) => {
      const values = { quality: candidate, size: entry.lane === "kie" || entry.lane === "fal" ? undefined : "1024x1024", ...rendererValues };
      const result = selectImageOptions(entry.lane, entry.model, values);
      return "quality" in result && result.quality === candidate;
    });
    if (spec.qualities === null) {
      // No quality key at all: the request path takes no quality option, not even the `medium` an accepting lane defaults to.
      for (const candidate of candidates) {
        const result = selectImageOptions(entry.lane, entry.model, { quality: candidate });
        assert.equal("quality" in result, false, `${label(entry)} quality ${candidate}`);
      }
      continue;
    }
    assert.deepEqual([...accepted].sort(), [...spec.qualities].sort(), `${label(entry)} qualities`);
    const unnamed = selectImageOptions(entry.lane, entry.model, { size: entry.lane === "kie" || entry.lane === "fal" ? undefined : "1024x1024", ...rendererValues }).quality;
    assert.ok(spec.qualities.includes("medium"), `${label(entry)}: every request path defaults to medium, so the lane must take it`);
    assert.equal(unnamed, "medium", `${label(entry)}: and a request that names none carries it`);
  }
});

test("formats: the spec's list is what selectImageOptions keeps", () => {
  const candidates = ["png", "jpeg", "webp", "gif"];
  for (const entry of imageEntries) {
    const accepted = candidates.filter((candidate) => {
      const result = selectImageOptions(entry.lane, entry.model, { format: candidate });
      return "format" in result && result.format === candidate;
    });
    if (entry.controls.formats === null) {
      for (const candidate of candidates) {
        assert.equal(selectImageOptions(entry.lane, entry.model, { format: candidate }).format, undefined, `${label(entry)} format ${candidate}`);
      }
      continue;
    }
    assert.deepEqual([...accepted].sort(), [...entry.controls.formats].sort(), `${label(entry)} formats`);
  }
});

test("advanced: a folded-away option is offered exactly where the request path keeps the node field", () => {
  // With the Grok image planner on, every folded-away option the lane's `fields` name is offered; the planner switch is the only thing that moves it.
  const candidates = ["moderation", "reasoningEffort", "webSearchEnabled", "imageToolModel"] as const;
  const plannerOn = buildServerModelCapabilities(5, { grokPlanner: true }).capabilities.filter((entry) => entry.kind === "image");
  assert.equal(plannerOn.length, imageEntries.length);
  for (const entry of plannerOn) {
    for (const name of candidates) {
      assert.equal(entry.controls.advanced.includes(name), entry.options.fields.includes(name), `${label(entry)} ${name}`);
    }
    assert.equal(entry.controls.advanced.length, entry.controls.advanced.filter((name) => entry.options.fields.includes(name as never)).length,
      `${label(entry)}: advanced may name only fields the lane takes`);
  }
});

test("advanced: with the Grok image planner off (the default) the web search control is hidden on the Grok lanes and nowhere else", () => {
  const plannerOn = buildServerModelCapabilities(5, { grokPlanner: true }).capabilities.filter((entry) => entry.kind === "image");
  imageEntries.forEach((entry, index) => {
    const withPlanner = plannerOn[index]!;
    assert.equal(label(withPlanner), label(entry));
    if (entry.lane === "grok" || entry.lane === "grok-api") {
      assert.ok(withPlanner.controls.advanced.includes("webSearchEnabled"), label(entry));
      assert.equal(entry.controls.advanced.includes("webSearchEnabled"), false, label(entry));
      // Only the control is hidden. The lane still names the field, so a saved value is carried into the request and the plan hash.
      assert.ok(entry.options.fields.includes("webSearchEnabled"), label(entry));
      assert.equal(selectImageOptions(entry.lane, entry.model, { webSearchEnabled: true }).webSearchEnabled, true, label(entry));
    } else {
      assert.deepEqual(entry.controls, withPlanner.controls, label(entry));
    }
  });
});

test("ratios and tiers: fal, grok and kie's pickers are the ones the request path maps", () => {
  for (const entry of imageEntries) {
    if (entry.lane === "fal") {
      // The picker is the model's row of the size table narrowed to what KIE takes (the table is wider on purpose: a stored size outside the
      // KIE table reaches kieTableProblem and is refused there, not dropped).
      assert.deepEqual([...entry.controls.ratios!].sort(), kieRatiosOf(entry.model), label(entry));
      assert.deepEqual(entry.controls.tiers, [...falSizeRule(entry.model)!.tiers], label(entry));
      for (const ratio of falSizeRule(entry.model)!.ratios.filter((ratio) => !entry.controls.ratios!.includes(ratio))) {
        assert.equal(kieTableProblem({ size: `fal:${ratio}:1K` }), "size", `${label(entry)} ${ratio} is in the size table but not offered: KIE refuses it`);
      }
      for (const ratio of entry.controls.ratios!) {
        for (const tier of entry.controls.tiers!) {
          assert.ok(isFalSize(`fal:${ratio}:${tier}`), `${label(entry)} ${ratio}:${tier}`);
          assert.ok(falSizeForModel(entry.model, `fal:${ratio}:${tier}`), `${label(entry)} ${ratio}:${tier} passes the model's own check`);
        }
      }
      for (const tier of FAL_TIERS.filter((tier) => !entry.controls.tiers!.includes(tier))) {
        assert.equal(falSizeForModel(entry.model, `fal:1:1:${tier}`), null, `${label(entry)} refuses ${tier}`);
      }
      assert.equal(isFalSize("fal:7:3:2K"), true, "a size is read by its form alone (the size of a retired model is still shown)");
      assert.equal(falSizeForModel(entry.model, "fal:7:3:2K"), null, "but a ratio the model's table does not list is refused for it");
      continue;
    }
    if (entry.lane === "grok" || entry.lane === "grok-api") {
      // Every ratio the spec offers maps to itself, and every aspect the mapper knows is offered (plus "auto", which leaves the ratio to Grok).
      for (const ratio of entry.controls.ratios!) {
        for (const tier of entry.controls.tiers!) {
          assert.deepEqual(mapSizeToGrokImageParams(`grok:${ratio}:${tier}`), { aspect_ratio: ratio, resolution: tier }, `${label(entry)} ${ratio}:${tier}`);
        }
      }
      for (const aspect of SUPPORTED_GROK_ASPECTS) assert.ok(entry.controls.ratios!.includes(aspect), `${label(entry)} ${aspect}`);
      assert.deepEqual(mapSizeToGrokImageParams("grok:7:3:2k"), { aspect_ratio: "auto", resolution: "2k" }, "a ratio the lane does not list maps to auto");
      continue;
    }
    if (entry.lane === "kie") {
      assert.deepEqual(entry.controls.ratios, [...kieModelRatios(entry.model)], label(entry));
      assert.deepEqual(entry.controls.tiers, [...KIE_RESOLUTIONS], label(entry));
      const pairs = entry.controls.ratios!.flatMap((ratio) => entry.controls.tiers!.map((tier) => [ratio, tier] as const));
      const supported = pairs.filter(([ratio, tier]) => kieModelCombinationSupported(entry.model, ratio, tier));
      assert.ok(supported.length > 0, `${label(entry)}: the picker offers at least one combination the model takes`);
      continue;
    }
    if (entry.lane === "minimax") {
      // The adapter passes a size that is one of its own ratios straight through as `aspect_ratio` (lib/minimaxImageAdapter.ts sizeToAspectRatio).
      assert.deepEqual(entry.controls.ratios, [...SUPPORTED_MINIMAX_RATIOS], label(entry));
      assert.equal(entry.controls.tiers, null, label(entry));
      for (const ratio of SUPPORTED_MINIMAX_RATIOS) {
        assert.equal(selectImageOptions(entry.lane, entry.model, { size: ratio }).size, ratio, `${label(entry)} ${ratio}`);
      }
      continue;
    }
    // Every other lane picks no ratio and no tier: the size is a plain pixel value or the lane's own contract.
    assert.equal(entry.controls.ratios, null, label(entry));
    assert.equal(entry.controls.tiers, null, label(entry));
  }
});

test("seed: only the NovelAI models take one, and their request reader keeps it", () => {
  for (const entry of imageEntries) assert.equal(entry.controls.seed, entry.lane === "nai", label(entry));
  assert.equal(readNaiOptions({ seed: 42 }).seed, 42, "the NovelAI lane reads a seed off the request");
  for (const entry of imageEntries.filter((candidate) => !candidate.controls.seed)) {
    const kept = selectImageOptions(entry.lane, entry.model, { seed: 42 } as never) as unknown as Record<string, unknown>;
    assert.equal("seed" in kept, false, `${label(entry)}: the common image options carry no seed`);
  }
});

test("mask: `none` exactly where the lane cannot mask; the OAuth mask field follows the configuration", () => {
  for (const entry of imageEntries) {
    assert.equal(entry.controls.mask === "none", !entry.operations.mask, label(entry));
  }
  const oauthEntries = list.capabilities.filter((entry) => entry.lane === "oauth");
  for (const entry of oauthEntries) assert.equal(entry.controls.mask, "guide", label(entry));
  const native = buildServerModelCapabilities(5, { oauthMaskField: "native" });
  for (const entry of native.capabilities.filter((candidate) => candidate.lane === "oauth")) {
    assert.equal(entry.controls.mask, "native", label(entry));
  }
  // The API lane always sends the mask as one more input image ("edit mask guide", lib/providers/adapters/openaiOperations.ts
  // editViaResponses), and routes/edit.ts counts it as an input slot; only OAuth follows imageLane.maskField.
  for (const built of [list, native]) {
    for (const entry of built.capabilities.filter((candidate) => candidate.lane === "api")) assert.equal(entry.controls.mask, "guide", label(entry));
  }
});

test("referenceLimits: the spec's numbers are the ones admission and the element compiler enforce", () => {
  for (const [cap, built] of [[5, list], [12, wide]] as const) {
    for (const entry of built.capabilities.filter((candidate) => candidate.kind === "image")) {
      const limits = entry.controls.referenceLimits;
      // modelMaxReferences is what lib/providers/execution/admission.ts reads; lib/elementCompiler.ts reads laneMaxReferences,
      // the same number for every model that declares no limit of its own (only the D bundle's fal models do, and no element goes to fal).
      const plain = modelMaxReferences({ provider: entry.lane, model: entry.model, hasSource: false, maxRefCount: cap });
      const withSource = modelMaxReferences({ provider: entry.lane, model: entry.model, hasSource: true, maxRefCount: cap });
      if (plain !== undefined) assert.equal(limits.image, plain, `${label(entry)} cap ${cap} without a source`);
      if (withSource !== undefined && entry.operations.edit) assert.equal(Math.max(0, limits.edit - 1), withSource, `${label(entry)} cap ${cap} with a source`);
      const declared = (REGISTRY.find((provider) => provider.id === entry.lane)!.models.find((model) => model.id === entry.model) as { controls?: { referenceLimits?: unknown } } | undefined)?.controls?.referenceLimits;
      if (!declared) assert.equal(plain, laneMaxReferences(entry.lane, false, cap), `${label(entry)} cap ${cap}: no limit of its own, so the lane's`);
      assert.deepEqual(limits, entry.referenceLimits, label(entry));
    }
  }
});

test("fal: what the model's spec offers is what its payload builder takes, and what it leaves out is refused", async () => {
  const base = { prompt: "p", size: "fal:1:1:1K", format: "png", images: [], referenceMaxB64Bytes: 1_000_000, maxBodyBytes: 1_000_000 };
  const refused = (request: Promise<unknown>, what: string) => assert.rejects(request, (error: { code?: string }) => error.code === "FAL_INPUT_UNSUPPORTED", what);
  for (const entry of imageEntries.filter((candidate) => candidate.lane === "fal")) {
    const model = entry.model as FalModelId;
    const spec = entry.controls;
    const quality = spec.qualities?.[0] ?? "medium";
    for (const ratio of spec.ratios!) for (const tier of spec.tiers!) await buildFalRequest({ ...base, model, quality, size: `fal:${ratio}:${tier}` });
    assert.equal(spec.qualities, null);
    assert.equal("quality" in (await buildFalRequest({ ...base, model, quality: "high" })).payload, false, `${model}: no quality field reaches fal`);
    for (const format of spec.formats!) await buildFalRequest({ ...base, model, quality, format });
    await refused(buildFalRequest({ ...base, model, quality, format: "webp" }), `${model} refuses webp`);
    await refused(buildFalRequest({ ...base, model, quality, size: "fal:1:1:4K" }), `${model} refuses the 4K tier`);
    assert.equal(spec.referenceLimits.image, 5, `${model}: held to the cap of this list (5)`);
    assert.equal(wide.capabilities.find((candidate) => candidate.lane === "fal" && candidate.model === model)!.referenceLimits.image, 10,
      `${model}: the cloud job's ten, under the wider cap`);
    assert.ok(spec.referenceLimits.image <= falProviderRefLimit(model), `${model}: never more than the endpoint takes`);
  }
  assert.deepEqual(imageEntries.filter((candidate) => candidate.lane === "fal").map((candidate) => candidate.model).sort(), [...FAL_IMAGE_MODELS].sort());
});

test("promptMaxChars: KIE's own 20k, the app's cap everywhere else, and the KIE path agrees", () => {
  for (const entry of imageEntries) {
    if (entry.lane === "kie") {
      assert.equal(entry.controls.promptMaxChars, 20_000, label(entry));
      assert.ok(kieImagePayload({ model: entry.model, prompt: "a".repeat(20_000), aspect_ratio: "1:1", resolution: "1K" }));
      assert.throws(() => kieImagePayload({ model: entry.model, prompt: "a".repeat(20_001) }), /KIE_INPUT_INVALID/);
      continue;
    }
    assert.equal(entry.controls.promptMaxChars, MAX_GENERATION_PROMPT_CHARS, label(entry));
  }
  assert.equal(KIE_SUNBURST_MODEL, "gpt-image-2-5-sunburst-text-to-image");
});

test("a video entry is neutral: no ratio, tier, quality, format, seed, mask or advanced option", () => {
  const video = list.capabilities.filter((entry) => entry.kind === "video");
  assert.ok(video.length > 0, "the registry has video models to check");
  for (const entry of video) {
    assert.deepEqual({ ...entry.controls, referenceLimits: undefined, promptMaxChars: undefined },
      { ratios: null, tiers: null, qualities: null, seed: false, formats: null, mask: "none", advanced: [], referenceLimits: undefined, promptMaxChars: undefined },
      label(entry));
    assert.equal(entry.controls.promptMaxChars, MAX_GENERATION_PROMPT_CHARS, `${label(entry)}: the lane's prompt cap still applies`);
    assert.deepEqual(entry.controls.referenceLimits, entry.referenceLimits, label(entry));
  }
});

test("every registry model's restatement is sound", () => {
  for (const provider of REGISTRY) {
    for (const model of provider.models) {
      const override = (model as { controls?: Parameters<typeof controlOverrideIssues>[0] }).controls;
      assert.deepEqual(controlOverrideIssues(override ?? {}), [], `${provider.id}/${model.id}`);
    }
  }
});

test("the wide cap changes nothing but the reference numbers", () => {
  const narrow = new Map(imageEntries.map((entry) => [`${entry.lane}/${entry.model}/${String(entry.renderer)}`, entry.controls]));
  for (const entry of wide.capabilities.filter((candidate) => candidate.kind === "image")) {
    const small = narrow.get(`${entry.lane}/${entry.model}/${String(entry.renderer)}`)!;
    const { referenceLimits: _small, ...smallRest } = small;
    const { referenceLimits: _wide, ...wideRest } = entry.controls;
    assert.deepEqual(wideRest, smallRest, label(entry));
  }
  const api = (built: typeof list) => built.capabilities.find((entry) => entry.lane === "api")!.controls.referenceLimits;
  assert.deepEqual([api(list).image, api(wide).image], [5, 12], "the cap really moves the reference numbers");
});
