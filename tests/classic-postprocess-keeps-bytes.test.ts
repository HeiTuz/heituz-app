import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startClassicApp } from "./_classicApp.ts";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import type { DispatchIo } from "../lib/engine/core.ts";
import { cleanupReceivedFolders } from "../lib/engine/stagingCleanup.ts";

/**
 * I2 for post-processing: the provider's bytes are put in the recovery folder the moment they arrive, before a content
 * check (an opaque image where transparency was asked for) or a description can throw. The paid image is then not
 * lost: the attempt says it failed AND where the returned image is kept, and the folder is not swept while the
 * attempt is not succeeded.
 */

describe("an attempt whose post-processing throws after the provider answered", () => {
  let fx: EngineFixture;
  before(async () => { fx = await engineFixture(); });
  after(async () => { await fx.close(); });

  it("keeps the returned bytes, records where, and fails the attempt with the reason", async () => {
    const sess = fx.session();
    const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId: "keep-1",
      body: { prompt: "a quiet harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low" },
      graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
    assert.equal(outcome.kind, "created");
    const attemptId = (outcome as { attempt: { id: string } }).attempt.id;
    const png = (await fx.fake.driver("p").dispatch({ signal: new AbortController().signal, resume: false, taskId: null, accepted: () => undefined,
      publish: async () => null, keep: async () => undefined } as DispatchIo)).b64;
    const result = await fx.core.drive({ attemptId, signal: new AbortController().signal, isCanceled: () => false, generatedDir: fx.generatedDir,
      driver: { async dispatch(io) {
        await io.keep({ b64: png, ext: "png", meta: { metaIncomplete: true } });
        throw Object.assign(new Error("the returned image is opaque"), { code: "TRANSPARENT_RESULT_OPAQUE", outcome: "failed" as const });
      } } });
    assert.equal(result.state, "failed");
    const attempt = fx.modules.ledger.getAttempt(fx.core.db, attemptId)!;
    assert.equal(attempt.status, "failed");
    assert.equal(attempt.reasonCode, "TRANSPARENT_RESULT_OPAQUE");
    assert.equal(attempt.stage, "settled-result-kept");
    assert.ok(attempt.received, "the attempt records the folder");
    assert.match(attempt.reason ?? "", /kept in the recovery folder/);
    const dir = attempt.received!.dir;
    const saved = readFileSync(join(dir, `0.png`));
    assert.equal(createHash("sha256").update(saved).digest("hex"), createHash("sha256").update(Buffer.from(png, "base64")).digest("hex"));
    assert.equal(attempt.received!.results[0]!.sha256, createHash("sha256").update(saved).digest("hex"));
    assert.deepEqual(readdirSync(fx.generatedDir).filter((name) => name.endsWith(".png")), [], "nothing reached the library");
    // The folder of an attempt that did not succeed is not swept, however old.
    const swept = await cleanupReceivedFolders(fx.core.db, fx.modules.config.storage.recoveryDir, { minAgeMs: 0, now: Date.now() + 10 ** 12 });
    assert.deepEqual(swept.removed, []);
    assert.equal(existsSync(join(dir, "manifest.json")), true);
  });

  it("a dispatch that keeps nothing settles as before", async () => {
    const sess = fx.session("n2");
    const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId: "keep-2",
      body: { prompt: "another harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low" },
      graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
    const attemptId = (outcome as { attempt: { id: string } }).attempt.id;
    await fx.core.drive({ attemptId, signal: new AbortController().signal, isCanceled: () => false, generatedDir: fx.generatedDir,
      driver: { dispatch: async () => { throw Object.assign(new Error("nope"), { code: "SOME_REFUSAL", status: 400 }); } } });
    const attempt = fx.modules.ledger.getAttempt(fx.core.db, attemptId)!;
    assert.deepEqual([attempt.status, attempt.stage, attempt.received], ["failed", "settled", null]);
  });
});

describe("classic generate: transparency was asked for and the provider returned an opaque image", () => {
  let h: Harness;
  let app: Awaited<ReturnType<typeof startClassicApp>>;
  before(async () => { h = await startHarness("classic-keep"); app = await startClassicApp(h); });
  after(async () => { await app.close(); await h.stop(); });
  beforeEach(() => h.reset());

  it("refuses it, stores nothing in the library, and keeps the paid image in the recovery folder", async () => {
    const id = "ck-opaque-1";
    const res = await app.generate({ prompt: "a cutout", requestId: id, backgroundPreset: "transparent", sizeNudge: false });
    assert.equal(res.status, 202);
    const error = (await h.waitFor(id, "error")).data as any;
    assert.equal(error.code, "TRANSPARENT_RESULT_OPAQUE");
    assert.equal(h.state.renderCalls, 1);
    const view = await app.get(`/api/runs/${id}`);
    const attempt = view.steps[0].attempts[0];
    assert.equal(attempt.state, "failed");
    assert.equal(attempt.stage, "settled-result-kept");
    assert.deepEqual(readdirSync(join(h.dir, "generated")).filter((name) => name.endsWith(".png")), []);
    const row = h.ledger.getAttempt(h.core().db, attempt.attemptId)!;
    const folder = row.received!.dir;
    assert.equal(existsSync(join(folder, "manifest.json")), true, "the opaque image is kept, not discarded");
    assert.equal(createHash("sha256").update(readFileSync(join(folder, "0.png"))).digest("hex"), row.received!.results[0]!.sha256);
  });
});
