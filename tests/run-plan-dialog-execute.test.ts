import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import { buttonsOf } from "./_runPlanRender.ts";

/**
 * The dialog's two variants that the canvas uses without a server plan (P5b S6): "execute" lists what a node run will send and
 * says the cost is not known; "anew" over a node held by the ledger names no time, because the ledger keeps none. Both start on
 * "cancel" and speak every language of the app.
 */

interface Rendered { render(locale: string, model: unknown): string }

const load = () => loadUiModule<Rendered>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { RunPlanDialog } from "./ui/src/components/run-plan/RunPlanDialog.tsx";
  export const render = (locale, model) => { Object.assign(useAppStore.getState(), { locale }); return renderToStaticMarkup(createElement(RunPlanDialog, { model, onSettle() {} })); };`);

const execute = {
  variant: "execute", count: 2, quality: "high",
  rows: [
    { nodeId: "a", provider: "oauth", model: "gpt-6-luna", size: "1536x1024", refs: 2, prompt: "a harbour at dawn" },
    { nodeId: "b", provider: "gemini-api", model: "node-model", size: "1024x1024", refs: 0, prompt: "" },
  ],
};
const anew = { variant: "anew", prompt: "a harbour at dawn", attemptIds: ["att_1"], count: 1, provider: "oauth", model: "gpt-6-luna", createdAt: null };

test("the execute dialog lists each node's lane, model, size, references and prompt, and says the cost is not known", async () => {
  const { render } = await load();
  const html = render("en", execute);
  assert.match(html, /role="dialog"/);
  assert.match(html, /This is what will run/);
  assert.match(html, /Execution targets: 2/);
  assert.match(html, /gpt-6-luna · 1536x1024/);
  assert.match(html, /gemini-api · node-model · 1024x1024/);
  assert.match(html, /direct references: 2/);
  assert.match(html, /a harbour at dawn/);
  assert.match(html, /\(no prompt\)/, "an empty prompt is said to be empty");
  assert.match(html, /Estimated cost: unknown · may incur charges\./);
  assert.match(html, /Existing result files remain in history\./);
  assert.doesNotMatch(html, /<input|retry/i);
});

test("the execute dialog starts on cancel; the decision never takes the first focus", async () => {
  const { render } = await load();
  const buttons = buttonsOf(render("en", execute));
  assert.equal(buttons.length, 2);
  assert.match(buttons[0]!.tag, /data-modal-initial-focus/);
  assert.equal(buttons[0]!.text, "Cancel");
  assert.doesNotMatch(buttons[1]!.tag, /data-modal-initial-focus/);
  assert.equal(buttons[1]!.text, "Run (2 step(s))");
});

test("the anew dialog over a held node names the model and the count but no time", async () => {
  const { render } = await load();
  const html = render("en", anew);
  assert.match(html, /may already have been billed/);
  assert.match(html, /gpt-6-luna · 1 image\(s\)/);
  assert.doesNotMatch(html, /1970|Invalid Date/);
  assert.match(render("ko", anew), /gpt-6-luna · 1장/);
});

test("both speak every language of the app, with no key left untranslated", async () => {
  const { render } = await load();
  for (const locale of ["en", "ko", "zh-Hans", "zh-Hant"]) {
    for (const model of [execute, anew]) {
      const html = render(locale, model);
      assert.doesNotMatch(html, /\b(hold|runPlan|executionConsent|nodeRun)\.[a-zA-Z]+/, `${locale}/${model.variant}: no missing key`);
      assert.doesNotMatch(html, /\{(n|count|model|time|quality|refs)\}/, `${locale}/${model.variant}: no unfilled variable`);
    }
  }
});
