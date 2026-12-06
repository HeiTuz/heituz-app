import assert from "node:assert/strict";
import { after, test } from "node:test";
import { falSetup, runFal, type FalSetup } from "./_falHarness.ts";
import { tinyPng } from "./_fakeProvider.ts";

/** A seedream-5-5 run on a development build with only a KIE key: the engine succeeds through a recording fetch and the fal queue is never hit. */

let s: FalSetup | undefined;
after(async () => { if (s) { await s.fx.close(); await s.fake.close(); } });

test("a signed-out development run with only a KIE key succeeds through KIE and never reaches the fal queue", async () => {
  const png = await tinyPng();
  const kieFetch = (async (url: string) => {
    const body = url.endsWith("/createTask") ? { code: 200, data: { taskId: "task-1" } }
      : { code: 200, data: { state: "success", resultJson: JSON.stringify({ resultUrls: ["https://tempfile.aiquickdraw.com/r.png"] }), creditsConsumed: 6.3 } };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  s = await falSetup({ context: { falPort: undefined, kieApiKey: "kie-test-key", kieFetch, falDownloadImage: async () => ({ bytes: new Uint8Array(png), contentType: "image/png" }) } });
  const { attempt } = await runFal(s.fx, s.session(), "kie-dev-ok", { model: "seedream-5-5", size: "fal:1:1:1.5K", quality: "medium", format: "png" });
  assert.equal(attempt!.status, "succeeded");
  assert.equal(s.fake.posts.length + s.fake.requests.size, 0);
});
