/** Image lane upgrades S6: a Grok edit sends its references after the source in one `images` array, in one POST. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import type { ImageExecutionRequest } from "../lib/providers/execution/types.ts";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";

const KEY = "xai-edit-ref-fixture";
const ARTIFACT = "https://fixture.invalid/edit-ref.png";

if (executionTestProcess(import.meta.url)) describe("S6 Grok edit references", { concurrency: false }, () => {
  let harness: Awaited<ReturnType<typeof openRouteHarness>>;
  let colors: Record<"red" | "green" | "blue", string>;
  before(async () => {
    harness = await openRouteHarness();
    const solid = async (background: string) =>
      (await sharp({ create: { width: 8, height: 8, channels: 3, background } }).png().toBuffer()).toString("base64");
    colors = { red: await solid("#ff0000"), green: await solid("#00ff00"), blue: await solid("#0000ff") };
  });
  after(async () => { await harness?.close(); });

  async function editWire(references: ImageExecutionRequest["references"]) {
    let wire: Record<string, unknown> = {};
    let posts = 0;
    const upstream = (call: UpstreamCall): Response => {
      if (call.method === "GET") return new Response(Buffer.from(colors.red, "base64"), { headers: { "content-type": "image/png" } });
      assert.match(call.url, /\/images\/edits$/);
      posts++;
      wire = JSON.parse(call.body);
      return Response.json({ data: [{ url: ARTIFACT }] });
    };
    await harness.run("edit", { context: { xaiApiKey: KEY }, upstream }, async (fixture) => {
      const request: ImageExecutionRequest = { surface: "edit", provider: "grok-api", signal: new AbortController().signal,
        requestId: fixture.requestId, prompt: "effective fixture", rawPrompt: "raw fixture", sourceImage: colors.red, mask: null,
        references, options: { model: "grok-imagine-image", quality: "medium", size: "1024x1024", moderation: "low",
          mode: "direct", reasoningEffort: "none", webSearchEnabled: false } };
      const { prepareImageExecution } = await import("../lib/providers/execution/index.ts");
      await fixture.trackWork((async () => (await prepareImageExecution(fixture.ctx, request)).execute())());
    });
    return { wire, posts };
  }

  const ref = (b64: string) => ({ b64, declaredMime: "image/png", detectedMime: "image/png" });
  const dataUrl = (b64: string) => `data:image/png;base64,${b64}`;

  it("two references: images has three entries, the source first, one POST", async () => {
    const { wire, posts } = await editWire([ref(colors.green), ref(colors.blue)]);
    assert.equal(posts, 1);
    assert.equal(wire.image, undefined);
    assert.deepEqual(wire.images, [colors.red, colors.green, colors.blue].map((b64) => ({ type: "image_url", url: dataUrl(b64) })));
    assert.equal(wire.prompt, "raw fixture");
  });

  it("no references: the single image object, as before", async () => {
    const { wire, posts } = await editWire([]);
    assert.equal(posts, 1);
    assert.equal(wire.images, undefined);
    assert.deepEqual(wire.image, { type: "image_url", url: dataUrl(colors.red) });
  });
});
