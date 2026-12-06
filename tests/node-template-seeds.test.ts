import assert from "node:assert/strict";
import { test } from "node:test";
import { nodeTemplateSeeds } from "../lib/nodeTemplateSeeds.ts";
import { normalizeGraphPayload } from "../lib/graphPayload.ts";
import { canvasGraphToWorkflow } from "../shared/workflow/fromCanvas.ts";
import { validateWorkflow } from "../shared/workflow/validate.ts";
import { resolveNodePort } from "../ui/src/lib/nodePortCatalog.ts";
import { editableNodes, publicKindOf, resolveEditTarget, sessionGraphOfTemplate, workflowNodeKind, workflowTargets } from "../bin/lib/workflowGraph.ts";
import { config } from "../config.ts";
import { composeStylingPrompt } from "../shared/workflow/styling.ts";
import { checkWorkflowForRun } from "../lib/engine/graphCheck.ts";

/** Example templates are what a new user opens first: each must convert and validate, and keep what it makes. */

/** The graph a run plans from: the CLI/MCP path moves edge handles into `data`, as a saved session holds them. */
const workflowOf = (seed: (typeof nodeTemplateSeeds)[number]) => canvasGraphToWorkflow(sessionGraphOfTemplate(seed.graph));

test("every example converts to a valid workflow and passes the stored graph rules", () => {
  for (const seed of nodeTemplateSeeds) {
    assert.doesNotThrow(() => normalizeGraphPayload(seed.graph.nodes as never, seed.graph.edges as never), seed.id);
    const result = validateWorkflow(workflowOf(seed));
    assert.deepEqual(result.issues, [], seed.id);
  }
});

test("every example edge joins ports the canvas offers", () => {
  for (const seed of nodeTemplateSeeds) {
    const byId = new Map(seed.graph.nodes.map((node) => [node.id, node]));
    for (const edge of seed.graph.edges) {
      const source = byId.get(edge.source), target = byId.get(edge.target);
      assert.ok(source && target, `${seed.id}: ${edge.id}`);
      assert.ok(resolveNodePort(source as never, edge.sourceHandle, "output"), `${seed.id}: ${edge.id} ${edge.sourceHandle}`);
      assert.ok(resolveNodePort(target as never, edge.targetHandle, "input"), `${seed.id}: ${edge.id} ${edge.targetHandle}`);
    }
  }
});

test("the run check accepts every generator of every example with the lanes it names", () => {
  for (const seed of nodeTemplateSeeds) {
    const workflow = workflowOf(seed);
    const targets = workflow.nodes.filter((node) => node.type === "image.generate").map((node) => node.id);
    const check = checkWorkflowForRun({ config }, workflow, targets);
    assert.deepEqual("error" in check ? check.error : null, null, seed.id);
  }
});

test("every image an example generates reaches an image save node", () => {
  for (const seed of nodeTemplateSeeds) {
    const workflow = workflowOf(seed);
    const typeOf = new Map(workflow.nodes.map((node) => [node.id, node.type]));
    const generators = workflow.nodes.filter((node) => node.type === "image.generate");
    assert.ok(generators.length > 0, seed.id);
    for (const generator of generators) {
      const saved = workflow.edges.some((edge) => edge.from.node === generator.id && typeOf.get(edge.to.node) === "image.save");
      assert.ok(saved, `${seed.id}: ${generator.id} has no image save node`);
    }
  }
});

test("examples that feed one prompt to several generators only compare providers", () => {
  for (const seed of nodeTemplateSeeds) {
    const workflow = workflowOf(seed);
    const lanes = new Map(workflow.nodes.map((node) => [node.id, `${String(node.params.provider)}/${String(node.params.model)}`]));
    const generators = new Set(workflow.nodes.filter((node) => node.type === "image.generate").map((node) => node.id));
    const fed = new Map<string, string[]>();
    for (const edge of workflow.edges) {
      if (edge.to.port !== "prompt" || !generators.has(edge.to.node)) continue;
      fed.set(edge.from.node, [...(fed.get(edge.from.node) ?? []), edge.to.node]);
    }
    for (const [prompt, targets] of fed) {
      const distinct = new Set(targets.map((target) => lanes.get(target)));
      assert.equal(distinct.size, targets.length, `${seed.id}: ${prompt} feeds the same lane twice`);
    }
  }
});

test("the reference batch keeps what threads-daily plans against", () => {
  const seed = nodeTemplateSeeds.find((entry) => entry.id === "seed-reference-grok-batch");
  assert.ok(seed);
  // The plan edits select `kind:reference` and `kind:generator`; the contract then reads `data.kind` on the saved session.
  const selected = (kind: string) => seed.graph.nodes.filter((node) => publicKindOf(workflowNodeKind(node)) === kind);
  const [reference] = selected("reference");
  const [generator] = selected("generator");
  assert.equal(selected("reference").length, 1);
  assert.equal(selected("generator").length, 1);
  assert.deepEqual([reference!.data?.kind, generator!.data?.kind], ["reference", "generator"]);
  const data = generator!.data!;
  const options = (data.workflowDraft as { requestOptions?: Record<string, unknown> } | undefined)?.requestOptions;
  assert.deepEqual([data.provider, data.model, data.n, data.size, options?.quality, options?.size],
    ["grok", "grok-imagine-image-2.0", 8, "grok:3:4:2k", "medium", "grok:3:4:2k"]);
  const into = (handle: string) => seed.graph.edges.filter((edge) => edge.target === generator!.id && edge.targetHandle === handle);
  assert.deepEqual(into("img1").map((edge) => edge.source), [reference!.id]);
  assert.equal(into("prompt-in").length, 1);
});

for (const [id, expected, quality, size] of [
  ["seed-reference-gpt-batch", ["oauth", "gpt-6.2-sol", 8, "1152x1536"], "medium", "1152x1536"],
  ["seed-reference-seedream-batch", ["fal", "seedream-5-5", 8, "fal:3:4:1.5K"], "medium", "fal:3:4:1.5K"],
] as const) {
  test(`${id} keeps what threads-daily plans against`, () => {
    const seed = nodeTemplateSeeds.find((entry) => entry.id === id);
    assert.ok(seed);
    const selected = (kind: string) => seed.graph.nodes.filter((node) => publicKindOf(workflowNodeKind(node)) === kind);
    const [reference] = selected("reference");
    const [generator] = selected("generator");
    assert.equal(selected("reference").length, 1);
    assert.equal(selected("generator").length, 1);
    assert.deepEqual([reference!.data?.kind, generator!.data?.kind], ["reference", "generator"]);
    const data = generator!.data!;
    const options = (data.workflowDraft as { requestOptions?: Record<string, unknown> } | undefined)?.requestOptions;
    assert.deepEqual([data.provider, data.model, data.n, data.size], expected);
    assert.deepEqual([options?.quality, options?.size, options?.format], [quality, size, "png"]);
    const into = (handle: string) => seed.graph.edges.filter((edge) => edge.target === generator!.id && edge.targetHandle === handle);
    assert.deepEqual(into("img1").map((edge) => edge.source), [reference!.id]);
    assert.equal(into("prompt-in").length, 1);
  });
}

const FASHION_REFERENCES: Record<string, readonly string[]> = {
  "seed-fashion-wear": ["model", "garment"],
  "seed-fashion-colors": ["source", "swatch"],
  "seed-fashion-lookbook": ["model", "tone", "garment"],
  "seed-fashion-detail": ["source"],
};
const KIE_RATIOS = ["1:1", "4:3", "3:4", "16:9", "9:16", "2:3", "3:2", "21:9"];
const CLOUD_REFERENCE_NODE_MAX = 10;

for (const [id, referenceIds] of Object.entries(FASHION_REFERENCES)) {
  test(`${id} pins every image node to the credit Seedream lane and names its reference nodes`, () => {
    const seed = nodeTemplateSeeds.find((entry) => entry.id === id);
    assert.ok(seed);
    assert.ok(seed.tags.includes("fashion"));
    const generators = seed.graph.nodes.filter((node) => publicKindOf(workflowNodeKind(node)) === "generator");
    assert.ok(generators.length > 0);
    for (const generator of generators) {
      const data = generator.data!;
      const options = (data.workflowDraft as { requestOptions?: Record<string, unknown>; promptMode?: string }).requestOptions;
      const [, ratio, tier] = String(data.size).match(/^fal:(\d+:\d+):(\w+\.?\w*)$/) ?? [];
      assert.deepEqual([data.provider, data.model, options?.format, (data.workflowDraft as { promptMode?: string }).promptMode], ["fal", "seedream-5-5", "png", "direct"], generator.id);
      assert.ok(KIE_RATIOS.includes(ratio!) && ["1K", "1.5K", "2K"].includes(tier!), `${generator.id}: ${String(data.size)}`);
      const slots = seed.graph.edges.filter((edge) => edge.target === generator.id && /^img\d+$/.test(edge.targetHandle ?? ""));
      assert.equal(data.inputCount, slots.length, generator.id);
      assert.ok(slots.length <= CLOUD_REFERENCE_NODE_MAX, generator.id);
    }
    assert.equal(seed.graph.nodes.some((node) => publicKindOf(workflowNodeKind(node)) === "mpw"), false);
    const references = seed.graph.nodes.filter((node) => publicKindOf(workflowNodeKind(node)) === "reference");
    assert.deepEqual(references.map((node) => node.data?.kind).sort(), [...referenceIds].sort());
    assert.ok(references.every((node) => typeof node.data?.elementName === "string" && node.data.elementName !== ""), "reference nodes show a title");
    const editable = editableNodes(seed.graph, new Map());
    for (const reference of referenceIds) {
      const found = resolveEditTarget(editable, `kind:${reference}`);
      assert.ok(found.ok && found.target.node === reference, `${id}: kind:${reference}`);
    }
    // img slots: the roles that take one photo sit first, so the open role (garment, swatch) is last and may hold several.
    const firstSlot = seed.graph.edges.find((edge) => edge.targetHandle === "img1")!.source;
    assert.equal(firstSlot, referenceIds[0]);
  });
}

test("seed-fashion-lookbook makes 10 images from generator nodes one run takes", () => {
  const seed = nodeTemplateSeeds.find((entry) => entry.id === "seed-fashion-lookbook")!;
  const generators = seed.graph.nodes.filter((node) => publicKindOf(workflowNodeKind(node)) === "generator");
  assert.equal(generators.reduce((sum, node) => sum + Number(node.data!.n), 0), 10);
  assert.deepEqual(workflowTargets(seed.graph), generators.map((node) => node.id));
});

test("seed-fashion-styling holds its photos in the styling node and feeds the credit Seedream lane", () => {
  const seed = nodeTemplateSeeds.find((entry) => entry.id === "seed-fashion-styling")!;
  assert.ok(seed.tags.includes("fashion"));
  const node = seed.graph.nodes.find((entry) => entry.id === "styling")!;
  assert.equal(node.data!.prompt, composeStylingPrompt(node.data!.styling, node.data!.slots));
  assert.equal("slots" in node.data!, false);
  // No reference node and no img edge: the plan spreads the node's slots onto the image node.
  assert.equal(seed.graph.nodes.some((entry) => publicKindOf(workflowNodeKind(entry)) === "reference"), false);
  assert.equal(seed.graph.edges.some((edge) => /^img\d+$/.test(edge.targetHandle ?? "")), false);
  const generators = seed.graph.nodes.filter((entry) => publicKindOf(workflowNodeKind(entry)) === "generator");
  assert.equal(generators.length, 1);
  const data = generators[0]!.data!;
  const draft = data.workflowDraft as { requestOptions?: Record<string, unknown>; promptMode?: string };
  assert.deepEqual([data.provider, data.model, data.n, data.size, draft.requestOptions?.format, draft.promptMode], ["fal", "seedream-5-5", 4, "fal:3:4:1.5K", "png", "direct"]);
  assert.deepEqual(workflowTargets(seed.graph), [generators[0]!.id]);
});

test("a styling node's prompt is not editable from the CLI, its slots and options are", async () => {
  const { editableNodes } = await import("../bin/lib/workflowGraph.ts");
  const seed = (await import("../lib/nodeTemplateSeedsFashion.ts")).fashionSeeds.find((entry) => entry.id === "seed-fashion-styling")!;
  const listed = editableNodes(seed.graph as never, new Map());
  assert.equal(listed.some((entry) => entry.kind === "text"), false);
  assert.deepEqual(listed.find((entry) => entry.kind === "styling")!.editable, ["slots", "styling"]);
});
