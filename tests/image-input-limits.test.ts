/**
 * Input-image limits (image lane upgrades, S3): the upstream receives every image a request names or none. One limit per lane
 * (registry `referenceLimits`, the GPT lane's OAUTH_MAX_EDIT_IMAGES = 16, measured 2026-10-15 in live matrix A40), counted the way
 * the upstream counts: the edit source and a GPT `guide` mask each take a slot (generation 16, edit source + 15 references,
 * guide-mask edit source + mask + 14 references). Grok stays at 5. Over the limit is a 400 before any POST, never a silent trim. Also: GPT output sizes are
 * checked before the POST, and generation references are compressed like edit inputs.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";
import { imagesJson } from "./_oauthNativeFixture.ts";

const ARTIFACT = "https://fixture.invalid/limit.png";
const OAUTH_BASE = { provider: "oauth", model: "gpt-6-luna", prompt: "limit fixture", quality: "high", size: "1024x1024", moderation: "low",
  mode: "direct", reasoningEffort: "medium", webSearchEnabled: false, searchMode: "off", sizeNudge: false, format: "png" };

async function uploads(call: UpstreamCall) {
  const form = await new Request(call.url, { method: "POST", headers: call.headers, body: call.raw as unknown as BodyInit }).formData();
  return form.getAll("image").map((file) => (file as File).type);
}

if (executionTestProcess(import.meta.url)) describe("input image limits", { concurrency: false }, () => {
  let harness: RouteHarness;
  let red: string, green: string, mask: string;
  before(async () => {
    harness = await openRouteHarness();
    red = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#ff0000" } }).png().toBuffer()).toString("base64");
    green = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#00ff00" } }).png().toBuffer()).toString("base64");
    mask = (await sharp(Buffer.from(green, "base64")).ensureAlpha(0.5).png().toBuffer()).toString("base64");
  });
  after(async () => { await harness?.close(); });

  const refs = (count: number) => Array.from({ length: count }, () => green);
  async function seedNode(f: Parameters<Parameters<RouteHarness["run"]>[2]>[0], nodeId: string) {
    const { saveNode } = await import("../lib/nodeStore.ts");
    await saveNode(f.ctx.rootDir, { nodeId, b64: red, meta: { format: "png" }, generatedDir: f.generatedDir });
  }

  it("laneMaxReferences is the capability list's maxReferences, read from the registry", async () => {
    await harness.run("classic", { upstream: () => assert.fail("a lookup is not a request") }, async () => {
      // Loaded here, after the harness has isolated the config root: config.ts reads it at import.
      const { buildServerModelCapabilities, laneMaxReferences } = await import("../lib/modelCapabilities.ts");
      const { maxReferences, selectModelCapability } = await import("../shared/capability/select.ts");
      const list = buildServerModelCapabilities(16).capabilities;
      for (const [lane, model] of [["oauth", "gpt-6-luna"], ["grok", "grok-imagine-image"], ["gemini-api", "nano-banana-2"]] as const) {
        for (const hasSource of [false, true]) {
          assert.equal(laneMaxReferences(lane, hasSource, 16), maxReferences(selectModelCapability(list, { lane, model })!, hasSource), `${lane} ${hasSource}`);
        }
      }
      assert.deepEqual([laneMaxReferences("oauth", false, 16), laneMaxReferences("oauth", true, 16)], [16, 15], "the app default");
      assert.deepEqual([laneMaxReferences("oauth", false, 20), laneMaxReferences("oauth", true, 20)], [16, 15], "a higher cap does not lift the GPT lane past 16");
      assert.deepEqual([laneMaxReferences("oauth", false, 5), laneMaxReferences("oauth", true, 5)], [5, 4], "a user who set the cap to 5 keeps 5");
      assert.deepEqual([laneMaxReferences("oauth", false, 3), laneMaxReferences("oauth", true, 3)], [3, 2], "the app cap can only lower it");
      assert.deepEqual([laneMaxReferences("grok", false, 16), laneMaxReferences("grok", true, 16)], [5, 4], "Grok keeps its own 5 under the default cap");
      assert.deepEqual([laneMaxReferences("grok", false, 12), laneMaxReferences("grok", true, 12)], [5, 4]);
      assert.deepEqual([laneMaxReferences("gemini-api", false, 16), laneMaxReferences("gemini-api", true, 16)], [3, 2]);
      assert.equal(laneMaxReferences("api", true, 5), undefined, "a lane that declares no limit is not held to one here");
      assert.equal(laneMaxReferences("no-such-lane", false, 5), undefined);
    });
  });

  it("GPT node edit: the source and fifteen references go out as sixteen images in one POST", async () => {
    await harness.run("node", { upstream: () => imagesJson(red) }, async (f) => {
      await seedNode(f, "n_parent");
      const response = await f.post({ ...OAUTH_BASE, parentNodeId: "n_parent", references: refs(15) });
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.equal(f.calls.length, 1);
      assert.equal((await uploads(f.calls[0]!)).length, 16);
    });
  });

  it("GPT node edit: a sixteenth reference next to the source is refused with the allowed count and nothing is sent", async () => {
    await harness.run("node", { upstream: () => assert.fail("over the limit was sent") }, async (f) => {
      await seedNode(f, "n_parent");
      const response = await f.post({ ...OAUTH_BASE, parentNodeId: "n_parent", references: refs(16) });
      assert.equal(response.status, 400);
      const body = await response.json();
      assert.equal(body.error.code, "TOO_MANY_INPUT_IMAGES");
      assert.match(body.error.message, /at most 15 reference image/);
      await f.waitSettled();
      assert.equal(f.calls.length, 0);
    });
  });

  it("GPT node generation: sixteen references are one POST with sixteen images; a seventeenth is refused before any POST", async () => {
    await harness.run("node", { upstream: () => imagesJson(red) }, async (f) => {
      const response = await f.post({ ...OAUTH_BASE, references: refs(16) });
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.equal(f.calls.length, 1);
      assert.deepEqual(await uploads(f.calls[0]!), Array(16).fill("image/jpeg"));
    });
    await harness.run("node", { upstream: () => assert.fail("seventeen references were sent") }, async (f) => {
      const response = await f.post({ ...OAUTH_BASE, references: refs(17) });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.code, "REF_TOO_MANY");
      await f.waitSettled();
      assert.equal(f.calls.length, 0);
    });
  });

  it("GPT generation: sixteen references are one POST with sixteen images, each compressed like an edit input", async () => {
    await harness.run("classic", { upstream: () => imagesJson(red) }, async (f) => {
      const response = await f.post({ ...OAUTH_BASE, references: refs(16) });
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.equal(f.calls.length, 1);
      assert.deepEqual(await uploads(f.calls[0]!), Array(16).fill("image/jpeg"));
    });
  });

  it("GPT generation: five references still go out as five images", async () => {
    await harness.run("classic", { upstream: () => imagesJson(red) }, async (f) => {
      const response = await f.post({ ...OAUTH_BASE, references: refs(5) });
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.equal(f.calls.length, 1);
      assert.deepEqual(await uploads(f.calls[0]!), Array(5).fill("image/jpeg"));
    });
  });

  it("GPT generation: a seventeenth reference is refused with REF_TOO_MANY and nothing is sent", async () => {
    await harness.run("classic", { upstream: () => assert.fail("seventeen references were sent") }, async (f) => {
      const response = await f.post({ ...OAUTH_BASE, references: refs(17) });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, "REF_TOO_MANY");
      await f.waitSettled();
      assert.equal(f.calls.length, 0);
    });
  });

  it("GPT generation: a reference that is not an image is a 400 with no POST", async () => {
    await harness.run("classic", { upstream: () => assert.fail("an undecodable reference was sent") }, async (f) => {
      const response = await f.post({ ...OAUTH_BASE, references: [Buffer.from("not an image at all").toString("base64")] });
      assert.equal(response.status, 400);
      const body = await response.json();
      // The pipeline reports any refused 4xx as the INVALID_REQUEST class; the message carries the cause.
      assert.equal(body.code, "INVALID_REQUEST");
      assert.match(body.error, /could not be decoded as an image/);
      await f.waitSettled();
      assert.equal(f.calls.length, 0);
    });
  });

  it("rawReferences sends OAuth references as given (alpha kept, data URL prefix dropped); the default re-encodes to JPEG", async () => {
    await harness.run("classic", { upstream: () => imagesJson(red) }, async (f) => {
      const { generateMultimodeViaResponses } = await import("../lib/responsesImageAdapter.ts");
      const options = { model: "gpt-6-luna", webSearchEnabled: false, maxImages: 1 };
      const dataUrl = `data:image/png;base64,${mask}`;
      await generateMultimodeViaResponses("oauth", "limit fixture", "high", "1024x1024", "low", [dataUrl], null, "direct", f.ctx, { ...options, rawReferences: true });
      await generateMultimodeViaResponses("oauth", "limit fixture", "high", "1024x1024", "low", [dataUrl], null, "direct", f.ctx, options);
      assert.equal(f.calls.length, 2);
      assert.deepEqual(await uploads(f.calls[0]!), ["image/png"]);
      assert.deepEqual(await uploads(f.calls[1]!), ["image/jpeg"]);
      const form = await new Request(f.calls[0]!.url, { method: "POST", headers: f.calls[0]!.headers, body: f.calls[0]!.raw as unknown as BodyInit }).formData();
      const sent = Buffer.from(await (form.get("image") as File).arrayBuffer());
      assert.equal((await sharp(sent).metadata()).hasAlpha, true);
    });
  });

  // No route takes references together with a mask (the edit route passes references: []), so the guide-mask limit is
  // exercised at admission and adapter level here, not through a request.
  it("GPT guide-mask edit: fourteen references, the source and the mask are sixteen images, the mask last; the fifteenth reference is refused", async () => {
    await harness.run("edit", { upstream: () => imagesJson(red) }, async (f) => {
      const { editViaResponses } = await import("../lib/responsesImageAdapter.ts");
      const { checkImageExecutionAdmission } = await import("../lib/providers/execution/admission.ts");
      const admit = (referenceCount: number) => checkImageExecutionAdmission(f.ctx, {
        provider: "oauth", surface: "edit", referenceCount, hasSource: true, hasMaskGuide: true });
      assert.equal(admit(14), null);
      assert.equal(admit(15)?.code, "TOO_MANY_INPUT_IMAGES");
      assert.match(admit(15)!.message, /at most 14 reference image/);
      await editViaResponses("oauth", "limit fixture", red, "high", "1024x1024", "low", "direct", f.ctx, null,
        { model: "gpt-6-luna", webSearchEnabled: false, references: refs(14), mask });
      assert.equal(f.calls.length, 1);
      assert.deepEqual(await uploads(f.calls[0]!), [...Array(15).fill("image/jpeg"), "image/png"]);
    });
  });

  it("admission counts the edit source and the guide mask against the lane limit, per lane", async () => {
    await harness.run("classic", { upstream: () => assert.fail("admission is not a request") }, async (f) => {
      const { checkImageExecutionAdmission } = await import("../lib/providers/execution/admission.ts");
      const withCap = (maxRefCount: number) => { f.ctx.config = { ...f.ctx.config, limits: { ...f.ctx.config.limits, maxRefCount } }; };
      const admit = (provider: "oauth" | "grok" | "api", referenceCount: number, extra: { hasSource?: boolean; hasMaskGuide?: boolean } = {}) =>
        checkImageExecutionAdmission(f.ctx, { provider, surface: "node", referenceCount, ...extra })?.code ?? null;
      const over = "TOO_MANY_INPUT_IMAGES";
      // The cap is raised past the GPT lane's 16 here, so it is the lane's own limit that answers.
      withCap(20);
      assert.deepEqual([admit("oauth", 16), admit("oauth", 17)], [null, over], "GPT generation: sixteen");
      assert.deepEqual([admit("oauth", 15, { hasSource: true }), admit("oauth", 16, { hasSource: true })], [null, over], "GPT edit: source + fifteen");
      assert.deepEqual([admit("oauth", 14, { hasSource: true, hasMaskGuide: true }), admit("oauth", 15, { hasSource: true, hasMaskGuide: true })], [null, over], "GPT guide-mask edit: source + mask + fourteen");
      assert.deepEqual([admit("oauth", 15, { hasMaskGuide: true }), admit("oauth", 16, { hasMaskGuide: true })], [null, over], "a guide mask alone takes one slot too");
      assert.deepEqual([admit("grok", 5), admit("grok", 6)], [null, over], "Grok generation: five");
      assert.deepEqual([admit("grok", 4, { hasSource: true }), admit("grok", 5, { hasSource: true })], [null, over], "Grok edit: source + four");
      assert.equal(admit("api", 50, { hasSource: true }), null, "a lane with no declared limit is left to its own checks");
      // A cap the user lowered holds the GPT lane below its 16.
      withCap(12);
      assert.deepEqual([admit("oauth", 12), admit("oauth", 13)], [null, over], "the app cap lowers GPT generation");
      assert.deepEqual([admit("oauth", 11, { hasSource: true }), admit("oauth", 12, { hasSource: true })], [null, over], "the app cap lowers GPT edit");
    });
  });

  it("Grok generation: five references are one edits POST with five images; six are refused before any POST, the lane keeps its own 5", async () => {
    const upstream = (call: UpstreamCall) => {
      if (call.method === "GET") return new Response(Buffer.from(red, "base64"), { headers: { "content-type": "image/png" } });
      if (call.url.endsWith("/chat/completions")) {
        return Response.json({ choices: [{ message: { tool_calls: [{ type: "function", function: { name: "generate_image", arguments: JSON.stringify({ prompt: "planned" }) } }] } }] });
      }
      return Response.json({ data: [{ url: ARTIFACT }], usage: { cost_in_usd_ticks: 1 } });
    };
    const body = { provider: "grok", prompt: "grok limit fixture", model: "grok-imagine-image", n: 1, maxImages: 1, webSearchEnabled: false, async: true };
    await harness.run("classic", { upstream }, async (f) => {
      assert.equal((await f.post({ ...body, references: refs(5) })).status, 202);
      assert.equal((await f.waitTerminal()).event, "done");
      await f.waitSettled();
      const edits = f.calls.filter((call) => call.url.endsWith("/images/edits"));
      assert.equal(edits.length, 1);
      assert.equal(JSON.parse(edits[0]!.body).images.length, 5);
    });
    await harness.run("classic", { upstream: () => assert.fail("six references were sent") }, async (f) => {
      const refused = await f.post({ ...body, references: refs(6) });
      assert.equal(refused.status, 400);
      assert.equal((await refused.json()).code, "GROK_REF_TOO_MANY", "six passes the shared 16 and the Grok lane's own 5 refuses it");
      await f.waitSettled();
      assert.equal(f.calls.length, 0);
    });
  });

  for (const [size, expected] of [["1000x1000", 400], ["1024x1536", 200]] as const) {
    it(`GPT classic size ${size}: ${expected === 400 ? "refused as INVALID_SIZE with no POST" : "one POST"}`, async () => {
      await harness.run("classic", { upstream: () => (expected === 400 ? assert.fail("bad size was sent") : imagesJson(red)) }, async (f) => {
        const response = await f.post({ ...OAUTH_BASE, size });
        assert.equal(response.status, expected);
        if (expected === 400) assert.equal((await response.json()).code, "INVALID_SIZE");
        await f.waitSettled();
        assert.equal(f.calls.length, expected === 400 ? 0 : 1);
      });
    });
  }
});
