import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { submitAsyncJobWithCapacityRetry } from "../ui/src/lib/asyncJobSubmit.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("capacity failure sends once; a separate explicit action uses a new request ID", async () => {
  const requests: Array<{ requestId: string; signal: AbortSignal }> = [];
  globalThis.fetch = async (_url, init) => {
    requests.push({ requestId: JSON.parse(init?.body as string).requestId, signal: init?.signal as AbortSignal });
    return requests.length === 1
      ? Response.json({ error: "too many", code: "TOO_MANY_JOBS" }, { status: 429, headers: { "Retry-After": "0.001" } })
      : Response.json({ async: true }, { status: 202 });
  };
  const action = (requestId: string) => submitAsyncJobWithCapacityRetry({
    url: "/api/generate", payload: { prompt: "fixture" }, requestId,
    signal: new AbortController().signal,
    parseError: res => Object.assign(new Error(`failed ${res.status}`), { status: res.status }),
  });
  await assert.rejects(action("first-user-action"), { status: 429 });
  assert.equal(requests.length, 1);
  await action("second-user-action");
  assert.deepEqual(requests.map(request => request.requestId), ["first-user-action", "second-user-action"]);
  assert.ok(requests.every(request => request.signal instanceof AbortSignal));
});

test("a canceled action sends no request", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({}); };
  const controller = new AbortController(); controller.abort();
  await assert.rejects(submitAsyncJobWithCapacityRetry({
    url: "/api/generate", payload: {}, requestId: "canceled", signal: controller.signal,
    parseError: () => new Error("unexpected"),
  }), { name: "AbortError" });
  assert.equal(calls, 0);
});
