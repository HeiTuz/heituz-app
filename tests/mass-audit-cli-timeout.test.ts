import assert from "node:assert/strict";
import { test } from "node:test";
import nodeCmd from "../bin/commands/node.ts";

test("node SSE timeout reports an unknown ledger outcome even after an image frame", async (t) => {
  const base = "http://127.0.0.1:31999";
  const previousExit = process.exitCode, signals = ["SIGINT", "SIGTERM"] as const;
  const listeners = signals.map((signal) => process.listeners(signal));
  let stdout = "", requestId = "", streamSignal: AbortSignal | null = null;
  let opened = () => {};
  const ready = new Promise<void>((resolve) => { opened = resolve; });
  t.after(() => {
    process.exitCode = previousExit;
    for (const [index, signal] of signals.entries())
      for (const listener of process.listeners(signal))
        if (!listeners[index]?.includes(listener)) process.removeListener(signal, listener);
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(process.stdout, "write", (chunk: string | Uint8Array) => { stdout += String(chunk); return true; });
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const target = new URL(String(url));
    assert.equal(target.origin, base);
    if (target.pathname === "/api/health") return Response.json({ app: "imggen2", ok: true });
    if (target.pathname === `/api/runs/${requestId}`) return Response.json({ requestId, runId: "fixture-run", state: "running", steps: [] });
    assert.equal(target.pathname, "/api/node/generate");
    requestId = JSON.parse(String(init?.body)).requestId;
    streamSignal = init?.signal ?? null;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: image\ndata: {"filename":"fixture.png"}\n\n'));
        const lateDone = setTimeout(() => {
          controller.enqueue(new TextEncoder().encode('event: done\ndata: {"nodeId":"fixture-node"}\n\n'));
          controller.close();
        }, 1250);
        streamSignal?.addEventListener("abort", () => { clearTimeout(lateDone); controller.error(streamSignal?.reason); }, { once: true });
        opened();
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });
  const result = nodeCmd(["generate", "fixture", "--new", "--timeout", "1", "--json", "--server", base])
    .catch((error: unknown) => { if (typeof error !== "symbol") throw error; });
  await ready;
  t.mock.timers.tick(1000);
  t.mock.timers.tick(250);
  await result;
  assert.equal(process.exitCode, 9, stdout);
  assert.equal(streamSignal?.aborted, true);
  const response = JSON.parse(stdout);
  assert.equal(response.ok, false); assert.equal(response.code, "OUTCOME_UNKNOWN");
  assert.equal(response.requestId, requestId);
  assert.deepEqual(signals.map((signal) => process.listeners(signal)), listeners);
});
