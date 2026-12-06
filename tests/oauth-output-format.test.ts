import assert from "node:assert/strict";
import { after, before, test, mock } from "node:test";
import { executionTestProcess } from "./_executionTestProcess.ts";
import type { OAuthImageJob } from "../lib/oauthImages.ts";

// S7: the GPT native lane forwards output_format without a switch and output_compression only with
// imageLane.outputCompression on and a jpeg/webp format. Counted at the fake upstream (oauthFetch).

if (executionTestProcess(import.meta.url)) {
  let run: typeof import("../lib/oauthImages.ts").runOAuthImageJob;
  let toJson: typeof import("../lib/codexBackend/normalize.ts").editsFormToJson;
  let base: OAuthImageJob;
  let calls: Array<{ path: string; init: RequestInit }>;
  let answerFormat: string | null;
  const originalFetch = globalThis.fetch;
  before(async () => {
    globalThis.fetch = async () => { throw new Error("Unexpected real network call"); };
    mock.module(new URL("../lib/codexBackend/index.ts", import.meta.url).href, { namedExports: {
      oauthFetch: async (_ctx: unknown, path: string, init: RequestInit) => {
        calls.push({ path, init });
        return new Response(JSON.stringify({ data: [{ b64_json: "ZmFrZQ==" }], usage: { total_tokens: 1 },
          ...(answerFormat ? { output_format: answerFormat } : {}) }), { status: 200, headers: { "content-type": "application/json" } });
      },
    } });
    mock.module(new URL("../lib/inflight.ts", import.meta.url).href, { namedExports: { setJobPhase() {}, isJobCanceled: () => false } });
    const { config } = await import("../config.ts");
    ({ runOAuthImageJob: run } = await import("../lib/oauthImages.ts"));
    ({ editsFormToJson: toJson } = await import("../lib/codexBackend/normalize.ts"));
    base = {
      ctx: { config: { ...config, oauth: { ...config.oauth, generationTimeoutMs: 5_000, statusTimeoutMs: 1000 } },
        oauthReadyState: "ready", oauthTransport: "proxy", oauthUrl: "http://fixture.invalid" },
      scope: "output-format-test", model: "gpt-6-luna", mode: "direct", reasoningEffort: "low",
      webSearchEnabled: false, developerPrompt: "test", userText: "test", directPrompt: "test",
      images: [], maxImages: 1,
    };
  });
  after(() => { mock.restoreAll(); globalThis.fetch = originalFetch; });

  const withSwitch = (job: OAuthImageJob, on: boolean): OAuthImageJob => ({
    ...job, ctx: { ...job.ctx, config: { ...job.ctx.config, imageLane: { grokB64: false, outputCompression: on } } } as OAuthImageJob["ctx"],
  });
  const bodyOf = (index = 0) => JSON.parse(String(calls[index]?.init.body)) as Record<string, unknown>;

  test("jpeg is sent as output_format with the switch off, and the result carries the response format as its MIME", async () => {
    calls = []; answerFormat = "jpeg";
    const result = await run({ ...withSwitch(base, false), outputFormat: "jpeg" });
    assert.equal(calls.length, 1);
    assert.equal(bodyOf().output_format, "jpeg");
    assert.equal(result.images[0]?.mime, "image/jpeg");
  });

  test("a response that omits output_format falls back to the requested format for the MIME", async () => {
    calls = []; answerFormat = null;
    const result = await run({ ...withSwitch(base, false), outputFormat: "jpeg" });
    assert.equal(bodyOf().output_format, "jpeg");
    assert.equal(result.images[0]?.mime, "image/jpeg");
  });

  test("without an output format the body has neither field and the image has no MIME", async () => {
    calls = []; answerFormat = null;
    const result = await run({ ...withSwitch(base, true), outputCompression: 60 });
    assert.equal("output_format" in bodyOf(), false);
    assert.equal("output_compression" in bodyOf(), false);
    assert.equal(result.images[0]?.mime, undefined);
  });

  test("compression 60 stays out of the body while the switch is off and goes in as 60 once it is on", async () => {
    answerFormat = null;
    calls = [];
    await run({ ...withSwitch(base, false), outputFormat: "jpeg", outputCompression: 60 });
    assert.equal("output_compression" in bodyOf(), false);
    calls = [];
    await run({ ...withSwitch(base, true), outputFormat: "jpeg", outputCompression: 60 });
    assert.equal(bodyOf().output_compression, 60);
    calls = [];
    await run({ ...withSwitch(base, true), outputFormat: "webp", outputCompression: 0 });
    assert.equal(bodyOf().output_compression, 0);
  });

  test("png never carries compression, and out-of-range or fractional values are dropped", async () => {
    answerFormat = null;
    calls = [];
    await run({ ...withSwitch(base, true), outputFormat: "png", outputCompression: 60 });
    assert.equal(bodyOf().output_format, "png");
    assert.equal("output_compression" in bodyOf(), false);
    for (const bad of [101, -1, 60.5]) {
      calls = [];
      await run({ ...withSwitch(base, true), outputFormat: "jpeg", outputCompression: bad });
      assert.equal("output_compression" in bodyOf(), false, String(bad));
    }
  });

  test("jpeg with a transparent background is a 400 before any POST", async () => {
    calls = [];
    await assert.rejects(run({ ...withSwitch(base, true), mode: "auto", outputFormat: "jpeg", background: "transparent" }), (error: unknown) => {
      assert.equal(Reflect.get(error as object, "status"), 400);
      assert.equal(Reflect.get(error as object, "code"), "TRANSPARENT_FORMAT_CONFLICT");
      return true;
    });
    assert.equal(calls.length, 0);
    await run({ ...withSwitch(base, true), outputFormat: "webp", background: "transparent" });
    assert.equal(calls.length, 1);
  });

  test("the edit form carries both fields and the Codex JSON keeps compression as a number only for jpeg/webp", async () => {
    answerFormat = null; calls = [];
    const image = { b64: Buffer.from("png-bytes").toString("base64"), mime: "image/png" };
    await run({ ...withSwitch(base, true), images: [image], outputFormat: "jpeg", outputCompression: 60 });
    assert.equal(calls[0]?.path, "/v1/images/edits");
    const form = calls[0]?.init.body as FormData;
    assert.equal(form.get("output_format"), "jpeg");
    assert.equal(form.get("output_compression"), "60");
    const json = await toJson(form);
    assert.equal(json.output_format, "jpeg");
    assert.equal(json.output_compression, 60);
    calls = [];
    await run({ ...withSwitch(base, false), images: [image], outputFormat: "jpeg", outputCompression: 60 });
    const offForm = calls[0]?.init.body as FormData;
    assert.equal(offForm.get("output_format"), "jpeg");
    assert.equal(offForm.get("output_compression"), null);
    const png = new FormData();
    png.set("output_format", "png"); png.set("output_compression", "60");
    assert.equal("output_compression" in await toJson(png), false);
    const bad = new FormData();
    bad.set("output_format", "webp"); bad.set("output_compression", "101");
    assert.equal("output_compression" in await toJson(bad), false);
  });
}
