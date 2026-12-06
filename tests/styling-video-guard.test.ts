import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import { engineFixture } from "./_engineFixture.ts";
import { composeStylingPrompt } from "../shared/workflow/styling.ts";
import { stylingFeedsVideo } from "../lib/stylingVideoGuard.ts";
import { registerVideoRoutes } from "../routes/video.ts";

/**
 * A video node never receives a styling node's photo slots, so a prompt that names their ordinals is refused before the video job is
 * admitted. Judged on the saved graph, straight or through MPW nodes; only codes and statuses are asserted.
 */

const node = (id: string, data: Record<string, unknown>) => ({ id, data });
const link = (source: string, target: string, targetHandle = "prompt-in") => ({ source, target, data: { targetHandle } });
const styling = node("s", { nodeType: "text-input", styling: {}, slots: {}, prompt: "x" });
const plain = node("t", { nodeType: "text-input", prompt: "a dog runs" });
const mpw = node("m", { nodeType: "mpw", prompt: "" });
const video = node("v", { nodeType: "video-generate", prompt: "" });

describe("what feeds a video node's prompt", () => {
  it("is a styling node, straight or through MPW nodes", () => {
    assert.equal(stylingFeedsVideo({ nodes: [styling, video], edges: [link("s", "v")] }, "v"), true);
    assert.equal(stylingFeedsVideo({ nodes: [styling, mpw, video], edges: [link("s", "m"), link("m", "v")] }, "v"), true);
    assert.equal(stylingFeedsVideo({ nodes: [{ id: "s", data: { slots: {} } }, video], edges: [link("s", "v")] }, "v"), true, "slots alone make a styling node");
  });

  it("is not one for a plain text node, an unwired node, an image edge or a cycle", () => {
    assert.equal(stylingFeedsVideo({ nodes: [plain, video], edges: [link("t", "v")] }, "v"), false);
    assert.equal(stylingFeedsVideo({ nodes: [plain, mpw, video], edges: [link("t", "m"), link("m", "v")] }, "v"), false);
    assert.equal(stylingFeedsVideo({ nodes: [styling, video], edges: [] }, "v"), false);
    assert.equal(stylingFeedsVideo({ nodes: [styling, video], edges: [link("s", "v", "img1")] }, "v"), false, "an edge that is not the prompt socket");
    assert.equal(stylingFeedsVideo({ nodes: [mpw, { ...video, id: "m2", data: { nodeType: "mpw" } }], edges: [link("m", "m2"), link("m2", "m")] }, "m"), false);
    assert.equal(stylingFeedsVideo(null, "v"), false);
  });
});

const fx = await engineFixture();

describe("the video route", () => {
  let server: Server;
  let base = "";
  before(async () => {
    const app = express();
    app.use(express.json());
    registerVideoRoutes(app, fx.ctx);
    server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fx.close();
  });

  const saved = (promptSource: Record<string, unknown>) => {
    const session = fx.modules.sessions.createSession({ title: "styling video" });
    fx.modules.sessions.saveGraph(session.id, { expectedVersion: 0,
      nodes: [{ id: "src", x: 0, y: 0, data: promptSource }, { id: "vid", x: 300, y: 0, data: { nodeType: "video-generate", prompt: "" } }] as never,
      edges: [{ id: "e", source: "src", target: "vid", data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } }] as never });
    return session.id;
  };
  const post = (sessionId: string, requestId: string) => fetch(`${base}/api/video/generate`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "second reference is the outer", sessionId, clientNodeId: "vid", requestId, async: true }) });

  it("refuses a prompt that comes from a styling node, before any job exists", async () => {
    const styling = { nodeType: "text-input", styling: {}, slots: { person: { referencePaths: ["p.png"] } } };
    const sessionId = saved({ ...styling, prompt: composeStylingPrompt(styling.styling, styling.slots) });
    const response = await post(sessionId, "styling-video-1");
    assert.equal(response.status, 422);
    assert.equal(((await response.json()) as { code: string }).code, "STYLING_VIDEO_UNSUPPORTED");
    assert.equal(fx.modules.inflight.getJobPhase("styling-video-1"), null, "nothing was admitted or billed");
  });
});
