import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readSourceTree } from "./_readTree.mjs";
import { touchLen } from "./_cssLength.ts";

const root = process.cwd();

function readSource(path) {
  return readFileSync(join(root, path), "utf8");
}

describe("provider UI contract", () => {
  it("renders provider selection as one grouped logo-free dropdown (060)", () => {
    const select = readSource("ui/src/components/settings/ProviderStatusSelect.tsx");

    assert.match(select, /CORE_ENTRIES/);
    assert.match(select, /status-dot/);
    assert.match(select, /value: "grok-api"/);
    assert.match(select, /value: "gemini-api"/);
    assert.match(select, /value: "comfy"/);
    assert.match(select, /CORE_PROVIDER_IDS/);
    assert.match(select, /comfy\.display\.localMethod/);
    assert.doesNotMatch(select, /authActive.*comfy/);
    assert.match(select, /setProvider\(next\)/);
    assert.doesNotMatch(select, /ProviderCard/);
    assert.doesNotMatch(select, /getProviderIdentity/);
  });

  it("owns logo-free provider pill styles outside toast-modal css", () => {
    const indexCss = readSourceTree("ui/src/index.css");
    const providerCss = readSource("ui/src/styles/provider-controls.css");
    const toastCss = readSource("ui/src/styles/toast-modal.css");

    assert.match(indexCss, /@import "\.\/styles\/provider-controls\.css";/);
    assert.match(providerCss, /\.provider-status-select/);
    assert.match(providerCss, /\.provider-status-line/);
    assert.match(providerCss, /\.provider-auth-chip/);
    assert.match(providerCss, /\.status-dot--ok/);
    assert.match(providerCss, /\.status-dot--bad/);
    assert.match(providerCss, /\.status-dot--warn/);
    assert.doesNotMatch(providerCss, /provider-card/);
    assert.doesNotMatch(providerCss, /provider-card__mark/);
    assert.doesNotMatch(toastCss, /\.provider-grid/);
  });

  it("keeps the provider dropdown accessible and stable", () => {
    const select = readSource("ui/src/components/settings/ProviderStatusSelect.tsx");
    const primitive = readSource("ui/src/components/controls/Select.tsx");
    const css = readSource("ui/src/styles/provider-controls.css");

    assert.match(select, /ariaLabel=\{t\("provider\.authTitle"\)\}/);
    // The shared Select is a native <select> (the hand-made combobox was replaced): the browser owns the combobox role,
    // typeahead and arrow keys. The control keeps an accessible name, never reports a disabled or unknown value, and is
    // disabled outright when no option can be chosen. Its rendering is exercised in a11y-modal-contract.test.ts.
    assert.match(primitive, /<select id=\{id\} className="ctl-select__trigger" value=\{valid \? value : ""\}/);
    assert.match(primitive, /aria-label=\{ariaLabel\}/);
    assert.match(primitive, /disabled=\{disabled \|\| !flat\.some\(item => !item\.disabled\)\}/);
    assert.match(primitive, /if \(!disabled && item && !item\.disabled\) onChange\(item\.value\)/);
    assert.match(css, new RegExp(String.raw`min-height:\s*${touchLen()}`));
  });

  it("keeps Agent mode model control on the existing dropdown pattern", () => {
    // The header's model and reasoning selects are gone; the model is one more shared select inside the settings' folded group.
    const agent = readSource("ui/src/components/agent/AgentSettingsPopover.tsx");
    const css = readSource("ui/src/styles/provider-controls.css");

    assert.match(agent, /<OptionGroup\s+title=\{t\("agent\.model"\)\}\s+items=\{agentModelsOf\(account\)\.map/);
    assert.match(agent, /getAgentLlmModelOption/);
    assert.doesNotMatch(agent, /OPENAI_IMAGE_MODEL_OPTIONS/);
    assert.doesNotMatch(agent, /<select value=\{settings\.provider\}/);
    assert.doesNotMatch(agent, /ProviderCard/);
    assert.doesNotMatch(agent, /getProviderIdentity/);
    assert.doesNotMatch(agent, /agent-provider-options/);
    assert.doesNotMatch(css, /\.agent-provider-options/);
  });

  it("moves Gemini API compatibility copy and grid layout out of inline React branches", () => {
    const controls = readSource("ui/src/components/GenerationControlsPanel.tsx");
    const settings = readSource("ui/src/components/settings/SettingsProvidersRows.tsx");
    const css = readSource("ui/src/styles/provider-controls.css");
    const en = readSource("ui/src/i18n/en.json");
    const ko = readSource("ui/src/i18n/ko.json");

    assert.match(controls, /providerCompat/);
    assert.match(controls, /t\("provider\.geminiApiCompatTitle"\)/);
    assert.match(controls, /t\("provider\.geminiApiCompatBody"\)/);
    assert.match(controls, /OptionGroup<GeminiImageModel>/);
    assert.match(controls, /<OptionGroup items=\{GEMINI_RESOLUTIONS\.map/);
    assert.doesNotMatch(controls, /Google Gemini API\. Supports aspect ratio/);
    assert.doesNotMatch(controls, /style=\{\{ lineHeight/);
    assert.doesNotMatch(controls, /gridTemplateColumns/);
    assert.match(settings, /t\("provider\.geminiApiCompatBodyLong"\)/);
    assert.doesNotMatch(settings, /Google Gemini API direct/);
    assert.match(css, /\.gemini-resolution-grid/);
    assert.match(en, /"geminiApiCompatBody"/);
    assert.match(ko, /"geminiApiCompatBody"/);
  });

  it("a product build lists no ComfyUI manager or development lane, but keeps the LAN session controls (p5b-ui section 11 item 8, plus KIE; LAN restored by plan section 9 item 26)", () => {
    const workspace = readSource("ui/src/components/settings/SettingsProvidersRows.tsx");
    const appRows = readSource("ui/src/components/settings/SettingsAppRows.tsx");
    assert.match(workspace, /\{IS_DEV_UI \? <ComfyWorkflowManager \/> : null\}/);
    assert.match(appRows, /^\s*<LanSessionControls \/>$/m);
    assert.doesNotMatch(appRows, /IS_DEV_UI \? <LanSessionControls/);
    const select = readSource("ui/src/components/settings/ProviderStatusSelect.tsx");
    assert.match(select, /IS_DEV_UI \? CORE_ENTRIES : CORE_ENTRIES\.filter\(\(entry\) => entry\.value === provider \|\| !isDevLane\(entry\.value, capabilities\)\)/);
    // The settings model list goes through modelRowsForBuild (behaviour: model-row-chips.test.ts), and the xAI/OpenAI wording stays dev-only.
    assert.match(readSource("ui/src/components/ImageModelSelect.tsx"), /modelRowsForBuild\(IMAGE_MODEL_OPTIONS\.filter\(.*?\), \{ devUi: IS_DEV_UI/);
    assert.match(workspace, /\{IS_DEV_UI \? \(\s*<InfoTip label=\{t\("settings.imageModel.title"\)\}>\s*\{t\("settings\.imageModel\.unsupportedHelp"\)\}/);
  });

  it("a product build names the prompt builder's account, not its route, and lists no API-key backend (the selected one stays)", async () => {
    const { loadRealStorePage } = await import("./_realStorePage.ts");
    const page = (env: string) => loadRealStorePage<{
      label(backend: string, devUi: boolean): string;
      options(options: string[], selected: string, devUi: boolean): string[];
    }>(`
      import { backendLabel, backendOptionsForBuild } from "./ui/src/components/prompt-builder/backendLabel.ts";
      import ko from "./ui/src/i18n/ko.json";
      const t = (key) => key.split(".").reduce((node, part) => node[part], ko);
      export const label = (backend, devUi) => backendLabel(backend, t, devUi);
      export const options = (list, selected, devUi) => backendOptionsForBuild(list, selected, devUi);`, env);
    const { label, options } = await page("{}");
    const all = ["auto", "oauth", "grok", "api", "grok-api"];
    assert.equal(label("oauth", false), "ChatGPT 계정");
    assert.equal(label("oauth", true), "ChatGPT 계정", "the development build names the account too, no route word");
    assert.deepEqual(options(all, "auto", false), ["auto", "oauth", "grok"]);
    assert.deepEqual(options(all, "api", false), ["auto", "oauth", "grok", "api"], "a saved API-key choice is not hidden from the select that holds it");
    assert.deepEqual(options(all, "auto", true), all);
    const settings = readSource("ui/src/components/settings/PromptBuilderSettings.tsx");
    assert.match(settings, /t\(IS_DEV_UI \? "settings\.promptBuilder\.body" : "settings\.promptBuilder\.bodyProduct"\)/);
    const ko = JSON.parse(readSource("ui/src/i18n/ko.json"));
    assert.doesNotMatch(`${ko.settings.promptBuilder.bodyProduct}`, /OAuth|API/);
  });
});
