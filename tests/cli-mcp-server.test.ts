import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createImggen2McpServer } from "../bin/commands/mcp.ts";
import { MCP_CONTRACT_VERSION, MCP_TOOLS } from "../bin/lib/mcpServerTools.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

async function connect(results: Array<{ code: number; stdout: string; stderr?: string }>) {
  const calls: string[][] = [];
  const server = createImggen2McpServer(async (args) => {
    calls.push(args);
    const next = results.shift() ?? { code: 0, stdout: "{}" };
    return { stderr: "", ...next };
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  return { client, calls, close: () => client.close() };
}

describe("heituz mcp server", () => {
  it("lists every tool with its input schema", async () => {
    const { client, close } = await connect([]);
    try {
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name).sort(), Object.keys(MCP_TOOLS).sort());
      const generate = tools.find((tool) => tool.name === "heituz_generate");
      assert.deepEqual(generate?.inputSchema.required, ["prompt"]);
    } finally { await close(); }
  });

  it("runs generate as one `gen --json` with the prompt after --", async () => {
    const envelope = JSON.stringify({ ok: true, requestId: "r1", filename: "a.png" });
    const { client, calls, close } = await connect([{ code: 0, stdout: `${envelope}\n` }]);
    try {
      const result = await client.callTool({ name: "heituz_generate", arguments: {
        prompt: "--a cat", provider: "grok", count: 2, refs: ["/tmp/r.png"], outDir: "/tmp/out" } });
      assert.deepEqual(calls, [["gen", "--json", "--timeout", "600", "--provider", "grok", "--count", "2",
        "--out-dir", "/tmp/out", "--ref", "/tmp/r.png", "--", "--a cat"]]);
      assert.equal(result.isError, undefined);
      assert.deepEqual(result.content, [{ type: "text", text: envelope }]);
    } finally { await close(); }
  });

  it("returns a failed CLI run as a tool error with the CLI's own output", async () => {
    const { client, close } = await connect([{ code: 3, stdout: "", stderr: "server not running\n" }]);
    try {
      const result = await client.callTool({ name: "heituz_status", arguments: {} });
      assert.equal(result.isError, true);
      assert.deepEqual(result.content, [{ type: "text", text: "server not running" }]);
    } finally { await close(); }
  });

  it("rejects input outside the schema before running anything", async () => {
    const { client, calls, close } = await connect([]);
    try {
      const result = await client.callTool({ name: "heituz_generate", arguments: { prompt: "" } });
      assert.equal(result.isError, true);
      assert.deepEqual(calls, []);
    } finally { await close(); }
  });

  it("maps edit, recent, jobs, cancel and models to their CLI commands", async () => {
    const { client, calls, close } = await connect([]);
    try {
      await client.callTool({ name: "heituz_edit", arguments: { file: "/tmp/a.png", prompt: "brighter", out: "/tmp/b.png" } });
      await client.callTool({ name: "heituz_recent", arguments: {} });
      await client.callTool({ name: "heituz_jobs", arguments: { terminal: true } });
      await client.callTool({ name: "heituz_cancel", arguments: { requestId: "r1" } });
      await client.callTool({ name: "heituz_models", arguments: { kind: "image" } });
      assert.deepEqual(calls, [
        ["edit", "--json", "--timeout", "600", "--prompt", "brighter", "--out", "/tmp/b.png", "--", "/tmp/a.png"],
        ["ls", "--json", "--count", "20"],
        ["ps", "--json", "--terminal"],
        ["cancel", "--json", "--", "r1"],
        ["models", "--json", "--kind", "image"],
      ]);
    } finally { await close(); }
  });
  it("maps the workflow tools to `workflow list|plan|run|status`, ids after --", async () => {
    const { client, calls, close } = await connect([]);
    try {
      await client.callTool({ name: "heituz_workflows", arguments: {} });
      await client.callTool({ name: "heituz_workflow_plan", arguments: { templateId: "-template", prompt: "a harbour" } });
      await client.callTool({ name: "heituz_workflow_run", arguments: { sessionId: "s_1", graphVersion: 3, targets: ["n_image", "n_b"], requestId: "wf_1", planHash: "h" } });
      await client.callTool({ name: "heituz_run_status", arguments: { id: "wf_1", wait: 30 } });
      assert.deepEqual(calls, [
        ["workflow", "list", "--json"],
        ["workflow", "plan", "--json", "--prompt", "a harbour", "--", "-template"],
        ["workflow", "run", "--json", "--session", "s_1", "--graph-version", "3", "--target", "n_image,n_b", "--request-id", "wf_1", "--plan-hash", "h"],
        ["workflow", "status", "--json", "--wait", "30", "--", "wf_1"],
      ]);
      const refused = await client.callTool({ name: "heituz_run_status", arguments: { id: "wf_1", wait: 541 } });
      assert.equal(refused.isError, true);
      const comma = await client.callTool({ name: "heituz_workflow_run", arguments: { sessionId: "s_1", graphVersion: 3, targets: ["a,b"], requestId: "wf_1", planHash: "h" } });
      assert.equal(comma.isError, true, "a node id with a comma would split into two targets");
      assert.equal(calls.length, 4);
    } finally { await close(); }
  });

  it("passes a spend cap to `workflow run` only when one is given, and tells the agent to ask the user for it", async () => {
    const { client, calls, close } = await connect([]);
    try {
      const base = { sessionId: "s_1", graphVersion: 3, targets: ["n_image"], requestId: "wf_1", planHash: "h" };
      await client.callTool({ name: "heituz_workflow_run", arguments: { ...base, spendCap: 12 } });
      assert.deepEqual(calls.at(-1), ["workflow", "run", "--json", "--session", "s_1", "--graph-version", "3", "--target", "n_image", "--request-id", "wf_1", "--plan-hash", "h", "--spend-cap", "12"]);
      const refused = await client.callTool({ name: "heituz_workflow_run", arguments: { ...base, spendCap: -1 } });
      assert.equal(refused.isError, true);
      assert.equal(calls.length, 1);
      const { tools } = await client.listTools();
      assert.match(tools.find((tool) => tool.name === "heituz_workflow_run")!.description ?? "", /./);
      const cap = (tools.find((tool) => tool.name === "heituz_workflow_run")!.inputSchema.properties as Record<string, { description?: string }>).spendCap;
      assert.match(cap?.description ?? "", /Ask the user/);
      assert.match(tools.find((tool) => tool.name === "heituz_workflow_plan")!.description ?? "", /spendCapRequired/);
    } finally { await close(); }
  });

  it("maps the video tool to `video --json --provider grok`, references as --ref and one reference as --as-reference", async () => {
    const { client, calls, close } = await connect([]);
    try {
      await client.callTool({ name: "heituz_video_generate", arguments: { prompt: "-waves at dusk", duration: 8, aspectRatio: "9:16", resolution: "720p", images: ["/abs/a.png"], imageRole: "reference", voices: ["eve"] } });
      await client.callTool({ name: "heituz_video_generate", arguments: { prompt: "a lighthouse", images: ["/abs/a.png"] } });
      await client.callTool({ name: "heituz_video_generate", arguments: { prompt: "two friends", images: ["/abs/a.png", "/abs/b.png"], imageRole: "reference" } });
      assert.deepEqual(calls, [
        ["video", "--json", "--provider", "grok", "--timeout", "540", "--resolution", "720p", "--aspect-ratio", "9:16", "--duration", "8", "--ref", "/abs/a.png", "--as-reference", "--voice", "eve", "--", "-waves at dusk"],
        ["video", "--json", "--provider", "grok", "--timeout", "540", "--ref", "/abs/a.png", "--", "a lighthouse"],
        ["video", "--json", "--provider", "grok", "--timeout", "540", "--ref", "/abs/a.png", "--ref", "/abs/b.png", "--", "two friends"],
      ]);
      for (const bad of [{ prompt: "x", duration: 16 }, { prompt: "x", images: Array.from({ length: 8 }, (_, i) => `/abs/${i}.png`) }, { prompt: "x", resolution: "4k" }]) {
        assert.equal((await client.callTool({ name: "heituz_video_generate", arguments: bad })).isError, true, JSON.stringify(bad));
      }
      assert.equal(calls.length, 3);
    } finally { await close(); }
  });

  it("adds small JPEG previews of the stored images to run_status only when asked, skipping files it cannot read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "imggen2-mcp-thumbs-"));
    try {
      const big = join(dir, "big.png");
      await sharp({ create: { width: 2048, height: 1024, channels: 3, background: { r: 200, g: 40, b: 40 } } }).png().toFile(big);
      const answer = JSON.stringify({ ok: true, files: [{ filename: "big.png", path: big }, { filename: "gone.png", path: join(dir, "gone.png") }, { filename: "remote.png", path: null }] });
      const { client, close } = await connect([{ code: 0, stdout: answer }, { code: 0, stdout: answer }]);
      try {
        const plain = await client.callTool({ name: "heituz_run_status", arguments: { id: "wf_1" } });
        assert.equal((plain.content as unknown[]).length, 1);
        const shown = await client.callTool({ name: "heituz_run_status", arguments: { id: "wf_1", thumbnails: true } });
        const [text, image, ...rest] = shown.content as Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
        assert.equal(text!.text, answer);
        assert.equal(rest.length, 0);
        assert.equal(image!.type, "image");
        assert.equal(image!.mimeType, "image/jpeg");
        const meta = await sharp(Buffer.from(image!.data!, "base64")).metadata();
        assert.deepEqual([meta.width, meta.height, meta.format], [512, 256, "jpeg"]);
      } finally { await close(); }
    } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  });

  it("holds the tool set an agent sees to a snapshot, and status names its contract version", async () => {
    const { client, close } = await connect([{ code: 0, stdout: JSON.stringify({ ok: true, version: "x" }) }]);
    try {
      const { tools } = await client.listTools();
      const shape = Object.fromEntries(tools.map((tool) => [tool.name, {
        args: Object.keys((tool.inputSchema.properties ?? {}) as Record<string, unknown>).sort(), required: [...(tool.inputSchema.required ?? [])].sort(),
      }]).sort(([a], [b]) => String(a).localeCompare(String(b))));
      assert.deepEqual(shape, {
        heituz_cancel: { args: ["requestId", "scope"], required: ["requestId"] },
        heituz_edit: { args: ["file", "model", "new", "out", "prompt", "provider", "quality", "size", "spendCap", "supersede"], required: ["file", "prompt"] },
        heituz_generate: { args: ["async", "count", "model", "new", "outDir", "prompt", "provider", "quality", "refs", "session", "size", "spendCap", "supersede"], required: ["prompt"] },
        heituz_graph_export: { args: ["sessionId"], required: ["sessionId"] },
        heituz_graph_plan: { args: ["sessionId", "targets"], required: ["sessionId"] },
        heituz_graph_save: { args: ["graph", "sessionId", "title"], required: ["graph"] },
        heituz_graph_validate: { args: ["graph"], required: ["graph"] },
        heituz_history_import: { args: ["file"], required: ["file"] },
        heituz_jobs: { args: ["terminal"], required: [] },
        heituz_metadata: { args: ["file"], required: ["file"] },
        heituz_models: { args: ["kind", "lane"], required: [] },
        heituz_node_catalog: { args: [], required: [] },
        heituz_prompt_build: { args: ["backend", "language", "message", "model", "refs"], required: ["message"] },
        heituz_recent: { args: ["count", "session"], required: [] },
        heituz_result_files: { args: ["files", "id", "maxBytes"], required: ["id"] },
        heituz_result_prompt: { args: ["filename", "metadata"], required: ["filename"] },
        heituz_run_status: { args: ["id", "thumbnails", "wait"], required: ["id"] },
        heituz_status: { args: [], required: [] },
        heituz_vectorize: { args: ["colorPrecision", "cornerThreshold", "filterSpeckle", "folderId", "name", "preset", "source"], required: ["source"] },
        heituz_video_analyze: { args: ["file"], required: ["file"] },
        heituz_video_frame: { args: ["file", "out", "position"], required: ["file", "out"] },
        heituz_video_generate: { args: ["aspectRatio", "duration", "imageRole", "images", "outDir", "prompt", "resolution", "session", "voices"], required: ["prompt"] },
        heituz_workflow_plan: { args: ["edits", "prompt", "templateId", "title"], required: ["templateId"] },
        heituz_workflow_video: { args: ["node", "runId", "sessionId"], required: ["node", "sessionId"] },
        heituz_workflow_run: { args: ["graphVersion", "planHash", "requestId", "sessionId", "spendCap", "targets"], required: ["graphVersion", "planHash", "requestId", "sessionId", "targets"] },
        heituz_workflows: { args: ["templateId"], required: [] },
      }, "a changed tool is a changed contract: raise MCP_CONTRACT_VERSION and update this snapshot together");
      const status = await client.callTool({ name: "heituz_status", arguments: {} });
      const body = JSON.parse((status.content as Array<{ text: string }>)[0]!.text) as { ok: boolean; mcp: { contract: number; tools: string[] } };
      assert.equal(body.ok, true);
      assert.equal(body.mcp.contract, MCP_CONTRACT_VERSION);
      assert.deepEqual([...body.mcp.tools].sort(), Object.keys(shape));
    } finally { await close(); }
  });

  it("maps the workflow video tool to `workflow video` with the run it reads from", async () => {
    const { client, calls, close } = await connect([]);
    try {
      await client.callTool({ name: "heituz_workflow_video", arguments: { sessionId: "s_1", node: "n_vid", runId: "wf_1" } });
      await client.callTool({ name: "heituz_workflow_video", arguments: { sessionId: "s_1", node: "n_vid" } });
      assert.deepEqual(calls, [
        ["workflow", "video", "--json", "--timeout", "540", "--session", "s_1", "--node", "n_vid", "--run", "wf_1"],
        ["workflow", "video", "--json", "--timeout", "540", "--session", "s_1", "--node", "n_vid"],
      ]);
    } finally { await close(); }
  });

  it("lists one workflow with --template after `workflow list --json`", async () => {
    const { client, calls, close } = await connect([]);
    try {
      await client.callTool({ name: "heituz_workflows", arguments: {} });
      await client.callTool({ name: "heituz_workflows", arguments: { templateId: "template_8" } });
      assert.deepEqual(calls, [
        ["workflow", "list", "--json"],
        ["workflow", "list", "--json", "--template", "template_8"],
      ]);
    } finally { await close(); }
  });

  it("passes edits as one JSON --edits between --title and --", async () => {
    const { client, calls, close } = await connect([]);
    try {
      const edits = [{ node: "kind:reference", set: { images: ["/abs/photo.png"] } }, { node: "kind:generator", set: { size: "grok:3:4:1k", n: 8, quality: "medium" } }];
      await client.callTool({ name: "heituz_workflow_plan", arguments: { templateId: "template_8", prompt: "a harbour", title: "Run 1", edits } });
      assert.deepEqual(calls, [["workflow", "plan", "--json", "--prompt", "a harbour", "--title", "Run 1", "--edits", JSON.stringify(edits), "--", "template_8"]]);
      const refused = await client.callTool({ name: "heituz_workflow_plan", arguments: { templateId: "template_8", edits: [{ node: "kind:generator", set: { quality: "auto" } }] } });
      assert.deepEqual([refused.isError, calls.length], [true, 1], "a quality no model takes never reaches the CLI");
      await client.callTool({ name: "heituz_workflow_plan", arguments: { templateId: "template_8", edits: [] } });
      assert.deepEqual(calls.at(-1), ["workflow", "plan", "--json", "--", "template_8"]);
    } finally { await close(); }
  });

  it("refuses edits outside the schema before running the CLI", async () => {
    const { client, calls, close } = await connect([]);
    try {
      const bad = [
        { node: "kind:generator", set: { nope: 1 } },
        { node: "kind:reference", set: { images: ["/a.png", "/b.png", "/c.png", "/d.png", "/e.png", "/f.png", "/g.png"] } },
        { node: "", set: { n: 1 } },
        ...Array.from({ length: 17 }, () => ({ node: "kind:generator", set: { n: 1 } })),
        { node: "kind:generator", set: { n: 1.5 } },
      ];
      for (const edits of bad) {
        const result = await client.callTool({ name: "heituz_workflow_plan", arguments: { templateId: "template_8", edits } });
        assert.equal(result.isError, true, JSON.stringify(edits));
      }
      assert.deepEqual(calls, []);
    } finally { await close(); }
  });

  it("advertises edits and the read-first guidance in the tool list", async () => {
    const { client, close } = await connect([]);
    try {
      const { tools } = await client.listTools();
      const plan = tools.find((tool) => tool.name === "heituz_workflow_plan")!;
      assert.ok(Object.hasOwn(plan.inputSchema.properties as Record<string, unknown>, "edits"));
      assert.match(plan.description ?? "", /kind:reference/);
      assert.match(plan.description ?? "", /deliveredSteps/);
      const workflows = tools.find((tool) => tool.name === "heituz_workflows")!;
      assert.match(workflows.description ?? "", /editNodes/);
    } finally { await close(); }
  });
});
