import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Plugin } from "esbuild";
import { askConfirm, askPlanConfirm, attachConfirmHost, currentConfirmId, settleConfirm } from "../ui/src/lib/confirmQueue.ts";
import { anewDialogModel, planDialogModel, type PlanDialogModel } from "../ui/src/lib/runPlanDialogModel.ts";
import type { ClassicHold } from "../ui/src/lib/classicHold.ts";
import { labelOf, subscriptionOnly, withReuse } from "./fixtures/run-plan-dialog-plans.ts";
import { loadUiModule } from "./_renderUi.ts";

/**
 * Two asks in a row must not share a dialog (P5b S7). A plan dialog keeps the spend ceiling the user typed and the "don't ask
 * again" tick in its own state; if the next ask reused the mounted dialog, the next plan would start with the last one's input
 * and the focus on the last one's "run" button. React keeps state per element position and key, so what is checked here is the
 * key: the queue names each ask, the host keys the dialog on that name, and the plan body is keyed on its plan.
 * There is no DOM in this repo's tests; the keys are read where the elements are made (a recording JSX runtime).
 */

const hold = (): ClassicHold => ({
  runId: "run_1", requestId: "req-1", attemptId: "att_1", state: "unknown", stage: "settled", reconcilable: true, reasonCode: "NETWORK_FAILED", reason: null,
  surface: "generate", intentKey: "gi-aaaa", sessionId: null, prompt: "p", provider: "oauth", model: "gpt-6-luna", createdAt: 10, supersedes: null,
});

test("every ask has an id of its own, the same while it is on screen, and none while nothing is", async () => {
  const detach = attachConfirmHost();
  try {
    assert.equal(currentConfirmId(), 0);
    const first = askConfirm(anewDialogModel([hold()], "a"));
    const second = askConfirm(anewDialogModel([hold()], "a"));
    const firstId = currentConfirmId();
    assert.ok(firstId > 0);
    assert.equal(currentConfirmId(), firstId, "stable while it is on screen");
    settleConfirm(false);
    await first;
    assert.ok(currentConfirmId() > firstId, "the next ask is another dialog, even with an equal model");
    settleConfirm(false);
    await second;
    assert.equal(currentConfirmId(), 0);
  } finally { detach(); }
});

test("two plan asks queued back to back reach the host one after the other, each with its own id", async () => {
  const detach = attachConfirmHost();
  try {
    const model = planDialogModel(subscriptionOnly(), { labelOf });
    const one = askPlanConfirm(model);
    const two = askPlanConfirm(model);
    const ids = [currentConfirmId()];
    settleConfirm(true, { spendCap: null, dontAsk: true });
    assert.deepEqual(await one, { spendCap: null, dontAsk: true });
    ids.push(currentConfirmId());
    settleConfirm(false);
    assert.equal(await two, null, "the second answer is its own, not the first one's tick");
    assert.notEqual(ids[0], ids[1]);
  } finally { detach(); }
});

interface Seen { name: string; key: string | null }
interface Harness {
  host(model: unknown, askId: number): { html: string; seen: Seen[] };
  dialog(model: unknown, withHolds: boolean): { html: string; seen: Seen[] };
}

const root = fileURLToPath(new URL("../", import.meta.url));

/** Records the key of every element made for the two components under test, and lets the test choose what the host's hook says. */
const recorder: Plugin = { name: "key-recorder", setup(b) {
  b.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: "jsx", namespace: "recorder" }));
  b.onResolve({ filter: /\/useConfirmDialog$/ }, () => ({ path: "hook", namespace: "recorder" }));
  b.onLoad({ filter: /^jsx$/, namespace: "recorder" }, () => ({ loader: "js", resolveDir: root, contents: `
    import * as real from ${JSON.stringify(`${root}ui/node_modules/react/jsx-runtime.js`)};
    const WATCHED = new Set(["RunPlanDialog", "PlanContent"]);
    globalThis.__seen = [];
    const note = (type, key) => { if (typeof type === "function" && WATCHED.has(type.name)) globalThis.__seen.push({ name: type.name, key: key === undefined ? null : String(key) }); };
    export const Fragment = real.Fragment;
    export const jsx = (type, props, key) => { note(type, key); return real.jsx(type, props, key); };
    export const jsxs = (type, props, key) => { note(type, key); return real.jsxs(type, props, key); };` }));
  b.onLoad({ filter: /^hook$/, namespace: "recorder" }, () => ({ loader: "js", resolveDir: root, contents: `
    export function useConfirmDialog() { return globalThis.__confirmHook; }` }));
} };

async function harness(): Promise<Harness> {
  const mod = await loadUiModule<{ host(model: unknown, askId: number): string; dialog(model: unknown, withHolds: boolean): string }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { ConfirmHost } from "./ui/src/components/run-plan/ConfirmHost.tsx";
    import { RunPlanDialog } from "./ui/src/components/run-plan/RunPlanDialog.tsx";
    export const host = (model, askId) => { globalThis.__confirmHook = { model, askId, settle() {} }; globalThis.__seen = []; return renderToStaticMarkup(createElement(ConfirmHost)); };
    export const dialog = (model, withHolds) => { globalThis.__seen = []; return renderToStaticMarkup(createElement(RunPlanDialog, { model, onSettle() {}, onOpenHolds: withHolds ? () => {} : undefined })); };`, [recorder]);
  const seen = (): Seen[] => (globalThis as unknown as { __seen: Seen[] }).__seen.slice();
  return {
    host: (model, askId) => ({ html: mod.host(model, askId), seen: seen() }),
    dialog: (model, withHolds) => ({ html: mod.dialog(model, withHolds), seen: seen() }),
  };
}

const planOne = (): PlanDialogModel => planDialogModel(subscriptionOnly(), { labelOf });

test("the host keys each ask's dialog on the ask's id, so the next ask starts from nothing", async () => {
  const view = await harness();
  const keys = [1, 2].map((askId) => view.host(planOne(), askId).seen.find((entry) => entry.name === "RunPlanDialog")?.key);
  assert.deepEqual(keys, ["1", "2"]);
  assert.equal(view.host(null, 0).seen.length, 0, "nothing asked, nothing shown");
});

test("the plan body is keyed on its plan, so a different plan in the same dialog does not keep the old input", async () => {
  const view = await harness();
  const a = planOne();
  const b = planDialogModel(withReuse(), { labelOf });
  const other = { ...b, planHash: "fedcba9876543210fedcba9876543210" };
  const keyOf = (model: PlanDialogModel) => view.dialog(model, false).seen.find((entry) => entry.name === "PlanContent")?.key;
  assert.ok(keyOf(a));
  assert.notEqual(keyOf(a), keyOf(other));
});

test("a plan held by a request in doubt offers the way to what needs a check, once the host can open it", async () => {
  const view = await harness();
  const held = planDialogModel(subscriptionOnly(), { labelOf, heldNodeIds: ["n2"] });
  assert.equal(held.blocked, "held");
  assert.doesNotMatch(view.dialog(held, false).html, /<button[^>]*>확인 필요 보기/, "no way to open it, no button");
  assert.match(view.dialog(held, true).html, /확인 필요 보기/);
  assert.match(view.host(held, 1).html, /확인 필요 보기/, "the app's host wires it to the hold sheet");
});
