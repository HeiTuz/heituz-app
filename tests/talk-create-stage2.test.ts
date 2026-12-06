import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { DEFAULT_AGENT_GENERATION_SETTINGS } from "../lib/agentSettings.ts";
import { calls, development, ko, product, refuseRequests, REMOVED, settings, type Drafts, type Payload, type Settings, type Turn } from "./_talkCreateUi.ts";

/**
 * "Talk to create", stage 2, the frame: the decisions behind the screen. It is a
 * conversation beside its results and nothing else, a conversation exists on the server only once it has a request, a new
 * conversation may decide on four pictures at most, and a reply is labelled by what is drawn of it. What the screen shows is
 * in talk-create-stage2-screens.test.ts.
 */

describe("layout", () => {
  it("is two regions from 1100px and the conversation alone below it", () => {
    assert.equal(product.AGENT_TWO_PANE_MIN_WIDTH, 1100);
    assert.equal(product.resolveAgentLayout({ width: 1100 }), "two-pane");
    assert.equal(product.resolveAgentLayout({ width: 2560 }), "two-pane");
    assert.equal(product.resolveAgentLayout({ width: 1099 }), "single-pane");
    assert.equal(product.resolveAgentLayout({ width: 375 }), "single-pane");
  });

  it("the surfaces that were taken off the screen are gone, not hidden", () => {
    for (const name of REMOVED) assert.equal(existsSync(new URL(`../ui/src/components/agent/${name}.tsx`, import.meta.url)), false, name);
  });
});

describe("the automatic maximum", () => {
  it("is 4 for a conversation that starts now, on the screen as on the server", () => {
    assert.equal(product.UI_DEFAULTS.maxAutoVariants, 4);
    assert.equal(DEFAULT_AGENT_GENERATION_SETTINGS.maxAutoVariants, product.UI_DEFAULTS.maxAutoVariants);
  });

  it("a new conversation keeps the four settings of the last one and nothing the screen cannot show", () => {
    const last = settings({ provider: "grok", model: "grok-4.5", quality: "high", size: "1024x1280", webSearchEnabled: false,
      generationStrategy: "manual", variants: 8, maxAutoVariants: 24, parallelism: 12, format: "webp", moderation: "auto" });
    const next = product.settingsForNewConversation(last);
    const shown = { provider: next.provider, model: next.model, quality: next.quality, size: next.size, webSearchEnabled: next.webSearchEnabled };
    assert.deepEqual(shown, { provider: "grok", model: "grok-4.5", quality: "high", size: "1024x1280", webSearchEnabled: false });
    assert.equal(next.generationStrategy, "auto", "a count was said about one request");
    assert.equal(next.maxAutoVariants, 4, "the stored 24 stays with the conversation that stored it");
    for (const key of ["variants", "parallelism", "format", "moderation", "reasoningEffort"] as const) assert.equal(next[key], product.UI_DEFAULTS[key], key);
    assert.deepEqual(product.settingsForNewConversation(null), product.UI_DEFAULTS);
  });
});

describe("a conversation exists once it has a request", () => {
  const run = async () => {
    const applied: string[] = [], errors: unknown[] = [];
    calls.length = 0;
    const sessionId = await product.startAgentConversation({
      title: "New chat", settings: settings({ quality: "high", webSearchEnabled: false }),
      applyCreated: () => applied.push("created"), applySettings: () => applied.push("settings"), reportError: (error) => errors.push(error),
    });
    return { sessionId, applied, errors };
  };

  it("is created empty, then given the settings chosen on the first screen", async () => {
    refuseRequests({});
    const { sessionId, applied, errors } = await run();
    assert.equal(sessionId, "s-new");
    assert.deepEqual(calls.map((call) => `${call.method} ${call.url}`), ["POST /api/agent/sessions", "PATCH /api/agent/sessions/s-new"]);
    assert.deepEqual(Object.keys(calls[0]!.body ?? {}).sort(), ["title", "webSearchEnabled"], "no picture from another screen is put on it");
    const stored = (calls[1]!.body as { generationSettings: Partial<Settings> }).generationSettings;
    assert.equal(stored.quality, "high");
    // What the screen has no control for is not sent: the server's own defaults (its automatic maximum among them) stay in force.
    assert.deepEqual(Object.keys(stored).sort(), ["generationStrategy", "model", "provider", "quality", "size", "variants", "webSearchEnabled"]);
    assert.deepEqual(applied, ["created", "settings"]);
    assert.deepEqual(errors, []);
  });

  it("still starts when its settings could not be stored", async () => {
    refuseRequests({ patch: true });
    const { sessionId, applied, errors } = await run();
    assert.equal(sessionId, "s-new");
    assert.deepEqual(applied, ["created"]);
    assert.equal(errors.length, 1);
  });

  it("a request carries the count chip and the settings itself, so it does not depend on what was stored", async () => {
    refuseRequests({});
    calls.length = 0;
    const chosen = settings({ quality: "high", ...product.settingsPatchForCount(4) });
    await product.enqueueAgentTurn("s-new", "four cats", product.requestOptionsOf(chosen, { kind: "none" }));
    assert.equal(calls.length, 1);
    assert.equal(`${calls[0]!.method} ${calls[0]!.url}`, "POST /api/agent/sessions/s-new/queue");
    const body = calls[0]!.body as { prompt: string; options: Partial<Settings> };
    assert.equal(body.prompt, "four cats");
    assert.equal(body.options.generationStrategy, "manual");
    assert.equal(body.options.variants, 4);
    assert.equal(body.options.quality, "high");
    assert.equal("maxAutoVariants" in body.options, false);
  });

  it("does not start when it could not be created", async () => {
    refuseRequests({ create: true });
    await assert.rejects(run());
    assert.equal(calls.length, 1, "nothing is sent to a conversation that does not exist");
    refuseRequests({});
  });

  it("opening the tab creates nothing, and a result is added to the library without being shown on other screens", () => {
    const read = (name: string) => readFileSync(new URL(`../ui/src/components/agent/${name}`, import.meta.url), "utf8");
    const data = ["useAgentWorkspaceData.ts", "useAgentWorkspaceResponses.ts", "agentWorkspaceSync.ts"].map(read).join("\n");
    assert.doesNotMatch(data, /createAgentSession|startAgentConversation/, "loading the conversations never makes one");
    assert.match(data, /addHistoryItem/);
    assert.doesNotMatch(data, /selectHistory|currentImage:/, "the picture other screens show is left alone");
    // A conversation is created in one place, and that place is reached from a request and from a photo only. (That the
    // tab opens with no request to the server is run in ui/e2e/studio-agent-panels.spec.ts.)
    const starters = readdirSync(new URL("../ui/src/components/agent/", import.meta.url)).filter((name) => /startAgentConversation\(/.test(read(name)));
    assert.deepEqual(starters.sort(), ["agentConversationStart.ts", "useAgentSend.ts"]);
    assert.equal(read("useAgentSend.ts").match(/await ensureSession\(\)/g)?.length, 2, "the first request and the first photo");
    for (const name of ["AgentWorkspace.tsx", "useAgentConversations.ts", "useAgentResultView.ts"]) assert.doesNotMatch(read(name), /ensureSession|startAgentConversation/, name);
  });

  it("what was being written goes with the conversation it started, never to one that was merely opened", () => {
    const drafts: Drafts = new Map([[null, "a red fox"], ["s-old", "older words"]]);
    const adopted = product.adoptNewConversationDraft(drafts, "s-new");
    assert.equal(product.draftOf(adopted, "s-new"), "a red fox");
    assert.equal(product.draftOf(adopted, null), "");
    assert.equal(product.draftOf(adopted, "s-old"), "older words");
    assert.equal(product.draftOf(drafts, "s-old"), "older words", "opening s-old did not receive the new conversation's draft");
    const empty: Drafts = new Map([["s-old", "older words"]]);
    assert.equal(product.adoptNewConversationDraft(empty, "s-new"), empty, "nothing written, nothing moved");
  });

  it("an answer for another conversation leaves the screen where the user put it", () => {
    const current: Payload = { selectedSessionId: null, currentImageId: null, sessions: [] };
    const incoming: Payload = { selectedSessionId: "s-newest", currentImageId: "i9", sessions: [{}] };
    const kept = product.withSelectionKept(current, incoming);
    assert.equal(kept.selectedSessionId, null, "the server names its newest conversation; the not yet started one stays on screen");
    assert.equal(kept.currentImageId, null);
    assert.equal(kept.sessions.length, 1, "the data is still taken");
  });
});

describe("a reply's label follows the turns that are drawn", () => {
  const failedTool: Turn = { id: "t1", role: "tool", text: "imggen2.generate_image", status: "error" };
  const reply: Turn = { id: "a1", role: "assistant", text: "done", status: "complete", imageIds: [] };
  const failedReply: Turn = { id: "a2", role: "assistant", text: "could not", status: "error" };

  it("a tool call that failed and was retried behind the scenes does not call the reply an error", () => {
    assert.equal(product.runGroupView([failedTool, reply], false).hasError, false);
    const html = product.run([failedTool, reply]);
    assert.doesNotMatch(html, /is-error/);
    assert.ok(html.includes(`>${ko.agent.assistant}<`));
    assert.ok(!html.includes(`>${ko.agent.errorRole}<`));
  });

  it("a turn that itself failed is not part of a reply: the conversation draws it as a failure card", () => {
    assert.equal(product.runGroupView([failedTool, failedReply], false).hasError, true, "the view still reads what it is given");
    const entries = product.buildAgentThread([{ id: "u1", role: "user", text: "draw" }, failedReply, reply], []);
    assert.deepEqual(entries.map((entry) => entry.kind), ["user", "failure", "reply"]);
    const html = product.thread([{ id: "u1", role: "user", text: "draw" }, failedReply, reply], []);
    assert.ok(!html.includes(`>${ko.agent.errorRole}<`), "the reply that did arrive is the assistant's, not an error");
    assert.match(html, /agent-failure-card/);
  });

  it("a development build draws the tool turn, so its failure shows there", () => {
    const view = development.runGroupView([failedTool, reply], true);
    assert.equal(view.toolTurns.length, 1);
    assert.equal(view.hasError, true);
    assert.match(development.run([failedTool, reply]), /is-error/);
  });

  it("a reply is still being worked on while a tool runs for it, drawn or not", () => {
    const streamingTool: Turn = { id: "t2", role: "tool", text: "imggen2.generate_image", status: "streaming" };
    assert.equal(product.runGroupView([streamingTool, reply], false).isStreaming, true);
    assert.match(product.run([streamingTool, reply]), /aria-busy="true"/);
  });
});
