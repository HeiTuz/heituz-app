import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { canvasGraphToWorkflow } from "../shared/workflow/fromCanvas.ts";
import { executeGraphRun } from "../bin/lib/graphRun.ts";
import { GraphCliError } from "../bin/lib/graphCli.ts";
import { describeTemplateGraph, sessionGraphOfTemplate, workflowNodeKind, workflowTargets, type SessionGraph, type TemplateGraph } from "../bin/lib/workflowGraph.ts";
import { pickListing, pickOutputFile, pickOutputFileOfGraph } from "../bin/lib/workflowPickNode.ts";
import { splitNotRunRefusal, unrunSplitReaders } from "../bin/lib/workflowSplitNode.ts";
import { buildWorkflowVideoRequest } from "../bin/lib/workflowVideo.ts";
import { WORKFLOW_SCHEMA_ID, type Workflow } from "../shared/index.ts";
import { executionChildEnv } from "./_executionTestProcess.ts";

/**
 * `heituz graph run` and the pick node (image.pick). The node is app-only: the CLI lists it as a skipped step, reads what the app left
 * in the saved session (the file it hands on), and trusts that file only when it is the one the shared judgement gives from the pick's
 * criterion, its binding and its split node's result. A node that reads a pick with no usable output is refused before any plan, run or
 * session is made. The server here is a stand-in that records every request.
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

/** A layers node that finished: its base (index 1) and two layers (2, 3), as the app lists them. */
const layersNode = (id: string, patch: Record<string, unknown> = {}): CanvasNode => node(id, "layersNode", {
  nodeType: "image-layers",
  split: { engine: "kie-layers", state: "ready", requestId: "r1", source: { filename: "up.png" }, pick: { filename: "base_1.png" }, items: [
    { filename: "base_1.png", url: "/generated/base_1.png", role: "base", index: 1 },
    { filename: "layer_2.png", url: "/generated/layer_2.png", role: "layer", index: 2 },
    { filename: "layer_3.png", url: "/generated/layer_3.png", role: "layer", index: 3 },
  ], ...patch },
});
const segmentNode = (id: string): CanvasNode => node(id, "segmentNode", {
  nodeType: "image-segment",
  split: { engine: "cloud-segment", state: "ready", requestId: null, source: { filename: "up.png" }, sourceHash: HASH, pick: null, items: [
    { filename: `segments/${HASH}/0.png`, role: "segment", index: 0 }, { filename: `segments/${HASH}/1.png`, role: "segment", index: 1 },
  ] },
});
const BOUND = { nodeType: "image-pick", pickIndex: 2, pickBinding: { filename: "layer_2.png", requestId: "r1" }, serverNodeId: "layer_2", imageUrl: "/generated/layer_2.png" };
const pickNode = (id: string, data: Record<string, unknown> = BOUND): CanvasNode => node(id, "pickNode", data);
const list = (split = "S", pick = "P") => edge("el", split, pick, "images-out", "images-in", "images");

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
  const dir = await mkdtemp(join(tmpdir(), "cli-graph-pick-"));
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

test("a dry run lists a pick node as a skipped app-only step and still plans the generator that reads its file", async (t) => {
  const f = await fixture({ nodes: [layersNode("S"), pickNode("P"), generator("g")], edges: [list(), edge("e1", "P", "g", "image-out", "source-in", "source")] });
  t.after(() => f.close());
  const answer = await executeGraphRun(f.base, undefined, { sessionId: "fixture" });
  assert.equal(answer.exitCode, 0);
  const result = answer.result as { dryRun: boolean; steps: Array<Record<string, unknown>> };
  assert.equal(result.dryRun, true);
  assert.deepEqual(result.steps.map((step) => [step.kind, step.node, step.disposition ?? step.state]), [["image", "g", "run"], ["app-only", "S", "skipped"], ["app-only", "P", "skipped"]]);
  assert.equal(result.steps[2]!.type, "image.pick");
  assert.deepEqual(f.runs().map((run) => [run.body!.dryRun, run.body!.targets]), [[true, ["g"]]], "one plan, for the generator only");
});

test("a confirmed run starts the generator once and lists the pick node as skipped", async (t) => {
  const f = await fixture({ nodes: [layersNode("S"), pickNode("P"), generator("g")], edges: [list(), edge("e1", "P", "g", "image-out", "source-in", "source")] });
  t.after(() => f.close());
  const answer = await executeGraphRun(f.base, undefined, { sessionId: "fixture", confirm: true });
  assert.equal(answer.exitCode, 0);
  const result = answer.result as { ok: boolean; steps: Array<Record<string, unknown>>; files: Array<{ filename: string }> };
  assert.equal(result.ok, true);
  assert.deepEqual(result.steps.map((step) => [step.kind, step.node, step.state]), [["app-only", "S", "skipped"], ["app-only", "P", "skipped"], ["image", "g", "succeeded"]]);
  assert.deepEqual(result.files.map((file) => file.filename), ["made.png"]);
  assert.deepEqual(f.runs().map((run) => run.body!.dryRun ?? false), [true, false]);
});

/** Pick nodes the saved session is not consistent about, with the reason the judgement gives. */
const INCONSISTENT: ReadonlyArray<readonly [string, string, CanvasNode[], CanvasEdge[]]> = [
  ["unbound", "unbound", [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 2 })], [list()]],
  ["unbound with an output nobody chose", "unbound", [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 2, serverNodeId: "layer_2", imageUrl: "/generated/layer_2.png" })], [list()]],
  ["unpicked", "unpicked", [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: null })], [list()]],
  ["a criterion with no item", "indexMissing", [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 9 })], [list()]],
  ["stale: another request's result", "stale", [layersNode("S", { requestId: "r2" }), pickNode("P")], [list()]],
  ["stale: the file is not at the criterion", "stale", [layersNode("S", { items: [{ filename: "layer_2.png", role: "base", index: 1 }, { filename: "base_1.png", role: "layer", index: 2 }] }), pickNode("P")], [list()]],
  ["mismatch: the output is another file", "mismatch", [layersNode("S"), pickNode("P", { ...BOUND, serverNodeId: "layer_3", imageUrl: "/generated/layer_3.png" })], [list()]],
  ["mismatch: half an output", "mismatch", [layersNode("S"), pickNode("P", { ...BOUND, imageUrl: null })], [list()]],
  ["no result upstream", "noResult", [node("S", "layersNode", { nodeType: "image-layers" }), pickNode("P")], [list()]],
  ["no upstream", "noSource", [layersNode("S"), pickNode("P")], []],
];

test("a node that reads a pick showing nothing is refused before any plan or run, also in a dry run, with the pick's reason", async (t) => {
  const readers: ReadonlyArray<readonly [string, CanvasNode[], CanvasEdge[], string | undefined]> = [
    ["source", [generator("g")], [edge("e1", "P", "g", "image-out", "source-in", "source")], undefined],
    ["refs", [generator("g")], [edge("e1", "P", "g", "image-out", "refs-in", "refs")], undefined],
    ["a prompt writer's refs", [node("m", "mpwNode", { nodeType: "mpw" }), generator("g")],
      [edge("e1", "P", "m", "image-out", "refs-in", "refs"), edge("e2", "m", "g", "prompt-out", "prompt-in", "prompt")], undefined],
    ["a save node", [generator("g"), save("s")], [edge("e1", "P", "s", "image-out", "images-in", "images")], "out"],
    ["a video node", [node("v", "videoNode", { nodeType: "video-generate", prompt: "pan" })], [edge("e1", "P", "v", "image-out", "img1", "refs")], undefined],
  ];
  for (const [name, reason, nodes, wiring] of INCONSISTENT) {
    for (const [reader, extraNodes, extraEdges, outDir] of readers) {
      const f = await fixture({ nodes: [...nodes, ...extraNodes], edges: [...wiring, ...extraEdges] });
      t.after(() => f.close());
      const error = await refusal(executeGraphRun(f.base, undefined, { sessionId: "fixture", confirm: reader === "source", ...(outDir ? { outDir: join(f.dir, outDir) } : {}) }));
      const label = `${name} read by ${reader}`;
      assert.equal(error.code, "DERIVED_NODE_NOT_RUN", label);
      assert.equal(error.exitCode, 5, label);
      const entries = error.extra.nodes as Array<Record<string, unknown>>;
      assert.deepEqual(entries.map((entry) => [entry.node, entry.reason]), [["P", reason]], label);
      assert.equal(f.runs().length, 0, `${label}: no plan and no run`);
      assert.equal(f.sessionMade(), false, label);
    }
  }
});

test("only the readers the run uses count for a pick too: a writer that is off, and a save without a directory", async (t) => {
  const off = await fixture({ nodes: [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 2 }), node("m", "mpwNode", { nodeType: "mpw", mpwEnabled: false }), generator("g")],
    edges: [list(), edge("e1", "P", "m", "image-out", "refs-in", "refs"), edge("e2", "m", "g", "prompt-out", "prompt-in", "prompt")] });
  t.after(() => off.close());
  assert.equal((await executeGraphRun(off.base, undefined, { sessionId: "fixture" })).exitCode, 0, "a writer that is off is shown nothing");
  const saved = await fixture({ nodes: [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: null }), save("s")], edges: [list(), edge("e1", "P", "s", "image-out", "images-in", "images")] });
  t.after(() => saved.close());
  const answer = await executeGraphRun(saved.base, undefined, { sessionId: "fixture", confirm: true });
  assert.equal(answer.exitCode, 0, "with no --out-dir nothing is saved, so nothing is read");
  const steps = (answer.result as { steps: Array<Record<string, unknown>> }).steps;
  assert.deepEqual(steps.map((step) => [step.kind, step.node, step.state]), [["app-only", "S", "skipped"], ["app-only", "P", "skipped"], ["save", "s", "skipped"]]);
});

test("a refusal that names split nodes only is what it was; one that names a pick says which and why", () => {
  const workflowOf = (nodes: CanvasNode[], edges: CanvasEdge[]) => canvasGraphToWorkflow({ nodes, edges });
  const splitOnly: SessionGraph = { nodes: [node("S", "layersNode", { nodeType: "image-layers" }), generator("g")], edges: [edge("e1", "S", "g", "image-out", "source-in", "source")] };
  const unrunSplit = unrunSplitReaders(workflowOf(splitOnly.nodes, splitOnly.edges), splitOnly, { saves: false });
  assert.deepEqual(unrunSplit, [{ node: "S", reader: "g", readerType: "image.generate", port: "source" }], "no reason key on a split node's entry");
  const refusedSplit = splitNotRunRefusal(unrunSplit);
  assert.deepEqual([refusedSplit.code, refusedSplit.extra], ["DERIVED_NODE_NOT_RUN", { nodes: unrunSplit }]);

  const both: SessionGraph = {
    nodes: [node("S", "layersNode", { nodeType: "image-layers" }), pickNode("P", { nodeType: "image-pick", pickIndex: 2 }), layersNode("T"), generator("g"), generator("h")],
    edges: [edge("a", "S", "g", "image-out", "source-in", "source"), edge("b", "T", "P", "images-out", "images-in", "images"), edge("c", "P", "h", "image-out", "source-in", "source")],
  };
  const unrun = unrunSplitReaders(workflowOf(both.nodes, both.edges), both, { saves: false });
  assert.deepEqual(unrun, [
    { node: "S", reader: "g", readerType: "image.generate", port: "source" },
    { node: "P", reader: "h", readerType: "image.generate", port: "source", reason: "unbound" },
  ]);
  const refused = splitNotRunRefusal(unrun);
  assert.equal(refused.code, "DERIVED_NODE_NOT_RUN");
  assert.deepEqual(refused.extra, { nodes: unrun });
});

test("an authored workflow cannot read a pick node: refused before a session is made", async (t) => {
  const f = await fixture({ nodes: [], edges: [] });
  t.after(() => f.close());
  const item = (id: string, type: string, params: Record<string, unknown> = {}) => ({ id, type, typeVersion: 1, params, ui: { x: 0, y: 0 } });
  const document: Workflow = { schema: WORKFLOW_SCHEMA_ID, exposed: [],
    nodes: [item("img", "image.generate", { prompt: "a hill" }), item("S", "image.layers"), item("P", "image.pick", { pickIndex: 2 }), item("g", "image.generate", { prompt: "repaint" })],
    edges: [{ from: { node: "img", port: "image" }, to: { node: "S", port: "source" }, index: 0 }, { from: { node: "S", port: "images" }, to: { node: "P", port: "images" }, index: 0 },
      { from: { node: "P", port: "image" }, to: { node: "g", port: "source" }, index: 0 }] };
  const error = await refusal(executeGraphRun(f.base, document, {}));
  assert.equal(error.code, "DERIVED_NODE_NOT_RUN");
  assert.equal((error.extra.nodes as Array<{ reason?: string }>)[0]!.reason, "noResult");
  assert.deepEqual(f.requests.filter((request) => request.url !== "/api/health").map((request) => request.method + " " + request.url), [], "nothing was sent");
});

test("a save node writes the picked file under its flat name", async (t) => {
  for (const [name, nodes, picked] of [
    ["a layer", [layersNode("S"), pickNode("P")], "layer_2.png"],
    ["a cut-out", [segmentNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 1, pickBinding: { filename: `seg_${HASH}_1.png`, requestId: null }, serverNodeId: `seg_${HASH}_1`, imageUrl: `/generated/seg_${HASH}_1.png` })], `seg_${HASH}_1.png`],
  ] as const) {
    const f = await fixture({ nodes: [...nodes, save("s")], edges: [list(), edge("e1", "P", "s", "image-out", "images-in", "images")] });
    t.after(() => f.close());
    const outDir = join(f.dir, "out");
    const answer = await executeGraphRun(f.base, undefined, { sessionId: "fixture", confirm: true, outDir });
    assert.equal(answer.exitCode, 0, name);
    assert.deepEqual(await readdir(outDir), [picked], name);
    assert.deepEqual(await readFile(join(outDir, picked)), PNG, name);
    assert.deepEqual(f.requests.filter((request) => request.url.startsWith("/generated/")).map((request) => request.url), [`/generated/${picked}`], name);
    assert.equal(f.runs().length, 0, `${name}: a graph with no generator plans nothing`);
  }
});

test("the CLI reads the pick's file by the shared judgement and by nothing else", () => {
  const graphOf = (nodes: CanvasNode[], edges: CanvasEdge[] = [list()]): SessionGraph => ({ nodes, edges });
  const good = graphOf([layersNode("S"), pickNode("P")]);
  assert.deepEqual(pickOutputFile(canvasGraphToWorkflow(good), good, "P"), { ok: true, file: { filename: "layer_2.png", path: null, url: "/generated/layer_2.png" } });
  assert.deepEqual(pickOutputFileOfGraph(good, "P"), pickOutputFile(canvasGraphToWorkflow(good), good, "P"));
  for (const [name, reason, nodes, edges] of INCONSISTENT) {
    const graph = graphOf(nodes, edges);
    assert.deepEqual(pickOutputFile(canvasGraphToWorkflow(graph), graph, "P"), { ok: false, reason }, name);
  }
  // a file the video route and the engine do not read is no output, as for a split node
  const odd = graphOf([layersNode("S", { items: [{ filename: "base_1.png", role: "base", index: 1 }, { filename: "layer_2.gif", role: "layer", index: 2 }] }),
    pickNode("P", { ...BOUND, pickBinding: { filename: "layer_2.gif", requestId: "r1" }, serverNodeId: "layer_2", imageUrl: "/generated/layer_2.gif" })]);
  assert.deepEqual(pickOutputFile(canvasGraphToWorkflow(odd), odd, "P"), { ok: false, reason: "mismatch" });
});

test("a video node reads a pick's file like an image node's result, and says when there is none", () => {
  const video = node("v", "videoNode", { nodeType: "video-generate", prompt: "slow pan" });
  const graphOf = (pick: CanvasNode, split = layersNode("S")): SessionGraph => ({ nodes: [split, pick, video], edges: [list(), edge("e1", "P", "v", "image-out", "img1", "refs")] });
  const ids = { requestId: "wf_video_test", sessionId: "fixture" };
  const built = buildWorkflowVideoRequest(graphOf(pickNode("P")), "v", null, ids);
  assert.ok(built.ok, JSON.stringify(built));
  assert.deepEqual(built.images, ["layer_2.png"]);
  for (const bad of [pickNode("P", { nodeType: "image-pick", pickIndex: 2 }), pickNode("P", { ...BOUND, pickBinding: { filename: "layer_2.png", requestId: "r0" } })]) {
    const none = buildWorkflowVideoRequest(graphOf(bad), "v", null, ids);
    assert.equal(none.ok, false);
    assert.equal(none.ok === false && none.code, "DERIVED_NODE_NOT_RUN");
  }
});

test("a listing names the pick nodes, a pick is never a run target, and a template that reads one is not runnable from here", () => {
  const template: TemplateGraph = { nodes: [
    { id: "g", type: "imageNode", data: { provider: "oauth", model: "gpt-6-luna" } },
    { id: "L", type: "layersNode", data: { nodeType: "image-layers" } },
    { id: "P", type: "pickNode", data: { nodeType: "image-pick", pickIndex: 3, pickBinding: { filename: "x.png", requestId: null }, serverNodeId: "x", imageUrl: "/generated/x.png" } },
    { id: "H", position: { x: 0, y: 0 }, data: { nodeType: "image-pick" } },
  ], edges: [] };
  const listing = describeTemplateGraph(template) as Record<string, unknown>;
  assert.deepEqual(listing.targets, ["g"], "a pick node is never a run target");
  assert.equal(listing.pickNodes, 2);
  assert.deepEqual(listing.picks, [{ nodeId: "P", type: "image.pick", pickIndex: 3, runsInApp: true }, { nodeId: "H", type: "image.pick", pickIndex: null, runsInApp: true }]);
  assert.equal(JSON.stringify(listing).includes("x.png"), false, "the files are not echoed");
  const plain = describeTemplateGraph({ nodes: [{ id: "g", type: "imageNode", data: { provider: "oauth" } }], edges: [] });
  assert.equal("pickNodes" in plain && "picks" in plain, false, "a template without one keeps its shape");
  assert.deepEqual(pickListing({ nodes: [{ id: "a", data: {} }] }), { pickNodes: 0, picks: [] });

  assert.equal(workflowNodeKind({ type: "pickNode", data: {} }), "pick");
  assert.equal(workflowNodeKind({ data: { nodeType: "image-pick" } }), "pick");
  assert.equal(workflowNodeKind({ type: "imageNode", data: {} }), "image");
  const wired: TemplateGraph = { nodes: [
    { id: "L", type: "layersNode", data: { nodeType: "image-layers" } }, { id: "P", type: "pickNode", data: { nodeType: "image-pick", pickIndex: 2 } },
    { id: "g", type: "imageNode", data: { provider: "oauth" } },
  ], edges: [{ id: "e1", source: "L", target: "P", sourceHandle: "images-out", targetHandle: "images-in" }, { id: "e2", source: "P", target: "g", sourceHandle: "image-out", targetHandle: "img1" }] };
  assert.deepEqual(workflowTargets(wired), ["g"]);
  const session = sessionGraphOfTemplate(wired);
  const unrun = unrunSplitReaders(canvasGraphToWorkflow(session), session, { saves: false });
  assert.deepEqual(unrun.map((entry) => [entry.node, entry.reader, entry.reason]), [["P", "g", "noResult"]]);
});

test("a template's pick node starts unbound whatever the template held", () => {
  const session = sessionGraphOfTemplate({ nodes: [
    { id: "P", type: "pickNode", position: { x: 1, y: 2 }, data: { pickIndex: 2, pickBinding: { filename: "x.png", requestId: "r" }, serverNodeId: "x", imageUrl: "/generated/x.png", prompt: "no" } },
    { id: "Q", position: { x: 0, y: 0 }, data: { nodeType: "image-pick" } },
  ], edges: [] });
  assert.deepEqual(session.nodes.map((entry) => entry.data.nodeType), ["image-pick", "image-pick"]);
  const data = session.nodes[0]!.data;
  assert.equal("pickBinding" in data, false);
  assert.deepEqual([data.serverNodeId, data.imageUrl, data.pickIndex], [null, null, 2]);
});

test("the CLI answers a refusal with exit 5 and the code, and a dry run with the skipped pick step", async (t) => {
  const refused = await fixture({ nodes: [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 2 }), generator("g")], edges: [list(), edge("e1", "P", "g", "image-out", "source-in", "source")] });
  t.after(() => refused.close());
  const out = await refused.cli("run", "--session", "fixture", "--yes", "--json");
  assert.equal(out.code, 5, out.stderr + out.stdout);
  const body = JSON.parse(out.stdout) as { ok: boolean; code: string; nodes: Array<Record<string, unknown>> };
  assert.deepEqual([body.ok, body.code, body.nodes], [false, "DERIVED_NODE_NOT_RUN", [{ node: "P", reader: "g", readerType: "image.generate", port: "source", reason: "unbound" }]]);
  assert.equal(refused.runs().length, 0);

  const ready = await fixture({ nodes: [layersNode("S"), pickNode("P"), generator("g")], edges: [list(), edge("e1", "P", "g", "image-out", "source-in", "source")] });
  t.after(() => ready.close());
  const dry = await ready.cli("run", "--session", "fixture", "--json");
  assert.equal(dry.code, 0, dry.stderr + dry.stdout);
  const plan = JSON.parse(dry.stdout) as { dryRun: boolean; steps: Array<Record<string, unknown>> };
  assert.deepEqual(plan.steps.map((step) => [step.kind, step.node, step.disposition ?? step.state]), [["image", "g", "run"], ["app-only", "S", "skipped"], ["app-only", "P", "skipped"]]);
});
