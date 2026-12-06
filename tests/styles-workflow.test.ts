import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import { engineFixture } from "./_engineFixture.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { loadUiModule } from "./_renderUi.ts";
import type { runStyleWorkflow, usesStyleWorkflow } from "../ui/src/components/styles/styleWorkflow.ts";
import type { styleReferenceLimit } from "../ui/src/components/styles/styleRunStore.ts";
import type * as confirmQueue from "../ui/src/lib/confirmQueue.ts";
import type { planOutcome } from "../ui/src/lib/runPlanDialogModel.ts";

type Runtime = Pick<typeof confirmQueue, "attachConfirmHost" | "subscribeConfirm" | "currentConfirm" | "settleConfirm">
  & { runStyleWorkflow: typeof runStyleWorkflow; usesStyleWorkflow: typeof usesStyleWorkflow;
    styleReferenceLimit: typeof styleReferenceLimit; planOutcome: typeof planOutcome };

const entry = `
  export * from "./ui/src/components/styles/styleWorkflow";
  export { styleReferenceLimit } from "./ui/src/components/styles/styleRunStore";
  export * from "./ui/src/lib/confirmQueue";
  export { planOutcome } from "./ui/src/lib/runPlanDialogModel";
`;
const selection = { provider: "fal", imageModel: "seedream-5-5" } as const;

test("only the development style selection enables the Seedream workflow", async () => {
  const product = await loadUiModule<Runtime>(entry);
  const dev = await loadUiModule<Runtime>(entry, [], '{"DEV":true}');
  assert.equal(product.usesStyleWorkflow(selection), false);
  assert.equal(dev.usesStyleWorkflow(selection), true);
  assert.equal(dev.usesStyleWorkflow({ ...selection, provider: "kie" }), false);
  assert.equal(dev.usesStyleWorkflow({ ...selection, imageModel: "retired" }), false);
});

test("styles quotes and confirms the selected Seedream edit through the development KIE port", async (context) => {
  const png = await tinyPng();
  const providerPosts: unknown[] = [];
  const fx = await engineFixture({ context: {
    distribution: "development", kieApiKey: "fixture-key", falPollDelayMs: 0,
    kieFetch: async (input, init) => {
      if (String(input).endsWith("/file-base64-upload")) {
        return Response.json({ code: 200, data: { downloadUrl: "https://files.example.com/style-input.png" } });
      }
      if (String(input).endsWith("/createTask")) {
        providerPosts.push(JSON.parse(String(init?.body)));
        return Response.json({ code: 200, data: { taskId: "style-task" } });
      }
      return Response.json({ code: 200, data: { state: "success", creditsConsumed: 6.3,
        resultJson: JSON.stringify({ resultUrls: ["https://tempfile.aiquickdraw.com/r.png"] }) } });
    },
    falDownloadImage: async () => ({ bytes: new Uint8Array(png), contentType: "image/png" }),
  } });
  const app = express();
  app.use(express.json());
  const { registerRunRoutes } = await import("../routes/runs.ts");
  registerRunRoutes(app, fx.ctx);
  const server = app.listen(0, "127.0.0.1");
  context.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); await fx.close(); });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const realFetch = globalThis.fetch;
  const posts: Array<{ dryRun?: boolean; expectedPlanHash?: string; spendCap?: number }> = [];
  let loseSubmitResponse = false;
  context.mock.method(globalThis, "fetch", (input: string, init?: RequestInit) => {
    assert.match(input, /^\/api\/runs(?:\?|$)/);
    if (init?.method === "POST") {
      const post = JSON.parse(String(init.body));
      posts.push(post);
      if (loseSubmitResponse && !post.dryRun) throw new TypeError("connection lost");
    }
    return realFetch(new URL(input, base), init);
  });
  const ui = await loadUiModule<Runtime>(entry, [], '{"DEV":true}');
  const detach = ui.attachConfirmHost();
  context.after(detach);
  const request = {
    provider: "fal", model: "seedream-5-5", n: 1, size: "fal:3:4:1.5K",
    prompt: "Restyle the photo", references: [png.toString("base64")], requestId: "sty_fixture_seedream",
  } as const;
  let hash = "";
  let spendCap: number | null = null;
  let approve = false;
  const unsubscribe = ui.subscribeConfirm(() => {
    const dialog = ui.currentConfirm();
    if (dialog?.variant !== "plan") return;
    assert.equal(providerPosts.length, loseSubmitResponse ? 1 : 0);
    assert.equal(posts.at(-1)?.dryRun, true);
    assert.equal(dialog.totals.creditsDevQuote, true);
    assert.equal(dialog.rows[0]?.lane?.model, "seedream-5-5");
    const outcome = ui.planOutcome(dialog, false);
    assert.ok(outcome?.spendCap);
    hash = dialog.planHash;
    spendCap = outcome.spendCap;
    ui.settleConfirm(approve, outcome);
  });
  context.after(unsubscribe);
  const execute = () => ui.runStyleWorkflow({ ...request, references: [...request.references] }, new AbortController().signal);
  assert.equal(await execute(), null);
  assert.equal(posts.length, 1);
  approve = true;
  const item = await execute();
  assert.deepEqual(posts.map((post) => post.dryRun === true), [true, true, true, false]);
  assert.equal(posts.at(-1)?.expectedPlanHash, hash);
  assert.equal(posts.at(-1)?.spendCap, spendCap);
  assert.equal(providerPosts.length, 1);
  assert.deepEqual(providerPosts[0], {
    model: "seedream/5-5-image-to-image",
    input: { prompt: request.prompt, image_urls: ["https://files.example.com/style-input.png"], aspect_ratio: "3:4", size: "1.5K", output_format: "png", nsfw_checker: true },
  });
  assert.equal(item?.requestId, request.requestId);
  assert.match(item?.image ?? "", /^\/generated\/.+\.(png|jpg|webp)$/);
  loseSubmitResponse = true;
  await assert.rejects(execute(), (error: unknown) => error instanceof Error && "code" in error && error.code === "CANCELED_AFTER_SUBMIT");
  assert.equal(providerPosts.length, 1);
});
