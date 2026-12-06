import assert from "node:assert/strict";
import { after, before, test, mock } from "node:test";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { imagesJson } from "./_oauthNativeFixture.ts";
import type { OAuthImageJob } from "../lib/oauthImages.ts";

// The GPT OAuth image lane never resends a rejected image POST, 429 included. Counted at the
// fake upstream (oauthFetch); no setting or env turns resending back on.

const PER_MIN = "Rate limit reached for gpt-image-2-codex on input-images per min: Limit 4000, Used 4000.";

if (executionTestProcess(import.meta.url)) {
  let run: typeof import("../lib/oauthImages.ts").runOAuthImageJob;
  let base: OAuthImageJob;
  let upstream: (path: string, init: RequestInit) => Promise<Response>;
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.IMGGEN2_OAUTH_RATE_RETRY_MAX;
  before(async () => {
    process.env.IMGGEN2_OAUTH_RATE_RETRY_MAX = "5";
    globalThis.fetch = async () => { throw new Error("Unexpected real network call"); };
    mock.module(new URL("../lib/codexBackend/index.ts", import.meta.url).href, { namedExports: {
      oauthFetch: (_ctx: unknown, path: string, init: RequestInit) => upstream(path, init),
    } });
    mock.module(new URL("../lib/inflight.ts", import.meta.url).href, { namedExports: { setJobPhase() {}, isJobCanceled: () => false } });
    const { config } = await import("../config.ts");
    ({ runOAuthImageJob: run } = await import("../lib/oauthImages.ts"));
    base = {
      ctx: { config: { ...config, oauth: { ...config.oauth, generationTimeoutMs: 5_000, statusTimeoutMs: 1000 } },
        oauthReadyState: "ready", oauthTransport: "proxy", oauthUrl: "http://fixture.invalid" },
      scope: "replay-policy-test", model: "gpt-6-luna", mode: "direct", reasoningEffort: "low",
      webSearchEnabled: false, developerPrompt: "test", userText: "test", directPrompt: "test",
      images: [], maxImages: 1,
    };
  });
  after(() => {
    mock.restoreAll(); globalThis.fetch = originalFetch;
    if (originalEnv === undefined) delete process.env.IMGGEN2_OAUTH_RATE_RETRY_MAX;
    else process.env.IMGGEN2_OAUTH_RATE_RETRY_MAX = originalEnv;
  });

  const rejected = () => new Response(JSON.stringify({ error: { message: PER_MIN, code: "rate_limit_exceeded" } }),
    { status: 429, headers: { "content-type": "application/json", "retry-after": "3" } });

  test("a 429 with Retry-After: 3 sends the render POST once and reports transient / 3000", async () => {
    const paths: string[] = [];
    upstream = async (path) => { paths.push(path); return rejected(); };
    await assert.rejects(run(base), (error: unknown) => {
      assert.equal(Reflect.get(error as object, "status"), 429);
      assert.equal(Reflect.get(error as object, "rateLimit"), "transient");
      assert.equal(Reflect.get(error as object, "retryAfterMs"), 3000);
      return true;
    });
    assert.deepEqual(paths, ["/v1/images/generations"]);
  });

  test("a retry count from env or from the context config does not make the render POST repeat", async () => {
    const { config } = await import("../config.ts");
    assert.equal("maxRetries" in config.oauth.rateLimitRetry, false, "IMGGEN2_OAUTH_RATE_RETRY_MAX is not read");
    const forced = { ...base.ctx, config: { ...base.ctx.config, oauth: { ...base.ctx.config?.oauth,
      rateLimitRetry: { maxRetries: 5, baseDelayMs: 0, maxDelayMs: 0, maxTotalWaitMs: 100_000 } } } };
    let calls = 0;
    upstream = async () => { calls++; return rejected(); };
    await assert.rejects(run({ ...base, ctx: forced as OAuthImageJob["ctx"] }));
    assert.equal(calls, 1);
  });

  test("a successful render still sends one POST", async () => {
    let calls = 0;
    upstream = async () => { calls++; return imagesJson("ZmFrZQ=="); };
    const result = await run(base);
    assert.equal(calls, 1);
    assert.equal(result.images.length, 1);
  });
}
