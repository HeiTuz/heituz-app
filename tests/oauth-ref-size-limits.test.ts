/**
 * Reference size/count limits on the GPT (oauth) classic lane after OAUTH_MAX_EDIT_IMAGES was
 * raised to 16 (lib/oauthImages.ts) and config.limits.maxRefCount defaulted to 16. The size limit
 * (config.limits.maxRefB64Bytes, 7MiB) was NOT raised with it, so a 16-reference request that
 * busts the per-reference byte limit must still fail explicitly before any upstream POST —
 * never a silent trim or a downstream rejection. validateAndNormalizeRefs (lib/refs.ts) emits
 * REF_TOO_LARGE / REF_TOO_MANY and the classic route surfaces them as `fail(400, {error, code})`.
 *
 * The whole-request body limit (server.bodyLimit, 50mb) is applied by server.ts before any route; the route harness has its own
 * fixed parser, so that gate is pinned separately in tests/oauth-ref-body-limit.test.ts.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";
import { imagesJson } from "./_oauthNativeFixture.ts";

const OAUTH_BASE = { provider: "oauth", model: "gpt-6-luna", prompt: "ref size fixture", quality: "high", size: "1024x1024", moderation: "low",
  mode: "direct", reasoningEffort: "medium", webSearchEnabled: false, searchMode: "off", sizeNudge: false, format: "png" };

async function uploadedImageCount(call: UpstreamCall) {
  const form = await new Request(call.url, { method: "POST", headers: call.headers, body: call.raw as unknown as BodyInit }).formData();
  return form.getAll("image").length;
}

if (executionTestProcess(import.meta.url)) describe("oauth reference size limits (16-ref raise regression)", { concurrency: false }, () => {
  let harness: RouteHarness;
  let red: string, green: string;
  before(async () => {
    harness = await openRouteHarness();
    red = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#ff0000" } }).png().toBuffer()).toString("base64");
    green = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#00ff00" } }).png().toBuffer()).toString("base64");
  });
  after(async () => { await harness?.close(); });

  const refs = (count: number) => Array.from({ length: count }, () => green);

  it("16 small references are accepted on the oauth classic lane with exactly one upstream POST (size-limit control group)", async () => {
    await harness.run("classic", { upstream: () => imagesJson(red) }, async (f) => {
      const response = await f.post({ ...OAUTH_BASE, references: refs(16) });
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.equal(f.calls.length, 1);
      assert.equal(await uploadedImageCount(f.calls[0]!), 16);
    });
  });

  it("one reference over config.limits.maxRefB64Bytes is a 400 REF_TOO_LARGE before any POST", async () => {
    await harness.run("classic", { upstream: () => assert.fail("an oversized reference was sent") }, async (f) => {
      // The b64 length check (lib/refs.ts) runs before base64 validity, so a plain overlong
      // string is enough — no valid PNG required. The limit is read live from the config the
      // test asserts against, so the string is always exactly one byte over it.
      const maxB64Bytes = f.ctx.config.limits.maxRefB64Bytes;
      const oversized = "A".repeat(maxB64Bytes + 1);
      const references = [...refs(15), oversized];
      assert.equal(references.length, 16, "count gate must pass so the size gate is what fires");
      const response = await f.post({ ...OAUTH_BASE, references });
      assert.equal(response.status, 400);
      const body = await response.json();
      assert.equal(body.code, "REF_TOO_LARGE");
      assert.match(body.error, new RegExp(`exceeds ${maxB64Bytes} bytes`));
      await f.waitSettled();
      assert.equal(f.calls.length, 0);
    });
  });

  it("17 references are a 400 REF_TOO_MANY before any POST (shared maxRefCount gate)", async () => {
    await harness.run("classic", { upstream: () => assert.fail("over-count references were sent") }, async (f) => {
      assert.equal(f.ctx.config.limits.maxRefCount, 16, "the shared gate this case pins is the 16 the GPT lane was raised to");
      const response = await f.post({ ...OAUTH_BASE, references: refs(17) });
      assert.equal(response.status, 400);
      const body = await response.json();
      assert.equal(body.code, "REF_TOO_MANY");
      assert.match(body.error, /may not exceed 16 items/);
      await f.waitSettled();
      assert.equal(f.calls.length, 0);
    });
  });
});
