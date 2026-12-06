import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Workflow, WorkflowNode } from "../shared/index.ts";
import { WORKFLOW_SCHEMA_ID } from "../shared/index.ts";
import { reconcileModel, selectImageOptions } from "../lib/engine/request/options.ts";
import { mpwSelectionOf, PromptChainError, promptChainOf, staticPromptText } from "../lib/engine/request/promptChain.ts";
import { stripDataUrlPrefix, toDataUrl } from "../lib/engine/request/references.ts";

/**
 * The pieces the engine builds a provider request from (it used to be the app's job): the options a lane takes, the text
 * that reaches an image node, the prompt writer's selection and the reference encoding. The rules are the node canvas's;
 * these cases pin the ones a wrong server copy would silently change.
 */

const node = (id: string, type: string, params: Record<string, unknown> = {}): WorkflowNode => ({ id, type, typeVersion: 1, params, ui: { x: 0, y: 0 } }) as WorkflowNode;
const edge = (from: string, to: string, port = "prompt") => ({ from: { node: from, port: "text" }, to: { node: to, port }, index: 0 });
const flow = (nodes: WorkflowNode[], edges: ReturnType<typeof edge>[]): Workflow => ({ schema: WORKFLOW_SCHEMA_ID, nodes, edges, exposed: [] }) as Workflow;

describe("image options", () => {
  it("a lane keeps the options it takes and falls back to the safe value for a quality it does not know", () => {
    const options = selectImageOptions("oauth", "gpt-6-luna", { quality: "ultra", size: "1024x1024", format: "png", moderation: "low", reasoningEffort: "high", webSearchEnabled: true });
    assert.equal(options.provider, "oauth");
    assert.equal(options.model, "gpt-6-luna");
    assert.equal(options.quality, "medium", "an unknown quality is not sent");
    assert.equal(options.size, "1024x1024");
    assert.equal(options.format, "png");
    assert.equal(options.moderation, "low");
  });

  it("a value outside its set is left out rather than sent", () => {
    const options = selectImageOptions("oauth", "gpt-6-luna", { format: "bmp", moderation: "strict", reasoningEffort: "extreme" });
    assert.equal(options.format, undefined);
    assert.equal(options.moderation, undefined);
    assert.equal(options.reasoningEffort, undefined);
  });

  it("a lane that is not in the registry takes no options at all", () => {
    const options = selectImageOptions("no-such-lane", "x", { quality: "high", size: "1024x1024", format: "png" });
    assert.deepEqual(options, { provider: "no-such-lane", model: "x" });
    assert.equal((options as { quality?: string }).quality, undefined);
    assert.equal((options as { size?: string }).size, undefined);
  });

  it("an older GPT model moves to its GPT-6 tier and an unknown model to the lane's default", () => {
    assert.equal(reconcileModel("oauth", "gpt-5.6-sol"), "gpt-6-sol");
    assert.equal(reconcileModel("oauth", "gpt-5.4"), "gpt-6-luna");
    assert.equal(reconcileModel("oauth", "not-a-model"), "gpt-6.2-sol");
    assert.equal(reconcileModel("oauth", undefined), "gpt-6.2-sol");
    assert.equal(reconcileModel("comfy", "my-graph"), "my-graph", "a comfy workflow name is the model");
  });
});

describe("the prompt chain", () => {
  it("lists the text node first and the prompt writers after it, in the order the text travels", () => {
    const workflow = flow([node("t", "text.input"), node("m1", "mpw.enhance"), node("m2", "mpw.enhance"), node("i", "image.generate")],
      [edge("t", "m1"), edge("m1", "m2"), edge("m2", "i")]);
    const chain = promptChainOf(workflow, "i")!;
    assert.equal(chain.text.id, "t");
    assert.deepEqual(chain.mpw.map((entry) => entry.id), ["m1", "m2"]);
  });

  it("an image node with no connected prompt has no chain: its own prompt is used", () => {
    assert.equal(promptChainOf(flow([node("i", "image.generate")], []), "i"), null);
  });

  it("refuses a chain that does not start at a text node, loops, or leaves a prompt writer without input", () => {
    const code = (workflow: Workflow) => { try { promptChainOf(workflow, "i"); } catch (error) { return error instanceof PromptChainError ? error.code : String(error); } return "none"; };
    assert.equal(code(flow([node("m", "mpw.enhance"), node("i", "image.generate")], [edge("m", "i")])), "MPW_INPUT_MISSING");
    assert.equal(code(flow([node("x", "image.generate"), node("i", "image.generate")], [edge("x", "i")])), "WORKFLOW_PROMPT_SOURCE_UNSUPPORTED");
    assert.equal(code(flow([node("a", "mpw.enhance"), node("b", "mpw.enhance"), node("i", "image.generate")], [edge("a", "b"), edge("b", "a"), edge("b", "i")])), "WORKFLOW_PROMPT_CYCLE");
  });
});

describe("what a text node writes", () => {
  it("puts inserted fragments around the prompt, each trimmed, joined by a blank line", () => {
    const text = node("t", "text.input", { prompt: "  main  ", workflowDraft: { insertedPrompts: [
      { text: " first ", placement: "before" }, { text: "last", placement: "after" }, { text: "   " }, { text: 3 }] } });
    assert.equal(staticPromptText(text), "first\n\nmain\n\nlast");
  });

  it("a text node without a draft is its prompt as it is", () => {
    assert.equal(staticPromptText(node("t", "text.input", { prompt: "a harbour" })), "a harbour");
  });

  it("the preset ids an older draft still carries add nothing and stop nothing", () => {
    const text = node("t", "text.input", { prompt: "a harbour", workflowDraft: { version: 1, presetIds: ["cinematic", 7, "no-such-preset"], insertedPrompts: [] } });
    assert.equal(staticPromptText(text), "a harbour");
  });
});

describe("the prompt writer's selection", () => {
  const writer = (params: Record<string, unknown> = {}) => node("m", "mpw.enhance", params);

  it("the node's own engine and model win; the panel fills what the node leaves empty", () => {
    const own = mpwSelectionOf(writer({ mpwEngine: "claude", mpwModel: " sonnet-x " }), { engine: "grok", models: { grok: "g1", claude: "c1" } });
    assert.equal(own.engine, "claude");
    assert.equal(own.model, "sonnet-x");
    const panel = mpwSelectionOf(writer(), { engine: "grok", models: { grok: "g1" } });
    assert.equal(panel.engine, "grok");
    assert.equal(panel.model, "g1");
    const none = mpwSelectionOf(writer(), undefined);
    assert.equal(none.engine, "codex");
    assert.equal(none.model, "", "the engine fills in the lane's default later");
  });

  it("an engine name that is not one of ours is ignored", () => {
    assert.equal(mpwSelectionOf(writer({ mpwEngine: "gemini" }), { engine: "claude" }).engine, "claude");
  });

  it("is enabled unless the node turned it off", () => {
    assert.equal(mpwSelectionOf(writer(), undefined).enabled, true);
    assert.equal(mpwSelectionOf(writer({ mpwEnabled: false }), undefined).enabled, false);
  });
});

describe("reference encoding", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").toString("base64");

  it("strips a data: prefix and puts one back with the type the bytes say", () => {
    assert.equal(stripDataUrlPrefix(`data:image/jpeg;base64,${PNG}`), PNG);
    assert.equal(stripDataUrlPrefix(PNG), PNG);
    assert.equal(toDataUrl(PNG), `data:image/png;base64,${PNG}`);
  });
});
