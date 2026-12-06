import assert from "node:assert/strict";
import { test } from "node:test";
import type { HoldDismissPreview } from "../shared/run/holdDismissal.ts";
import { dismissDialogModel } from "../ui/src/lib/holdDismissDialogModel.ts";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The dialog before a request that may have been billed is removed from the list. What it must always say is a structure here, not a
 * sentence: four facts (what was spent and is not given back, a late result, sending it again, the record), the buttons, and the lines that
 * appear only when they are true.
 */

const member = (attemptId: string, role: "named" | "sibling" | "earlier" = "named", over: Record<string, unknown> = {}) => ({
  attemptId, role, runId: "run_1", requestId: "req_1", state: "unknown", stage: null, reconcilable: false, reasonCode: "GROK_UPSTREAM_ERROR", provider: "grok",
  model: "grok-imagine-image-2.0", billing: "subscription", createdAt: 1_700_000_000_000, source: "direct" as const, surface: "generate", prompt: "a harbour", ...over,
});
const preview = (closure: ReturnType<typeof member>[], over: Partial<HoldDismissPreview> = {}): HoldDismissPreview =>
  ({ dryRun: true, closure, busy: [], settled: [], alreadyDismissed: [], otherHoldsOfIntent: 0, ...over });

interface View { dialog(model: unknown, locale?: string): string }
async function load(): Promise<View> {
  return loadUiModule<View>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { RunPlanDialog } from "./ui/src/components/run-plan/RunPlanDialog.tsx";
    export const dialog = (model, locale = "ko") => { Object.assign(useAppStore.getState(), { locale }); return renderToStaticMarkup(createElement(RunPlanDialog, { model, onSettle() {} })); };`);
}

const countOf = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;

test("the model is what the server would cover: roles counted, how it is paid, the lead request, and exactly the attempts to write", () => {
  const model = dismissDialogModel(preview([member("a1"), member("a2", "sibling", { reconcilable: true }), member("a3", "earlier", { billing: "credits" })],
    { busy: [{ attemptId: "a4", state: "accepted", stage: "resumed" }], otherHoldsOfIntent: 2 }), { requested: 1, skipped: 3 });
  assert.deepEqual([model.count, model.requested, model.siblings, model.earlier, model.busy, model.reconcilable, model.skipped, model.otherHolds, model.cost],
    [3, 1, 1, 1, 1, 1, 3, 2, "mixed"]);
  assert.deepEqual(model.attemptIds, ["a1", "a2", "a3"]);
  assert.equal(model.prompt, "a harbour");
  assert.equal(dismissDialogModel(preview([member("a1", "named", { billing: "credits" })]), { requested: 1 }).cost, "credits");
  assert.equal(dismissDialogModel(preview([member("a1", "named", { billing: "dev" })]), { requested: 1 }).cost, "unknown");
});

test("the dialog always carries the four facts and a cancel that has the focus; the conditional lines appear only when true", async () => {
  const view = await load();
  const plain = view.dialog(dismissDialogModel(preview([member("a1")]), { requested: 1 }));
  assert.equal(countOf(plain, /<li/g), 4, "what was spent, a late result, sending it again, the record");
  assert.match(plain, /run-plan__warning/);
  assert.equal(countOf(plain, /<button/g), 2);
  assert.match(plain.match(/<button[^>]*>/)?.[0] ?? "", /data-modal-initial-focus/, "the first button is cancel and has the focus: a habitual Enter removes nothing");
  assert.equal(countOf(plain, /run-plan__count/g), 0, "nothing else is claimed");

  const full = view.dialog(dismissDialogModel(preview([member("a1"), member("a2", "sibling", { reconcilable: true }), member("a3", "earlier")],
    { busy: [{ attemptId: "a4", state: "accepted", stage: "resumed" }], otherHoldsOfIntent: 1 }), { requested: 2, skipped: 1 }));
  assert.equal(countOf(full, /run-plan__count/g), 5, "also covered, check again first, busy, skipped, other holds");
});

test("it speaks every language of the app", async () => {
  const view = await load();
  const model = dismissDialogModel(preview([member("a1")]), { requested: 1 });
  const want: Record<string, RegExp> = { ko: /지우기/, en: /Remove/, "zh-Hans": /移除/, "zh-Hant": /移除/ };
  for (const [locale, pattern] of Object.entries(want)) assert.match(view.dialog(model, locale), pattern, locale);
});
