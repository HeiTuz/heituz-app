import assert from "node:assert/strict";
import { test } from "node:test";
import { retryPlanOf } from "../ui/src/lib/batchRetry.ts";
import type { BatchCell } from "../ui/src/store/storeDomainTypes.ts";

const cell = (slot: number, state: BatchCell["state"], reasonCode?: string | null): BatchCell => ({
  slot, state, reasonCode: reasonCode ?? null, reason: reasonCode ?? null,
});

test("retryPlanOf includes retryable failures and groups non-retryable by kind in fixed order", () => {
  const cells: BatchCell[] = [
    cell(0, "done"),
    cell(1, "failed", "GROK_RATE_LIMITED"),   // busy, retryable
    cell(2, "done"),
    cell(3, "failed", "OAUTH_RATE_LIMITED"),  // busy, retryable
    cell(4, "failed", "MODERATION_REFUSED"),  // refused, not retryable
    cell(5, "canceled"),                      // canceled, retryable
    cell(6, "doubt"),                         // doubt, not retryable
    cell(7, "done"),
  ];
  const plan = retryPlanOf(cells);
  assert.deepEqual(plan.slots, [1, 3, 5], "retryable slots ascending: busy ones + canceled");
  assert.deepEqual(plan.excluded, [
    { kind: "refused", next: "edit-prompt", count: 1 },
    { kind: "doubt", next: "check-result", count: 1 },
  ], "excluded grouped by kind in fixed order");
});

test("retryPlanOf skips done and working cells entirely", () => {
  const cells: BatchCell[] = [
    cell(0, "done"), cell(1, "working"), cell(2, "failed", "UPSTREAM_5XX"),
  ];
  const plan = retryPlanOf(cells);
  assert.deepEqual(plan.slots, [2]);
  assert.deepEqual(plan.excluded, []);
});

test("retryPlanOf treats skipped cells by their reason code", () => {
  const cells: BatchCell[] = [
    cell(0, "skipped", "UPSTREAM_FAILED"),     // other, retryable
    cell(1, "skipped", "UPSTREAM_UNKNOWN"),    // doubt, not retryable
  ];
  const plan = retryPlanOf(cells);
  assert.deepEqual(plan.slots, [0]);
  assert.deepEqual(plan.excluded, [{ kind: "doubt", next: "check-result", count: 1 }]);
});

test("retryPlanOf returns empty plan for undefined or all-done cells", () => {
  assert.deepEqual(retryPlanOf(undefined), { slots: [], excluded: [] });
  assert.deepEqual(retryPlanOf([cell(0, "done"), cell(1, "done")]), { slots: [], excluded: [] });
});

test("an excluded input error says to fix the input, not to try again", () => {
  const plan = retryPlanOf([cell(0, "failed", "REF_TOO_LARGE"), cell(1, "failed", "OAUTH_RATE_LIMITED")]);
  assert.deepEqual(plan.slots, [1]);
  assert.deepEqual(plan.excluded, [{ kind: "other", next: "fix-input", count: 1 }]);
});
