import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startNodeApp } from "./_nodeApp.ts";
import { startClassicApp } from "./_classicApp.ts";

/**
 * A request refused before it owns its job answers on its own response only. The UI listens to a job's channel and
 * stops at its first error, so a refusal published there would end the active job that owns the request id.
 */

let h: Harness;
let inflight: typeof import("../lib/inflight.ts");
let node: Awaited<ReturnType<typeof startNodeApp>>;
let classic: Awaited<ReturnType<typeof startClassicApp>>;
before(async () => { h = await startHarness("refusal-channel"); inflight = await import("../lib/inflight.ts"); node = await startNodeApp(h); classic = await startClassicApp(h); });
after(async () => { await classic.close(); await node.close(); await h.stop(); });
beforeEach(() => { h.reset(); });

const channel = (requestId: string) => h.events.filter((entry) => entry.jobId === requestId).map((entry) => entry.event);

describe("a refusal for a request id whose job is still active", () => {
  it("node: a different request under the same id is refused and the running job still ends with its own result", async () => {
    h.script("hold");
    assert.equal((await node.post({ prompt: "refusal node first", requestId: "rc-node", clientNodeId: "rc-node-a" })).status, 202);
    await h.rendered(1);
    const other = await node.post({ prompt: "refusal node second", requestId: "rc-node", clientNodeId: "rc-node-a" });
    assert.equal(other.status, 409);
    assert.equal((await other.json()).error.code, "REQUEST_ID_CONFLICT");
    assert.ok(!channel("rc-node").includes("error"), `no error on the active channel, saw ${channel("rc-node").join(",")}`);
    h.release();
    await h.waitFor("rc-node", "done");
    assert.ok(!channel("rc-node").includes("error"));
    assert.equal((await h.settled("rc-node")).state, "succeeded");
    assert.equal(h.state.renderCalls, 1);
  });

  it("multimode: a conflicting request under the same id is refused and the running job still ends with its own result", async () => {
    h.script("hold");
    assert.equal((await classic.multimode({ prompt: "refusal multimode first", maxImages: 2, requestId: "rc-mm" })).status, 202);
    await h.rendered(1);
    const other = await classic.multimode({ prompt: "refusal multimode second", maxImages: 2, requestId: "rc-mm" });
    assert.equal(other.status, 409);
    const body = await other.json();
    assert.deepEqual([body.code, body.requestId], ["REQUEST_ID_CONFLICT", "rc-mm"]);
    assert.ok(!channel("rc-mm").includes("error"), `no error on the active channel, saw ${channel("rc-mm").join(",")}`);
    h.release();
    await h.waitFor("rc-mm", "done");
    assert.ok(!channel("rc-mm").includes("error"));
    assert.equal((await h.settled("rc-mm")).state, "succeeded");
  });

  it("multimode: the same request again while it runs answers as the same run and leaves its channel to it", async () => {
    h.script("hold");
    const body = { prompt: "refusal multimode repeat", maxImages: 2, requestId: "rc-mm-repeat" };
    assert.equal((await classic.multimode(body)).status, 202);
    await h.rendered(1);
    const again = await classic.multimode(body);
    assert.equal(again.status, 202);
    assert.deepEqual(await again.json(), { requestId: "rc-mm-repeat", idempotentReplay: true, deduplicated: true, state: "running" });
    assert.ok(!channel("rc-mm-repeat").includes("error"), `no error on the active channel, saw ${channel("rc-mm-repeat").join(",")}`);
    h.release();
    await h.waitFor("rc-mm-repeat", "done");
    assert.ok(!channel("rc-mm-repeat").includes("error"));
    assert.equal((await h.settled("rc-mm-repeat")).state, "succeeded");
    assert.equal(h.state.renderCalls, 1);
  });

  it("node: an id held by a job the ledger does not know is refused at launch without touching that job's channel", async () => {
    assert.deepEqual(inflight.startJob({ requestId: "rc-node-held", kind: "generate", prompt: "held elsewhere" }), { ok: true });
    try {
      const refused = await node.post({ prompt: "refusal node held", requestId: "rc-node-held", clientNodeId: "rc-node-held-a" });
      assert.equal(refused.status, 409);
      assert.equal((await refused.json()).error.code, "REQUEST_ID_IN_USE");
      assert.ok(!channel("rc-node-held").includes("error"), `no error on the held channel, saw ${channel("rc-node-held").join(",")}`);
      assert.equal(inflight.getJobPhase("rc-node-held"), "queued", "the holder keeps its job");
      assert.equal(h.state.renderCalls, 0);
    } finally {
      inflight.finishJob("rc-node-held", { status: "canceled", canceled: true });
    }
  });

  /** Runs `body` while another request's job holds `requestId`, then releases that job. */
  const whileHeld = async (requestId: string, body: () => Promise<void>) => {
    assert.deepEqual(inflight.startJob({ requestId, kind: "generate", prompt: "held elsewhere" }), { ok: true });
    try { await body(); assert.equal(inflight.getJobPhase(requestId), "queued", "the holder keeps its job"); }
    // Finished, not canceled: a canceled id keeps a tombstone that would mute the events the cases look for afterwards.
    finally { inflight.finishJob(requestId, { status: "completed" }); }
  };

  it("node: a request that fails while preparing (a missing parent) leaves the holder's channel alone", async () => {
    await whileHeld("rc-node-prep", async () => {
      const failed = await node.post({ prompt: "refusal node prep", requestId: "rc-node-prep", clientNodeId: "rc-node-prep-a", parentNodeId: "rc-no-such-node" });
      assert.equal(failed.status, 404);
      assert.equal((await failed.json()).error.code, "NODE_NOT_FOUND");
      assert.ok(!channel("rc-node-prep").includes("error"), `no error on the held channel, saw ${channel("rc-node-prep").join(",")}`);
    });
    assert.equal(h.state.renderCalls, 0);
  });

  it("node: the same preparation failure for an id with no active job still ends that id's channel with its error", async () => {
    const failed = await node.post({ prompt: "refusal node prep fresh", requestId: "rc-node-prep-fresh", clientNodeId: "rc-node-prep-fresh-a", parentNodeId: "rc-no-such-node" });
    assert.equal(failed.status, 404);
    await h.waitFor("rc-node-prep-fresh", "error");
    assert.deepEqual(channel("rc-node-prep-fresh"), ["error"]);
  });

  it("node: an error after launch admitted this request's own job still reaches that job's channel", async () => {
    const core = h.core();
    const original = core.checkpoint;
    core.checkpoint = (name, attemptId) => {
      if (name === "run-created") throw Object.assign(new Error("checkpoint failed"), { status: 500, code: "CHECKPOINT_FAILED" });
      return original.call(core, name, attemptId);
    };
    try {
      assert.equal((await node.post({ prompt: "refusal node owned", requestId: "rc-node-owned", clientNodeId: "rc-node-owned-a" })).status, 202);
      await h.waitFor("rc-node-owned", "error");
      assert.equal(h.events.find((entry) => entry.jobId === "rc-node-owned" && entry.event === "error")?.data.code, "CHECKPOINT_FAILED");
    } finally {
      core.checkpoint = original;
      // The admitted job is not finished on this path (a separate, known gap); end it so later cases start clean.
      inflight.finishJob("rc-node-owned", { status: "completed" });
    }
    assert.equal(h.state.renderCalls, 0);
  });

  /** Makes planning throw, as a failing store read does before anything is committed. */
  const planningThrows = async (body: () => Promise<void>) => {
    const core = h.core();
    const original = core.settleDeadOwnersOfNode;
    core.settleDeadOwnersOfNode = async () => { throw Object.assign(new Error("store read failed"), { status: 500, code: "STORE_READ_FAILED" }); };
    try { await body(); } finally { core.settleDeadOwnersOfNode = original; }
  };

  it("runs: a run whose planning throws before it is committed leaves the holder's channel alone", async () => {
    const sess = h.graph({ nodes: ["rc-run-a"] });
    await whileHeld("rc-run-prep", () => planningThrows(async () => {
      const failed = await h.post(h.submission(sess, "node", "rc-run-a", "rc-run-prep", ["rc-run-a"]));
      assert.equal(failed.status, 500);
      assert.equal((await failed.json()).error.code, "STORE_READ_FAILED");
      assert.ok(!channel("rc-run-prep").includes("error"), `no error on the held channel, saw ${channel("rc-run-prep").join(",")}`);
    }));
    assert.equal(h.state.renderCalls, 0);
  });

  it("runs: the same planning failure for an id with no active job still ends that id's channel with its error", async () => {
    const sess = h.graph({ nodes: ["rc-run-b"] });
    await planningThrows(async () => {
      assert.equal((await h.post(h.submission(sess, "node", "rc-run-b", "rc-run-prep-fresh", ["rc-run-b"]))).status, 500);
    });
    await h.waitFor("rc-run-prep-fresh", "error");
    assert.deepEqual(channel("rc-run-prep-fresh"), ["error"]);
  });

  it("generate: the stored answer to a settled request does not end a channel another request's job holds", async () => {
    const body = { prompt: "refusal generate settled", requestId: "rc-gen-settled" };
    assert.equal((await classic.generate(body)).status, 202);
    await h.waitFor("rc-gen-settled", "done");
    await h.settled("rc-gen-settled");
    h.events.length = 0;
    await whileHeld("rc-gen-settled", async () => {
      const again = await classic.generate(body);
      assert.equal(again.status, 200);
      assert.deepEqual([(await again.json()).deduplicated], [true]);
      assert.deepEqual(channel("rc-gen-settled"), [], "the held channel gets neither done nor error");
    });
    const free = await classic.generate(body);
    assert.equal(free.status, 200);
    await h.waitFor("rc-gen-settled", "done");
    assert.equal(h.state.renderCalls, 1);
  });

  it("multimode: a refusal for an id with no active job still ends that id's channel with its error", async () => {
    const refused = await classic.multimode({ prompt: "refusal multimode fresh", maxImages: 2, requestId: "rc-mm-fresh", moderation: "none-such" });
    assert.equal(refused.status, 400);
    await h.waitFor("rc-mm-fresh", "error");
    assert.deepEqual(channel("rc-mm-fresh"), ["error"]);
    assert.equal(h.state.renderCalls, 0);
  });
});
