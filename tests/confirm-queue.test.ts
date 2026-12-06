import assert from "node:assert/strict";
import { test } from "node:test";
import { anewDialogModel, planDialogModel, type ConfirmDialogModel } from "../ui/src/lib/runPlanDialogModel.ts";
import { askConfirm, askPlanConfirm, attachConfirmHost, currentConfirm, settleConfirm } from "../ui/src/lib/confirmQueue.ts";
import type { ClassicHold } from "../ui/src/lib/classicHold.ts";
import { labelOf, subscriptionOnly } from "./fixtures/run-plan-dialog-plans.ts";

/**
 * The app's own confirmation (P5b S1): a Promise-based ask that a store action can await, a host that shows one dialog at a
 * time, and a refusal as the default whenever nobody is there to answer. Nothing here sends a request.
 */

const promptOf = (model: ConfirmDialogModel | null): string | undefined => (model?.variant === "anew" ? model.prompt : undefined);

const hold = (over: Partial<ClassicHold> = {}): ClassicHold => ({
  runId: "run_1", requestId: "req-1", attemptId: "att_1", state: "unknown", stage: "settled", reconcilable: true, reasonCode: "NETWORK_FAILED", reason: null,
  surface: "generate", intentKey: "gi-aaaa", sessionId: null, prompt: "a harbour at dawn", provider: "oauth", model: "gpt-6-luna", createdAt: 10, supersedes: null, ...over,
});

test("the anew model names the attempts and counts exactly them", () => {
  const model = anewDialogModel([hold(), hold({ attemptId: "att_2", requestId: "req-1.1", createdAt: 20, model: "gpt-6-terra" })], "a harbour at dawn");
  assert.equal(model.variant, "anew");
  assert.deepEqual(model.attemptIds, ["att_1", "att_2"]);
  assert.equal(model.count, 2);
  assert.equal(model.count, model.attemptIds.length);
  assert.equal(model.model, "gpt-6-terra", "the newest attempt is the one described");
  assert.equal(model.createdAt, 20);
  assert.equal(anewDialogModel([hold()], "x".repeat(500)).prompt.length, 200, "a long prompt is clipped for the dialog");
});

test("without a host the answer is no, and nothing is left waiting", async () => {
  assert.equal(await askConfirm(anewDialogModel([hold()], "p")), false);
  assert.equal(currentConfirm(), null);
});

test("a host shows one ask at a time; settling answers it and brings the next", async () => {
  const detach = attachConfirmHost();
  try {
    const first = askConfirm(anewDialogModel([hold()], "first"));
    const second = askConfirm(anewDialogModel([hold({ attemptId: "att_2" })], "second"));
    assert.equal(promptOf(currentConfirm()), "first");
    settleConfirm(true);
    assert.equal(await first, true);
    assert.equal(promptOf(currentConfirm()), "second", "the second ask waits for the first answer");
    settleConfirm(false);
    assert.equal(await second, false);
    assert.equal(currentConfirm(), null);
    settleConfirm(true); // nothing to answer: no effect
    assert.equal(currentConfirm(), null);
  } finally { detach(); }
});

test("when the last host goes away every waiting ask is refused", async () => {
  const detach = attachConfirmHost();
  const open = askConfirm(anewDialogModel([hold()], "open"));
  const queued = askConfirm(anewDialogModel([hold({ attemptId: "att_2" })], "queued"));
  detach();
  assert.equal(await open, false);
  assert.equal(await queued, false);
  assert.equal(currentConfirm(), null);
});

test("a second host keeps the asks alive until it is gone too", async () => {
  const a = attachConfirmHost();
  const b = attachConfirmHost();
  const open = askConfirm(anewDialogModel([hold()], "open"));
  a();
  assert.equal(promptOf(currentConfirm()), "open");
  b();
  assert.equal(await open, false);
});

test("a plan ask answers with what the user set in the dialog, or with null for no", async () => {
  const plan = planDialogModel(subscriptionOnly(), { labelOf });
  assert.equal(await askPlanConfirm(plan), null, "without a host the answer is no");
  const detach = attachConfirmHost();
  try {
    const yes = askPlanConfirm(plan);
    assert.equal(currentConfirm()?.variant, "plan");
    settleConfirm(true, { spendCap: null, dontAsk: true });
    assert.deepEqual(await yes, { spendCap: null, dontAsk: true });
    const no = askPlanConfirm(plan);
    settleConfirm(false);
    assert.equal(await no, null);
    const odd = askPlanConfirm(plan);
    settleConfirm(true);
    assert.equal(await odd, null, "a yes with nothing set in it is not taken for a yes");
  } finally { detach(); }
});
