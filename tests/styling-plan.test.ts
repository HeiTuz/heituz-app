import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import sharp from "sharp";
import { engineFixture } from "./_engineFixture.ts";
import { composeStylingPrompt } from "../shared/workflow/styling.ts";
import { sha256Base64 } from "../lib/engine/hash.ts";
import { planRun } from "../lib/engine/runPlanner.ts";
import { registerRunRoutes } from "../routes/runs.ts";

/**
 * The styling node's photo slots reach the image node as references, in the fixed slot order and nothing else, and every way
 * the slots and the prompt can disagree is refused by the plan, before the ledger is written. Sentence wording is not asserted:
 * only codes, statuses, order, digests and counts.
 */

// A development build with a KIE key: the credit lane (provider "fal") is supplied by KIE and never called here.
const fx = await engineFixture({ context: { kieApiKey: "kie-test-key" } });
let server: Server;
let base = "";
before(async () => {
  const app = express();
  app.use(express.json({ limit: "4mb" }));
  registerRunRoutes(app, fx.ctx);
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fx.close();
});

const png = (r: number, g: number, b: number) => sharp({ create: { width: 4, height: 4, channels: 3, background: { r, g, b } } }).png().toBuffer();

mkdirSync(fx.generatedDir, { recursive: true });
const COLORS = { "p.png": [10, 0, 0], "o1.png": [0, 20, 0], "o2.png": [0, 0, 30], "b.png": [40, 40, 0], "s.png": [0, 50, 50], "k.png": [60, 0, 60],
  "t.png": [70, 70, 70], "d.png": [80, 10, 10] } as const;
const b64s: Record<string, string> = {};
for (const [name, [r, g, b]] of Object.entries(COLORS)) {
  const bytes = await png(r, g, b);
  writeFileSync(join(fx.generatedDir, name), bytes);
  b64s[name] = bytes.toString("base64");
}
// The same bytes as o1.png under another name.
writeFileSync(join(fx.generatedDir, "dup.png"), Buffer.from(b64s["o1.png"]!, "base64"));
const wide: string[] = [];
for (let i = 0; i < 10; i += 1) {
  const name = `x${i}.png`;
  const bytes = await png(i * 20, 255 - i * 20, 100 + i);
  writeFileSync(join(fx.generatedDir, name), bytes);
  b64s[name] = bytes.toString("base64");
  wide.push(name);
}

const slot = (...paths: string[]) => ({ referencePaths: paths });
const SETTINGS = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low",
  imageToolModel: null, reasoningEffort: "low", webSearchEnabled: false,
  mpw: { engine: "codex", models: { codex: "gpt-6-luna", claude: "claude-x", grok: "grok-x" } } };

type Slots = Record<string, unknown>;
const GOOD: Slots = { person: slot("p.png"), outer: slot("o1.png", "o2.png"), bottom: slot("b.png"), shoes: slot("s.png"), backdrop: slot("k.png") };

const stylingNode = (slots: Slots | undefined, extra: Record<string, unknown> = {}) => {
  const styling = {};
  return { id: "style", x: 0, y: 0, data: { nodeType: "text-input", styling, ...(slots ? { slots } : {}), prompt: composeStylingPrompt(styling, slots), ...extra } };
};
const imageNode = (id = "img", data: Record<string, unknown> = {}) => ({ id, x: 600, y: 0,
  data: { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", prompt: "", status: "empty", ...data } });
const edge = (source: string, target: string, sourceHandle: string, targetHandle: string) => ({ id: `${source}:${target}:${targetHandle}`, source, target, data: { sourceHandle, targetHandle } });
const promptEdge = (source: string, target: string) => edge(source, target, "prompt-out", "prompt-in");

interface GraphIn { nodes: unknown[]; edges: unknown[] }
const simple = (slots: Slots | undefined = GOOD, extra: Record<string, unknown> = {}, image: Record<string, unknown> = {}): GraphIn =>
  ({ nodes: [stylingNode(slots, extra), imageNode("img", image)], edges: [promptEdge("style", "img")] });

let count = 0;
const save = (graph: GraphIn) => {
  const session = fx.modules.sessions.createSession({ title: "styling plan" });
  const saved = fx.modules.sessions.saveGraph(session.id, { expectedVersion: 0, nodes: graph.nodes as never, edges: graph.edges as never }) as { graphVersion: number };
  return { sessionId: session.id, graphVersion: saved.graphVersion };
};
const planOf = async (graph: GraphIn, over: { targets?: string[]; nodeInputs?: unknown; settings?: unknown; requestId?: string } = {}) => {
  const saved = save(graph);
  return planRun({ ctx: fx.ctx, core: fx.core, submission: { ...saved, targets: over.targets ?? ["img"], mode: "upstream",
    requestId: over.requestId ?? `styling-${++count}`, settings: over.settings ?? SETTINGS, ...(over.nodeInputs ? { nodeInputs: over.nodeInputs } : {}) } as never });
};
const okPlan = async (graph: GraphIn, over: Parameters<typeof planOf>[1] = {}) => {
  const result = await planOf(graph, over);
  if (result.ok === false) assert.fail(JSON.stringify(result.rejection));
  return result.planned;
};
const refused = async (graph: GraphIn, code: string, status: number, over: Parameters<typeof planOf>[1] = {}) => {
  const result = await planOf(graph, over);
  assert.equal(result.ok, false, `expected ${code}`);
  if (result.ok === false) {
    assert.equal((result.rejection.body.error as { code: string }).code, code);
    assert.equal(result.rejection.status, status);
  }
};
const imageOf = (planned: Awaited<ReturnType<typeof okPlan>>, nodeId = "img") => {
  const step = planned.steps.find((entry) => entry.kind === "image" && entry.nodeId === nodeId);
  assert.ok(step?.image);
  return { step, image: step.image };
};
const refSha = (name: string): string => sha256Base64(b64s[name]!);
const refInputs = (planned: Awaited<ReturnType<typeof okPlan>>, nodeId = "img") =>
  imageOf(planned, nodeId).step.planStep.inputs.filter((input) => input.type === "image" && input.port !== "prompt");

describe("slot photos become the references", () => {
  it("T1 sends them in the fixed slot order whatever order the keys were saved in, once each", async () => {
    const reversed: Slots = { backdrop: slot("k.png"), shoes: slot("s.png"), bottom: slot("b.png"), outer: slot("o1.png", "o2.png"), person: slot("p.png") };
    const planned = await okPlan(simple(reversed));
    const order = ["p.png", "o1.png", "o2.png", "b.png", "s.png", "k.png"];
    const { image } = imageOf(planned);
    assert.deepEqual(image.parts.references, order.map((name) => b64s[name]));
    assert.deepEqual(refInputs(planned).map((input) => input.sha256), order.map(refSha));
    assert.equal("elementIds" in image.body, false);
  });

  it("T2 plans the same graph to the same hashes", async () => {
    const first = await okPlan(simple());
    const second = await okPlan(simple());
    assert.equal(first.plan.planHash, second.plan.planHash);
    assert.deepEqual(first.plan.steps.map((s) => [s.inputHash, s.requestHash]), second.plan.steps.map((s) => [s.inputHash, s.requestHash]));
  });

  it("T3 does not hand them to an image node further down", async () => {
    const graph: GraphIn = {
      nodes: [stylingNode(GOOD), imageNode("imgA"), imageNode("imgB"),
        { id: "plain", x: 0, y: 300, data: { nodeType: "text-input", prompt: "a quiet harbour" } }],
      edges: [promptEdge("style", "imgA"), edge("imgA", "imgB", "image-out", "source-in"), promptEdge("plain", "imgB")],
    };
    const planned = await okPlan(graph, { targets: ["imgB"] });
    assert.deepEqual(imageOf(planned, "imgA").image.parts.references, ["p.png", "o1.png", "o2.png", "b.png", "s.png", "k.png"].map((name) => b64s[name]));
    const downstream = imageOf(planned, "imgB");
    assert.deepEqual(downstream.image.parts.references, []);
    const slotShas = new Set(Object.keys(COLORS).map(refSha));
    assert.ok(downstream.step.planStep.inputs.every((input) => input.sha256 === null || !slotShas.has(input.sha256)));
  });

  it("T4 passes them through an MPW node that is switched off, in the same order", async () => {
    const graph: GraphIn = {
      nodes: [stylingNode(GOOD), { id: "writer", x: 300, y: 0, data: { nodeType: "mpw", mpwEnabled: false, mpwEngine: "codex", mpwModel: "fake-writer" } }, imageNode()],
      edges: [promptEdge("style", "writer"), promptEdge("writer", "img")],
    };
    const planned = await okPlan(graph);
    const order = ["p.png", "o1.png", "o2.png", "b.png", "s.png", "k.png"].map((name) => b64s[name]);
    assert.deepEqual(imageOf(planned).image.parts.references, order);
    assert.equal(planned.steps.some((step) => step.kind === "mpw"), false);
  });

  it("T4b refuses a switched-on MPW node on the way, which would rewrite the ordinal sentences", async () => {
    await refused({
      nodes: [stylingNode(GOOD), { id: "writer", x: 300, y: 0, data: { nodeType: "mpw", mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-writer" } }, imageNode()],
      edges: [promptEdge("style", "writer"), promptEdge("writer", "img")],
    }, "STYLING_EXTRA_INPUTS", 422);
  });
});

describe("T5 what the plan refuses", () => {
  const without = (key: string): Slots => Object.fromEntries(Object.entries(GOOD).filter(([name]) => name !== key));
  // Cases whose photos do not exist as files: refused from the node's data alone, before any file is read.
  const ghost = (...paths: string[]) => slot(...paths);
  const dataOnly: Array<[string, Slots | undefined, string, number]> = [
    ["no model", without("person"), "STYLING_MODEL_REQUIRED", 422],
    ["no garment", { person: ghost("g1.png"), shoes: ghost("g2.png") }, "STYLING_GARMENT_REQUIRED", 422],
    ["dress with a top", { person: ghost("g1.png"), dress: ghost("g2.png"), top: ghost("g3.png") }, "STYLING_SLOT_CONFLICT", 422],
    ["one file in two slots", { person: ghost("g1.png"), outer: ghost("g2.png"), top: ghost("g2.png") }, "STYLING_DUPLICATE_REFERENCE", 422],
    ["eleven photos", { person: ghost("g1.png"), outer: ghost("g2.png", "g3.png", "g4.png", "g5.png", "g6.png"), top: ghost("g7.png", "g8.png", "g9.png", "ga.png", "gb.png") }, "STYLING_TOO_MANY_REFERENCES", 422],
    ["an unknown slot key", { ...GOOD, model: ghost("g1.png") }, "STYLING_SLOT_INVALID", 400],
    ["a path that leaves the library", { ...GOOD, outer: ghost("../x.png") }, "STYLING_SLOT_INVALID", 400],
    ["a slot that is no object", { ...GOOD, outer: "o1.png" }, "STYLING_SLOT_INVALID", 400],
    ["an empty slot list", { ...GOOD, outer: slot() }, "STYLING_SLOT_INVALID", 400],
  ];
  for (const [name, slots, code, status] of dataOnly) {
    it(`${name}: ${code}`, async () => {
      await refused({ nodes: [stylingNode(slots), imageNode()], edges: [promptEdge("style", "img")] }, code, status);
    });
  }

  it("a styling node with slots missing altogether: STYLING_MODEL_REQUIRED", async () => {
    await refused({ nodes: [{ id: "style", x: 0, y: 0, data: { nodeType: "text-input", styling: {}, prompt: "x" } }, imageNode()], edges: [promptEdge("style", "img")] },
      "STYLING_MODEL_REQUIRED", 422);
  });

  it("a stored prompt that is not the one the node composes now: STYLING_PROMPT_STALE", async () => {
    await refused(simple(GOOD, { prompt: "x" }), "STYLING_PROMPT_STALE", 422);
    await refused(simple(GOOD, { workflowDraft: { insertedPrompts: [{ text: "more", placement: "after" }] } }), "STYLING_PROMPT_STALE", 422);
  });

  it("an element node wired into the image node: STYLING_EXTRA_INPUTS", async () => {
    const graph = simple();
    graph.nodes.push({ id: "load", x: 0, y: 300, data: { nodeType: "element-reference", elementId: null, elementName: "Hero", referencePaths: ["t.png"], missing: false } });
    graph.edges.push(edge("load", "img", "refs", "refs-in"));
    await refused(graph, "STYLING_EXTRA_INPUTS", 422);
  });

  it("an element node wired into an MPW node on the way: STYLING_EXTRA_INPUTS", async () => {
    const graph: GraphIn = {
      nodes: [stylingNode(GOOD), { id: "writer", x: 300, y: 0, data: { nodeType: "mpw", mpwEnabled: false, mpwEngine: "codex", mpwModel: "fake-writer" } }, imageNode(),
        { id: "load", x: 0, y: 300, data: { nodeType: "element-reference", elementId: null, elementName: "Hero", referencePaths: ["t.png"], missing: false } }],
      edges: [promptEdge("style", "writer"), promptEdge("writer", "img"), edge("load", "writer", "refs", "refs-in")],
    };
    await refused(graph, "STYLING_EXTRA_INPUTS", 422);
  });

  it("a reference the app holds for the image node: STYLING_EXTRA_INPUTS", async () => {
    await refused(simple(), "STYLING_EXTRA_INPUTS", 422, { nodeInputs: { img: { references: [b64s["t.png"]] } } });
  });

  it("another image node wired into the source: STYLING_EXTRA_INPUTS", async () => {
    const graph = simple();
    graph.nodes.push(imageNode("other", { imageUrl: "/generated/t.png" }));
    graph.edges.push(edge("other", "img", "image-out", "source-in"));
    await refused(graph, "STYLING_EXTRA_INPUTS", 422);
  });

  it("a parent image the app names for the node: STYLING_EXTRA_INPUTS", async () => {
    await refused(simple(), "STYLING_EXTRA_INPUTS", 422, { nodeInputs: { img: { parentNodeId: "t" } } });
  });

  it("the same bytes under two names: STYLING_REFERENCE_SHIFTED", async () => {
    await refused(simple({ person: slot("p.png"), outer: slot("o1.png"), top: slot("dup.png") }), "STYLING_REFERENCE_SHIFTED", 422);
  });

  it("a photo that is not there: ELEMENT_REFERENCE_FILE_MISSING", async () => {
    await refused(simple({ ...GOOD, shoes: slot("gone.png") }), "ELEMENT_REFERENCE_FILE_MISSING", 404);
  });

  it("T6 is refused by POST /api/runs before anything is written", async () => {
    const saved = save({ nodes: [stylingNode(without("person")), imageNode()], edges: [promptEdge("style", "img")] });
    const rows = (): number[] => ["runs", "run_steps", "attempts"].map((table) => (fx.modules.db.getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    const before = rows();
    const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      ...saved, targets: ["img"], mode: "upstream", requestId: `styling-route-${++count}`, settings: SETTINGS }) });
    assert.equal(res.status, 422);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "STYLING_MODEL_REQUIRED");
    assert.deepEqual(rows(), before);
  });
});

describe("a credit lane that takes ten references", () => {
  it("T7 plans ten slot photos in order", async () => {
    const slots: Slots = { person: slot(wide[0]!), outer: slot(...wide.slice(1, 6)), bottom: slot(...wide.slice(6, 10)) };
    const planned = await okPlan(simple(slots, {}, { provider: "fal", model: "seedream-5-5", size: "fal:3:4:1.5K" }), { settings: { ...SETTINGS, provider: "fal", model: "seedream-5-5", size: "fal:3:4:1.5K" } });
    assert.deepEqual(imageOf(planned).image.parts.references, wide.map((name) => b64s[name]));
  });
});
