import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";

/**
 * A selection edit's answer from the provider is the whole picture changed. If the app stops after the bytes were kept and before
 * they were blended into the original, the recovery pass must not publish them as the result. Any other kept answer is published,
 * as before.
 */
describe("recovery of a kept provider answer", () => {
  let fx: EngineFixture;
  before(async () => { fx = await engineFixture(); });
  after(async () => { await fx.close(); });

  async function keptAttempt(requestId: string, marked: boolean) {
    const png = (await sharp({ create: { width: 8, height: 8, channels: 3, background: marked ? "#aa3333" : "#33aa33" } }).png().toBuffer()).toString("base64");
    const sess = fx.session(`n-${requestId}`);
    const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId,
      body: { prompt: "an edit", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low" },
      graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
    const attemptId = (outcome as { attempt: { id: string } }).attempt.id;
    const abort = new AbortController();
    let kept: () => void = () => {};
    const keptBytes = new Promise<void>((resolve) => { kept = resolve; });
    // The call keeps the provider's bytes and then never returns: the state a crash between the two leaves behind.
    const driving = fx.core.drive({ attemptId, signal: abort.signal, isCanceled: () => abort.signal.aborted, generatedDir: fx.generatedDir,
      driver: { async dispatch(io) {
        await io.keep({ b64: png, ext: "png", meta: { metaIncomplete: true, ...(marked ? { selectionPending: true } : {}) } });
        kept();
        await new Promise((_, reject) => abort.signal.addEventListener("abort", () => reject(Object.assign(new Error("stopped"), { code: "GENERATION_CANCELED" }))));
        throw new Error("unreachable");
      } } }).catch(() => undefined);
    await keptBytes;
    return { attemptId, finish: async () => { abort.abort(); await driving; } };
  }
  const libraryImages = () => readdirSync(fx.generatedDir).filter((name) => name.endsWith(".png"));

  it("does not publish a selection edit's unblended bytes and says why", async () => {
    const run = await keptAttempt("sel-recover-1", true);
    const attempt = fx.modules.ledger.getAttempt(fx.core.db, run.attemptId)!;
    assert.ok(attempt.received, "the bytes were kept");
    const { recoverCommit } = await import("../lib/engine/resultCommit.ts");
    const recovered = await recoverCommit(fx.core.db, attempt, { recoveryDir: fx.modules.config.storage.recoveryDir, generatedDir: fx.generatedDir });
    assert.equal(recovered.kind, "no-evidence");
    assert.match((recovered as { detail: string }).detail, /selection edit/);
    assert.deepEqual(libraryImages(), []);
    await run.finish();
  });

  it("still publishes an ordinary kept answer", async () => {
    const run = await keptAttempt("sel-recover-2", false);
    const attempt = fx.modules.ledger.getAttempt(fx.core.db, run.attemptId)!;
    const { recoverCommit } = await import("../lib/engine/resultCommit.ts");
    const recovered = await recoverCommit(fx.core.db, attempt, { recoveryDir: fx.modules.config.storage.recoveryDir, generatedDir: fx.generatedDir });
    assert.equal(recovered.kind, "succeeded");
    assert.equal(libraryImages().length, 1);
    await run.finish();
  });
});
