/**
 * S10b: one request with `n: k` for k images of the same prompt (imageLane.batchN) through the real classic route
 * (lib/engine/classic/batchAttempts.ts, runAttempts.ts) on the GPT account lane in Direct mode and on the Grok API lane.
 * Every count is taken at the fake upstream; the ledger is read from the harness's database.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import sharp from "sharp";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteCase, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";

const GPT = { provider: "oauth", prompt: "a harbour at dusk", quality: "low", size: "1024x1024", moderation: "low",
  mode: "direct", model: "gpt-6-luna", format: "png", webSearchEnabled: false, sizeNudge: false };
const GROK = { provider: "grok-api", prompt: "a harbour at dusk", model: "grok-imagine-image", webSearchEnabled: false };
const ARTIFACT = (index: number) => `https://fixture.invalid/batch-${index}.png`;

const jsonAnswer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** An answer whose body breaks after the headers: what a dropped connection looks like to the reader. */
const droppedAnswer = () => new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.error(new TypeError("terminated")); } }),
  { status: 200, headers: { "content-type": "application/json" } });
const plan = () => Response.json({ choices: [{ message: { tool_calls: [{ type: "function", function: { name: "generate_image", arguments: JSON.stringify({ prompt: "planned" }) } }] } }] });

if (executionTestProcess(import.meta.url)) describe("batchN: one request for k images of the same prompt", { concurrency: false }, () => {
  let harness: RouteHarness;
  let chatgpt: typeof import("../lib/chatgptAuth.ts");
  let codex: typeof import("../lib/codexBackend/index.ts");
  let db: typeof import("../lib/db.ts");
  let ledger: typeof import("../lib/engine/ledger.ts");
  let batches: typeof import("../lib/engine/ledgerBatch.ts");
  let detached: typeof import("../lib/detachedTransport.ts");
  let pngs: string[];
  let job = 0;
  before(async () => {
    harness = await openRouteHarness();
    chatgpt = await import("../lib/chatgptAuth.ts");
    codex = await import("../lib/codexBackend/index.ts");
    db = await import("../lib/db.ts");
    ledger = await import("../lib/engine/ledger.ts");
    batches = await import("../lib/engine/ledgerBatch.ts");
    detached = await import("../lib/detachedTransport.ts");
    pngs = await Promise.all(["#2367ab", "#ab6723", "#23ab67", "#6723ab"].map(async (background) =>
      (await sharp({ create: { width: 8, height: 8, channels: 3, background } }).png().toBuffer()).toString("base64")));
  });
  after(async () => { await harness?.close(); });
  beforeEach(() => {
    codex.setCodexSessionStoreForTests(null);
    writeFileSync(chatgpt.chatgptAuthFilePath(), JSON.stringify({
      auth_mode: "chatgpt", tokens: { access_token: "fixture-token", refresh_token: "fixture-refresh", account_id: "acct-batch" } }), { mode: 0o600 });
  });

  const lane = (fixture: RouteCase, batchN: boolean) => {
    fixture.ctx.config = { ...fixture.ctx.config, imageLane: { grokB64: false, outputCompression: false, maskField: "guide", partialImages: 0, batchN } };
  };
  const gptRun = (batchN: boolean, upstream: (call: UpstreamCall) => Response | Promise<Response>, body: (f: RouteCase) => Promise<void>) =>
    harness.run("classic", { context: { oauthTransport: "native" }, upstream }, async (f) => { lane(f, batchN); await body(f); });
  const grokRun = (batchN: boolean, upstream: (call: UpstreamCall) => Response | Promise<Response>, body: (f: RouteCase) => Promise<void>) =>
    harness.run("classic", { context: { xaiApiKey: "xai-batch-fixture" }, upstream }, async (f) => { lane(f, batchN); await body(f); });

  const generate = async (f: RouteCase, request: Record<string, unknown>) => {
    const requestId = `batch-job-${++job}`;
    const response = await f.postTo("/api/generate", { ...request, requestId });
    await f.waitSettled();
    return { requestId, status: response.status, body: await response.json() as Record<string, any> };
  };
  const attemptsOf = (requestId: string) => {
    const handle = db.getDb();
    return ledger.listAttempts(handle, { runId: ledger.getRunByJobRequestId(handle, requestId)!.id });
  };
  const statesOf = (requestId: string) => attemptsOf(requestId).map((attempt) => attempt.status);
  const imagePosts = (f: RouteCase) => f.calls.filter((call) => call.method === "POST" && /\/images\/(generations|edits)$/.test(call.url));
  const wire = (call: UpstreamCall) => JSON.parse(call.body) as Record<string, any>;

  describe("GPT account, Direct mode", () => {
    const answer = (images: number, usage: Record<string, number> = { total_tokens: 30 }) =>
      jsonAnswer({ data: pngs.slice(0, images).map((b64_json) => ({ b64_json })), usage });

    it("k = 3: one POST with n: 3, three images stored, three succeeded attempts linked as one batch, the request's usage counted once", async () => {
      await gptRun(true, () => answer(3), async (f) => {
        const result = await generate(f, { ...GPT, n: 3 });
        assert.equal(result.status, 200);
        assert.equal(imagePosts(f).length, 1);
        assert.match(imagePosts(f)[0]!.url, /\/images\/generations$/);
        assert.equal(wire(imagePosts(f)[0]!).n, 3);
        assert.equal(result.body.images.length, 3);
        assert.deepEqual(result.body.usage, { total_tokens: 30 });
        assert.equal(result.body.partial, undefined);
        assert.deepEqual(statesOf(result.requestId), ["succeeded", "succeeded", "succeeded"]);
        const batch = batches.batchOfAttempt(db.getDb(), attemptsOf(result.requestId)[0]!.id);
        assert.equal(batch?.size, 3);
        assert.deepEqual(batch?.attemptIds, attemptsOf(result.requestId).map((attempt) => attempt.id));
        assert.equal(new Set(attemptsOf(result.requestId).map((attempt) => attempt.resultSha256)).size, 3, "each attempt has its own image");
      });
    });

    it("only two of three images come back: two succeeded, one failed with BATCH_SHORT, and the answer says it is partial", async () => {
      await gptRun(true, () => answer(2), async (f) => {
        const result = await generate(f, { ...GPT, n: 3 });
        assert.equal(result.status, 200);
        assert.equal(imagePosts(f).length, 1);
        assert.equal(result.body.images.length, 2);
        assert.equal(result.body.partial, true);
        assert.deepEqual(statesOf(result.requestId), ["succeeded", "succeeded", "failed"]);
        assert.equal(attemptsOf(result.requestId)[2]!.reasonCode, batches.BATCH_SHORT_CODE);
        assert.equal(result.body.unresolved[0].code, batches.BATCH_SHORT_CODE);
      });
    });

    it("a dropped connection after the request was sent: all three attempts are unknown, one POST, nothing resent", async () => {
      await gptRun(true, () => droppedAnswer(), async (f) => {
        const result = await generate(f, { ...GPT, n: 3 });
        assert.notEqual(result.status, 200);
        assert.equal(imagePosts(f).length, 1);
        assert.deepEqual(statesOf(result.requestId), ["unknown", "unknown", "unknown"]);
      });
    });

    it("a 400 refusal: all three attempts fail, one POST", async () => {
      await gptRun(true, () => jsonAnswer({ error: { message: "n must be between 1 and 4", type: "invalid_request_error", code: "invalid_value", param: "n" } }, 400), async (f) => {
        const result = await generate(f, { ...GPT, n: 3 });
        assert.equal(result.status, 400);
        assert.equal(imagePosts(f).length, 1);
        assert.deepEqual(statesOf(result.requestId), ["failed", "failed", "failed"]);
      });
    });

    it("references go to the edits form with n", async () => {
      await gptRun(true, () => answer(3), async (f) => {
        const result = await generate(f, { ...GPT, n: 3, references: [`data:image/png;base64,${pngs[3]}`] });
        assert.equal(result.status, 200);
        assert.equal(imagePosts(f).length, 1);
        assert.match(imagePosts(f)[0]!.url, /\/images\/edits$/);
        assert.equal(wire(imagePosts(f)[0]!).n, 3);
        assert.deepEqual(statesOf(result.requestId), ["succeeded", "succeeded", "succeeded"]);
      });
    });

    it("the switch off, one image, and more than ten images keep one request per image", async () => {
      await gptRun(false, () => answer(1), async (f) => {
        const result = await generate(f, { ...GPT, n: 3 });
        assert.equal(imagePosts(f).length, 3);
        assert.ok(imagePosts(f).every((call) => wire(call).n === 1));
        assert.equal(batches.batchOfAttempt(db.getDb(), attemptsOf(result.requestId)[0]!.id), null);
      });
      await gptRun(true, () => answer(1), async (f) => {
        await generate(f, { ...GPT, n: 1 });
        assert.equal(imagePosts(f).length, 1);
        assert.equal(wire(imagePosts(f)[0]!).n, 1);
      });
      await gptRun(true, () => answer(1), async (f) => {
        const result = await generate(f, { ...GPT, n: 11 });
        assert.equal(imagePosts(f).length, 11);
        assert.equal(batches.batchOfAttempt(db.getDb(), attemptsOf(result.requestId)[0]!.id), null);
      });
    });

    it("a cancel while the one request is in flight: the caller is told canceled at once, the request is still received, all three attempts succeed marked as arriving after the cancel, one POST", async () => {
      let entered!: () => void;
      const started = new Promise<void>((resolve) => { entered = resolve; });
      let open!: (response: Response) => void;
      const wire = new Promise<Response>((resolve) => { open = resolve; });
      await gptRun(true, () => { entered(); return wire; }, async (f) => {
        const post = f.trackWork(f.post({ ...GPT, n: 3, async: true }));
        try {
          await started;
          f.cancel();
          assert.equal((await post).status, 202);
          const terminal = await f.waitTerminal();
          assert.equal(terminal.event, "error");
          assert.equal(f.calls[0]!.signal!.aborted, false, "the cancel did not reach the wire");
          assert.equal(detached.activeTailCount(), 1);
          open(answer(3));
          await detached.settleTails();
          await f.waitSettled();
          assert.equal(imagePosts(f).length, 1);
          assert.deepEqual(statesOf(f.requestId), ["succeeded", "succeeded", "succeeded"]);
          assert.deepEqual(attemptsOf(f.requestId).map((attempt) => attempt.reasonCode), ["CANCEL_AFTER_RESULT", "CANCEL_AFTER_RESULT", "CANCEL_AFTER_RESULT"]);
          assert.equal(f.events.some((entry) => entry.event === "image" || entry.event === "done"), false);
        } finally { open(answer(3)); await detached.settleTails(); f.cancel(); await Promise.allSettled([post]); await f.waitSettled(); }
      });
    });

    it("a job canceled before the batch starts is not linked: startBatch declines and the attempts start one by one", async () => {
      const { startBatch, wantsBatch } = await import("../lib/engine/classic/batchAttempts.ts");
      const attempts = [{ id: "a" }, { id: "b" }, { id: "c" }] as never;
      const job = (signal: AbortSignal) => ({ ctx: { config: { imageLane: { batchN: true } } }, core: {}, attempts, requestId: "never-registered",
        signal, resuming: false, provider: "oauth", result: { promptMode: "direct" } }) as never;
      assert.equal(wantsBatch(job(new AbortController().signal)), true);
      const canceled = new AbortController();
      canceled.abort();
      assert.equal(await startBatch(job(canceled.signal)), null);
    });
  });

  describe("Grok API lane", () => {
    const upstream = (images: (call: UpstreamCall) => Response, download: (call: UpstreamCall) => Response = () => new Response(Buffer.from(pngs[0]!, "base64"), { headers: { "content-type": "image/png" } })) =>
      (call: UpstreamCall): Response => {
        if (call.method === "GET") return download(call);
        if (call.url.endsWith("/chat/completions")) return plan();
        return images(call);
      };
    const urls = (count: number, usage: Record<string, number> = { cost_in_usd_ticks: 30 }) =>
      jsonAnswer({ data: Array.from({ length: count }, (_, index) => ({ url: ARTIFACT(index) })), usage });

    it("k = 3: one /images POST with n: 3, three downloads, three succeeded, the cost counted once", async () => {
      await grokRun(true, upstream(() => urls(3)), async (f) => {
        const result = await generate(f, { ...GROK, n: 3 });
        assert.equal(result.status, 200);
        assert.equal(imagePosts(f).length, 1);
        assert.equal(wire(imagePosts(f)[0]!).n, 3);
        assert.equal(f.imageTransportCalls.length, 3);
        assert.equal(result.body.images.length, 3);
        assert.deepEqual(result.body.usage, { grok_cost_usd_ticks: 30 });
        assert.deepEqual(statesOf(result.requestId), ["succeeded", "succeeded", "succeeded"]);
        assert.equal(batches.batchOfAttempt(db.getDb(), attemptsOf(result.requestId)[0]!.id)?.size, 3);
      });
    });

    it("with grokB64 on the answer's bytes are used and nothing is downloaded", async () => {
      await grokRun(true, upstream(() => jsonAnswer({ data: pngs.slice(0, 3).map((b64_json) => ({ b64_json })), usage: { cost_in_usd_ticks: 12 } })), async (f) => {
        f.ctx.config = { ...f.ctx.config, imageLane: { ...f.ctx.config.imageLane, grokB64: true } };
        const result = await generate(f, { ...GROK, n: 3 });
        assert.equal(result.status, 200);
        assert.equal(wire(imagePosts(f)[0]!).response_format, "b64_json");
        assert.equal(f.imageTransportCalls.length, 0);
        assert.deepEqual(statesOf(result.requestId), ["succeeded", "succeeded", "succeeded"]);
      });
    });

    it("only two of three entries come back: two succeeded, one failed with BATCH_SHORT", async () => {
      await grokRun(true, upstream(() => urls(2)), async (f) => {
        const result = await generate(f, { ...GROK, n: 3 });
        assert.equal(result.status, 200);
        assert.equal(imagePosts(f).length, 1);
        assert.deepEqual(statesOf(result.requestId), ["succeeded", "succeeded", "failed"]);
        assert.equal(attemptsOf(result.requestId)[2]!.reasonCode, batches.BATCH_SHORT_CODE);
        assert.equal(result.body.partial, true);
      });
    });

    it("the first entry moderated while the others are delivered: the two delivered images are kept, the moderated one fails as BATCH_SHORT", async () => {
      const answer = () => jsonAnswer({ data: [{ respect_moderation: false }, { url: ARTIFACT(1) }, { url: ARTIFACT(2) }], usage: { cost_in_usd_ticks: 30 } });
      await grokRun(true, upstream(answer), async (f) => {
        const result = await generate(f, { ...GROK, n: 3 });
        assert.equal(result.status, 200);
        assert.equal(imagePosts(f).length, 1);
        assert.equal(result.body.images.length, 2);
        assert.deepEqual(statesOf(result.requestId), ["succeeded", "succeeded", "failed"]);
        assert.equal(attemptsOf(result.requestId)[2]!.reasonCode, batches.BATCH_SHORT_CODE);
      });
    });

    it("every entry moderated and none delivered: the request is a block, all three fail, one POST", async () => {
      const answer = () => jsonAnswer({ data: [{ respect_moderation: false }, { respect_moderation: false }, { respect_moderation: false }] });
      await grokRun(true, upstream(answer), async (f) => {
        const result = await generate(f, { ...GROK, n: 3 });
        assert.equal(result.status, 422);
        assert.equal(imagePosts(f).length, 1);
        assert.deepEqual(statesOf(result.requestId), ["failed", "failed", "failed"]);
      });
    });

    it("a download that fails ends the reading: the image before it is kept, the unread ones are unknown, not failed", async () => {
      let downloads = 0;
      await grokRun(true, upstream(() => urls(3), () => (downloads++ === 0
        ? new Response(Buffer.from(pngs[0]!, "base64"), { headers: { "content-type": "image/png" } })
        : new Response("gone", { status: 404 }))), async (f) => {
        const result = await generate(f, { ...GROK, n: 3 });
        assert.equal(result.status, 200);
        assert.equal(imagePosts(f).length, 1, "the billed request is never sent again");
        assert.deepEqual(statesOf(result.requestId), ["succeeded", "unknown", "unknown"]);
        assert.equal(result.body.images.length, 1);
      });
    });

    it("a dropped connection: all three unknown; a 400: all three failed; each with one POST", async () => {
      await grokRun(true, upstream(() => droppedAnswer()), async (f) => {
        const result = await generate(f, { ...GROK, n: 3 });
        assert.equal(imagePosts(f).length, 1);
        assert.deepEqual(statesOf(result.requestId), ["unknown", "unknown", "unknown"]);
      });
      await grokRun(true, upstream(() => jsonAnswer({ error: "n is too large" }, 400)), async (f) => {
        const result = await generate(f, { ...GROK, n: 3 });
        assert.equal(result.status, 400);
        assert.equal(imagePosts(f).length, 1);
        assert.deepEqual(statesOf(result.requestId), ["failed", "failed", "failed"]);
      });
    });

    it("the switch off keeps n: 1 per request and no batch", async () => {
      await grokRun(false, upstream(() => urls(1, { cost_in_usd_ticks: 10 })), async (f) => {
        const result = await generate(f, { ...GROK, n: 3 });
        assert.equal(imagePosts(f).length, 3);
        assert.ok(imagePosts(f).every((call) => wire(call).n === 1));
        assert.equal(batches.batchOfAttempt(db.getDb(), attemptsOf(result.requestId)[0]!.id), null);
        assert.deepEqual(result.body.usage, { grok_cost_usd_ticks: 30 });
      });
    });
  });
});
