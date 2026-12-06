import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { workflowToCanvasGraph } from "../shared/workflow/toCanvas.ts";
import { canvasGraphToWorkflow } from "../shared/workflow/fromCanvas.ts";
import { validateAgentWorkflow, NODE_PARAM_SPECS } from "../shared/workflow/parameters.ts";
import { nodeCatalog } from "../shared/workflow/catalog.ts";
import { validateWorkflow } from "../shared/workflow/validate.ts";
import { NODE_TYPE_REGISTRY } from "../shared/workflow/nodeTypes.ts";
import type { Workflow } from "../shared/workflow/schema.ts";

const scratch = tmpdir();
const repo = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const node = (id: string, type: string, params: Record<string, unknown> = {}) =>
  ({ id, type, typeVersion: 1, params, ui: { x: id.length * 17, y: -43 } });
const edge = (from: string, output: string, to: string, input: string, index = 0) =>
  ({ from: { node: from, port: output }, to: { node: to, port: input }, index });
const workflow = (): Workflow => ({
  schema: "imggen2.workflow/1", exposed: [],
  nodes: [
    node("text", "text.input", { prompt: "portrait", characterSheet: { emotion: "happy" } }),
    node("mpw", "mpw.enhance", { mpwEnabled: false, mpwVariation: { spread: "wide" } }),
    node("element", "element.reference", { referencePaths: ["person.png"], missing: false }),
    node("source", "image.generate", { prompt: "base" }),
    node("image", "image.generate", { n: 2, workflowDraft: { promptMode: "direct", requestOptions: { quality: "high", seed: 17 } } }),
    node("video", "video.generate", { videoImageRole: "reference", videoDuration: 5 }),
    node("fal", "video.fal", { falModel: "seedance-2.5", falAudio: false, falEndFrame: true }),
    node("save", "image.save", { label: "images" }), node("text-save", "text.save", { label: "prompt" }),
  ],
  edges: [
    edge("text", "text", "mpw", "prompt"), edge("mpw", "text", "image", "prompt"),
    edge("element", "refs", "image", "refs", 1), edge("source", "image", "image", "source"),
    edge("source", "image", "image", "refs"), edge("element", "notes", "video", "prompt"),
    edge("image", "image", "video", "refs"), edge("text", "text", "fal", "prompt"),
    edge("image", "image", "fal", "refs"), edge("source", "image", "fal", "refs", 1),
    edge("image", "images", "save", "images"), edge("mpw", "text", "text-save", "prompt"),
  ],
});

test("all node types and logical ports survive session storage and desktop handle reload", () => {
  const input = workflow();
  const canvas = workflowToCanvasGraph(input);
  assert.deepEqual(canvasGraphToWorkflow(canvas), input);
  const persisted = { nodes: canvas.nodes.map(({ type, ...rest }) => rest), edges: canvas.edges };
  assert.deepEqual(canvasGraphToWorkflow(persisted), input);
  const reopened = { ...persisted, edges: persisted.edges.map((e) => ({
    ...e, data: { sourceHandle: e.data.sourceHandle, targetHandle: e.data.targetHandle },
  })) };
  assert.deepEqual(canvasGraphToWorkflow(reopened), input);
  assert.deepEqual(canvas.edges.slice(2, 5).map((e) => e.data.targetHandle), ["img3", "img1", "img2"]);
  assert.deepEqual(canvas.edges.slice(6, 11).map((e) => e.data.targetHandle), ["img1", "prompt-in", "img1", "img2", "images-in"]);
});

test("strict validation rejects unknown keys and wrong nested types without changing legacy validation", () => {
  const input = workflow();
  input.nodes[4]!.params = { n: "2", surprise: true, workflowDraft: { promptMode: "direct", requestOptions: { seed: "17", typo: true } } };
  assert.equal(validateWorkflow(input).ok, true);
  const result = validateAgentWorkflow(input);
  assert.deepEqual(result.issues.map(({ code, path, node }) => ({ code, path, node })), [
    { code: "PARAM_INVALID", path: "nodes.4.params.n", node: "image" },
    { code: "PARAM_UNKNOWN", path: "nodes.4.params.surprise", node: "image" },
    { code: "PARAM_INVALID", path: "nodes.4.params.workflowDraft.requestOptions.seed", node: "image" },
    { code: "PARAM_UNKNOWN", path: "nodes.4.params.workflowDraft.requestOptions.typo", node: "image" },
  ]);
  assert.equal(result.ok, false);
});

test("valid parameters remain unchanged and schema, structural and model constraints report issues", () => {
  const input = workflow(), before = JSON.stringify(input);
  assert.deepEqual(validateAgentWorkflow(input), { ok: true, issues: [] });
  assert.equal(JSON.stringify(input), before);
  assert.equal(validateAgentWorkflow(null).issues[0]?.code, "SCHEMA_INVALID");
  const invalid = workflow();
  invalid.edges.push(edge("ghost", "image", "image", "refs", 2));
  invalid.nodes[5]!.params = { videoDuration: 0, videoResolution: "4k" };
  invalid.nodes[6]!.params = { falModel: "seedance-2.5", falDuration: 1 };
  const codes = validateAgentWorkflow(invalid).issues.map((issue) => issue.code);
  assert.ok(codes.includes("EDGE_NODE_MISSING"));
  assert.ok(codes.includes("PARAM_INVALID"));
  assert.ok(codes.includes("CAPABILITY_LIMIT_EXCEEDED"));
  const required = { ...workflow(), nodes: [node("fal", "video.fal")] , edges: [] };
  assert.ok(validateAgentWorkflow(required).issues.some((issue) => issue.code === "PARAM_REQUIRED"));
});

test("catalog advertises every registered type with execution boundaries and parser defaults", () => {
  const catalog = nodeCatalog();
  assert.equal(catalog.schema, "imggen2.workflow/1");
  assert.deepEqual(catalog.portTypes, ["text", "image", "image[]", "video"]);
  assert.deepEqual(catalog.types.map((t) => t.type), Object.keys(NODE_TYPE_REGISTRY));
  assert.deepEqual(catalog.types.map((t) => t.execution), ["input", "image-run", "input", "image-run", "video-step", "app-only", "sink", "sink", "app-only", "app-only", "app-only"]);
  assert.equal(catalog.types.find((t) => t.type === "video.generate")?.params.videoDuration?.default, 6);
  assert.equal(NODE_PARAM_SPECS["video.fal"].falDuration?.byModel?.["seedance-2.5"]?.minimum, 4);
  assert.equal(catalog.limits.maxNodes, 500);
});

test("image option enums match existing image parsers and reject silent fallbacks", async () => {
  const { QUALITY_VOCABULARY } = await import("../bin/lib/workflowQualityEdit.ts");
  const { API_IMAGE_TOOL_MODELS } = await import("../lib/oauthNormalize.ts");
  const options = NODE_PARAM_SPECS["image.generate"].workflowDraft?.properties?.requestOptions?.properties;
  assert.deepEqual(options?.quality?.enum, QUALITY_VOCABULARY);
  assert.deepEqual(options?.imageToolModel?.enum, API_IMAGE_TOOL_MODELS);
  const input = { ...workflow(), edges: [], nodes: [node("bad", "image.generate", {
    workflowDraft: { promptMode: "direct", requestOptions: { quality: "auto", imageToolModel: "typo" } },
  })] };
  assert.deepEqual(validateAgentWorkflow(input).issues.map((issue) => issue.path), [
    "nodes.0.params.workflowDraft.requestOptions.quality", "nodes.0.params.workflowDraft.requestOptions.imageToolModel",
  ]);
});

test("converted graph passes the emitted session graph save CLI and real store round trip", async (t) => {
  const home = await mkdtemp(scratch + "/cli-home-");
  process.env.IMGGEN2_DB_PATH = scratch + "/fixture.db";
  process.env.IMGGEN2_CONFIG_DIR = scratch + "/config";
  const sessions = await import("../lib/sessionStore.ts");
  const db = await import("../lib/db.ts");
  t.after(() => db.closeDb());
  const session = sessions.createSession({ title: "shared fixture" });
  const input = workflow();
  const file = scratch + "/canvas.json";
  await writeFile(file, JSON.stringify(workflowToCanvasGraph(input)));
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    let reply: unknown = { ok: true };
    if (req.method === "PUT") reply = sessions.saveGraph(session.id, { ...body, expectedVersion: 0 });
    else if (req.url !== "/api/health") reply = { session: sessions.getSession(session.id) };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(reply));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const args = ["bin/imggen2.js", "session", "graph", "save", session.id, file, "--json", "--server", `http://127.0.0.1:${address.port}`];
  const child = spawn(process.execPath, args, { cwd: repo, env: {
    PATH: process.env.PATH, HOME: home, IMGGEN2_NO_DEFAULT_SERVER: "1",
    NODE_OPTIONS: `--import=${repo}/scripts/no-external-network.mjs`,
  }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  console.log(JSON.stringify({ command: `HOME=${home} IMGGEN2_NO_DEFAULT_SERVER=1 node ${args.join(" ")}`, code, stdout, stderr }));
  assert.equal(code, 0, stderr);
  const stored = sessions.getSession(session.id);
  assert.ok(stored);
  assert.deepEqual(canvasGraphToWorkflow(stored), input);
});

test("validate rejects a styling node slot whose referencePaths are not library images", () => {
  const input = workflow();
  const bad = { ...input, nodes: input.nodes.map((entry) => entry.id === "text"
    ? { ...entry, params: { ...entry.params, slots: { person: { referencePaths: ["/Users/x/model.png"] }, outer: { referencePaths: ["person.png"] } } } } : entry) };
  const paths = validateAgentWorkflow(bad).issues.filter((issue) => issue.code === "PARAM_INVALID").map((issue) => issue.path);
  assert.ok(paths.includes("nodes.0.params.slots.person.referencePaths"));
  assert.ok(!paths.includes("nodes.0.params.slots.outer.referencePaths"));
});
