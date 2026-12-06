import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import type { ImageExecutionRequest } from "../lib/providers/execution/types.ts";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteCase, type Surface, type UpstreamCall } from "./_executionRouteHarness.ts";
import { bounded } from "./_executionTrackedWrites.ts";

/** S5: `imageLane.grokB64` asks xAI for b64_json, skips the artifact download, and bounds the /images answer while it streams. */
const KEY = "xai-b64-fixture";
const ARTIFACT = "https://fixture.invalid/b64.png";
const MIB = 1024 * 1024;
const options = { model: "grok-imagine-image", quality: "medium", size: "1024x1024",
  moderation: "low", mode: "direct" as const, reasoningEffort: "none", webSearchEnabled: false };

function requestFor(fixture: RouteCase, surface: Surface, signal: AbortSignal, references: ImageExecutionRequest["references"]): ImageExecutionRequest {
  const base = { provider: "grok-api" as const, signal, requestId: fixture.requestId, prompt: "effective fixture",
    rawPrompt: "raw fixture", references, options: { ...options } };
  switch (surface) {
    case "classic": return { ...base, surface, providerUrl: null, background: null, backgroundConstraint: undefined, nai: {}, comfy: {} };
    case "node": return { ...base, surface, sourceImage: null, contextMode: "parent-plus-refs", searchMode: "off", partialImages: 0, nai: {} };
    case "edit": return { ...base, surface, sourceImage: "", mask: null };
    case "multimode": return { ...base, surface, providerUrl: null, maxImages: 2, nai: {} };
  }
}

function plan(prompt: string) {
  return Response.json({ choices: [{ message: { tool_calls: [{ type: "function", function: {
    name: "generate_image", arguments: JSON.stringify({ prompt }),
  } }] } }] });
}

/** A chunked answer with no content-length: `chunks` pieces of 1 MiB, counting how many were pulled and whether it was canceled. */
function chunkedAnswer(chunks: number) {
  const state = { pulled: 0, canceled: false };
  const chunk = new Uint8Array(MIB).fill(0x20);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= chunks) { controller.close(); return; }
      state.pulled++;
      controller.enqueue(chunk);
    },
    cancel() { state.canceled = true; },
  });
  return { state, response: new Response(body, { headers: { "content-type": "application/json" } }) };
}

/** An answer that sends two chunks and then stalls; `started` settles once both were pulled, `state.canceled` if the reader gave up. */
function stalledAnswer() {
  const state = { pulled: 0, canceled: false };
  let started!: () => void;
  const reading = new Promise<void>((resolve) => { started = resolve; });
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= 2) return new Promise<void>(() => {});
      state.pulled++;
      controller.enqueue(new Uint8Array(16).fill(0x20));
      if (state.pulled === 2) started();
    },
    cancel() { state.canceled = true; },
  });
  return { state, reading, response: new Response(body, { headers: { "content-type": "application/json" } }) };
}

if (executionTestProcess(import.meta.url)) describe("S5 grokB64 response and bounded /images body", { concurrency: false }, () => {
  let harness: Awaited<ReturnType<typeof openRouteHarness>>;
  let png: string;
  let jpeg: string;
  before(async () => {
    harness = await openRouteHarness();
    const base = sharp({ create: { width: 8, height: 8, channels: 3, background: "#2367ab" } });
    png = (await base.clone().png().toBuffer()).toString("base64");
    jpeg = (await base.clone().jpeg().toBuffer()).toString("base64");
  });
  after(async () => { await harness?.close(); });

  const imagePosts = (calls: readonly UpstreamCall[]) => calls.filter((call) => call.method === "POST" && /\/images\//.test(call.url));

  /** Answers the planner and artifact GET; `images` decides the /images answer. */
  function upstream(images: (call: UpstreamCall, index: number) => Response) {
    let posts = 0;
    return (call: UpstreamCall): Response => {
      if (call.method === "GET") return new Response(Buffer.from(png, "base64"), { headers: { "content-type": "image/png" } });
      if (call.url.endsWith("/chat/completions")) return plan("planned fixture");
      assert.match(call.url, /\/images\/(generations|edits)$/);
      return images(call, posts++);
    };
  }

  async function execute(surface: Surface, switchOn: boolean, images: (call: UpstreamCall, index: number) => Response,
    body: (fixture: RouteCase, run: () => Promise<unknown>, cancel: () => void) => Promise<void>,
    references: ImageExecutionRequest["references"] = [], timeoutMs?: number) {
    await harness.run(surface, { context: { xaiApiKey: KEY }, upstream: upstream(images) }, async (fixture) => {
      fixture.ctx.config = { ...fixture.ctx.config, imageLane: { grokB64: switchOn, outputCompression: false, maskField: "guide", partialImages: 0, batchN: false },
        ...(timeoutMs ? { grokProvider: { ...fixture.ctx.config.grokProvider, generationTimeoutMs: timeoutMs } } : {}) };
      const controller = new AbortController();
      const request = requestFor(fixture, surface, controller.signal, references);
      if (request.surface === "edit") request.sourceImage = png;
      const pending: Promise<unknown>[] = [];
      const run = () => {
        const work = fixture.trackWork((async () => {
          const { prepareImageExecution } = await import("../lib/providers/execution/index.ts");
          return (await prepareImageExecution(fixture.ctx, request)).execute();
        })());
        pending.push(work);
        return work;
      };
      try { await body(fixture, run, () => controller.abort()); }
      finally { controller.abort(); await bounded(Promise.allSettled(pending)); }
    });
  }

  const wireOf = (fixture: RouteCase, index = 0) => JSON.parse(imagePosts(fixture.calls)[index]!.body);

  for (const surface of ["classic", "node", "edit"] as const) {
    it(`switch off ${surface}: response_format url, b64_json is ignored, no download without a url`, async () => {
      await execute(surface, false, () => Response.json({ data: [{ b64_json: png }] }), async (fixture, run) => {
        await assert.rejects(run(), { code: "GROK_EMPTY_RESPONSE", status: 502 });
        assert.equal(wireOf(fixture).response_format, "url");
        assert.equal(imagePosts(fixture.calls).length, 1);
        assert.equal(fixture.imageTransportCalls.length, 0);
      });
    });

    it(`switch on ${surface}: b64_json used as is, MIME from the bytes, 0 downloads, 1 POST`, async () => {
      await execute(surface, true, () => Response.json({ data: [{ b64_json: jpeg }], usage: { cost_in_usd_ticks: 7 } }), async (fixture, run) => {
        const result = await run() as { kind: "single"; value: { b64: string; mime?: string; providerUrl?: string | null; usage: unknown } };
        assert.equal(result.value.b64, jpeg);
        assert.equal(result.value.mime, "image/jpeg");
        assert.ok(!result.value.providerUrl, "no provider URL to continue from");
        assert.deepEqual(result.value.usage, { grok_cost_usd_ticks: 7 });
        assert.equal(wireOf(fixture).response_format, "b64_json");
        assert.equal(imagePosts(fixture.calls).length, 1);
        assert.equal(fixture.imageTransportCalls.length, 0);
      });
    });

    it(`switch on ${surface}: url-only answer downloads once, still 1 POST`, async () => {
      await execute(surface, true, () => Response.json({ data: [{ url: ARTIFACT }] }), async (fixture, run) => {
        const result = await run() as { kind: "single"; value: { b64: string; providerUrl?: string | null } };
        assert.equal(result.value.b64, png);
        assert.equal(result.value.providerUrl, ARTIFACT);
        assert.equal(wireOf(fixture).response_format, "b64_json");
        assert.equal(imagePosts(fixture.calls).length, 1);
        assert.equal(fixture.imageTransportCalls.length, 1);
      });
    });
  }

  it("switch on multimode: two items, 2 POSTs, 0 downloads; a continued edit uploads a data URL instead of a provider URL", async () => {
    await execute("multimode", true, () => Response.json({ data: [{ b64_json: png }] }), async (fixture, run) => {
      const result = await run() as { kind: "sequence"; value: { images: Array<{ b64: string; providerUrl?: string }>; originalIndexes: number[] } };
      assert.deepEqual(result.value.originalIndexes, [0, 1]);
      assert.ok(result.value.images.every((image) => image.b64 === png && image.providerUrl === undefined));
      assert.equal(imagePosts(fixture.calls).length, 2);
      assert.equal(fixture.imageTransportCalls.length, 0);
      for (const index of [0, 1]) {
        const wire = wireOf(fixture, index);
        assert.match(imagePosts(fixture.calls)[index]!.url, /\/images\/edits$/);
        assert.equal(wire.response_format, "b64_json");
        assert.equal((wire.image ?? wire.images[0]).url, `data:image/png;base64,${png}`);
      }
    }, [{ b64: png, declaredMime: "image/png", detectedMime: "image/png" }]);
  });

  for (const surface of ["classic", "node", "edit", "multimode"] as const) {
    it(`${surface}: a chunked answer without content-length stops at 50 MiB, is unknown, 1 POST per item`, async () => {
      const streams: ReturnType<typeof chunkedAnswer>[] = [];
      await execute(surface, true, () => { const answer = chunkedAnswer(200); streams.push(answer); return answer.response; }, async (fixture, run) => {
        if (surface === "multimode") {
          const result = await run() as { value: { images: unknown[]; error?: unknown } };
          assert.deepEqual(result.value.images, []);
          assert.deepEqual(imagePosts(fixture.calls).length, 2);
          await assertUnknownTooLarge(result.value.error);
        } else {
          let caught: unknown;
          await run().catch((error: unknown) => { caught = error; });
          await assertUnknownTooLarge(caught);
          assert.equal(imagePosts(fixture.calls).length, 1);
        }
        assert.equal(fixture.imageTransportCalls.length, 0);
        for (const { state } of streams) {
          assert.ok(state.canceled, "the stream was canceled, not drained");
          assert.ok(state.pulled <= 53, `read stopped near the limit, pulled ${state.pulled}`);
        }
      });
    });
  }

  it("a declared content-length over 50 MiB is refused before reading", async () => {
    let pulled = 0;
    let canceled = false;
    await execute("classic", true, () => new Response(new ReadableStream<Uint8Array>({ pull() { pulled++; }, cancel() { canceled = true; } }),
      { headers: { "content-length": String(50 * MIB + 1) } }), async (fixture, run) => {
      let caught: unknown;
      await run().catch((error: unknown) => { caught = error; });
      await assertUnknownTooLarge(caught);
      assert.equal(imagePosts(fixture.calls).length, 1);
      assert.ok(canceled);
      assert.ok(pulled <= 1, "only the stream's own initial pull; the reader read nothing");
    });
  });

  it("an answer of exactly 50 MiB is still read", async () => {
    const filler = " ".repeat(50 * MIB - 40);
    await execute("classic", true, () => new Response(`{"data":[{"b64_json":"${png}"}]}${filler}`.slice(0, 50 * MIB)), async (fixture, run) => {
      const result = await run() as { value: { b64: string } };
      assert.equal(result.value.b64, png);
      assert.equal(imagePosts(fixture.calls).length, 1);
    });
  });

  it("a body that stalls after the headers: cancel ends the read as 499 with one POST", async () => {
    const answer = stalledAnswer();
    await execute("classic", true, () => answer.response, async (fixture, run, cancel) => {
      const settled = run().then(() => undefined, (error: unknown) => error);
      await bounded(answer.reading);
      cancel();
      const caught = await bounded(settled);
      assert.equal(Reflect.get(caught as object, "code"), "GENERATION_CANCELED");
      assert.equal(Reflect.get(caught as object, "status"), 499);
      assert.equal(imagePosts(fixture.calls).length, 1);
    });
  });

  it("a body that stalls after the headers: the generation timeout ends the read as 504 with one POST", async () => {
    const answer = stalledAnswer();
    await execute("classic", true, () => answer.response, async (fixture, run) => {
      let caught: unknown;
      await bounded(run().catch((error: unknown) => { caught = error; }));
      assert.equal(Reflect.get(caught as object, "code"), "GENERATION_TIMEOUT");
      assert.equal(Reflect.get(caught as object, "status"), 504);
      assert.equal(imagePosts(fixture.calls).length, 1);
    }, [], 150);
  });

  it("an empty answer is unknown, not a retry", async () => {
    await execute("classic", true, () => new Response(null), async (fixture, run) => {
      let caught: unknown;
      await run().catch((error: unknown) => { caught = error; });
      assert.equal(Reflect.get(caught as object, "code"), "GROK_NETWORK_FAILED");
      assert.equal((await verdictOf(caught)).state, "unknown");
      assert.equal(imagePosts(fixture.calls).length, 1);
    });
  });
});

/** Imported late: pulling lib/ in before the route harness isolates the store root would bind it to the real config dir. */
async function verdictOf(error: unknown) {
  const { classifyDispatchError } = await import("../lib/engine/classify.ts");
  return classifyDispatchError(error, { canceled: false, hasTaskId: false, supportsReconcile: false, submitted: true });
}

async function assertUnknownTooLarge(error: unknown) {
  assert.ok(error instanceof Error);
  assert.equal(Reflect.get(error, "code"), "GROK_IMAGE_RESPONSE_TOO_LARGE");
  assert.equal(Reflect.get(error, "status"), 502);
  assert.equal(Reflect.get(error, "outcome"), "unknown");
  const verdict = await verdictOf(error);
  assert.equal(verdict.state, "unknown");
  assert.equal(verdict.code, "GROK_IMAGE_RESPONSE_TOO_LARGE");
}
