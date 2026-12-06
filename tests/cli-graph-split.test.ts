import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { executeGraphRun } from "../bin/lib/graphRun.ts";
import { GraphCliError } from "../bin/lib/graphCli.ts";
import { describeTemplateGraph, type SessionGraph, type TemplateGraph } from "../bin/lib/workflowGraph.ts";
import { splitItemFiles, splitOutputFile } from "../bin/lib/workflowSplitNode.ts";
import { buildWorkflowVideoRequest } from "../bin/lib/workflowVideo.ts";
import { WORKFLOW_SCHEMA_ID, type Workflow } from "../shared/index.ts";
import { splitOutputOf, splitStateOf } from "../ui/src/lib/splitNode.ts";
import { executionChildEnv } from "./_executionTestProcess.ts";

/**
 * `heituz graph run` and the split nodes (image.layers, image.segment). The nodes run in the app only: the CLI lists them as
 * skipped steps, reads what the app left in the saved session (the picked file and the result's files), and refuses a node that reads
 * one showing nothing before any plan, run or session is made. The server here is a stand-in that records every request.
 */

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=", "base64");
const HASH = "a".repeat(64);

type CanvasNode = { id: string; x: number; y: number; type?: string; data: Record<string, unknown> };
type CanvasEdge = { id: string; source: string; target: string; data: Record<string, unknown> };
interface Canvas { nodes: CanvasNode[]; edges: CanvasEdge[] }

const node = (id: string, type: string, data: Record<string, unknown> = {}): CanvasNode => ({ id, x: 0, y: 0, type, data });
const edge = (id: string, source: string, target: string, sourceHandle: string, targetHandle: string, toPort: string, toIndex = 0): CanvasEdge =>
  ({ id, source, target, data: { sourceHandle, targetHandle, toPort, toIndex } });

const generator = (id: string) => node(id, "imageNode", { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", prompt: "repaint it", status: "empty" });
const save = (id: string) => node(id, "imageSaveNode", { nodeType: "image-save" });

/** A layers node that finished: its base and two layers, the layer it hands on (`pick`) shown as the node's output. */
const layersNode = (id: string, picked = "layer_1.png"): CanvasNode => node(id, "layersNode", {
  nodeType: "image-layers", serverNodeId: picked.replace(/\.png$/, ""), imageUrl: `/generated/${picked}`,
  split: { engine: "kie-layers", state: "ready", requestId: "r1", source: { filename: "up.png" }, pick: { filename: picked }, items: [
    { filename: "base_0.png", url: "/generated/base_0.png", role: "base", index: 0 },
    { filename: "layer_1.png", url: "/generated/layer_1.png", role: "layer", index: 1 },
    { filename: "layer_2.png", url: "/generated/layer_2.png", role: "layer", index: 2 },
  ] },
});
/** A segment node whose cut-out 1 was picked: the cut-outs are in the segmenter's folder, the pick is its flat copy. */
const segmentNode = (id: string): CanvasNode => node(id, "segmentNode", {
  nodeType: "image-segment", serverNodeId: `seg_${HASH}_1`, imageUrl: `/generated/seg_${HASH}_1.png`,
  split: { engine: "cloud-segment", state: "ready", requestId: null, source: { filename: "up.png" }, sourceHash: HASH, pick: { filename: `seg_${HASH}_1.png` }, items: [
    { filename: `segments/${HASH}/0.png`, role: "segment", index: 0 },
    { filename: `segments/${HASH}/1.png`, role: "segment", index: 1 },
  ] },
});
/** A split node that has not been run. */
const emptyNode = (id: string, type: "layersNode" | "segmentNode" = "layersNode"): CanvasNode =>
  node(id, type, { nodeType: type === "layersNode" ? "image-layers" : "image-segment" });

const dirs: string[] = [];
after(async () => { for (const dir of dirs) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

async function fixture(canvas: Canvas) {
  const requests: Array<{ method: string; url: string; body: Record<string, unknown> | null }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(Buffer.from(part));
    const raw = Buffer.concat(chunks).toString();
    const body = raw ? JSON.parse(raw) as Record<string, unknown> : null;
    requests.push({ method: req.method ?? "GET", url: req.url ?? "/", body });
    if (req.url?.startsWith("/generated/")) { res.end(PNG); return; }
    let answer: unknown;
    if (req.url === "/api/health") answer = { app: "imggen2", version: "fixture" };
    else if (req.url === "/api/sessions/fixture") answer = { session: { graphVersion: 1, nodes: canvas.nodes, edges: canvas.edges } };
    else if (req.method === "POST" && req.url === "/api/runs") {
      answer = body?.dryRun ? { requestId: body.requestId, planHash: "fixture-hash", summary: { estimate: { spend: 1 } },
        steps: [{ nodeId: "g", nodeType: "image.generate", disposition: "run", lane: { billing: "account" } }] } : { requestId: body?.requestId };
    } else if (req.url?.startsWith("/api/runs/")) answer = { requestId: "fixture", runId: "fixture", state: "succeeded", steps: [{
      nodeId: "g", nodeType: "image.generate", state: "succeeded", attempts: [{ state: "succeeded", result: { nodeId: "g", filename: "made.png", path: null },
        results: [{ nodeId: "g", filename: "made.png", path: null }] }],
    }] };
    else { res.statusCode = 404; answer = { error: "fixture route absent" }; }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(answer));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const dir = await mkdtemp(join(tmpdir(), "cli-graph-split-"));
  dirs.push(dir);
  const base = `http://127.0.0.1:${address.port}`;
  return {
    base, dir, requests,
    runs: () => requests.filter((request) => request.method === "POST" && request.url === "/api/runs"),
    sessionMade: () => requests.some((request) => request.method === "POST" && request.url === "/api/sessions"),
    async cli(...args: string[]) {
      const child = spawn(process.execPath, ["--import", "tsx", "bin/imggen2.ts", "graph", ...args, "--server", base], {
        env: { ...executionChildEnv(), NO_COLOR: "1", IMGGEN2_CONFIG_DIR: join(dir, "config") }, stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
      const code = await new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
      return { code, stdout, stderr };
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function refusal(promise: Promise<unknown>): Promise<GraphCliError> {
  try { await promise; } catch (error) { assert.ok(error instanceof GraphCliError, String(error)); return error; }
  return assert.fail("the run was not refused");
}

test("a dry run lists a split node as a skipped app-only step and still plans the generator that reads its file", async (t) => {
  for (const make of [layersNode, segmentNode]) {
    const split = make("S");
    const f = await fixture({ nodes: [split, generator("g")], edges: [edge("e1", "S", "g", "image-out", "source-in", "source")] });
    t.after(() => f.close());
    const answer = await executeGraphRun(f.base, undefined, { sessionId: "fixture" });
    assert.equal(answer.exitCode, 0);
    const result = answer.result as { dryRun: boolean; steps: Array<Record<string, unknown>> };
    assert.equal(result.dryRun, true);
    assert.deepEqual(result.steps.map((step) => [step.kind, step.node, step.disposition ?? step.state]), [["image", "g", "run"], ["app-only", "S", "skipped"]]);
    assert.equal(result.steps[1]!.type, split.type === "layersNode" ? "image.layers" : "image.segment");
    assert.deepEqual(f.runs().map((run) => [run.body!.dryRun, run.body!.targets]), [[true, ["g"]]], "one plan, for the generator only");
  }
});

test("a confirmed run starts the generator once and lists the split node as skipped", async (t) => {
  const f = await fixture({ nodes: [layersNode("S"), generator("g")], edges: [edge("e1", "S", "g", "image-out", "source-in", "source")] });
  t.after(() => f.close());
  const answer = await executeGraphRun(f.base, undefined, { sessionId: "fixture", confirm: true });
  assert.equal(answer.exitCode, 0);
  const result = answer.result as { ok: boolean; steps: Array<Record<string, unknown>>; files: Array<{ filename: string }> };
  assert.equal(result.ok, true);
  assert.deepEqual(result.steps.map((step) => [step.kind, step.node, step.state]), [["app-only", "S", "skipped"], ["image", "g", "succeeded"]]);
  assert.deepEqual(result.files.map((file) => file.filename), ["made.png"]);
  assert.deepEqual(f.runs().map((run) => run.body!.dryRun ?? false), [true, false]);
});

test("a node that reads a split node showing nothing is refused before any plan or run, also in a dry run", async (t) => {
  const cases: Array<[string, Canvas, string | undefined]> = [
    ["source", { nodes: [emptyNode("S"), generator("g")], edges: [edge("e1", "S", "g", "image-out", "source-in", "source")] }, undefined],
    ["refs", { nodes: [emptyNode("S", "segmentNode"), generator("g")], edges: [edge("e1", "S", "g", "image-out", "refs-in", "refs")] }, undefined],
    ["a prompt writer's refs", { nodes: [emptyNode("S"), node("m", "mpwNode", { nodeType: "mpw" }), generator("g")],
      edges: [edge("e1", "S", "m", "image-out", "refs-in", "refs"), edge("e2", "m", "g", "prompt-out", "prompt-in", "prompt")] }, undefined],
    ["a save node's image", { nodes: [emptyNode("S"), generator("g"), save("s")], edges: [edge("e1", "S", "s", "image-out", "images-in", "images")] }, "out"],
    ["a save node's list", { nodes: [emptyNode("S"), generator("g"), save("s")], edges: [edge("e1", "S", "s", "images-out", "images-in", "images")] }, "out"],
    ["a video node", { nodes: [emptyNode("S"), node("v", "videoNode", { nodeType: "video-generate", prompt: "pan" })],
      edges: [edge("e1", "S", "v", "image-out", "img1", "refs")] }, undefined],
  ];
  for (const [name, canvas, outDir] of cases) {
    for (const confirm of [false, true]) {
      const f = await fixture(canvas);
      t.after(() => f.close());
      const error = await refusal(executeGraphRun(f.base, undefined, { sessionId: "fixture", confirm, ...(outDir ? { outDir: join(f.dir, outDir) } : {}) }));
      assert.equal(error.code, "DERIVED_NODE_NOT_RUN", `${name} confirm=${confirm}`);
      assert.equal(error.exitCode, 5);
      const nodes = error.extra.nodes as Array<{ node: string }>;
      assert.deepEqual(nodes.map((entry) => entry.node), ["S"]);
      assert.equal(f.runs().length, 0, `${name}: no plan and no run`);
      assert.equal(f.sessionMade(), false);
    }
  }
});

test("only the readers the run uses count: a writer that is off, a save without a directory, and a node that reads another input", async (t) => {
  const off = await fixture({ nodes: [emptyNode("S"), node("m", "mpwNode", { nodeType: "mpw", mpwEnabled: false }), generator("g")],
    edges: [edge("e1", "S", "m", "image-out", "refs-in", "refs"), edge("e2", "m", "g", "prompt-out", "prompt-in", "prompt")] });
  t.after(() => off.close());
  assert.equal((await executeGraphRun(off.base, undefined, { sessionId: "fixture" })).exitCode, 0, "a writer that is off is shown nothing");
  const saved = await fixture({ nodes: [emptyNode("S"), save("s")], edges: [edge("e1", "S", "s", "images-out", "images-in", "images")] });
  t.after(() => saved.close());
  const answer = await executeGraphRun(saved.base, undefined, { sessionId: "fixture", confirm: true });
  assert.equal(answer.exitCode, 0, "with no --out-dir nothing is saved, so nothing is read");
  const steps = (answer.result as { steps: Array<Record<string, unknown>> }).steps;
  assert.deepEqual(steps.map((step) => [step.kind, step.node, step.state]), [["app-only", "S", "skipped"], ["save", "s", "skipped"]]);
});

test("an authored workflow cannot read a split node: refused before a session is made", async (t) => {
  const f = await fixture({ nodes: [], edges: [] });
  t.after(() => f.close());
  const item = (id: string, type: string, params: Record<string, unknown> = {}) => ({ id, type, typeVersion: 1, params, ui: { x: 0, y: 0 } });
  const document: Workflow = { schema: WORKFLOW_SCHEMA_ID, exposed: [],
    nodes: [item("img", "image.generate", { prompt: "a hill" }), item("S", "image.layers"), item("g", "image.generate", { prompt: "repaint" })],
    edges: [{ from: { node: "img", port: "image" }, to: { node: "S", port: "source" }, index: 0 }, { from: { node: "S", port: "image" }, to: { node: "g", port: "source" }, index: 0 }] };
  const error = await refusal(executeGraphRun(f.base, document, {}));
  assert.equal(error.code, "DERIVED_NODE_NOT_RUN");
  assert.deepEqual(f.requests.filter((request) => request.url !== "/api/health").map((request) => request.method + " " + request.url), [], "nothing was sent");
});

test("a save node writes the split node's picked file, or every file of its result, under flat names", async (t) => {
  const cases: Array<[string, Canvas, string[], string[]]> = [
    ["the picked layer", { nodes: [layersNode("S", "layer_2.png"), save("s")], edges: [edge("e1", "S", "s", "image-out", "images-in", "images")] },
      ["layer_2.png"], ["/generated/layer_2.png"]],
    ["every layer", { nodes: [layersNode("S"), save("s")], edges: [edge("e1", "S", "s", "images-out", "images-in", "images")] },
      ["base_0.png", "layer_1.png", "layer_2.png"], ["/generated/base_0.png", "/generated/layer_1.png", "/generated/layer_2.png"]],
    ["the picked cut-out", { nodes: [segmentNode("S"), save("s")], edges: [edge("e1", "S", "s", "image-out", "images-in", "images")] },
      [`seg_${HASH}_1.png`], [`/generated/seg_${HASH}_1.png`]],
    ["every cut-out", { nodes: [segmentNode("S"), save("s")], edges: [edge("e1", "S", "s", "images-out", "images-in", "images")] },
      [`seg_${HASH}_0.png`, `seg_${HASH}_1.png`], [`/generated/segments/${HASH}/0.png`, `/generated/segments/${HASH}/1.png`]],
  ];
  for (const [name, canvas, names, urls] of cases) {
    const f = await fixture(canvas);
    t.after(() => f.close());
    const outDir = join(f.dir, "out");
    const answer = await executeGraphRun(f.base, undefined, { sessionId: "fixture", confirm: true, outDir });
    assert.equal(answer.exitCode, 0, name);
    assert.deepEqual((await readdir(outDir)).sort(), [...names].sort(), name);
    for (const file of names) assert.deepEqual(await readFile(join(outDir, file)), PNG, name);
    assert.deepEqual(f.requests.filter((request) => request.url.startsWith("/generated/")).map((request) => request.url).sort(), [...urls].sort(), name);
    assert.equal(f.runs().length, 0, `${name}: a graph with no generator plans nothing`);
  }
});

test("a split node's saved files are read as the app reads them: the same items, and the same picked file", () => {
  const withItems = (items: unknown[], extra: Record<string, unknown> = {}) => ({ split: { engine: "kie-layers", state: "ready", items, pick: null, ...extra } });
  const samples = [
    layersNode("a", "base_0.png").data, segmentNode("b").data,
    withItems([{ filename: "x.png", role: "layer" }, { filename: "dir/x.png", role: "layer" }, { filename: "x.png", role: "mask" }, { filename: "", role: "base" },
      { filename: `segments/${HASH}/3.png`, role: "layer" }, { filename: `segments/${HASH}/3.png`, role: "segment" }, { filename: "y.png", role: "segment" }, { filename: "..", role: "layer" },
      { filename: "a b.png", role: "base" }, { filename: "q?.png", role: "layer" }, null, "text"]),
    withItems([]), { split: "broken" }, {},
  ];
  for (const data of samples) {
    const app = splitStateOf(data as never);
    assert.deepEqual(splitItemFiles(data).map((file) => file.url), [...new Map(app.items.map((item) => [item.url, item])).keys()], JSON.stringify(data).slice(0, 80));
  }
  // The picked file: the node's output as the app sets it (serverNodeId + imageUrl together) is what the CLI reads.
  for (const data of [layersNode("a", "layer_2.png").data, segmentNode("b").data]) {
    const output = splitOutputOf(splitStateOf(data as never, (data.split as { engine: "kie-layers" | "cloud-segment" }).engine));
    assert.equal(splitOutputFile(data)?.url, output.imageUrl);
  }
  assert.equal(splitOutputFile({ serverNodeId: "x" }), null, "an id with no URL is no output");
  assert.equal(splitOutputFile({ imageUrl: "/generated/x.png", serverNodeId: "" }), null, "a URL with no id is no output");
  assert.equal(splitOutputFile({ serverNodeId: "x", imageUrl: "/generated/segments/a/0.png" }), null, "a file in a folder is no node output");
  assert.equal(splitOutputFile({ serverNodeId: "x", imageUrl: "/generated/%E0%A4%A.png" }), null, "an undecodable URL is no output");
  assert.equal(splitOutputFile({ serverNodeId: "x", imageUrl: "/generated/x.gif" }), null, "a file the engine and the video route do not read is no output");
  assert.equal(splitOutputFile({ serverNodeId: "other", imageUrl: "/generated/x.png" }), null, "an id and a URL naming two files are no output");
});

test("a video node reads a split node's picked file like an image node's result, and says when there is none", () => {
  const video = node("v", "videoNode", { nodeType: "video-generate", prompt: "slow pan" });
  const graphOf = (split: CanvasNode): SessionGraph => ({ nodes: [split, video], edges: [edge("e1", split.id, "v", "image-out", "img1", "refs")] });
  const ids = { requestId: "wf_video_test", sessionId: "fixture" };
  const built = buildWorkflowVideoRequest(graphOf(layersNode("S", "layer_2.png")), "v", null, ids);
  assert.ok(built.ok, JSON.stringify(built));
  assert.deepEqual(built.images, ["layer_2.png"]);
  const none = buildWorkflowVideoRequest(graphOf(emptyNode("S")), "v", null, ids);
  assert.equal(none.ok, false);
  assert.equal(none.ok === false && none.code, "DERIVED_NODE_NOT_RUN");
  // The video reading and the pre-run check share one rule: a value that is no output for one is none for the other.
  const odd = layersNode("S", "layer_2.png");
  odd.data = { ...odd.data, imageUrl: "/generated/layer_2.gif" };
  const refused = buildWorkflowVideoRequest(graphOf(odd), "v", null, ids);
  assert.equal(refused.ok === false && refused.code, "DERIVED_NODE_NOT_RUN");
});

test("a listing names the split nodes and a template that reads one is not runnable from here", () => {
  const template: TemplateGraph = { nodes: [
    { id: "g", type: "imageNode", data: { provider: "oauth", model: "gpt-6-luna" } },
    { id: "L", type: "layersNode", data: { nodeType: "image-layers", layersSize: "2K", maxImages: 20, layersPrompt: "<bbox>0 0 500 500</bbox>" } },
    { id: "G", type: "segmentNode", data: { nodeType: "image-segment" } },
  ], edges: [] };
  const listing = describeTemplateGraph(template) as Record<string, unknown>;
  assert.deepEqual(listing.targets, ["g"], "a split node is never a run target");
  assert.equal(listing.splitNodes, 2);
  assert.deepEqual(listing.splits, [
    { nodeId: "L", type: "image.layers", layersSize: "2K", maxImages: 20, textRecognition: false, layersPrompt: true, runsInApp: true },
    { nodeId: "G", type: "image.segment", runsInApp: true },
  ]);
  assert.equal(JSON.stringify(listing).includes("bbox"), false, "the prompt text is not echoed");
  const plain = describeTemplateGraph({ nodes: [{ id: "g", type: "imageNode", data: { provider: "oauth" } }], edges: [] });
  assert.equal("splitNodes" in plain, false, "a template without one keeps its shape");
});

test("the CLI answers a refusal with exit 5 and the code, and a dry run with the skipped step", async (t) => {
  const refused = await fixture({ nodes: [emptyNode("S"), generator("g")], edges: [edge("e1", "S", "g", "image-out", "source-in", "source")] });
  t.after(() => refused.close());
  const out = await refused.cli("run", "--session", "fixture", "--yes", "--json");
  assert.equal(out.code, 5, out.stderr + out.stdout);
  const body = JSON.parse(out.stdout) as { ok: boolean; code: string; nodes: Array<{ node: string; reader: string }> };
  assert.deepEqual([body.ok, body.code, body.nodes], [false, "DERIVED_NODE_NOT_RUN", [{ node: "S", reader: "g", readerType: "image.generate", port: "source" }]]);
  assert.equal(refused.runs().length, 0);

  const ready = await fixture({ nodes: [layersNode("S"), generator("g")], edges: [edge("e1", "S", "g", "image-out", "source-in", "source")] });
  t.after(() => ready.close());
  const dry = await ready.cli("run", "--session", "fixture", "--json");
  assert.equal(dry.code, 0, dry.stderr + dry.stdout);
  const plan = JSON.parse(dry.stdout) as { dryRun: boolean; steps: Array<Record<string, unknown>> };
  assert.deepEqual(plan.steps.map((step) => [step.kind, step.node, step.disposition ?? step.state]), [["image", "g", "run"], ["app-only", "S", "skipped"]]);
});
