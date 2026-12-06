import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startClassicApp } from "./_classicApp.ts";

/**
 * I2 for a lane that cannot be asked again (P4c): the provider's bytes are saved to the app-data recovery folder before
 * the library is touched. When the library cannot be written (read-only folder, disk gone), the paid image is not lost:
 * the attempt stays open with the bytes kept, the screen shows "needs checking", and "look again" publishes the saved
 * copy once the library is back - with no second provider call.
 */

let h: Harness;
let app: Awaited<ReturnType<typeof startClassicApp>>;
let generated = "";
before(async () => { h = await startHarness("classic-recovery"); app = await startClassicApp(h); generated = join(h.dir, "generated"); });
after(async () => { chmodSync(generated, 0o700); await app.close(); await h.stop(); });
beforeEach(() => { h.reset(); mkdirSync(generated, { recursive: true }); });
afterEach(() => { chmodSync(generated, 0o700); });

describe("the library cannot be written when the image arrives", () => {
  it("keeps the received bytes, reports a result that needs checking, and 'look again' publishes them with no second call", async () => {
    const id = "cr-readonly-1";
    chmodSync(generated, 0o500);
    await app.generate({ prompt: "recovery folder readonly", requestId: id });
    const error = (await h.waitFor(id, "error")).data as any;
    assert.equal(error.outcome, "unknown", "the image was paid for and is not yet in the library");
    assert.match(error.attemptId, /^att_/);
    assert.equal(h.state.renderCalls, 1);
    assert.equal(existsSync(join(h.dir, "recovery", error.attemptId, "manifest.json")), true, "the bytes are safe in the recovery folder");
    const view = await app.get(`/api/runs/${id}`);
    assert.notEqual(view.state, "succeeded");
    // The hold is listed, so a reloaded screen offers "다시 확인" and nothing else for it.
    const holds = (await app.get("/api/runs/holds")).holds.filter((hold: any) => hold.requestId === id);
    assert.equal(holds.length, 1);
    // A new request for the same wish is refused while the result is not in the library.
    const refused = await app.generate({ prompt: "recovery folder readonly", requestId: "cr-readonly-2" });
    assert.equal(refused.status, 409);
    assert.equal(h.state.renderCalls, 1);
    // The library is back: look again.
    chmodSync(generated, 0o700);
    const looked = await app.post(`/api/runs/${id}/reconcile`, {});
    assert.ok(looked.status < 300, await looked.text());
    const after = await h.settled(id);
    assert.equal(after.state, "succeeded");
    assert.equal(h.state.renderCalls, 1, "published from the saved copy: the provider was not asked again");
    assert.equal(readdirSync(generated).filter((name) => name.endsWith(".png")).length, 1);
    assert.equal(existsSync(join(h.dir, "recovery", error.attemptId)), false, "the saved copy goes once the library holds the result");
    assert.deepEqual((await app.get("/api/runs/holds")).holds.filter((hold: any) => hold.requestId === id), []);
  });
});
