import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../scripts/live-check/matrixLedger.mjs";
import { fourKDetails, needsFourKReview } from "../scripts/live-check/matrixStages.mjs";

test("Grok first 4k needs a review when the GPT prerequisite caused a skip", () => {
  const ledger = new Ledger("unused", [
    { type: "row", rowId: "A17", phase: "skip", status: "skipped-condition" },
    { type: "row", rowId: "B19", phase: "result", job: { meta: { echo: { render: { usage: { cost_in_usd_ticks: 100 } } } } } },
    { type: "row", rowId: "B21", phase: "result", job: { meta: { echo: { render: { usage: { cost_in_usd_ticks: 400 } } } } } },
  ]);
  assert.equal(needsFourKReview(ledger), true);
  assert.equal(fourKDetails(ledger).fourKRow, "B21");
  assert.equal(fourKDetails(ledger).baselineRow, "B19");
  assert.equal(fourKDetails(ledger).renderCostRatio, 4);
  ledger.apply({ type: "checkpoint", name: "4k", decision: "continue" });
  assert.equal(needsFourKReview(ledger), false);
});

test("a skipped 4k row is not a charge checkpoint", () => {
  const ledger = new Ledger("unused", [{ type: "row", rowId: "A17", phase: "skip" }, { type: "row", rowId: "B21", phase: "skip" }]);
  assert.equal(needsFourKReview(ledger), false);
});
