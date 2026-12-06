import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { buildWorkflowVideoRequest, videoNodesOf } from "../bin/lib/workflowVideo.ts";
import type { SessionGraph } from "../bin/lib/workflowGraph.ts";
import type { RunView } from "../shared/run/view.ts";
import { executionChildEnv } from "./_executionTestProcess.ts";

/** text -> mpw -> (a, b image nodes) -> video in img1/img2: a session as `workflow plan` saves it. */
const node = (id: string, data: Record<string, unknown>) => ({ id, x: 0, y: 0, data });
const edge = (id: string, source: string, target: string, sourceHandle: string, targetHandle: string) => ({ id, source, target, data: { sourceHandle, targetHandle } });
const GRAPH: SessionGraph = {
  nodes: [
    node("t", { nodeType: "text-input", prompt: "a lighthouse" }),
    node("m", { nodeType: "mpw", mpwEnabled: true }),
    node("a", { prompt: "a", imageUrl: null }),
    node("b", { prompt: "b", imageUrl: "/generated/b-old.png" }),
    node("v", { nodeType: "video-generate", prompt: "", videoImageRole: "reference", videoDuration: 8, videoAspectRatio: "9:16" }),
  ],
  edges: [
    edge("e1", "t", "m", "prompt-out", "prompt-in"),
    edge("e2", "m", "v", "prompt-out", "prompt-in"),
    edge("e3", "b", "v", "image-out", "img2"),
    edge("e4", "a", "v", "image-out", "img1"),
  ],
};
const attempt = (results: string[], resultText: string | null = null) => ({ attemptId: "x", state: "succeeded", stage: null, reasonCode: null, reason: null,
  result: results[0] ? { nodeId: "", filename: results[0] } : null, results: results.map((filename) => ({ nodeId: "", filename })), resultText });
const step = (nodeId: string, nodeType: string, files: string[], text: string | null = null) => ({ stepId: nodeId, nodeId, nodeType, state: "succeeded", reasonCode: null, reason: null, resultText: text, attempts: [attempt(files, text)] });
const VIEW = { requestId: "wf_1", runId: "run_1", state: "succeeded", steps: [
  step("m", "mpw.enhance", [], "A lighthouse at dusk, slow dolly in"), step("a", "image.generate", ["a1.png", "a2.png"]), step("b", "image.generate", ["b1.png"]),
] } as unknown as RunView;
const ids = { requestId: "wf_video_1", sessionId: "s_1" };

describe("video nodes of a workflow session", () => {
  it("lists each video node with its options, inputs in slot order and where its prompt comes from", () => {
    assert.deepEqual(videoNodesOf(GRAPH), [{ node: "v", promptFrom: "mpw",
      options: { resolution: "720p", aspectRatio: "9:16", duration: 8, imageRole: "reference" },
      inputs: [{ slot: 1, node: "a", kind: "image" }, { slot: 2, node: "b", kind: "image" }] }]);
  });

  it("takes the run's first image of each input and the MPW step's text, then asks for a reference video", () => {
    const built = buildWorkflowVideoRequest(GRAPH, "v", VIEW, ids);
    assert.ok(built.ok);
    assert.equal(built.mode, "reference-to-video");
    assert.deepEqual(built.body, { prompt: "A lighthouse at dusk, slow dolly in", provider: "grok", model: "grok-imagine-video-1.5", mode: "reference-to-video",
      duration: 8, resolution: "720p", aspectRatio: "9:16", sessionId: "s_1", clientNodeId: "v", requestId: "wf_video_1", referenceFilenames: ["a1.png", "b1.png"] });
  });

  it("falls back to a node's saved image, and names what is missing before anything is sent", () => {
    const code = (graph: SessionGraph, view: RunView | null, id = "v") => { const r = buildWorkflowVideoRequest(graph, id, view, ids); return r.ok === false ? r.code : null; };
    assert.equal(code(GRAPH, null), "WORKFLOW_VIDEO_PROMPT_MISSING", "an MPW prompt needs the run");
    const textOnly = { ...GRAPH, edges: GRAPH.edges.map((e) => (e.id === "e2" ? { ...e, source: "t" } : e)) };
    assert.equal(code(textOnly, null), "WORKFLOW_VIDEO_IMAGE_MISSING", "image a has no result without the run");
    const oneImage = { ...textOnly, edges: textOnly.edges.filter((e) => e.id !== "e4").map((e) => (e.id === "e3" ? { ...e, data: { ...e.data, targetHandle: "img1" } } : e)) };
    const fromSaved = buildWorkflowVideoRequest({ ...oneImage, nodes: oneImage.nodes.map((n) => (n.id === "v" ? { ...n, data: { ...n.data, videoImageRole: "start" } } : n)) }, "v", null, ids);
    assert.ok(fromSaved.ok && fromSaved.mode === "image-to-video" && fromSaved.body.sourceFilename === "b-old.png" && fromSaved.body.prompt === "a lighthouse");
    assert.equal(code(GRAPH, VIEW, "a"), "WORKFLOW_VIDEO_NODE_NOT_FOUND");
    const startTwo = { ...GRAPH, nodes: GRAPH.nodes.map((n) => (n.id === "v" ? { ...n, data: { ...n.data, videoImageRole: "start" } } : n)) };
    assert.equal(code(startTwo, VIEW), "WORKFLOW_VIDEO_LIMIT");
    const element = { nodes: [...GRAPH.nodes, node("el", { nodeType: "element-reference" })], edges: [...GRAPH.edges.filter((e) => e.id !== "e4"), edge("e5", "el", "v", "refs", "img1")] };
    assert.equal(code(element, VIEW), "WORKFLOW_VIDEO_INPUT_UNSUPPORTED");
  });
});

describe("heituz workflow video against a fake app", () => {
  it("reads the session and the run, sends one video request and answers with the clip", async () => {
    const posts: Record<string, unknown>[] = [];
    const server = createServer((req: IncomingMessage, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        if (req.url === "/api/health") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true, app: "imggen2" })); return; }
        if (req.url === "/api/sessions/s_1") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ session: { id: "s_1", ...GRAPH } })); return; }
        if (req.url === "/api/runs/wf_1") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(VIEW)); return; }
        if (req.url === "/api/video/generate" && req.method === "POST") {
          posts.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.end(`event: done\ndata: ${JSON.stringify({ filename: "clip.mp4", url: "/generated/clip.mp4", elapsed: 42 })}\n\n`);
          return;
        }
        res.writeHead(404, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: req.url } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const root = await mkdtemp(join(tmpdir(), "imggen2-wf-video-"));
    try {
      const address = server.address() as { port: number };
      const base = `http://127.0.0.1:${address.port}`;
      const run = (...args: string[]) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(process.execPath, ["--import", "tsx", "bin/imggen2.ts", "workflow", "video", ...args, "--server", base, "--json"], {
          env: { ...executionChildEnv(), NO_COLOR: "1", IMGGEN2_CONFIG_DIR: join(root, "config") }, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "", stderr = "";
        child.stdout.setEncoding("utf8").on("data", (c: string) => { stdout += c; });
        child.stderr.setEncoding("utf8").on("data", (c: string) => { stderr += c; });
        child.once("error", reject); child.once("close", (code) => resolve({ code, stdout, stderr }));
      });
      const ok = await run("--session", "s_1", "--node", "v", "--run", "wf_1");
      assert.equal(ok.code, 0, ok.stderr + ok.stdout);
      const answer = JSON.parse(ok.stdout.trim().split("\n").at(-1)!) as Record<string, unknown>;
      assert.deepEqual([answer.ok, answer.filename, answer.mode, answer.images], [true, "clip.mp4", "reference-to-video", ["a1.png", "b1.png"]]);
      assert.equal(posts.length, 1);
      assert.deepEqual(posts[0]!.referenceFilenames, ["a1.png", "b1.png"]);
      assert.equal(posts[0]!.prompt, "A lighthouse at dusk, slow dolly in");
      const missing = await run("--session", "s_1", "--node", "v");
      assert.equal(missing.code, 5);
      assert.equal((JSON.parse(missing.stdout.trim().split("\n").at(-1)!) as { code: string }).code, "WORKFLOW_VIDEO_PROMPT_MISSING");
      assert.equal(posts.length, 1, "a refused video sends nothing");
    } finally {
      server.closeAllConnections(); server.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
