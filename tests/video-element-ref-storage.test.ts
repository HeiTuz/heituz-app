import test, { before, beforeEach, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { GROK_DIRECT_ORIGIN, openVideoFixture } from "./_videoExecutionFixture.ts";
import { fakeMp4Bytes } from "./_videoStreamFixture.ts";

// PRV-02: element references are stored relative to the generated folder. The video route used to read them against the
// process cwd, found nothing, and went on as text-to-video without the reference the user selected.
if (executionTestProcess(import.meta.url)) {
type VideoFixture = Awaited<ReturnType<typeof openVideoFixture>>;
let fixture: VideoFixture;
let config: VideoFixture["config"];
let registerVideoRoutes: typeof import("../routes/video.ts").registerVideoRoutes;
let createAsset: typeof import("../lib/assetsStore.ts").createAsset;
before(async () => {
  fixture = await openVideoFixture({ codec: true });
  config = fixture.config;
  ({ registerVideoRoutes } = await import("../routes/video.js"));
  ({ createAsset } = await import("../lib/assetsStore.js"));
});
beforeEach(() => { fixture.beginCase(); });
afterEach(async () => { await fixture?.finishCase(); });
after(async () => { await fixture?.close(); });
const proxyOptions = new WeakMap<import("node:http").Server, ProxyOptions>();
type ProxyOptions = {
  failFirstGeneration?: boolean; captureStart?: (body: any) => void;
  downloadCase?: "invalid-mp4" | "declared-too-large";
};
async function listen(server: import("node:http").Server): Promise<string> {
  const origin = await fixture.listen(server, "proxy");
  fixture.bridgeProxy(server, (call) => {
    const target = new URL(call.url);
    assert.equal(target.search, "");
    assert.equal(call.headers.get("cookie"), null);
    if (target.pathname === "/dl/v.mp4") {
      assert.equal(target.origin, origin, "the artifact stays on the owned mock origin");
      assert.equal(call.method, "GET");
      assert.equal(call.body, "");
      assert.equal(call.headers.get("authorization"), null);
      return;
    }
    assert.equal(target.origin, GROK_DIRECT_ORIGIN, "authenticated video calls leave for xAI directly");
    assert.equal(call.headers.get("authorization"), fixture.grokBearer);
    if (target.pathname === "/v1/videos/vid-xyz") {
      assert.equal(call.method, "GET");
      assert.equal(call.body, "");
      return;
    }
    assert.ok(["/v1/responses", "/v1/chat/completions", "/v1/videos/generations"].includes(target.pathname));
    assert.equal(call.method, "POST");
    assert.equal(call.headers.get("content-type"), "application/json");
    const body = JSON.parse(call.body);
    assert.ok(body && typeof body === "object" && !Array.isArray(body));
    assert.equal(typeof body.model, "string");
    if (target.pathname === "/v1/videos/generations") {
      assert.equal(typeof body.prompt, "string");
      proxyOptions.get(server)?.captureStart?.(body);
    } else {
      assert.ok(Array.isArray(target.pathname === "/v1/responses" ? body.input : body.messages));
    }
  }, "/dl/v.mp4");
  return origin;
}

function artifactReply(res: import("node:http").ServerResponse, kind?: ProxyOptions["downloadCase"]): void {
  res.writeHead(200, { "Content-Type": "video/mp4",
    ...(kind === "declared-too-large" ? { "Content-Length": "104857601" } : {}) });
  if (kind === "declared-too-large") { res.flushHeaders(); return; }
  res.end(kind === "invalid-mp4" ? Buffer.from("invalid MP4 bytes") : fakeMp4Bytes());
}
// Mock xAI upstream: search -> planner -> start -> poll(done) -> download.
function makeProxy(options: ProxyOptions = {}) {
  let polls = 0;
  let starts = 0;
  const server = createServer((req, res) => {
    const url = req.url || "";
    if (url === "/v1/responses") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ output: [{ type: "message", content: [{ type: "text", text: "brief" }] }] }));
    }
    if (url === "/v1/chat/completions") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ choices: [{ message: { tool_calls: [{ type: "function", function: { name: "generate_video", arguments: JSON.stringify({ prompt: "english clip" }) } }] } }] }));
    }
    if (url === "/v1/videos/generations") {
      req.resume();
      req.on("end", () => {
        starts += 1;
        if (options.failFirstGeneration && starts === 1) {
          res.writeHead(400, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ error: "`reference_images` is not supported for this model." }));
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ request_id: "vid-xyz" }));
      });
      return;
    }
    if (url === "/v1/videos/vid-xyz") {
      polls += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      const port = (server.address() as any).port;
      if (!options.downloadCase && polls < 2) return res.end(JSON.stringify({ status: "pending", progress: 50 }));
      return res.end(JSON.stringify({ status: "done", progress: 100, video: { url: `http://127.0.0.1:${port}/dl/v.mp4`, duration: 1, respect_moderation: true }, usage: { cost_in_usd_ticks: 500000000 } }));
    }
    if (url === "/dl/v.mp4") {
      return artifactReply(res, options.downloadCase);
    }
    res.writeHead(404);
    res.end("nope");
  });
  proxyOptions.set(server, options);
  return server;
}

async function videoApp(generatedDir) {
  const app = express();
  fixture.trackApp(app);
  app.use(express.json({ limit: "8mb" }));
  registerVideoRoutes(app, {
    rootDir: fixture.root,
    packageVersion: "test",
    grokAuthConfigDir: fixture.grokAuthConfigDir,
    config: {
      ...config,
      storage: { ...config.storage, generatedDir },
      grokProvider: { ...config.grokProvider, videoPollIntervalMs: 1, videoStartTimeoutMs: 5000, videoTimeoutMs: 30000, videoDownloadTimeoutMs: 5000, plannerTimeoutMs: 5000 },
    },
  });
  const server = createServer(app);
  const url = await fixture.listen(server, "app");
  return { server, url };
}

function parseSse(text) {
  const events = [];
  for (const block of text.split("\n\n")) {
    const ev = /event: (.+)/.exec(block);
    const data = /data: (.+)/.exec(block);
    if (ev && data) events.push({ event: ev[1].trim(), data: JSON.parse(data[1]) });
  }
  return events;
}


async function postVideo(url: string, generatedDir: string, refs: string[], pngs: Record<string, Buffer>) {
  for (const [name, bytes] of Object.entries(pngs)) await writeFile(join(generatedDir, name), bytes);
  const element = createAsset({ kind: "element", name: "Hero", metadata: { elementKind: "character", name: "Hero", refs } });
  const res = await fixture.fetchApp(`${url}/api/video/generate`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "the hero waves", provider: "grok", model: "grok-imagine-video-1.5", duration: 6,
      resolution: "720p", elementIds: [element.id], requestId: "req_video_element_ref" }),
  });
  const events = parseSse(await res.text());
  assert.ok(events.some((event) => event.event === "done"), "has done");
}

test("/api/video/generate sends a generated-folder-relative element reference as reference-to-video", async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } }).png().toBuffer();
  let startBody: any = null;
  await listen(makeProxy({ captureStart: (body) => { startBody = body; } }));
  const generatedDir = await mkdtemp(join(fixture.root, "imggen2-video-element-ref-"));
  const { url } = await videoApp(generatedDir);
  try {
    await postVideo(url, generatedDir, ["hero.png"], { "hero.png": png });
    assert.equal(startBody?.reference_images?.length, 1, "the element reference reaches the start call");
    assert.equal(startBody.image, undefined);
    const sent = String(startBody.reference_images[0].url);
    assert.deepEqual(Buffer.from(sent.slice(sent.indexOf("base64,") + 7), "base64"), png, "same bytes as the stored file");
  } finally {
    await fixture.finishCase();
    await rm(generatedDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("/api/video/generate refuses an element reference that climbs out of the generated folder", async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#cc6600" } }).png().toBuffer();
  let startBody: any = null;
  await listen(makeProxy({ captureStart: (body) => { startBody = body; } }));
  const outer = await mkdtemp(join(fixture.root, "imggen2-video-element-escape-"));
  const generatedDir = join(outer, "generated");
  await (await import("node:fs/promises")).mkdir(generatedDir);
  const { url } = await videoApp(generatedDir);
  try {
    await writeFile(join(outer, "secret.png"), png);
    await postVideo(url, generatedDir, ["../secret.png"], {});
    assert.equal(startBody?.reference_images, undefined, "no reference outside the storage folder is read");
  } finally {
    await fixture.finishCase();
    await rm(outer, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

}
