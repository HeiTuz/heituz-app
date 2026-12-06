import { it } from "node:test";
import assert from "node:assert/strict";
import { followAndCancel } from "../scripts/live-check/matrixCancel.mjs";

function context(outcome: string) {
  const calls: string[] = [], entries: object[] = [];
  let canceled = false;
  const fetchImpl = async (url: string, options?: RequestInit) => {
    calls.push(`${options?.method ?? "GET"} ${url}`);
    if (options?.method === "DELETE") { canceled = true; return Response.json({ cancel: { outcome, settled: true } }); }
    if (url.includes("/api/runs?")) return Response.json({ runs: [{ steps: [{ attempts: [{ state: "succeeded", results: [{ filename: "saved.png" }] }] }] }] });
    const job = { requestId: "one", phase: "render", meta: { upstreamResponsePhase: "render", upstreamHttpStatus: 200 } };
    return Response.json(canceled ? { terminalJobs: [{ ...job, status: "canceled" }] } : { jobs: [job] });
  };
  return { ctx: { origin: "http://127.0.0.1:1", fetchImpl, wait: async () => {}, ledger: { append: async (entry: object) => { entries.push(entry); } } }, calls, entries };
}

it("D11 sends one cancel only after render response and confirms the saved run result", async () => {
  const { ctx, calls, entries } = context("succeeded");
  const result = await followAndCancel(ctx, { id: "D11" }, "one", 2);
  assert.equal(result.terminal, true);
  assert.deepEqual(result.job?.meta.filenames, ["saved.png"]);
  assert.equal(result.job?.meta.canceledDuringResponse, true);
  assert.equal(calls.filter(call => call.startsWith("DELETE")).length, 1);
  assert.equal(calls.filter(call => call.startsWith("POST")).length, 0);
  assert.equal(entries.length, 2);
});

it("D11 unknown cancel stops without retrying cancellation or polling away the unknown", async () => {
  const { ctx, calls } = context("unknown");
  const result = await followAndCancel(ctx, { id: "D11" }, "one", 5);
  assert.equal(result.terminal, false);
  assert.equal(result.error, "cancel-outcome-unknown");
  assert.equal(calls.length, 2);
});
