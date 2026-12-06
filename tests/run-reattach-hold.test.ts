import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import sharp from "sharp";
import { startHarness, type Harness } from "./_multiRunHarness.ts";

/**
 * What the form's "generate anew" over uploaded images relies on (P5b S10): after the images are attached again, the form's plan
 * request (dryRun) is refused with RUN_STEP_UNCERTAIN naming the held attempt when the form is that very request, images
 * included, and is answered with a plan when any value or image differs. The client reads the refusal as "same request".
 */

let h: Harness;
before(async () => { h = await startHarness("reattach-hold"); });
after(async () => { await h.stop(); });
beforeEach(() => { h.reset(); });

const png = async (red: number) => `data:image/png;base64,${(await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: red, g: 0, b: 0 } } }).png().toBuffer()).toString("base64")}`;
const bindings = (prompt: string, references: string[]) => ({ prompt, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low", references });
const form = (requestId: string, prompt: string, references: string[], over: Record<string, unknown> = {}) => ({ template: { id: "basic-image", bindings: bindings(prompt, references) }, requestId, ...over });

describe("the form's plan request over a held request that carried uploaded images", () => {
  it("is refused naming the held attempt when the same images are attached again, and planned when other images are", async () => {
    const prompt = `with a picture ${Date.now()}`;
    const [first, other] = [await png(200), await png(30)];
    h.script("drop");
    assert.equal((await h.post(form("ra-1", prompt, [first]))).status, 202);
    const view = await h.settled("ra-1");
    assert.equal(view.state, "unknown");
    const held = h.ledger.listAttempts(h.core().db, { runId: view.runId })[0]!.id;
    const same = await h.post(form("ra-2", prompt, [first], { dryRun: true }));
    assert.equal(same.status, 409);
    const refusal = (await same.json()) as { error: { code: string; details: { attemptId: string } } };
    assert.equal(refusal.error.code, "RUN_STEP_UNCERTAIN");
    assert.equal(refusal.error.details.attemptId, held);
    const different = await h.post(form("ra-3", prompt, [other], { dryRun: true }));
    assert.equal(different.status, 200, "another image is another wish: it is planned");
  });
});
