import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { normalizeGenerationCount } from "../ui/src/lib/generationLimits.ts";
import { deriveAgentGenerationPlan } from "../lib/agentGenerationPlanner.ts";
import { DEFAULT_AGENT_GENERATION_SETTINGS } from "../lib/agentSettings.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function readSource(relPath) {
  return readFileSync(join(root, relPath), "utf8");
}

const openaiOwners = [
  "lib/providers/adapters/openaiExecution.ts",
  "lib/providers/adapters/openaiOperations.ts",
  "lib/responsesTransport.ts",
];

function assertNoEightCap(source, owner) {
  assert.doesNotMatch(source, /Math\.min\(8/, owner);
  assert.doesNotMatch(source, /<1-8>/, owner);
}

test("generation image-count limit is configured once and exposed to clients", () => {
  const config = readSource("config.ts");
  const capabilities = readSource("lib/capabilities.ts");
  const configKeys = readSource("lib/configKeys.ts");

  assert.match(config, /maxGeneratedImages: pickInt\(env\.IMGGEN2_MAX_GENERATED_IMAGES, fileCfg\.limits\?\.maxGeneratedImages, 24\)/);
  assert.match(config, /maxParallel: pickInt\(env\.IMGGEN2_MAX_PARALLEL, fileCfg\.limits\?\.maxParallel, 24\)/);
  assert.match(config, /export const MAX_GENERATED_IMAGES = config\.limits\.maxGeneratedImages/);
  assert.match(capabilities, /maxGeneratedImages: appConfig\.limits\.maxGeneratedImages/);
  assert.match(capabilities, /enforced: true/);
  assert.match(configKeys, /"limits\.maxGeneratedImages"/);
  assert.match(configKeys, /IMGGEN2_MAX_GENERATED_IMAGES/);
});

test("server generation paths no longer keep hard-coded 8 image-count caps", () => {
  for (const relPath of [
    "lib/generatePipeline.ts",
    "lib/multimodePipeline.ts",
    "lib/providers/execution/index.ts",
    "lib/providers/execution/admission.ts",
    "lib/providers/execution/legacy.ts",
    "lib/providers/execution/legacyClassic.ts",
    "lib/providers/execution/legacyNode.ts",
    "lib/providers/execution/legacyEdit.ts",
    "lib/providers/execution/legacyMultimode.ts",
    ...openaiOwners,
    "lib/multimodeHelpers.ts",
    "lib/oauthProxy/prompts.ts",
    "lib/oauthProxy/streams.ts",
    "lib/responsesImageAdapter.ts",
    "lib/grokMultimodeAdapter.ts",
    "lib/providers/adapters/grokMultimodeOperations.ts",
    "lib/agentCommandParser.ts",
    "lib/agentRuntime.ts",
    "lib/agentGenerationPlanner.ts",
    "lib/agentPromptIntent.ts",
    "lib/agentSettings.ts",
    "bin/commands/gen.ts",
    "bin/commands/multimode.ts",
    "bin/commands/node.ts",
  ]) {
    const src = readSource(relPath);
    assertNoEightCap(src, relPath);
  }
});

test("each migrated owner rejects an in-memory eight-cap mutation", () => {
  for (const owner of [...openaiOwners, "lib/providers/adapters/grokMultimodeOperations.ts"]) {
    const source = readSource(owner);
    assertNoEightCap(source, owner);
    for (const mutation of ['const capped = Math.min(8, requested);', 'const help = "<1-8>";']) {
      assert.throws(() => assertNoEightCap(`${source}\n${mutation}`, owner),
        { name: "AssertionError" }, `${owner}: cap mutation must fail the source oracle`);
    }
  }
});

test("Agent natural-language fanout parser is not limited to eight variants", () => {
  // A conversation starts with an automatic maximum of 4; the parser itself reads up to the limit, which this maximum opens.
  const settings = { ...DEFAULT_AGENT_GENERATION_SETTINGS, parallelism: 24, maxAutoVariants: 24 };
  const cases = {
    "make 24 image variants": 24,
    "make twenty-four image variants": 24,
    "스물네 장 만들어줘": 24,
    "12장 만들어줘": 12,
    "아홉 장 만들어줘": 9,
  };
  for (const [prompt, count] of Object.entries(cases)) {
    assert.equal(deriveAgentGenerationPlan({ prompt, settings }).plannedVariants, count, prompt);
  }
});

test("frontend count persistence uses the shared 24 image limit", () => {
  const limits = readSource("ui/src/lib/generationLimits.ts");
  const picker = readSource("ui/src/components/CountPicker.tsx");
  const persistence = readSource("ui/src/store/storePersistence.ts");

  assert.match(limits, /MAX_GENERATION_COUNT = 24/);
  // The picker lists exactly 1..MAX_GENERATION_COUNT, so it needs no clamp of its own; stored counts are clamped on load.
  assert.match(picker, /Array\.from\(\{ length: MAX_GENERATION_COUNT \}/);
  assert.equal(normalizeGenerationCount(99), 24);
  assert.equal(normalizeGenerationCount(0), 1);
  assert.equal(normalizeGenerationCount(7.9), 7);
  assert.match(persistence, /normalizeGenerationCount/);
  assert.doesNotMatch(picker, /Math\.min\(8/);
  assert.doesNotMatch(persistence, /Math\.min\(8/);
});

test("frontend reference limit syncs from server capabilities", () => {
  const app = readSource("ui/src/App.tsx");
  const api = readSource("ui/src/lib/api-capabilities.ts");
  const store = readSource("ui/src/store/useAppStore.ts");
  const types = readSource("ui/src/store/storeTypes.ts");
  const capabilitiesStore = readSource("ui/src/store/storeCapabilitiesImpl.ts");
  const helpers = readSource("ui/src/store/storeHelpers.ts");
  const refs = readSource("ui/src/store/storeReferenceImpl.ts");
  const nodeRefs = readSource("ui/src/store/storeNodeRefImpl.ts");
  const ui = readSource("ui/src/store/storeUIImpl.ts");
  const composer = readSource("ui/src/components/PromptComposer.tsx");

  assert.match(api, /\/api\/capabilities/);
  assert.match(capabilitiesStore, /getCapabilities/);
  assert.match(capabilitiesStore, /capabilities\.limits\?\.maxRefCount/);
  assert.match(app, /syncCapabilities/);
  assert.match(types, /referenceLimit: number/);
  assert.match(store, /referenceLimit: DEFAULT_REFERENCE_IMAGE_LIMIT/);
  assert.match(helpers, /DEFAULT_REFERENCE_IMAGE_LIMIT = 5/);
  // Composer surfaces now consume the provider-aware wrapper, which derives
  // from the server-synced referenceLimit (ui/src/lib/referenceLimits.ts).
  assert.match(refs, /get\(\)\.activeReferenceLimit\(\)/);
  assert.match(nodeRefs, /get\(\)\.referenceLimit/);
  assert.match(ui, /get\(\)\.activeReferenceLimit\(\)/);
  assert.match(composer, /const maxRefs = useAppStore\(\(s\) => s\.activeReferenceLimit\(\)\)/);
  assert.match(store, /serverLimit: get\(\)\.referenceLimit/);
  assert.doesNotMatch(refs, /MAX_REFERENCE_IMAGES/);
  assert.doesNotMatch(nodeRefs, /MAX_REFERENCE_IMAGES/);
  assert.doesNotMatch(composer, /MAX_REFS|MAX_REFERENCE_IMAGES/);
});
