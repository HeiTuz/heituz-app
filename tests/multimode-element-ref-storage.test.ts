import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, responsesSse } from "./_executionRouteHarness.ts";

// PRV-02: element references are stored relative to the generated folder. The multimode pipeline used to read them against
// the process cwd, so the selected element reached the model as notes only, with none of its pixels.
if (executionTestProcess(import.meta.url)) describe("multimode element references", () => {
  let harness: Awaited<ReturnType<typeof openRouteHarness>>;
  let createAsset: typeof import("../lib/assetsStore.ts").createAsset;
  let png: Buffer;
  before(async () => {
    harness = await openRouteHarness();
    ({ createAsset } = await import("../lib/assetsStore.js"));
    png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } }).png().toBuffer();
  });
  after(async () => { await harness?.close(); });

  const frames = (result: string) => [
    { type: "response.output_item.done", item: { type: "image_generation_call", result, revised_prompt: "stage" } },
    { type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
  ];

  async function submit(refs: string[], files: Record<string, Buffer>, outside = false): Promise<string[]> {
    let sent: string[] = [];
    await harness.run("multimode", {
      context: { apiKey: "sk-fixture-element" },
      upstream: () => responsesSse(frames(png.toString("base64"))),
    }, async (fixture) => {
      for (const [name, bytes] of Object.entries(files)) await writeFile(join(fixture.generatedDir, name), bytes);
      // A real file outside the generated folder, so only the containment check keeps it from being sent.
      if (outside) await writeFile(join(fixture.generatedDir, "..", "escape.png"), png);
      const element = createAsset({ kind: "element", name: "Hero", metadata: { elementKind: "character", name: "Hero", refs } });
      const response = await fixture.post({
        provider: "api", prompt: "The hero waves", maxImages: 1, async: true, model: "gpt-5.4", elementIds: [element.id],
      });
      assert.equal(response.status, 202);
      await fixture.waitTerminal();
      await fixture.waitSettled();
      assert.equal(fixture.calls.length, 1);
      const wire = JSON.parse(fixture.calls[0]!.body);
      const content: unknown = wire.input[1].content;
      sent = Array.isArray(content)
        ? (content as Array<{ type: string; image_url?: string }>).filter((part) => part.type === "input_image").map((part) => part.image_url!)
        : [];
    });
    return sent;
  }

  it("sends the stored file's bytes for a generated-folder-relative element reference", async () => {
    const sent = await submit(["hero.png"], { "hero.png": png });
    assert.deepEqual(sent, [`data:image/png;base64,${png.toString("base64")}`]);
  });

  it("does not read an element reference that climbs out of the generated folder", async () => {
    const sent = await submit(["../escape.png"], {}, true);
    assert.deepEqual(sent, []);
  });
});
