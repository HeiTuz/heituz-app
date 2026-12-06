import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

test("MPW model options translate known names, preserve IDs and fall back for unknown models", async () => {
  const view = await loadUiModule<{ render(engine: string, model: string): string }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useMpwStore } from "./ui/src/store/mpwStore";
    import { MpwToggle } from "./ui/src/components/composer/MpwToggle";
    export const render = (engine, model) => {
      Object.assign(useMpwStore.getInitialState(), { enabled: true, engine,
        models: { codex: model, claude: model, grok: model },
        modelOptions: { codex: [model], claude: [model], grok: [model] },
        connected: { codex: true, claude: true, grok: true } });
      return renderToStaticMarkup(createElement(MpwToggle));
    };
  `, [{ name: "model-translations", setup(b) {
    b.onResolve({ filter: /^\.\.\/\.\.\/i18n$/ }, () => ({ path: "translations", namespace: "model-translations" }));
    b.onLoad({ filter: /.*/, namespace: "model-translations" }, () => ({ loader: "js",
      contents: 'export const useI18n = () => ({ t: (key) => key.startsWith("mpw.modelNames.") ? "Readable model" : key });' }));
  } }]);
  for (const [engine, model] of [["codex", "gpt-6.1-terra"], ["codex", "gpt-6-luna"], ["grok", "grok-4.7"], ["grok", "grok-4.3"], ["claude", "sonnet"]] as const) {
    assert.ok(view.render(engine, model).includes(`<option value="${model}" selected="">Readable model</option>`));
  }
  assert.ok(view.render("codex", "future-writer").includes('<option value="future-writer" selected="">future-writer</option>'));
});
