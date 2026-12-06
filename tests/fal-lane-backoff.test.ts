import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../config.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { collectFalResult, type FalSettings } from "../lib/fal/collect.ts";
import type { FalReceipt, FalReceiptPatch, FalReceiptStore } from "../lib/fal/receipt.ts";
import { FalHttpError, type FalLookupPort, type FalRef } from "../lib/fal/types.ts";

/** The look-up's wait between failed GETs: backoff, Retry-After and its cap. The credit lane (KIE) runs this collector too. */

const REQUEST_ID = "0b0b0b0b-1111-4222-8333-444444444444";
const REF: FalRef = { endpointId: "fal-ai/nano-banana-2", requestId: REQUEST_ID,
  statusUrl: `https://queue.fal.run/fal-ai/nano-banana-2/requests/${REQUEST_ID}/status`,
  responseUrl: `https://queue.fal.run/fal-ai/nano-banana-2/requests/${REQUEST_ID}`,
  cancelUrl: `https://queue.fal.run/fal-ai/nano-banana-2/requests/${REQUEST_ID}/cancel`, urlsDerived: false } as FalRef;

/** An HTTP error that carries the Retry-After the answer had, in ms, as a port puts it on its error. */
class RetryAfterError extends FalHttpError {
  constructor(status: number, readonly retryAfterMs: number) { super(status, "status", ""); }
}

function memoryReceipts(): FalReceiptStore & { rows: Map<string, FalReceipt> } {
  const rows = new Map<string, FalReceipt>();
  return { rows,
    read: (id) => rows.get(id) ?? null,
    reserve: (receipt) => { if (rows.has(receipt.attemptId)) return false; rows.set(receipt.attemptId, receipt); return true; },
    update: (id, patch: FalReceiptPatch) => { const row = rows.get(id); if (!row) return null; Object.assign(row, patch); return row; },
    list: () => [...rows.values()], countChargeableFailures: () => 0 };
}

function receiptFor(attemptId: string): FalReceipt {
  return { schema: "imggen2.fal-receipt/1", attemptId, jobRequestId: "job", modelId: "nano-banana-2", endpointId: REF.endpointId, fingerprint: "fp", submittedAt: 1,
    ownerPid: 1, lifecycleSeconds: 3600, context: { sessionId: null, clientNodeId: null, parentNodeId: null, refsCount: 0, elementRevisions: null }, status: "accepted" };
}

async function collectWith(statuses: Array<unknown>, settings: Partial<FalSettings>) {
  const png = await tinyPng();
  const receipts = memoryReceipts();
  receipts.rows.set("a1", receiptFor("a1"));
  let asked = 0;
  const port: FalLookupPort = {
    status: async () => {
      const next = statuses[asked++];
      if (next instanceof Error) throw next;
      return { state: "COMPLETED" } as never;
    },
    result: async () => ({ images: [{ url: "https://v3.fal.media/files/x.png" }], billableUnits: null }),
    download: async () => ({ bytes: new Uint8Array(png), contentType: "image/png" }),
  };
  // A clock the test owns: a wait is recorded and returns at once.
  const waits: number[] = [];
  const base: FalSettings = { pollInitialMs: 1, pollMaxMs: 1, lookupAttempts: 5, lookupRetryDelayMs: 250, expiryGraceMs: 0, recordRetentionMs: 1e12, now: () => 2,
    sleep: async (ms: number) => { waits.push(ms); }, ...settings } as FalSettings;
  const run = () => collectFalResult({ port, receipts, settings: base, attemptId: "a1", ref: REF, signal: new AbortController().signal }, { keep: async () => {} });
  return { run, waits, asked: () => asked };
}

test("a 429 with Retry-After is waited out as told, before the poll is tried again", async () => {
  const { run, waits } = await collectWith([new RetryAfterError(429, 7_000)], {});
  assert.ok((await run()).b64);
  assert.deepEqual(waits, [7_000]);
});

test("a Retry-After beyond the cap is cut to the cap, and one shorter than the backoff does not shorten it", async () => {
  const long = await collectWith([new RetryAfterError(429, 10 * 60_000)], {});
  await long.run();
  assert.deepEqual(long.waits, [config.fal.retryAfterMaxMs]);
  const short = await collectWith([new FalHttpError(503, "status"), new RetryAfterError(429, 10)], {});
  await short.run();
  assert.deepEqual(short.waits, [250, 500], "the second wait is the doubled backoff, not the 10 ms asked for");
});

test("a failing GET backs off exponentially up to the cap, and is parked as a look-up failure when the tries run out", async () => {
  const doubling = await collectWith([new FalHttpError(503, "status"), new FalHttpError(503, "status"), new FalHttpError(502, "status")], {});
  await doubling.run();
  assert.deepEqual(doubling.waits, [250, 500, 1000]);
  const capped = await collectWith([new FalHttpError(503, "status"), new FalHttpError(503, "status"), new FalHttpError(503, "status")], { lookupRetryMaxMs: 400 });
  await capped.run();
  assert.deepEqual(capped.waits, [250, 400, 400]);
  const spent = await collectWith(Array.from({ length: 5 }, () => new FalHttpError(503, "status")), { lookupAttempts: 3 });
  await assert.rejects(spent.run(), (error: unknown) => (error as { code?: string }).code === "FAL_LOOKUP_UNAVAILABLE");
  assert.equal(spent.asked(), 3);
  assert.deepEqual(spent.waits, [250, 500], "no wait after the last try");
});

test("with the delay at 0 (the test mode of the runtime) nothing waits, Retry-After included", async () => {
  const { run, waits } = await collectWith([new RetryAfterError(429, 5_000)], { lookupRetryDelayMs: 0 });
  await run();
  assert.deepEqual(waits, []);
});
