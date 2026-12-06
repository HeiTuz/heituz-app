import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import { MCP_TOOLS } from "../bin/lib/mcpServerTools.ts";

const root = process.cwd();
const source = (path: string) => readFileSync(join(root, path), "utf8");

type Policy = typeof import("../ui/src/lib/productPolicy.ts");
type DevMode = typeof import("../ui/src/lib/devMode.ts");

const PRODUCT = "{}";
const DEVELOPMENT = '{"DEV":true}';

test("a product build offers subscription video while keeping outbound MCP private", async () => {
  const product = await loadUiModule<Policy>('export * from "./ui/src/lib/productPolicy.ts";', [], PRODUCT);
  assert.equal(product.outboundMcpShown(), false);
  assert.equal(product.subscriptionVideoShown(), true);
  const development = await loadUiModule<Policy>('export * from "./ui/src/lib/productPolicy.ts";', [], DEVELOPMENT);
  assert.equal(development.outboundMcpShown(), true);
  assert.equal(development.subscriptionVideoShown(), true);
});

test("the policy follows the same development switch as the rest of the UI", async () => {
  const entry = 'export * from "./ui/src/lib/productPolicy.ts"; export { IS_DEV_UI } from "./ui/src/lib/devMode.ts";';
  for (const env of [PRODUCT, DEVELOPMENT, '{"VITE_IMGGEN2_DEV":"1"}']) {
    const loaded = await loadUiModule<Policy & Pick<DevMode, "IS_DEV_UI">>(entry, [], env);
    assert.equal(loaded.outboundMcpShown(), Boolean(loaded.IS_DEV_UI), env);
  }
});

test("subscription video can be selected in the product model menu", async () => {
  type Rows = typeof import("../ui/src/lib/modelRows.ts");
  const rows = await loadUiModule<Rows>('export * from "./ui/src/lib/modelRows.ts";', [], PRODUCT);
  const groups = rows.buildCoreModelGroups({
    t: key => key, provider: "grok", videoModel: "grok-imagine-video-1.5",
    coreModels: [{ value: "grok-imagine-image-2.0", shortLabel: "Grok 2.0" }],
    comfy: { image: [], video: [] }, showVideoRows: true, isGptFamily: false,
    reasoningEffort: "medium", coreModelValue: "video:grok-imagine-video-1.5", chipsFor: () => [],
  });
  const items = groups.flatMap(group => group.items);
  assert.ok(items.some(item => item.value === "video:grok-imagine-video-1.5"));
  assert.notEqual(items.find(item => item.value === "video:grok-imagine-video-1.5")?.disabled, true);
  assert.notEqual(items.find(item => item.value === "grok-imagine-image-2.0")?.disabled, true);
});

test("the subscription video switch reads the exposure policy wherever it is drawn (outbound MCP providers are removed from the app)", () => {
  assert.match(source("ui/src/components/genModelSelect/selectorRows.ts"), /return subscriptionVideoShown\(devUi\)\s*&&/);
  assert.match(source("ui/src/components/ImageModelSelect.tsx"), /variant === "sidebar" && subscriptionVideoShown\(IS_DEV_UI\)/);
  assert.match(source("ui/src/components/GenerationControlsPanel.tsx"), /isGrok && subscriptionVideoShown\(IS_DEV_UI\)/);
});

test("the inbound MCP server and the model metadata stay in place", () => {
  assert.match(source("ui/src/lib/modelRowChips.ts"), /PRODUCT_EXCLUDED_LANES/);
  assert.match(source("ui/src/lib/imageModels.ts"), /GROK_VIDEO_MODEL_BASE = "grok-imagine-video"/);
  for (const name of ["heituz_generate", "heituz_workflow_plan", "heituz_workflow_run", "heituz_run_status"]) {
    assert.ok(Object.hasOwn(MCP_TOOLS, name));
  }
});

test("the page boundary marker narrows the development UI bundle to product screens and never widens", async () => {
  const entry = 'export * from "./ui/src/lib/productPolicy.ts"; export { IS_DEV_UI } from "./ui/src/lib/devMode.ts"; export { CREDIT_DEV_UI } from "./ui/src/lib/creditPlanModel.ts";';
  type Loaded = Policy & Pick<DevMode, "IS_DEV_UI"> & { CREDIT_DEV_UI: boolean };
  const document = (content: string | null) => ({ querySelector: () => ({ getAttribute: () => content }) });
  const globals = globalThis as { document?: unknown };
  const original = globals.document;
  try {
    for (const [meta, env, expected] of [["product", '{"VITE_IMGGEN2_DEV":"1"}', false], [null, '{"VITE_IMGGEN2_DEV":"1"}', true], ["product", "{}", false], [null, "{}", false]] as const) {
      globals.document = document(meta);
      const loaded = await loadUiModule<Loaded>(entry, [], env);
      assert.deepEqual([loaded.IS_DEV_UI, loaded.outboundMcpShown(), loaded.CREDIT_DEV_UI], [expected, expected, expected], `${meta} ${env}`);
    }
  } finally { globals.document = original; }
});
