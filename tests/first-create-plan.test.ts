import assert from "node:assert/strict";
import { test } from "node:test";
import { subscriptionOnly, credits } from "./fixtures/run-plan-dialog-plans.ts";
import { planDialogModel, type PlanDialogModel } from "../ui/src/lib/runPlanDialogModel.ts";
import { WORK_SETTINGS_SEEN_STORAGE_KEY } from "../ui/src/store/persistenceRegistry.ts";
import { createFlow, type Ask } from "./_creditInvariantUi.ts";
import { loadUiModule } from "./_renderUi.ts";
import { translate } from "../ui/src/i18n/translate.ts";

/**
 * The first create (plan v2 O1): until the work defaults are seen, the plan dialog is always shown (a remembered "don't ask again" is not
 * honoured), and confirming the plan is what marks them seen. A cancel, "change settings" (which answers the dialog no, like cancel) and a
 * blocked plan leave them unseen. A plan that spends credits never has "don't ask again", seen or not (I1).
 */

const store = (): Storage => globalThis.localStorage;
const seen = (): string | null => store().getItem(WORK_SETTINGS_SEEN_STORAGE_KEY);
const confirmWith = (dontAsk: boolean): Ask => async (model) => ({ spendCap: model.spendCapDefault, dontAsk });

test("an unseen device is asked even about a plan it said not to ask about again; confirming it marks the defaults seen", async (t) => {
  const { flow, restore } = await createFlow();
  t.after(restore);
  flow.forgetDontAsk();
  let asked = 0;
  const ask: Ask = async (model) => { asked += 1; return confirmWith(true)(model); };
  assert.equal(seen(), null, "a fresh device has seen nothing");
  assert.equal(await flow.run([subscriptionOnly()], ask), true);
  assert.equal(asked, 1);
  assert.equal(seen(), "1", "confirming the plan is what marks the defaults seen");
  assert.equal(await flow.run([subscriptionOnly()], ask), true);
  assert.equal(asked, 1, "seen, and remembered: the next one goes ahead without the dialog");
  store().removeItem(WORK_SETTINGS_SEEN_STORAGE_KEY);
  assert.equal(await flow.run([subscriptionOnly()], ask), true);
  assert.equal(asked, 2, "unseen again: the remembered 'don't ask again' is not honoured");
  assert.equal(seen(), "1");
});

test("a cancel, 'change settings' (the same answer) and a blocked plan leave the defaults unseen", async (t) => {
  const { flow, restore } = await createFlow();
  t.after(restore);
  flow.forgetDontAsk();
  assert.equal(await flow.run([subscriptionOnly()], async () => null), false, "cancel: nothing was sent");
  assert.equal(seen(), null);
  const blockedPlan = { ...subscriptionOnly(), accounts: [{ account: "chatgpt", ready: false }] } as ReturnType<typeof subscriptionOnly>;
  const shown: PlanDialogModel[] = [];
  assert.equal(await flow.run([blockedPlan], async (model) => { shown.push(model); return null; }), false);
  assert.equal(shown[0]?.blocked, "accountOffline", "the plan was shown blocked");
  assert.equal(flow.posts.filter((post) => !post.dryRun).length, 0, "and nothing was sent");
  assert.equal(seen(), null);
});

test("a plan that spends credits has no 'don't ask again' whether the defaults are seen or not", async (t) => {
  const { flow, restore } = await createFlow();
  t.after(restore);
  flow.forgetDontAsk();
  const models: PlanDialogModel[] = [];
  const ask: Ask = async (model) => { models.push(model); return { spendCap: model.spendCapDefault, dontAsk: true }; };
  await flow.run([credits(12)], ask);
  assert.equal(seen(), "1");
  await flow.run([credits(12)], ask);
  assert.deepEqual(models.map((model) => [model.allowDontAsk, model.dontAskKey]), [[false, null], [false, null]], "asked both times, with no box");
  assert.equal(planDialogModel(credits(12), { labelOf: () => "x" }).dontAskKey, null);
});

// ---- the block at the top of the dialog ----

interface FirstCreateModule { render(model: object, mode?: "continue"): string }
const FIRST_CREATE = `
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { PlanFirstCreate } from "./ui/src/components/run-plan/PlanFirstCreate.tsx";
  export const render = (model, mode) => renderToStaticMarkup(createElement(PlanFirstCreate, { model, mode, onSettle: () => {} }));`;

async function loadFirstCreate(): Promise<FirstCreateModule> {
  return loadUiModule<FirstCreateModule>(FIRST_CREATE);
}

function withDevice<T>(contents: Record<string, string>, run: () => T): T {
  const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => contents[key] ?? null, setItem: () => {}, removeItem: () => {} } });
  try { return run(); } finally { if (had) Object.defineProperty(globalThis, "localStorage", had); else Reflect.deleteProperty(globalThis, "localStorage"); }
}

test("the work-defaults block shows for a form run before the defaults are seen, and only then", async () => {
  const module = await loadFirstCreate();
  const label = (key: string): string => translate("ko", key);
  const form = { settings: [{ label: label("form.field.prompt"), value: "a quiet harbour" }, { label: label("form.field.model"), value: "GPT-6.1 Terra" }, { label: label("form.field.mpwEnabled"), value: "끔" }] };
  const html = withDevice({}, () => module.render(form));
  assert.match(html, /data-testid="plan-first-create"/);
  assert.equal((html.match(/<button/g) ?? []).length, 1, "one button: change settings");
  assert.match(html, /GPT-6\.1 Terra/, "the model the run will use is in it");
  assert.doesNotMatch(html, /a quiet harbour/, "the prompt is not a default and stays out of it");
  assert.equal(withDevice({ [WORK_SETTINGS_SEEN_STORAGE_KEY]: "1" }, () => module.render(form)), "", "seen: nothing");
  assert.equal(withDevice({}, () => module.render({ settings: [] })), "", "a run of nodes has no settings table: nothing");
  assert.equal(withDevice({}, () => module.render(form, "continue")), "", "what is left of a run that waited at a review step: nothing");
});
