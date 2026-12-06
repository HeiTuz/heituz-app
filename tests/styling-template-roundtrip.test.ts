import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { engineFixture } from "./_engineFixture.ts";
import { sessionGraphOfTemplate } from "../bin/lib/workflowGraph.ts";
import { buildTemplateFile, parseTemplateFile } from "../lib/nodeTemplateFile.ts";
import { nodeTemplateSeeds } from "../lib/nodeTemplateSeeds.ts";
import { stripGraphForTemplate, type NodeTemplateGraph } from "../lib/nodeTemplateStore.ts";
import { planRun } from "../lib/engine/runPlanner.ts";
import { composeStylingPrompt, isStylingNodeData, stylingOf } from "../shared/workflow/styling.ts";

/**
 * A styling template crosses the file boundary with its options and without its photos; the template that comes back has no model photo,
 * so a run is refused before anything is billed. Only codes, keys and structure are asserted, never wording.
 */

const fx = await engineFixture({ context: { kieApiKey: "kie-test-key" } });
after(() => fx.close());

const SEED = nodeTemplateSeeds.find((entry) => entry.id === "seed-fashion-styling")!;
const SETTINGS = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low",
  imageToolModel: null, reasoningEffort: "low", webSearchEnabled: false,
  mpw: { engine: "codex", models: { codex: "gpt-6-luna", claude: "claude-x", grok: "grok-x" } } };

/** The seed with an option chosen, a free text and photos filled, as a user's saved template would hold it. */
const filled = (): NodeTemplateGraph => {
  const styling = stylingOf({ outer: { closure: "closed" }, freePrompt: "plain studio" });
  const slots = { person: { referencePaths: ["p.png"] }, outer: { referencePaths: ["o.png"] } };
  const graph = structuredClone(SEED.graph);
  const node = graph.nodes.find((entry) => entry.id === "styling")!;
  node.data = { ...node.data, styling, slots, prompt: composeStylingPrompt(styling, slots) };
  return graph;
};
// The store renames node ids, so the styling node is found by what it is.
const stylingNodeOf = (graph: NodeTemplateGraph) => graph.nodes.find((entry) => isStylingNodeData(entry.data ?? {}))!.data as Record<string, unknown>;

describe("styling template file", () => {
  const exported = JSON.parse(JSON.stringify(buildTemplateFile({ ...SEED, graph: filled() })));
  const imported = parseTemplateFile(exported).graph;
  const data = stylingNodeOf(imported);

  it("keeps the options and drops the photo slots", () => {
    assert.deepEqual(data.styling, stylingOf({ outer: { closure: "closed" }, freePrompt: "plain studio" }));
    assert.equal("slots" in data, false);
    assert.equal(JSON.stringify(exported).includes("p.png"), false);
  });

  it("stores the prompt of the empty slots, which is what the engine compares", () => {
    assert.equal(data.prompt, composeStylingPrompt(data.styling, undefined));
  });

  it("is refused for the missing model photo before the ledger is written", async () => {
    const session = fx.modules.sessions.createSession({ title: "styling roundtrip" });
    const graph = sessionGraphOfTemplate(imported);
    const saved = fx.modules.sessions.saveGraph(session.id, { expectedVersion: 0, nodes: graph.nodes as never, edges: graph.edges as never }) as { graphVersion: number };
    const result = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId: session.id, graphVersion: saved.graphVersion, targets: ["generate"],
      mode: "upstream", requestId: "styling-roundtrip-1", settings: SETTINGS } as never });
    assert.equal(result.ok, false);
    if (result.ok === false) assert.equal((result.rejection.body.error as { code: string }).code, "STYLING_MODEL_REQUIRED");
  });
});

describe("styling template saved in the app", () => {
  it("keeps every option and slot key through the store's key filter; only the free text follows the prompt choice", () => {
    for (const preservePrompt of [true, false]) {
      const kept = stylingNodeOf(stripGraphForTemplate(filled(), { preservePrompt, preserveProvider: false }));
      const before = stylingNodeOf(filled());
      assert.deepEqual(Object.keys(kept.styling as object), Object.keys(before.styling as object));
      assert.deepEqual((kept.styling as { outer: unknown }).outer, (before.styling as { outer: unknown }).outer);
      assert.deepEqual(Object.keys(kept.slots as object), ["person", "outer"]);
      assert.equal((kept.styling as { freePrompt: string }).freePrompt, preservePrompt ? "plain studio" : "");
      assert.equal(kept.prompt, composeStylingPrompt(kept.styling, kept.slots));
    }
  });
});
