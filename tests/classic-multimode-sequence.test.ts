import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { readdir } from "node:fs/promises";
import sharp from "sharp";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, responsesSse } from "./_executionRouteHarness.ts";

/**
 * Multimode through the ledger when the sequence does not arrive whole (P4c). One request is one run with one attempt; the
 * images that arrived are stored as they arrive (progressive publication) and stay the result when the stream ends badly.
 * What the ledger says about the rest depends on what the provider said: a refusal is a definite end of the sequence, a stream
 * that is cut is not known.
 */
if (executionTestProcess(import.meta.url)) describe("multimode sequences that end early", () => {
  let harness: Awaited<ReturnType<typeof openRouteHarness>>;
  let a: string;
  let b: string;
  before(async () => {
    harness = await openRouteHarness();
    a = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } }).png().toBuffer()).toString("base64");
    b = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#cc6600" } }).png().toBuffer()).toString("base64");
  });
  after(async () => { await harness?.close(); });

  const imageFrame = (b64: string, text: string) => ({ type: "response.output_item.done", item: { type: "image_generation_call", result: b64, revised_prompt: text } });
  const body = (prompt: string) => ({ provider: "api", prompt, maxImages: 2, async: true, model: "gpt-5.4", quality: "low", size: "1024x1024", moderation: "low", mode: "direct" });

  it("a stream cut after the first image keeps it: partial done, one stored file, the run succeeded with the note", async () => {
    await harness.run("multimode", {
      context: { apiKey: "sk-fixture-seq" },
      upstream: () => new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(imageFrame(a, "A"))}\n\n`));
        setTimeout(() => controller.error(new TypeError("terminated")), 20);
      } }), { headers: { "content-type": "text/event-stream" } }),
    }, async (fixture) => {
      const response = await fixture.post(body("early end"));
      assert.equal(response.status, 202);
      const terminal = await fixture.waitTerminal();
      await fixture.waitSettled();
      assert.equal(terminal.event, "done");
      assert.equal(terminal.data.partial, true);
      assert.equal(terminal.data.returned, 1);
      assert.equal(terminal.data.requested, 2);
      assert.equal(fixture.events.filter((entry) => entry.event === "image").length, 1);
      assert.equal((await readdir(fixture.generatedDir)).filter((name) => name.endsWith(".png")).length, 1);
      assert.equal(fixture.calls.length, 1);
      const { buildRunView } = await import("../lib/engine/runView.ts");
      const { getRunCore } = await import("../lib/engine/service.ts");
      const row = getRunCore().db.prepare("SELECT id FROM runs WHERE request_id = ?").get(fixture.requestId) as { id: string };
      const view = buildRunView(getRunCore().db, row.id)!;
      assert.equal(view.state, "succeeded");
      assert.equal(view.steps.length, 1);
      assert.equal(view.steps[0]!.attempts.length, 1);
    });
  });

  it("the whole sequence is one attempt; the same request again answers from the ledger and sends nothing", async () => {
    await harness.run("multimode", {
      context: { apiKey: "sk-fixture-seq" },
      upstream: () => responsesSse([imageFrame(a, "A"), imageFrame(b, "B"), { type: "response.completed", response: { usage: { total_tokens: 3 } } }]),
    }, async (fixture) => {
      const payload = body("whole sequence");
      assert.equal((await fixture.post(payload)).status, 202);
      const terminal = await fixture.waitTerminal();
      await fixture.waitSettled();
      assert.equal(terminal.event, "done");
      assert.equal(terminal.data.returned, 2);
      const calls = fixture.calls.length;
      const files = (await readdir(fixture.generatedDir)).filter((name) => name.endsWith(".png"));
      assert.equal(files.length, 2);
      // The route harness pins one request id per run; the same id again is the same request.
      const again = await fixture.post(payload);
      assert.equal(again.status, 200);
      const replay = await again.json();
      assert.equal(replay.deduplicated, true);
      assert.equal(fixture.calls.length, calls, "no second provider call");
      assert.deepEqual((await readdir(fixture.generatedDir)).filter((name) => name.endsWith(".png")).sort(), files.sort());
    });
  });

  it("a stream that is cut before any image is in doubt: unknown, no retry, the same request sends nothing", async () => {
    await harness.run("multimode", {
      context: { apiKey: "sk-fixture-seq" },
      upstream: () => new Response(new ReadableStream({ start(controller) { controller.error(new TypeError("terminated")); } }), { headers: { "content-type": "text/event-stream" } }),
    }, async (fixture) => {
      const payload = body("cut stream");
      assert.equal((await fixture.post(payload)).status, 202);
      const terminal = await fixture.waitTerminal();
      await fixture.waitSettled();
      assert.equal(terminal.event, "error");
      assert.equal(terminal.data.outcome, "unknown");
      assert.match(String(terminal.data.attemptId), /^att_/);
      const calls = fixture.calls.length;
      const again = await fixture.post(payload);
      assert.equal(again.status, 200);
      assert.equal((await again.json()).state, "unknown");
      assert.equal(fixture.calls.length, calls);
    });
  });
});
