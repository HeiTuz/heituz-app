/**
 * S11: a cancel after the image request is on the wire answers the client at once but does not cut the request
 * (lib/detachedTransport.ts, lib/engine/classic/runAttempts.ts), through the real classic route on the GPT account lane and the Grok API lane.
 * Every count is taken at the fake upstream; the ledger is read from the harness's database.
 */
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import sharp from "sharp";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteCase, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";

const GPT = { provider: "oauth", prompt: "a harbour at dusk", quality: "low", size: "1024x1024", moderation: "low",
  mode: "direct", model: "gpt-6-luna", format: "png", webSearchEnabled: false, sizeNudge: false };
const GROK = { provider: "grok-api", prompt: "a harbour at dusk", model: "grok-imagine-image", webSearchEnabled: false };
const ARTIFACT = "https://fixture.invalid/detach-0.png";
const DEADLINE_MS = 300;

const jsonAnswer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const plan = () => Response.json({ choices: [{ message: { tool_calls: [{ type: "function", function: { name: "generate_image", arguments: JSON.stringify({ prompt: "planned" }) } }] } }] });

/** A fake upstream answer the test opens when it chooses; `started` settles when the call arrives. */
function held() {
  let arrived!: () => void;
  let answer!: (response: Response) => void;
  const started = new Promise<void>((resolve) => { arrived = resolve; });
  const response = new Promise<Response>((resolve) => { answer = resolve; });
  return { started, enter: () => { arrived(); return response; }, open: (value: Response) => answer(value) };
}

/** Waits for a state the code under test reaches by itself (here: a result committed to the ledger); fails the test instead of hanging. */
async function until(reached: () => boolean, what: string): Promise<void> {
  const limit = Date.now() + 5000;
  while (!reached()) {
    assert.ok(Date.now() < limit, `timed out waiting for ${what}`);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** A fake upstream call that ends only when the request's own signal does, as a real fetch would. */
function stuck(entered: () => void) {
  return (call: UpstreamCall) => new Promise<Response>((_resolve, reject) => {
    entered();
    if (call.signal!.aborted) reject(call.signal!.reason);
    else call.signal!.addEventListener("abort", () => reject(call.signal!.reason), { once: true });
  });
}

if (executionTestProcess(import.meta.url)) describe("a cancel after the image request is sent", { concurrency: false }, () => {
  let harness: RouteHarness;
  let chatgpt: typeof import("../lib/chatgptAuth.ts");
  let codex: typeof import("../lib/codexBackend/index.ts");
  let db: typeof import("../lib/db.ts");
  let ledger: typeof import("../lib/engine/ledger.ts");
  let inflight: typeof import("../lib/inflight.ts");
  let detached: typeof import("../lib/detachedTransport.ts");
  let png: string;
  let png2: string;
  before(async () => {
    harness = await openRouteHarness();
    chatgpt = await import("../lib/chatgptAuth.ts");
    codex = await import("../lib/codexBackend/index.ts");
    db = await import("../lib/db.ts");
    ledger = await import("../lib/engine/ledger.ts");
    inflight = await import("../lib/inflight.ts");
    detached = await import("../lib/detachedTransport.ts");
    png = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#2367ab" } }).png().toBuffer()).toString("base64");
    png2 = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#ab6723" } }).png().toBuffer()).toString("base64");
  });
  after(async () => { await harness?.close(); });
  beforeEach(() => {
    codex.setCodexSessionStoreForTests(null);
    writeFileSync(chatgpt.chatgptAuthFilePath(), JSON.stringify({
      auth_mode: "chatgpt", tokens: { access_token: "fixture-token", refresh_token: "fixture-refresh", account_id: "acct-detach" } }), { mode: 0o600 });
  });

  const gptRun = (upstream: (call: UpstreamCall) => Response | Promise<Response>, body: (f: RouteCase) => Promise<void>) =>
    harness.run("classic", { context: { oauthTransport: "native" }, upstream }, body);
  const grokRun = (upstream: (call: UpstreamCall) => Response | Promise<Response>, body: (f: RouteCase) => Promise<void>, grokPlanner = false) =>
    harness.run("classic", { grokPlanner, context: { xaiApiKey: "xai-detach-fixture" }, upstream }, body);
  /** The lanes' own deadlines, short enough to reach in a test. */
  const shortDeadline = (f: RouteCase) => {
    f.ctx.config = { ...f.ctx.config, oauth: { ...f.ctx.config.oauth, generationTimeoutMs: DEADLINE_MS },
      grokProvider: { ...f.ctx.config.grokProvider, generationTimeoutMs: DEADLINE_MS } };
  };

  const gptImage = (b64: string = png) => jsonAnswer({ data: [{ b64_json: b64 }], usage: { total_tokens: 30 } });
  const imagePosts = (f: RouteCase) => f.calls.filter((call) => call.method === "POST" && /\/images\/(generations|edits)$/.test(call.url));
  const attemptsOf = (requestId: string) => {
    const handle = db.getDb();
    return ledger.listAttempts(handle, { runId: ledger.getRunByJobRequestId(handle, requestId)!.id });
  };
  /** Posts a sync request, waits until `started`, cancels, and returns the client's answer. */
  const cancelOnTheWire = async (f: RouteCase, request: Record<string, unknown>, started: Promise<void>) => {
    const post = f.trackWork(f.post(request));
    await started;
    f.cancel();
    const response = await post;
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const assertStoredAfterCancel = (f: RouteCase) => {
    const [attempt, ...rest] = attemptsOf(f.requestId);
    assert.equal(rest.length, 0);
    assert.equal(attempt!.status, "succeeded");
    assert.equal(attempt!.reasonCode, "CANCEL_AFTER_RESULT");
    assert.equal(attempt!.stage, "committed-after-cancel");
    assert.ok(attempt!.resultFilename && existsSync(join(f.generatedDir, attempt!.resultFilename)), "the image is in the library");
  };

  describe("GPT account", () => {
    it("the client is told canceled at once, the request is not cut, and the image that arrives is stored once with one POST", async () => {
      const wire = held();
      await gptRun(() => wire.enter(), async (f) => {
        try {
          const answer = await cancelOnTheWire(f, { ...GPT, n: 1 }, wire.started);
          assert.equal(answer.status, 499);
          assert.equal(answer.body.code, "GENERATION_CANCELED");
          assert.equal(f.calls[0]!.signal!.aborted, false, "the cancel did not reach the wire");
          assert.equal(detached.activeTailCount(), 1);
          wire.open(gptImage());
          await detached.settleTails();
          await f.waitSettled();
          assert.equal(imagePosts(f).length, 1);
          assertStoredAfterCancel(f);
        } finally { wire.open(gptImage()); await detached.settleTails(); }
      });
    });

    it("two images, one already stored when the cancel comes: the answer keeps it, the other is stored when it arrives", async () => {
      const wire = held();
      let posts = 0;
      await gptRun(() => (posts++ === 0 ? gptImage() : wire.enter()), async (f) => {
        try {
          const post = f.trackWork(f.post({ ...GPT, n: 2 }));
          await wire.started;
          await until(() => attemptsOf(f.requestId).some((attempt) => attempt.status === "succeeded"), "the first image to be stored");
          f.cancel();
          const response = await post;
          const answer = { status: response.status, body: await response.json() as Record<string, any> };
          assert.equal(answer.status, 200);
          assert.equal(answer.body.images.length, 1, "the stored image is not lost to the cancel");
          assert.equal(answer.body.partial, true);
          assert.equal(answer.body.unresolved.length, 1);
          assert.equal(detached.activeTailCount(), 1);
          wire.open(gptImage(png2));
          await detached.settleTails();
          await f.waitSettled();
          assert.equal(imagePosts(f).length, 2);
          const attempts = attemptsOf(f.requestId);
          assert.deepEqual(attempts.map((attempt) => attempt.status), ["succeeded", "succeeded"]);
          assert.deepEqual(attempts.map((attempt) => attempt.reasonCode), [null, "CANCEL_AFTER_RESULT"]);
          assert.equal(new Set(attempts.map((attempt) => attempt.resultSha256)).size, 2);
        } finally { wire.open(gptImage(png2)); await detached.settleTails(); }
      });
    });

    it("while the request is still received it keeps its place against the job limit: a new job gets 429 with Retry-After, and is admitted once the tail ends", async () => {
      const wire = held();
      let posts = 0;
      await gptRun(() => (posts++ === 0 ? wire.enter() : gptImage()), async (f) => {
        const fillers = Array.from({ length: inflight.MAX_CONCURRENT_JOBS - 1 }, (_, index) => `detach-filler-${index}`);
        try {
          const post = f.trackWork(f.post({ ...GPT, n: 1 }));
          await wire.started;
          for (const requestId of fillers) assert.deepEqual(inflight.startJob({ requestId, kind: "node", prompt: "filler" }), { ok: true });
          f.cancel();
          assert.equal((await post).status, 499);
          // The canceled job's slot is back, but its request is still being received: the limit counts it.
          const refused = await f.postTo("/api/generate", { ...GPT, n: 1, requestId: "detach-refused" });
          assert.equal(refused.status, 429);
          assert.equal(refused.headers.get("retry-after"), String(inflight.INFLIGHT_RETRY_AFTER_SECONDS));
          assert.equal((await refused.json() as Record<string, unknown>).code, "TOO_MANY_JOBS");
          assert.equal(imagePosts(f).length, 1, "the refused job sent nothing");
          wire.open(gptImage());
          await detached.settleTails();
          const admitted = await f.postTo("/api/generate", { ...GPT, prompt: "a lighthouse at noon", n: 1, requestId: "detach-admitted" });
          assert.equal(admitted.status, 200);
          assert.equal(imagePosts(f).length, 2);
        } finally {
          wire.open(gptImage()); await detached.settleTails();
          for (const requestId of fillers) inflight.finishJob(requestId);
        }
      });
    });

    it("past the lane's deadline the request is cut and the attempt is unknown, nothing stored", async () => {
      let entered!: () => void;
      const started = new Promise<void>((resolve) => { entered = resolve; });
      await gptRun(stuck(() => entered()), async (f) => {
        shortDeadline(f);
        const answer = await cancelOnTheWire(f, { ...GPT, n: 1 }, started);
        assert.equal(answer.status, 499);
        const signal = f.calls[0]!.signal!;
        assert.equal(signal.aborted, false, "the cancel alone does not cut the request");
        await detached.settleTails();
        await f.waitSettled();
        assert.equal(signal.aborted, true, "the deadline did");
        assert.equal(imagePosts(f).length, 1);
        const [attempt] = attemptsOf(f.requestId);
        assert.equal(attempt!.status, "unknown");
        assert.equal(attempt!.resultFilename, null);
      });
    });

    it("a cancel before the image request is sent cuts the planner and sends no image POST", async () => {
      let entered!: () => void;
      const started = new Promise<void>((resolve) => { entered = resolve; });
      const planner = stuck(() => entered());
      // The planner's request comes after the in-process client has read the Codex version and the model catalog.
      await gptRun((call) => (call.method === "GET"
        ? Response.json(call.url.includes("registry.npmjs.org") ? { version: "0.200.0" } : { models: [{ slug: "gpt-6-luna", use_responses_lite: true }] })
        : planner(call)), async (f) => {
        const answer = await cancelOnTheWire(f, { ...GPT, mode: "auto", n: 1 }, started);
        assert.equal(answer.status, 499);
        await detached.settleTails();
        await f.waitSettled();
        const plannerCalls = f.calls.filter((call) => call.method === "POST");
        assert.equal(plannerCalls.length, 1, "only the planner's request was made");
        assert.match(plannerCalls[0]!.url, /\/responses$/);
        assert.equal(plannerCalls[0]!.signal!.aborted, true, "the cancel cut the planner");
        assert.equal(imagePosts(f).length, 0);
        assert.equal(detached.activeTailCount(), 0);
        assert.notEqual(attemptsOf(f.requestId)[0]!.status, "succeeded");
      });
    });
  });

  describe("Grok API lane", () => {
    const upstream = (images: (call: UpstreamCall) => Response | Promise<Response>, download?: (call: UpstreamCall) => Response | Promise<Response>) =>
      (call: UpstreamCall): Response | Promise<Response> => {
        if (call.method === "GET") return download ? download(call) : new Response(Buffer.from(png, "base64"), { headers: { "content-type": "image/png" } });
        if (call.url.endsWith("/chat/completions")) return plan();
        return images(call);
      };
    const url = () => jsonAnswer({ data: [{ url: ARTIFACT }], usage: { cost_in_usd_ticks: 10 } });

    it("the client is told canceled at once, the request is not cut, and the image that arrives is downloaded and stored once with one POST", async () => {
      const wire = held();
      await grokRun(upstream(() => wire.enter()), async (f) => {
        try {
          const answer = await cancelOnTheWire(f, { ...GROK, n: 1 }, wire.started);
          assert.equal(answer.status, 499);
          assert.equal(answer.body.code, "GENERATION_CANCELED");
          assert.equal(imagePosts(f).length, 1);
          assert.equal(imagePosts(f)[0]!.signal!.aborted, false, "the cancel did not reach the wire");
          assert.equal(detached.activeTailCount(), 1);
          wire.open(url());
          await detached.settleTails();
          await f.waitSettled();
          assert.equal(imagePosts(f).length, 1);
          assert.equal(f.imageTransportCalls.length, 1);
          assertStoredAfterCancel(f);
        } finally { wire.open(url()); await detached.settleTails(); }
      });
    });

    it("a cancel while the answered image is being downloaded does not cut the download", async () => {
      const download = held();
      await grokRun(upstream(() => url(), () => download.enter()), async (f) => {
        try {
          const answer = await cancelOnTheWire(f, { ...GROK, n: 1 }, download.started);
          assert.equal(answer.status, 499);
          assert.equal(f.imageTransportCalls[0]!.signal?.aborted ?? false, false, "the cancel did not reach the download");
          assert.equal(detached.activeTailCount(), 1);
          download.open(new Response(Buffer.from(png, "base64"), { headers: { "content-type": "image/png" } }));
          await detached.settleTails();
          await f.waitSettled();
          assert.equal(imagePosts(f).length, 1);
          assertStoredAfterCancel(f);
        } finally { download.open(new Response(Buffer.from(png, "base64"), { headers: { "content-type": "image/png" } })); await detached.settleTails(); }
      });
    });

    it("past the lane's deadline the request is cut and the attempt is unknown, nothing stored", async () => {
      let entered!: () => void;
      const started = new Promise<void>((resolve) => { entered = resolve; });
      await grokRun(upstream(stuck(() => entered())), async (f) => {
        shortDeadline(f);
        const answer = await cancelOnTheWire(f, { ...GROK, n: 1 }, started);
        assert.equal(answer.status, 499);
        const signal = imagePosts(f)[0]!.signal!;
        assert.equal(signal.aborted, false, "the cancel alone does not cut the request");
        await detached.settleTails();
        await f.waitSettled();
        assert.equal(signal.aborted, true, "the deadline did");
        assert.equal(imagePosts(f).length, 1);
        const [attempt] = attemptsOf(f.requestId);
        assert.equal(attempt!.status, "unknown");
        assert.equal(attempt!.resultFilename, null);
      });
    });

    it("planner on: a cancel before the image request is sent cuts the planner and sends no image POST", async () => {
      let entered!: () => void;
      const started = new Promise<void>((resolve) => { entered = resolve; });
      await grokRun(stuck(() => entered()), async (f) => {
        const answer = await cancelOnTheWire(f, { ...GROK, n: 1 }, started);
        assert.equal(answer.status, 499);
        await detached.settleTails();
        await f.waitSettled();
        assert.equal(f.calls.length, 1, "only the planner's request was made");
        assert.equal(f.calls[0]!.signal!.aborted, true, "the cancel cut the planner");
        assert.equal(imagePosts(f).length, 0);
        assert.equal(detached.activeTailCount(), 0);
        assert.notEqual(attemptsOf(f.requestId)[0]!.status, "succeeded");
      }, true);
    });
  });
});
