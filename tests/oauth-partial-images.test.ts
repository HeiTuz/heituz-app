import assert from "node:assert/strict";
import { after, before, test, mock } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { executionTestProcess } from "./_executionTestProcess.ts";
import type { OAuthImageJob } from "../lib/oauthImages.ts";

// S9: partial image streaming on the GPT native render (imageLane.partialImages). Counted at the fake upstream (oauthFetch):
// the SSE answer is read frame by frame, the final image comes from the completed event, a stream that closes without it is
// unknown, the idle limit and the job deadline end a stalled one, and nothing is ever posted twice.

const PARTIAL = (index: number, b64: string) => ({ type: "image_generation.partial_image", partial_image_index: index, b64_json: b64 });
const COMPLETED = { type: "image_generation.completed", b64_json: "RklOQUw=", usage: { total_tokens: 7 }, output_format: "png" };

function sseResponse(events: unknown[], { hold = false }: { hold?: boolean } = {}) {
  const state = { canceled: false };
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(`event: x\ndata: ${JSON.stringify(event)}\n\n`));
      if (!hold) controller.close();
    },
    cancel() { state.canceled = true; },
  });
  return { state, response: new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }) };
}

/** A partial-frame listener that can be awaited: `until(n)` settles once n frames have arrived. */
function listen() {
  const partials: Array<{ b64: string | undefined; index: number | null | undefined }> = [];
  const waiting: Array<{ count: number; resolve: () => void }> = [];
  return {
    partials,
    onPartialImage: (partial: { b64: string | undefined; index: number | null | undefined }) => {
      partials.push({ b64: partial.b64, index: partial.index });
      for (const waiter of waiting) if (partials.length >= waiter.count) waiter.resolve();
    },
    until: (count: number) => partials.length >= count ? Promise.resolve() : new Promise<void>((resolve) => { waiting.push({ count, resolve }); }),
  };
}

if (executionTestProcess(import.meta.url)) {
  let run: typeof import("../lib/oauthImages.ts").runOAuthImageJob;
  let classify: typeof import("../lib/engine/classify.ts").classifyDispatchError;
  let base: OAuthImageJob;
  let calls: Array<{ path: string; init: RequestInit }>;
  let answer: () => Response;
  const originalFetch = globalThis.fetch;
  before(async () => {
    globalThis.fetch = async () => { throw new Error("Unexpected real network call"); };
    mock.module(new URL("../lib/codexBackend/index.ts", import.meta.url).href, { namedExports: {
      oauthFetch: async (_ctx: unknown, path: string, init: RequestInit) => { calls.push({ path, init }); return answer(); },
    } });
    mock.module(new URL("../lib/inflight.ts", import.meta.url).href, { namedExports: { setJobPhase() {}, isJobCanceled: () => false } });
    const { config } = await import("../config.ts");
    ({ runOAuthImageJob: run } = await import("../lib/oauthImages.ts"));
    ({ classifyDispatchError: classify } = await import("../lib/engine/classify.ts"));
    base = {
      ctx: { config: { ...config, oauth: { ...config.oauth, generationTimeoutMs: 400_000, statusTimeoutMs: 1000 } },
        oauthReadyState: "ready", oauthTransport: "proxy", oauthUrl: "http://fixture.invalid" },
      scope: "partial-images-test", model: "gpt-6-luna", mode: "direct", reasoningEffort: "low",
      webSearchEnabled: false, developerPrompt: "test", userText: "test", directPrompt: "test",
      images: [], maxImages: 1,
    };
  });
  after(() => { mock.restoreAll(); globalThis.fetch = originalFetch; });

  const withFrames = (job: OAuthImageJob, partialImages: 0 | 1 | 2 | 3): OAuthImageJob => ({
    ...job, ctx: { ...job.ctx, config: { ...job.ctx.config, imageLane: { grokB64: false, outputCompression: false, maskField: "guide", partialImages } } } as OAuthImageJob["ctx"],
  });
  const bodyOf = (index = 0) => JSON.parse(String(calls[index]?.init.body)) as Record<string, unknown>;
  const jsonAnswer = () => new Response(JSON.stringify({ data: [{ b64_json: "ZmFrZQ==" }], usage: { total_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
  const unknownOutcome = (error: unknown) => classify(error, { canceled: false, hasTaskId: false, supportsReconcile: false, submitted: true }).state;

  test("two partial frames then the completed event: the listener hears both, the final image is the completed one, one POST", async () => {
    calls = [];
    answer = () => sseResponse([PARTIAL(0, "UEFSVDA="), PARTIAL(1, "UEFSVDE="), COMPLETED]).response;
    const { partials, onPartialImage } = listen();
    const result = await run({ ...withFrames(base, 2), onPartialImage });
    assert.deepEqual(partials, [{ b64: "UEFSVDA=", index: 0 }, { b64: "UEFSVDE=", index: 1 }]);
    assert.equal(result.images.length, 1);
    assert.equal(result.images[0]?.b64, "RklOQUw=");
    assert.equal(result.images[0]?.mime, "image/png");
    assert.deepEqual(result.usage, { total_tokens: 7 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.path, "/v1/images/generations");
    assert.equal(bodyOf().stream, true);
    assert.equal(bodyOf().partial_images, 2);
    assert.equal(new Headers(calls[0]?.init.headers).get("accept"), "text/event-stream");
  });

  test("a stream is asked for only with the switch on, a listener, and not opted out; the switch is the ceiling", async () => {
    answer = jsonAnswer;
    const listener = () => {};
    const fieldsFor = async (job: OAuthImageJob) => { calls = []; await run(job); assert.equal(calls.length, 1); return bodyOf(); };
    for (const body of [
      await fieldsFor({ ...withFrames(base, 0), onPartialImage: listener }),
      await fieldsFor(withFrames(base, 2)),
      await fieldsFor({ ...withFrames(base, 2), onPartialImage: listener, partialImages: 0 }),
    ]) {
      assert.equal("stream" in body, false);
      assert.equal("partial_images" in body, false);
    }
    assert.equal((await fieldsFor({ ...withFrames(base, 3), onPartialImage: listener })).partial_images, 3);
    assert.equal((await fieldsFor({ ...withFrames(base, 3), onPartialImage: listener, partialImages: 2 })).partial_images, 2);
    assert.equal((await fieldsFor({ ...withFrames(base, 1), onPartialImage: listener, partialImages: 2 })).partial_images, 1);
  });

  test("a JSON answer to a job that listens is read as before: no frames, one image, one POST", async () => {
    calls = []; answer = jsonAnswer;
    const { partials, onPartialImage } = listen();
    const result = await run({ ...withFrames(base, 2), onPartialImage });
    assert.equal(partials.length, 0);
    assert.equal(result.images[0]?.b64, "ZmFrZQ==");
    assert.equal(calls.length, 1);
  });

  test("an edit asks for the frames through its form fields", async () => {
    calls = []; answer = jsonAnswer;
    const image = { b64: Buffer.from("png-bytes").toString("base64"), mime: "image/png" };
    await run({ ...withFrames(base, 2), images: [image], onPartialImage: () => {} });
    const form = calls[0]?.init.body as FormData;
    assert.equal(calls[0]?.path, "/v1/images/edits");
    assert.equal(form.get("stream"), "true");
    assert.equal(form.get("partial_images"), "2");
  });

  test("a stream that closes without the completed event is unknown, with no second POST", async () => {
    calls = [];
    answer = () => sseResponse([PARTIAL(0, "UEFSVDA="), PARTIAL(1, "UEFSVDE=")]).response;
    const { partials, onPartialImage } = listen();
    const outcome = await run({ ...withFrames(base, 2), onPartialImage }).then(() => null, (error: unknown) => error);
    assert.ok(outcome instanceof Error);
    assert.equal(Reflect.get(outcome, "outcome"), "unknown");
    assert.equal(Reflect.get(outcome, "code"), "RESPONSES_STREAM_ERROR");
    assert.equal(unknownOutcome(outcome), "unknown");
    assert.equal(partials.length, 2);
    assert.equal(calls.length, 1);
  });

  test("an image that arrived without any completed event is still unknown, not a result", async () => {
    calls = [];
    answer = () => sseResponse([{ type: "response.output_item.done", item: { type: "image_generation_call", result: "RklOQUw=" } }]).response;
    const outcome = await run({ ...withFrames(base, 2), onPartialImage: () => {} }).then(() => null, (error: unknown) => error);
    assert.ok(outcome instanceof Error);
    assert.equal(Reflect.get(outcome, "outcome"), "unknown");
    assert.equal(calls.length, 1);
  });

  test("an error event in the stream is a stream error the ledger cannot settle, unless its code is a refusal", async () => {
    for (const [code, expected, state] of [["server_error", "RESPONSES_STREAM_ERROR", "unknown"], ["moderation_blocked", "MODERATION_REFUSED", "failed"]] as const) {
      calls = [];
      answer = () => sseResponse([PARTIAL(0, "UEFSVDA="), { type: "error", error: { code } }]).response;
      const outcome = await run({ ...withFrames(base, 2), onPartialImage: () => {} }).then(() => null, (error: unknown) => error);
      assert.ok(outcome instanceof Error);
      assert.equal(Reflect.get(outcome, "code"), expected, code);
      assert.equal(unknownOutcome(outcome), state, code);
      assert.equal(calls.length, 1);
    }
  });

  test("90 seconds without a byte ends the read as a timeout (unknown), cancels the body, and posts once", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
    calls = [];
    const stalled = sseResponse([PARTIAL(0, "UEFSVDA=")], { hold: true });
    answer = () => stalled.response;
    const { onPartialImage, until } = listen();
    const work = run({ ...withFrames(base, 2), onPartialImage }).then(() => null, (error: unknown) => error);
    await until(1);
    t.mock.timers.tick(89_999);
    await turn();
    assert.equal(stalled.state.canceled, false);
    t.mock.timers.tick(1);
    const outcome = await work;
    assert.ok(outcome instanceof Error);
    assert.equal(Reflect.get(outcome, "code"), "RESPONSES_IMAGE_TIMEOUT");
    assert.equal(Reflect.get(outcome, "status"), 504);
    assert.equal(unknownOutcome(outcome), "unknown");
    assert.equal(stalled.state.canceled, true);
    assert.equal(calls.length, 1);
  });

  test("the completed event ends the read: a connection held open after it neither waits out the idle limit nor loses the image", async () => {
    calls = [];
    const held = sseResponse([PARTIAL(0, "UEFSVDA="), COMPLETED], { hold: true });
    answer = () => held.response;
    const result = await run({ ...withFrames(base, 2), onPartialImage: () => {} });
    assert.equal(result.images[0]?.b64, "RklOQUw=");
    await turn();
    assert.equal(held.state.canceled, true);
    assert.equal(calls.length, 1);
  });

  test("a render silent for longer than the idle limit before its first frame is not cut; only the job deadline bounds that wait", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
    calls = [];
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
    answer = () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    const work = run({ ...withFrames(base, 2), onPartialImage: () => {} });
    await turn();
    t.mock.timers.tick(200_000);
    await turn();
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(COMPLETED)}\n\n`));
    const result = await work;
    assert.equal(result.images[0]?.b64, "RklOQUw=");
    assert.equal(calls.length, 1);
  });

  test("an error event cancels the body, and a transport break after the headers is a stream error the ledger cannot settle", async () => {
    calls = [];
    const errored = sseResponse([PARTIAL(0, "UEFSVDA="), { type: "error", error: { code: "server_error" } }], { hold: true });
    answer = () => errored.response;
    await run({ ...withFrames(base, 2), onPartialImage: () => {} }).then(() => null, (error: unknown) => error);
    await turn();
    assert.equal(errored.state.canceled, true);

    calls = [];
    const broken = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new TypeError("terminated")); },
    });
    answer = () => new Response(broken, { status: 200, headers: { "content-type": "text/event-stream" } });
    const outcome = await run({ ...withFrames(base, 2), onPartialImage: () => {} }).then(() => null, (error: unknown) => error);
    assert.ok(outcome instanceof Error);
    assert.equal(Reflect.get(outcome, "code"), "RESPONSES_STREAM_ERROR");
    assert.equal(Reflect.get(outcome, "outcome"), "unknown");
    assert.equal(unknownOutcome(outcome), "unknown");
    assert.equal(calls.length, 1);
  });

  test("a chunk resets the idle limit, so a slow stream that keeps talking is not cut", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
    calls = [];
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
    const send = (event: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    answer = () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    const { onPartialImage, until } = listen();
    const work = run({ ...withFrames(base, 2), onPartialImage });
    send(PARTIAL(0, "UEFSVDA="));
    await until(1);
    t.mock.timers.tick(80_000);
    send(PARTIAL(1, "UEFSVDE="));
    await until(2);
    t.mock.timers.tick(80_000);
    send(COMPLETED);
    controller.close();
    const result = await work;
    assert.equal(result.images[0]?.b64, "RklOQUw=");
    assert.equal(calls.length, 1);
  });

  test("the job deadline ends a stream that never closes and cancels the body", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
    calls = [];
    const stalled = sseResponse([PARTIAL(0, "UEFSVDA=")], { hold: true });
    answer = () => stalled.response;
    const { onPartialImage, until } = listen();
    const job = withFrames(base, 2);
    const work = run({ ...job, ctx: { ...job.ctx, config: { ...job.ctx.config, oauth: { ...job.ctx.config.oauth, generationTimeoutMs: 60_000 } } },
      onPartialImage }).then(() => null, (error: unknown) => error);
    await until(1);
    t.mock.timers.tick(60_000);
    const outcome = await work;
    assert.ok(outcome instanceof Error);
    assert.equal(Reflect.get(outcome, "status"), 504);
    assert.equal(unknownOutcome(outcome), "unknown");
    await turn();
    assert.equal(stalled.state.canceled, true);
    assert.equal(calls.length, 1);
  });

  test("a cancel during the stream ends it as a cancel and cancels the body", async () => {
    calls = [];
    const stalled = sseResponse([PARTIAL(0, "UEFSVDA=")], { hold: true });
    answer = () => stalled.response;
    const parent = new AbortController();
    const { onPartialImage, until } = listen();
    const work = run({ ...withFrames(base, 2), signal: parent.signal, onPartialImage }).then(() => null, (error: unknown) => error);
    await until(1);
    parent.abort();
    const outcome = await work;
    assert.ok(outcome instanceof Error);
    assert.equal(Reflect.get(outcome, "code"), "GENERATION_CANCELED");
    await turn();
    assert.equal(stalled.state.canceled, true);
    assert.equal(calls.length, 1);
  });
}
