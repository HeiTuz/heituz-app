/**
 * The Grok image planner is off by default (`grokProvider.planner`): prompt refining is MPW's job, so the classic form, its
 * batch of n, the multimode sequence and the edit route send the user's sentence to grok-imagine as it is, with no planner chat
 * call, no web search and no revised prompt. Switching the flag on gives the old stages back. The node paths are in
 * tests/grok-node-direct-skips-planner.test.ts. Every count is taken at the fake upstream; nothing under the route is mocked.
 * The same file holds the `qualityHigh` wire switch, which rides on the same payload builders.
 */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteCase, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";

const MODEL = "grok-imagine-image";
const PROMPT = "a woman in a linen shirt reading by the window";
const PLANNED = "planned rewrite that the user never wrote";

const imageCalls = (f: RouteCase) => f.calls.filter((call) => call.method === "POST" && /\/images\/(generations|edits)$/.test(call.url));
const countOf = (f: RouteCase, suffix: string) => f.calls.filter((call) => call.method === "POST" && call.url.endsWith(suffix)).length;
const wire = (call: UpstreamCall) => JSON.parse(call.body) as Record<string, unknown>;

async function sidecars(f: RouteCase): Promise<Array<Record<string, unknown>>> {
  const names = (await readdir(f.generatedDir)).filter((name) => name.endsWith(".json"));
  return await Promise.all(names.map(async (name) => JSON.parse(await readFile(join(f.generatedDir, name), "utf8")) as Record<string, unknown>));
}

if (executionTestProcess(import.meta.url)) describe("the Grok image planner is off by default", { concurrency: false }, () => {
  let harness: RouteHarness;
  let png: Buffer;
  let b64: string;
  before(async () => {
    harness = await openRouteHarness();
    png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#2367ab" } }).png().toBuffer();
    b64 = png.toString("base64");
  });
  after(async () => { await harness?.close(); });

  const upstream = (call: UpstreamCall): Response | Promise<Response> => {
    if (call.method === "GET") return new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } });
    if (call.url.endsWith("/responses")) return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "brief" }] }] });
    if (call.url.endsWith("/chat/completions")) {
      return Response.json({ choices: [{ message: { tool_calls: [{ type: "function", function: { name: "generate_image", arguments: JSON.stringify({ prompt: PLANNED }) } }] } }] });
    }
    assert.match(call.url, /\/images\/(generations|edits)$/);
    const n = Number((JSON.parse(call.body) as { n?: number }).n ?? 1);
    return Response.json({ data: Array.from({ length: n }, (_, index) => ({ url: `https://fixture.invalid/off-${index}.png` })), usage: { cost_in_usd_ticks: 5 } });
  };
  const batchLane = (f: RouteCase) => {
    f.ctx.config = { ...f.ctx.config, imageLane: { grokB64: false, outputCompression: false, maskField: "guide", partialImages: 0, batchN: true } };
  };
  const run = (surface: "classic" | "multimode" | "edit", grokPlanner: boolean, body: (f: RouteCase) => Promise<void>) =>
    harness.run(surface, { upstream, grokPlanner }, body);
  const classicBody = { provider: "grok", prompt: PROMPT, model: MODEL, quality: "medium", webSearchEnabled: true, sizeNudge: false, async: true };

  it("classic, one image: no planner or search call, the sentence on the wire, no revised prompt", async () => {
    await run("classic", false, async (f) => {
      assert.equal((await f.post({ ...classicBody, n: 1 })).status, 202);
      assert.equal((await f.waitTerminal()).event, "done");
      await f.waitSettled();
      assert.equal(countOf(f, "/chat/completions"), 0);
      assert.equal(countOf(f, "/responses"), 0);
      assert.deepEqual(imageCalls(f).map((call) => wire(call).prompt), [PROMPT]);
      const [meta] = await sidecars(f);
      assert.equal(meta!.revisedPrompt, null);
      assert.equal(meta!.webSearchCalls, 0);
    });
  });

  it("classic n = 4 as four requests: still no planner or search, the same sentence four times", async () => {
    await run("classic", false, async (f) => {
      assert.equal((await f.post({ ...classicBody, n: 4 })).status, 202);
      assert.equal((await f.waitTerminal()).event, "done");
      await f.waitSettled();
      assert.equal(countOf(f, "/chat/completions"), 0);
      assert.equal(countOf(f, "/responses"), 0);
      assert.deepEqual(imageCalls(f).map((call) => wire(call).prompt), Array(4).fill(PROMPT));
      for (const meta of await sidecars(f)) assert.equal(meta.revisedPrompt, null);
    });
  });

  it("classic n = 4 as one batch request (imageLane.batchN): one POST with n: 4, no planner or search", async () => {
    await run("classic", false, async (f) => {
      batchLane(f);
      assert.equal((await f.post({ ...classicBody, n: 4 })).status, 202);
      assert.equal((await f.waitTerminal()).event, "done");
      await f.waitSettled();
      assert.equal(countOf(f, "/chat/completions"), 0);
      assert.equal(countOf(f, "/responses"), 0);
      const posts = imageCalls(f);
      assert.equal(posts.length, 1);
      assert.equal(wire(posts[0]!).n, 4);
      assert.equal(wire(posts[0]!).prompt, PROMPT);
      const metas = await sidecars(f);
      assert.equal(metas.length, 4);
      for (const meta of metas) assert.equal(meta.revisedPrompt, null);
    });
  });

  it("multimode: every image carries the sentence as written, with no `[Image i of n]` cue and no planner or search call", async () => {
    await run("multimode", false, async (f) => {
      assert.equal((await f.post({ provider: "grok", prompt: PROMPT, model: MODEL, maxImages: 2, webSearchEnabled: true, async: true })).status, 202);
      assert.equal((await f.waitTerminal()).event, "done");
      await f.waitSettled();
      assert.equal(countOf(f, "/chat/completions"), 0);
      assert.equal(countOf(f, "/responses"), 0);
      assert.deepEqual(imageCalls(f).map((call) => wire(call).prompt), [PROMPT, PROMPT]);
      for (const meta of await sidecars(f)) assert.equal(meta.revisedPrompt, null);
    });
  });

  it("edit: no planner or search call, the sentence goes to the edits endpoint, and no revised prompt is claimed", async () => {
    await run("edit", false, async (f) => {
      const response = await f.post({ provider: "grok", prompt: PROMPT, image: b64, model: MODEL, webSearchEnabled: true });
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.equal(countOf(f, "/chat/completions"), 0);
      assert.equal(countOf(f, "/responses"), 0);
      const posts = imageCalls(f);
      assert.equal(posts.length, 1);
      assert.match(posts[0]!.url, /\/images\/edits$/);
      assert.equal(wire(posts[0]!).prompt, PROMPT);
      const body = await response.json() as Record<string, unknown>;
      assert.equal(body.revisedPrompt ?? null, null);
      for (const meta of await sidecars(f)) assert.equal(meta.revisedPrompt ?? null, null);
    });
  });

  it("planner on: classic plans once and searches once, and the planner's rewrite is what Grok draws", async () => {
    await run("classic", true, async (f) => {
      assert.equal((await f.post({ ...classicBody, n: 2 })).status, 202);
      assert.equal((await f.waitTerminal()).event, "done");
      await f.waitSettled();
      assert.equal(countOf(f, "/chat/completions"), 1, "one shared plan");
      assert.equal(countOf(f, "/responses"), 1);
      assert.deepEqual(imageCalls(f).map((call) => wire(call).prompt), [PLANNED, PLANNED]);
      for (const meta of await sidecars(f)) assert.equal(meta.revisedPrompt, PLANNED);
    });
  });

  it("planner on: multimode plans and searches once per image with the index cue", async () => {
    await run("multimode", true, async (f) => {
      assert.equal((await f.post({ provider: "grok", prompt: PROMPT, model: MODEL, maxImages: 2, webSearchEnabled: true, async: true })).status, 202);
      assert.equal((await f.waitTerminal()).event, "done");
      await f.waitSettled();
      assert.equal(countOf(f, "/chat/completions"), 2);
      assert.equal(countOf(f, "/responses"), 2);
      assert.deepEqual(imageCalls(f).map((call) => wire(call).prompt), [PLANNED, PLANNED]);
      const planners = f.calls.filter((call) => call.url.endsWith("/chat/completions"));
      assert.ok(planners[0]!.body.includes("[Image 1 of 2]") && planners[1]!.body.includes("[Image 2 of 2]"));
    });
  });

  describe("qualityHigh", () => {
    it("high goes upstream as auto unless the setting says high; only the 2.0 model carries a quality", async () => {
      const { grokImageQuality, grokQualityHigh } = await import("../lib/grokImageCore.ts");
      assert.equal(grokImageQuality("grok-imagine-image-2.0", "high"), "auto");
      assert.equal(grokImageQuality("grok-imagine-image-2.0", "high", "auto"), "auto");
      assert.equal(grokImageQuality("grok-imagine-image-2.0", "high", "high"), "high");
      assert.equal(grokImageQuality("grok-imagine-image-2.0", "medium", "high"), "medium");
      assert.equal(grokImageQuality("grok-imagine-image", "high", "high"), undefined);
      assert.equal(grokQualityHigh({ config: { grokProvider: {} } } as never), "auto");
      assert.equal(grokQualityHigh({ config: { grokProvider: { qualityHigh: "high" } } } as never), "high");
    });

    for (const [setting, expected] of [[undefined, "auto"], ["auto", "auto"], ["high", "high"]] as const) {
      it(`classic high with qualityHigh=${setting ?? "unset"} sends quality: "${expected}"`, async () => {
        await run("classic", false, async (f) => {
          if (setting) f.ctx.config = { ...f.ctx.config, grokProvider: { ...f.ctx.config.grokProvider, qualityHigh: setting } };
          assert.equal((await f.post({ ...classicBody, quality: "high", n: 1 })).status, 202);
          assert.equal((await f.waitTerminal()).event, "done");
          await f.waitSettled();
          const [post] = imageCalls(f);
          assert.equal(wire(post!).model, "grok-imagine-image-2.0");
          assert.equal(wire(post!).quality, expected);
        });
      });
    }

    it("edit and multimode read the same setting", async () => {
      await run("edit", false, async (f) => {
        f.ctx.config = { ...f.ctx.config, grokProvider: { ...f.ctx.config.grokProvider, qualityHigh: "high" } };
        assert.equal((await f.post({ provider: "grok", prompt: PROMPT, image: b64, model: MODEL, quality: "high" })).status, 200);
        await f.waitSettled();
        assert.equal(wire(imageCalls(f)[0]!).quality, "high");
      });
      await run("multimode", false, async (f) => {
        f.ctx.config = { ...f.ctx.config, grokProvider: { ...f.ctx.config.grokProvider, qualityHigh: "high" } };
        assert.equal((await f.post({ provider: "grok", prompt: PROMPT, model: MODEL, quality: "high", maxImages: 2, async: true })).status, 202);
        assert.equal((await f.waitTerminal()).event, "done");
        await f.waitSettled();
        assert.deepEqual(imageCalls(f).map((call) => wire(call).quality), ["high", "high"]);
      });
    });
  });
});
