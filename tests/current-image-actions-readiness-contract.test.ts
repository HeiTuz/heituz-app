import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readSourceTree } from "./_readTree.mjs";


function readSource(path) {
  return readSourceTree(path);
}

describe("current image actions and readiness popup contract", () => {
  it("adds a visible first-node button instead of hiding #59 in More", () => {
    // "To a new workflow" is the dictionary's `toWorkflowNew`: a menu item of the result's row, opened by `run.ts` through `openInNewWorkflow` (handlers.ts).
    const handlers = readSource("ui/src/lib/resultActions/handlers.ts");
    const store = readSource("ui/src/store/useAppStore.ts");
    const en = readSource("ui/src/i18n/en.json");
    const ko = readSource("ui/src/i18n/ko.json");

    assert.match(handlers, /createRootNodeFromHistoryItem/);
    assert.match(readSource("ui/src/lib/resultActions/run.ts"), /case "toWorkflowNew"/);
    assert.match(readSource("ui/src/lib/resultActions/catalog.ts"), /def\("toWorkflowNew"/);
    assert.match(store, /createRootNodeFromHistoryItem: \(item: GenerateItem\) => ClientNodeId/);
    assert.match(store, /uiMode: "node"/);
    assert.match(store, /status: "ready"/);
    assert.match(en, /"firstNode":\s*"To a new workflow"/);
    assert.match(ko, /"firstNode":\s*"새 워크플로로"/);
  });

  it("keeps #65 readiness as an on-demand popup", () => {
    const app = readSource("ui/src/App.tsx");
    const popup = readSource("ui/src/components/ProviderReadinessPopup.tsx");
    const button = readSource("ui/src/components/GenerateButton.tsx");
    const settings = readSource("ui/src/components/SettingsWorkspace.tsx");
    const store = readSource("ui/src/store/useAppStore.ts");
    const css = readSource("ui/src/index.css");

    assert.match(app, /<ProviderReadinessPopup \/>/);
    assert.match(popup, /<Modal open labelledBy="provider-readiness-title"/);
    assert.match(popup, /useProviderAvailability/);
    assert.match(button, /openReadinessPopup/);
    assert.match(settings, /openReadinessPopup/);
    assert.match(store, /readinessPopupOpen: boolean/);
    assert.match(css, /\.provider-readiness/);
    assert.match(css, /\.generate-row__readiness/);
  });

  it("shows Continue as URL only for fresh Grok provider URLs", () => {
    const actions = readSource("ui/src/components/result/useResultExtras.tsx");
    const store = readSource("ui/src/store/storeGenImpl.ts");
    const route = (readSource("routes/generate.ts") + readSource("lib/generatePipeline.ts") + readSource("lib/engine/classic/generateResult.ts"));

    assert.match(actions, /urlAlive/);
    assert.match(actions, /item\.providerUrl/);
    assert.match(actions, /PROVIDER_URL_TTL_MS = 3_600_000/);
    assert.match(actions, /!isVideo/);
    assert.match(actions, /Date\.now\(\) - item\.createdAt < PROVIDER_URL_TTL_MS/);
    assert.match(actions, /continueFromItemAsUrl/);
    assert.match(route, /providerUrl: firstImage\.providerUrl \?\? null/);
    assert.match(route, /\.\.\.\(typeof value\.providerUrl === "string" \? \{ providerUrl: value\.providerUrl \} : \{\}\)/);
    assert.match(store, /providerUrl: res\.providerUrl \?\? null/);
    assert.match(store, /createdAt: res\.createdAt \?\? Date\.now\(\)/);
  });
});
