import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

function readSource(path) {
  return readFileSync(join(root, path), "utf8");
}

// What is left of the right-sidebar contract after the tools column was removed (talk-to-create stage 2): the settings a
// conversation carries and how they reach the server. What the settings popover shows is run in tests/talk-create-stage2-screens.test.ts.
describe("Agent Mode settings contract", () => {
  it("starts a conversation without reasoning on both sides", () => {
    assert.match(readSource("lib/agentSettings.ts"), /reasoningEffort: "none"/);
    assert.match(readSource("ui/src/lib/agentGenerationSettings.ts"), /reasoningEffort: "none"/);
  });

  it("syncs settings and run actions through the server-backed workspace", () => {
    const workspace = readSource("ui/src/components/agent/AgentWorkspace.tsx");
    const conversations = readSource("ui/src/components/agent/useAgentConversations.ts");
    const api = readSource("ui/src/lib/agentApi.ts");
    const types = readSource("ui/src/components/agent/agentTypes.ts");

    assert.match(types, /type AgentGenerationSettings/);
    assert.match(types, /queueBySession: Record<string, AgentQueueItem\[\]>/);
    assert.match(types, /runSummaryBySession: Record<string, AgentSessionRunSummary>/);
    assert.match(workspace, /onSettingsChange=\{conversations\.updateSettings\}/);
    assert.match(conversations, /updateAgentSession\(selectedSessionId, \{ generationSettings: patch \}\)/);
    assert.match(workspace, /cancelAgentQueueItem/);
    assert.match(workspace, /retryAgentQueueItem/);
    assert.match(api, /enqueueAgentTurn/);
    assert.match(api, /cancelAgentQueueItem/);
    assert.match(api, /retryAgentQueueItem/);
  });

  it("keeps the agent's models apart from the image model lists", () => {
    const settings = readSource("ui/src/components/agent/AgentSettingsPopover.tsx");
    const model = readSource("ui/src/components/agent/agentSettingsModel.ts");
    const agentGen = readSource("lib/agentImageVideoGen.ts");
    const grokPlanner = readSource("lib/grokImagePlanner.ts");
    const grokOperations = readSource("lib/providers/adapters/grokOperations.ts");
    const grokVideo = readSource("lib/grokVideoAdapter.ts");
    const types = readSource("ui/src/components/agent/agentTypes.ts");
    const css = readSource("ui/src/styles/provider-controls.css");
    const options = readSource("ui/src/lib/agentModelOptions.ts");

    assert.match(types, /provider: Extract<CoreProviderId, AgentLlmModelOption\["provider"\]>/);
    assert.match(model, /AGENT_LLM_MODEL_OPTIONS/);
    assert.doesNotMatch(readSource("ui/src/components/ImageModelSelect.tsx"), /AGENT_LLM_MODEL_OPTIONS/);
    assert.match(options, /value: "gpt-6-luna"[\s\S]*?shortLabel: "6l"[\s\S]*?provider: "oauth"/);
    assert.match(options, /value: "gpt-6-sol"[\s\S]*?shortLabel: "6s"[\s\S]*?provider: "oauth"/);
    assert.match(options, /value: "gpt-6-astra"[\s\S]*?shortLabel: "6a"[\s\S]*?provider: "oauth"/);
    assert.match(options, /value: "grok-4\.3"[\s\S]*?shortLabel: "4\.3"[\s\S]*?provider: "grok"/);
    for (const source of [settings, model]) {
      assert.doesNotMatch(source, /GROK_IMAGE_MODEL_OPTIONS|GEMINI_IMAGE_MODEL_OPTIONS|VIDEO_MODEL_OPTIONS/);
      assert.doesNotMatch(source, /ProviderCard/);
      assert.doesNotMatch(source, /getProviderIdentity\(provider\)/);
      // The screen no longer offers a reasoning choice.
      assert.doesNotMatch(source, /REASONING_EFFORT_OPTIONS|reasoningEffort/);
    }
    assert.doesNotMatch(css, /\.agent-provider-options/);
    assert.match(agentGen, /import \{ DEFAULT_GROK_PLANNER_MODEL \} from "\.\.\/config\.js"/);
    assert.match(agentGen, /AGENT_GROK_PLANNER_MODELS = new Set\(\[DEFAULT_GROK_PLANNER_MODEL, "grok-4\.6", "grok-4\.5", "grok-4\.3"\]\)/);
    assert.match(agentGen, /rawModel: grokPlannerModel \? undefined : options\.model/);
    assert.match(agentGen, /plannerModel: grokPlannerModel/);
    assert.match(grokOperations, /plannerModel\?: string/);
    assert.match(grokPlanner, /plannerModel\?: string/);
    assert.match(grokPlanner, /const plannerModel = options\.plannerModel \|\| planner\.model/);
    assert.match(grokVideo, /const plannerModel = options\.plannerModel \|\| cfg\.plannerModel/);
  });
});
