import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import sharp from "sharp";
import { engineFixture } from "./_engineFixture.ts";
import { fashionSeeds } from "../lib/nodeTemplateSeedsFashion.ts";
import { composeStylingPrompt, STYLING_OPTIONS, STYLING_SLOTS, stylingProblems } from "../shared/workflow/styling.ts";
import { attachSlotFiles } from "../bin/lib/workflowAttach.ts";
import { attachEditPhotos, loadEditPhotos, parseEditsFlag, planGraphEdits } from "../bin/lib/workflowEditPlan.ts";
import { applyNodeEdits, editableNodes, parseNodeEdits, resolveNodeEdits, sessionGraphOfTemplate, stylingFeedsStep, workflowTargets, type NodeEdit, type ResolvedEdit, type TemplateGraph } from "../bin/lib/workflowGraph.ts";
import { pendingSlotPhoto, settleSlotPhotos } from "../bin/lib/workflowStylingEdit.ts";
import { readReferenceFiles } from "../bin/lib/workflowReferenceFiles.ts";
import { checkReferenceDelivery } from "../bin/lib/workflowReferenceDelivery.ts";
import { registerRunRoutes } from "../routes/runs.ts";
import { registerImageImportRoutes } from "../routes/imageImport.ts";

/**
 * `workflow plan --edits` on a styling node (`kind:styling`): slots and options are validated against shared/workflow/styling.ts,
 * the prompt is composed again, what the plan would refuse is refused before any photo is imported, and the edited graph plans
 * (dry run, nothing sent) with the photos as references in the fixed slot order. Sentence wording is not asserted.
 */

const seed = fashionSeeds.find((entry) => entry.id === "seed-fashion-styling")!;
const source = seed.graph as unknown as TemplateGraph;
const graph = sessionGraphOfTemplate(source);
const targets = workflowTargets(graph);

const DIR = mkdtempSync(join(tmpdir(), "imggen2-styling-cli-"));
const fx = await engineFixture({ context: { kieApiKey: "kie-test-key" } });
let server: Server;
let base = "";
before(async () => {
  const app = express();
  app.use(express.json({ limit: "8mb" }));
  app.use("/generated", express.static(fx.generatedDir));
  registerImageImportRoutes(app, fx.ctx);
  registerRunRoutes(app, fx.ctx);
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fx.close();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const photoFile = async (name: string, r: number, g: number, b: number): Promise<string> => {
  const path = join(DIR, name);
  writeFileSync(path, await sharp({ create: { width: 8, height: 8, channels: 3, background: { r, g, b } } }).png().toBuffer());
  return path;
};

const parsed = (edits: unknown): NodeEdit[] => {
  const result = parseNodeEdits(edits);
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as { edits: NodeEdit[] }).edits;
};
const rejected = (edits: unknown) => {
  const result = parseNodeEdits(edits);
  assert.equal(result.ok, false);
  return result as Extract<typeof result, { ok: false }>;
};
const resolvedOf = (from: TemplateGraph, edits: NodeEdit[]): ResolvedEdit[] => {
  const result = resolveNodeEdits(editableNodes(from, new Map()), edits);
  if (result.ok !== true) assert.fail(JSON.stringify(result));
  return result.resolved;
};
const plan = (edits: NodeEdit[]) => planGraphEdits({ source, exported: source, graph, targets, edits, promptNodeId: null });
const dataOf = (g: typeof graph) => g.nodes.find((node) => node.id === "styling")!.data;

describe("the styling node as an edit target", () => {
  it("is listed as kind styling with its slots, options and every allowed value", () => {
    const listed = editableNodes(source, new Map()).find((entry) => entry.kind === "styling")!;
    assert.deepEqual(listed.editable, ["slots", "styling"]);
    assert.deepEqual(listed.current.slotNames, [...STYLING_SLOTS]);
    const options = listed.current.options as Record<string, string[]>;
    assert.deepEqual(Object.keys(options), Object.keys(STYLING_OPTIONS));
    assert.deepEqual(options["top.fit"], STYLING_OPTIONS["top.fit"].map((choice) => choice.value));
  });

  it("composes the prompt again from the edited options and slots, and the settled prompt names the same photos", async () => {
    const edits = parsed([{ node: "kind:styling", set: { slots: { top: ["/abs/t.png"], person: ["/abs/m.png"] }, styling: { "top.fit": "over", "scene.background": "gray" } } }]);
    const edited = applyNodeEdits(graph, resolvedOf(source, edits));
    const data = dataOf(edited);
    assert.equal((data.styling as { top: { fit: string } }).top.fit, "over");
    assert.equal(data.prompt, composeStylingPrompt(data.styling, data.slots));
    assert.deepEqual(data.slots, { top: { referencePaths: [pendingSlotPhoto("/abs/t.png")] }, person: { referencePaths: [pendingSlotPhoto("/abs/m.png")] } });
    assert.deepEqual(stylingProblems(data.slots), []);
    const settled = settleSlotPhotos(data, new Map([[pendingSlotPhoto("/abs/t.png"), "top.png"], [pendingSlotPhoto("/abs/m.png"), "model.png"]]));
    assert.deepEqual(settled.slots, { top: { referencePaths: ["top.png"] }, person: { referencePaths: ["model.png"] } });
    assert.equal(settled.prompt, data.prompt);
    assert.equal(settled.prompt, composeStylingPrompt(settled.styling, settled.slots));
  });

  it("refuses an unknown slot, option key or value as invalid input and names the valid ones", () => {
    const slot = rejected([{ node: "kind:styling", set: { slots: { hat: ["/abs/h.png"] } } }]);
    assert.equal(slot.code, "WORKFLOW_EDIT_INVALID");
    for (const name of STYLING_SLOTS) assert.ok(slot.message.includes(name), name);
    const key = rejected([{ node: "kind:styling", set: { styling: { "top.colour": "red" } } }]);
    assert.equal(key.code, "WORKFLOW_EDIT_INVALID");
    for (const name of Object.keys(STYLING_OPTIONS)) assert.ok(key.message.includes(name), name);
    const value = rejected([{ node: "kind:styling", set: { styling: { "top.fit": "tight" } } }]);
    assert.equal(value.code, "WORKFLOW_EDIT_INVALID");
    for (const choice of STYLING_OPTIONS["top.fit"]) assert.ok(value.message.includes(choice.value), choice.value);
    rejected([{ node: "kind:styling", set: { slots: { person: ["/abs/a.png", "/abs/a.png"] } } }]);
    rejected([{ node: "kind:styling", set: { slots: { person: Array.from({ length: 7 }, (_, i) => `/abs/${i}.png`) } } }]);
    rejected([{ node: "kind:styling", set: { slots: { constructor: ["/abs/a.png"] } } }]);
  });

  it("does not take a hand-written prompt", () => {
    const refusal = plan(parsed([{ node: "kind:styling", set: { prompt: "my own sentence" } }]));
    assert.equal(refusal.ok, false);
    assert.equal((refusal as { code: string }).code, "WORKFLOW_EDIT_FIELD_NOT_ALLOWED");
  });

  it("empties a slot with null or []", () => {
    const filled = { ...graph, nodes: graph.nodes.map((node) => node.id === "styling"
      ? { ...node, data: { ...node.data, slots: { person: { referencePaths: ["m.png"] }, top: { referencePaths: ["t.png"] }, shoes: { referencePaths: ["s.png"] } } } } : node) };
    const resolved = resolvedOf({ ...source, nodes: source.nodes.map((node) => node.id === "styling" ? { ...node, data: dataOf(filled) } : node) },
      parsed([{ node: "kind:styling", set: { slots: { top: null, shoes: [] } } }]));
    const data = dataOf(applyNodeEdits(filled, resolved));
    assert.deepEqual(Object.keys(data.slots as object), ["person"]);
    assert.equal(data.prompt, composeStylingPrompt(data.styling, data.slots));
  });

  it("refuses before any photo is imported what the plan would refuse: a dress with a top, no model, no garment", () => {
    const refusedCode = (slots: Record<string, string[]>) => {
      const result = plan(parsed([{ node: "kind:styling", set: { slots } }]));
      assert.equal(result.ok, false);
      return (result as { code: string }).code;
    };
    assert.equal(refusedCode({ person: ["/abs/m.png"], dress: ["/abs/d.png"], top: ["/abs/t.png"] }), "STYLING_SLOT_CONFLICT");
    assert.equal(refusedCode({ top: ["/abs/t.png"] }), "STYLING_MODEL_REQUIRED");
    assert.equal(refusedCode({ person: ["/abs/m.png"] }), "STYLING_GARMENT_REQUIRED");
    assert.equal(refusedCode({ person: ["/abs/m.png"], top: ["/abs/m.png"] }), "STYLING_DUPLICATE_REFERENCE");
    assert.equal(plan(parsed([{ node: "kind:styling", set: { slots: { person: ["/abs/m.png"], top: ["/abs/t.png"] } } }])).ok, true);
  });

  it("puts the photos in the app and plans: references in the fixed slot order, delivered to every image step", async () => {
    const [model, top, shoes] = [await photoFile("model.png", 200, 10, 10), await photoFile("top.png", 10, 200, 10), await photoFile("shoes.png", 10, 10, 200)];
    const edits = parseEditsFlag(JSON.stringify([
      { node: "kind:styling", set: { slots: { shoes: [shoes], top: [top], person: [model] }, styling: { "top.fit": "over" } } },
      { node: "kind:generator", set: { n: 2 } },
    ]));
    assert.equal(edits.ok, true);
    if (edits.ok !== true) return;
    const photos = await loadEditPhotos(edits.edits, 8_000_000);
    assert.equal(photos.ok, true);
    if (photos.ok !== true) return;
    const planned = plan(edits.edits);
    assert.equal(planned.ok, true);
    if (planned.ok !== true) return;
    const attached = await attachEditPhotos(base, planned.graph, planned.resolved, photos.photos);
    assert.equal(attached.ok, true);
    if (attached.ok !== true) return;
    assert.equal(attached.slotFiles.length, 3);
    const data = dataOf(attached.graph);
    assert.equal(data.prompt, composeStylingPrompt(data.styling, data.slots));
    assert.deepEqual(stylingProblems(data.slots), []);

    const session = fx.modules.sessions.createSession({ title: "styling cli edit" });
    const saved = fx.modules.sessions.saveGraph(session.id, { expectedVersion: 0,
      nodes: attached.graph.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y, data: node.data })) as never,
      edges: attached.graph.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.data })) as never }) as { graphVersion: number };
    const response = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: session.id, graphVersion: saved.graphVersion, targets, mode: "upstream", requestId: "styling-cli-edit", dryRun: true }) });
    const answer = await response.json() as { steps: Array<{ nodeId: string; nodeType: string; inputs: Array<{ port: string; sha256: string | null }> }> };
    assert.equal(response.status, 200, JSON.stringify(answer));
    const steps = answer.steps.filter((step) => step.nodeType === "image.generate");
    assert.equal(steps.length, 2);
    // Fixed order (person, top, shoes), whatever order the edit named the slots in.
    const stored = [model, top, shoes].map((path) => attached.attached[0]!.images.find((image) => image.path === path)!.storedSha256);
    for (const step of steps) assert.deepEqual(step.inputs.filter((input) => input.port === "refs").map((input) => input.sha256), stored);
    const delivery = checkReferenceDelivery(attached.graph, answer.steps as never, attached.attached);
    assert.equal(delivery.ok, true);
    assert.deepEqual(delivery.references.map((entry) => [entry.feedsSteps, entry.deliveredSteps]), [[2, 2]]);
  });

  it("a second image step below the styling cut does not count as a step that should list the slot photos", async () => {
    const [model, top] = [await photoFile("model2.png", 200, 10, 10), await photoFile("top2.png", 10, 200, 10)];
    const edits = parseEditsFlag(JSON.stringify([{ node: "kind:styling", set: { slots: { person: [model], top: [top] } } }]));
    assert.equal(edits.ok, true);
    if (edits.ok !== true) return;
    const photos = await loadEditPhotos(edits.edits, 8_000_000);
    assert.equal(photos.ok, true);
    if (photos.ok !== true) return;
    const planned = plan(edits.edits);
    assert.equal(planned.ok, true);
    if (planned.ok !== true) return;
    const attached = await attachEditPhotos(base, planned.graph, planned.resolved, photos.photos);
    assert.equal(attached.ok, true);
    if (attached.ok !== true) return;
    // styling -> generate (prompt), generate -> second (img1), plain text -> second (prompt), second -> save.
    const generate = attached.graph.nodes.find((node) => node.id === "generate")!;
    const twoStage = {
      nodes: [...attached.graph.nodes.map((node) => node.id === "generate" ? { ...node, data: { ...node.data, n: 1 } } : node),
        { id: "second", x: 0, y: 0, data: { ...generate.data, n: 1, serverNodeId: undefined, parentServerNodeId: undefined } },
        { id: "plain", x: 0, y: 0, data: { nodeType: "text-input", prompt: "keep the look, brighter light" } }],
      edges: [...attached.graph.edges.filter((edge) => edge.id !== "generate-save-images-in"),
        { id: "generate-second-img1", source: "generate", target: "second", data: { sourceHandle: "image-out", targetHandle: "img1" } },
        { id: "plain-second-prompt-in", source: "plain", target: "second", data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } },
        { id: "second-save-images-in", source: "second", target: "save", data: { sourceHandle: "images-out", targetHandle: "images-in" } }],
    };
    const session = fx.modules.sessions.createSession({ title: "styling two stage" });
    const saved = fx.modules.sessions.saveGraph(session.id, { expectedVersion: 0,
      nodes: twoStage.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y, data: node.data })) as never,
      edges: twoStage.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.data })) as never }) as { graphVersion: number };
    const response = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: session.id, graphVersion: saved.graphVersion, targets: ["second"], mode: "upstream", requestId: "styling-two-stage", dryRun: true }) });
    const answer = await response.json() as { steps: Array<{ nodeId: string; nodeType: string; inputs: Array<{ port: string; sha256: string | null }> }> };
    assert.equal(response.status, 200, JSON.stringify(answer));
    const delivery = checkReferenceDelivery(twoStage as never, answer.steps as never, attached.attached);
    assert.equal(delivery.ok, true, JSON.stringify(delivery));
    assert.deepEqual(delivery.references.map((entry) => [entry.feedsSteps, entry.deliveredSteps]), [[1, 1]]);
  });

  it("an unreachable app fails the slot import with its stage and leaves no file", async () => {
    const path = await photoFile("lonely.png", 1, 2, 3);
    const read = await readReferenceFiles([path], 8_000_000);
    assert.equal(read.ok, true);
    if (read.ok !== true) return;
    await assert.rejects(attachSlotFiles("http://127.0.0.1:1", [read.files.get(path)!]),
      (error: { code?: string; stage?: string }) => error.code === "WORKFLOW_REFERENCE_ATTACH_FAILED" && error.stage === "import");
  });
});

describe("stylingFeedsStep", () => {
  const node = (id: string, data: Record<string, unknown>) => ({ id, x: 0, y: 0, data });
  const edge = (id: string, source: string, target: string, data: Record<string, unknown> = {}) => ({ id, source, target, data });

  it("follows the engine's prompt port: an edge with no handle from a text-input node still feeds the step", () => {
    const chain = { nodes: [node("s", { nodeType: "text-input", styling: {}, slots: {} }), node("g", { nodeType: "image-generate" })], edges: [edge("e", "s", "g")] };
    assert.equal(stylingFeedsStep(chain, "s", "g"), true);
  });

  it("a styling node wired into a reference slot does not feed the step's prompt", () => {
    const chain = { nodes: [node("s", { nodeType: "image-generate", styling: {}, slots: {} }), node("g", { nodeType: "image-generate" })], edges: [edge("e", "s", "g", { targetHandle: "img2" })] };
    assert.equal(stylingFeedsStep(chain, "s", "g"), false);
  });
});
