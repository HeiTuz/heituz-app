import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { DEFAULT_AGENT_GENERATION_SETTINGS } from "../lib/agentSettings.ts";
import { deriveAgentGenerationPlan } from "../lib/agentGenerationPlanner.ts";
import { loadUiModule } from "./_renderUi.ts";

/**
 * "Talk to create", stage 1: what was taken off the screen stays off, the empty
 * conversation offers examples that only fill the composer, Enter sends, the first request names the conversation, and the
 * example sentences ask the server for what their cards say.
 */

type KeyEvent = { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; isComposing: boolean; keyCode?: number };

type Turn = { id: string; role: string; text: string; status?: string };

interface View {
  isComposerSendKey(event: KeyEvent, touchKeyboard: boolean): boolean;
  sendOnComposerKey(event: KeyEvent, touchKeyboard: boolean, submit: () => void): boolean;
  appendToDraft(draft: string, text: string): string;
  followsLatestMessage(turnCount: number, wasNearBottom: boolean): boolean;
  conversationTitleFromRequest(text: string): string;
  isDefaultConversationTitle(title: string): boolean;
  shouldNameConversation(turns: Turn[], title: string): boolean;
  localUserTurn(text: string, createdAt: number): Turn;
  localPendingTurn(text: string, createdAt: number): Turn;
  formatAgentRelativeTime(timestamp: number, locale: string, now: number): string;
  list(turns: unknown[], videoAccountMissing: boolean, attachReady?: boolean): string;
  run(turns: unknown[]): string;
  composer(draft: string): string;
  sessions(): string;
}

const ENTRY = `
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { AgentComposer } from "./ui/src/components/agent/AgentComposer";
  import { AgentMessageList } from "./ui/src/components/agent/AgentMessageList";
  export { followsLatestMessage } from "./ui/src/components/agent/AgentMessageList";
  export { appendToDraft } from "./ui/src/components/agent/agentComposerDraft";
  export { localPendingTurn, localUserTurn } from "./ui/src/components/agent/agentLocalTurns";
  import { AgentRunGroup } from "./ui/src/components/agent/AgentRunGroup";
  import { AgentSessionList } from "./ui/src/components/agent/AgentSessionList";
  export { isComposerSendKey, sendOnComposerKey } from "./ui/src/components/agent/agentComposerKeys";
  export { conversationTitleFromRequest, isDefaultConversationTitle, shouldNameConversation } from "./ui/src/components/agent/agentConversationTitle";
  export { formatAgentRelativeTime } from "./ui/src/lib/agentRelativeTime";
  const noop = () => {};
  export const list = (turns, videoAccountMissing, attachReady = true) => renderToStaticMarkup(createElement(AgentMessageList, {
    turns, queueItems: [], runProgress: null, imagesById: {}, viewedImageId: null, editTargetId: null, onImageView: noop, onCancelItem: noop, onRetryItem: noop,
    videoAccountMissing, attachReady, onPickExample: noop, onAttachFiles: noop,
  }));
  export const run = (turns) => renderToStaticMarkup(createElement(AgentRunGroup, { turns, imagesById: {}, viewedImageId: null, editTargetId: null, onImageView: noop }));
  export const composer = (draft) => renderToStaticMarkup(createElement(AgentComposer, {
    draft, onDraftChange: noop, sendBlockedReason: null, settings: { generationStrategy: "auto", variants: 1 }, onSettingsChange: noop, onAttachFiles: noop, onSend: () => true,
  }));
  export const sessions = () => renderToStaticMarkup(createElement(AgentSessionList, {
    sessions: [{ id: "s1", title: "First", imageCount: 2, compacted: true, webSearchEnabled: true, updatedAt: Date.now() - 300000 }],
    selectedId: "s1", imagesById: {}, onSelect: noop, onRename: noop, onDelete: noop,
  }));
`;

const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;
const dictionary = (locale: string) => JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), "utf8"));
const ko = dictionary("ko");
const product = await loadUiModule<View>(ENTRY);
const development = await loadUiModule<View>(ENTRY, [], '{"DEV":true}');

// The photo upload's two requests are stood in for: the import is the test's argument, the PATCH answers with what it was sent.
const attachment = await loadUiModule<{
  attachAgentImageFiles(input: { sessionId: string; files: File[]; importLocalImageToHistory: () => Promise<unknown>; applyWorkspace: (payload: unknown) => void }): Promise<boolean>;
}>(
  `export { attachAgentImageFiles } from "./ui/src/components/agent/agentAttachFiles";`,
  [{ name: "agent-api-stand-in", setup(b) {
    b.onResolve({ filter: /lib\/agentApi$/ }, () => ({ path: "agent-api", namespace: "agent-api" }));
    b.onLoad({ filter: /.*/, namespace: "agent-api" }, () => ({ loader: "js", contents: `
      export const imageHandleFromCurrent = (item) => ({ id: item.filename });
      export const updateAgentSession = async (sessionId, patch) => ({ sessionId, patch });` }));
  } }],
);

const key = (patch: Partial<KeyEvent> = {}): KeyEvent => ({ key: "Enter", shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, ...patch });
const userTurn = { id: "u1", role: "user", text: "hello" };
const toolTurn = { id: "t1", role: "tool", text: "imggen2.generate_image", status: "complete" };
const replyTurn = { id: "a1", role: "assistant", text: "done", status: "complete" };

describe("composer keys", () => {
  it("Enter sends and Shift+Enter breaks the line", () => {
    assert.equal(product.isComposerSendKey(key(), false), true);
    assert.equal(product.isComposerSendKey(key({ shiftKey: true }), false), false);
    assert.equal(product.isComposerSendKey(key({ key: "a" }), false), false);
  });

  it("an Enter that confirms an IME composition is not a send", () => {
    assert.equal(product.isComposerSendKey(key({ isComposing: true }), false), false);
    assert.equal(product.isComposerSendKey(key({ keyCode: 229 }), false), false, "Safari reports the confirming Enter as 229");
    assert.equal(product.isComposerSendKey(key({ isComposing: true, metaKey: true }), false), false);
  });

  it("a touch keyboard keeps Enter for the line break, and Cmd/Ctrl+Enter still sends", () => {
    assert.equal(product.isComposerSendKey(key(), true), false);
    assert.equal(product.isComposerSendKey(key({ metaKey: true }), true), true);
    assert.equal(product.isComposerSendKey(key({ ctrlKey: true }), true), true);
  });

  it("a send key sends once and is kept out of the text; any other key is left to the textarea", () => {
    let sent = 0;
    const submit = () => { sent += 1; };
    assert.equal(product.sendOnComposerKey(key(), false, submit), true);
    assert.equal(sent, 1);
    for (const other of [key({ shiftKey: true }), key({ isComposing: true }), key({ keyCode: 229 }), key({ key: "a" })]) {
      assert.equal(product.sendOnComposerKey(other, false, submit), false);
    }
    assert.equal(product.sendOnComposerKey(key(), true, submit), false, "a touch keyboard's Enter is a line break");
    assert.equal(sent, 1);
  });

  it("the composer offers no slash-command list", () => {
    const html = product.composer("/v");
    assert.doesNotMatch(html, /role="listbox"|aria-haspopup|slash-command/);
  });
});

describe("conversation title", () => {
  it("is the opening of the first request on one line", () => {
    assert.equal(product.conversationTitleFromRequest("  red fox\n in snow  "), "red fox in snow");
    const long = product.conversationTitleFromRequest("가".repeat(80));
    assert.ok(Array.from(long).length < 40, "a long request is cut to fit a list row");
    assert.ok(long.startsWith("가가가"));
    assert.notEqual(long, "가".repeat(80));
  });

  it("only replaces a name the app gave, in whichever language it was given", () => {
    for (const locale of LOCALES) {
      const agent = dictionary(locale).agent;
      assert.equal(product.isDefaultConversationTitle(agent.newSession), true, `${locale} current placeholder`);
      assert.equal(product.isDefaultConversationTitle(agent.newSessionLegacy), true, `${locale} placeholder from before the rename`);
    }
    assert.equal(product.isDefaultConversationTitle(""), true);
    assert.equal(product.isDefaultConversationTitle("Logo drafts for the cafe"), false);
  });
});

describe("which request names the conversation", () => {
  const untitled = ko.agent.newSession;
  const serverRequest = { id: "u1", role: "user", text: "red fox" };
  const serverReply = { id: "a1", role: "assistant", text: "done", status: "complete" };

  it("the first one, while the conversation still has the name the app gave it", () => {
    assert.equal(product.shouldNameConversation([], untitled), true);
    assert.equal(product.shouldNameConversation([], "Logo drafts for the cafe"), false);
  });

  it("not a later one", () => {
    assert.equal(product.shouldNameConversation([serverRequest, serverReply], untitled), false);
  });

  it("the retry after a send that never reached the server", () => {
    // Such a send leaves nothing in the conversation now (its words go back to the composer); a local turn that did stay
    // would still not count as the conversation's first request.
    assert.equal(product.shouldNameConversation([], untitled), true);
    assert.equal(product.shouldNameConversation([product.localUserTurn("red fox", 1)], untitled), true);
  });

  it("not a second request sent while the first is still on its way", () => {
    const onItsWay = [product.localUserTurn("red fox", 1), product.localPendingTurn("…", 2)];
    assert.equal(product.shouldNameConversation(onItsWay, untitled), false);
  });
});

describe("text put into the composer from outside", () => {
  it("fills an empty composer", () => {
    assert.equal(product.appendToDraft("", "red fox in snow"), "red fox in snow");
    assert.equal(product.appendToDraft("  \n", "red fox in snow"), "red fox in snow");
  });

  it("keeps what the user was writing and goes after it", () => {
    const draft = product.appendToDraft("a long request I was writing", "red fox in snow");
    assert.ok(draft.startsWith("a long request I was writing"));
    assert.ok(draft.endsWith("red fox in snow"));
  });
});

describe("attaching a photo", () => {
  const item = { filename: "photo.png", url: "/generated/photo.png" };

  it("says whether a picture made it onto the conversation", async () => {
    const applied: unknown[] = [];
    const attach = (importLocalImageToHistory: () => Promise<unknown>) =>
      attachment.attachAgentImageFiles({ sessionId: "s1", files: [{} as File], importLocalImageToHistory, applyWorkspace: (payload) => applied.push(payload) });

    assert.equal(await attach(async () => null), false, "the import refused the file");
    assert.deepEqual(applied, []);
    assert.equal(await attach(async () => item), true);
    assert.equal(applied.length, 1);
  });
});

describe("following the newest message", () => {
  it("stays where the reader scrolled to, and follows when they are at the bottom", () => {
    assert.equal(product.followsLatestMessage(6, false), false);
    assert.equal(product.followsLatestMessage(6, true), true);
  });

  it("an empty conversation forgets that the last one was scrolled up", () => {
    assert.equal(product.followsLatestMessage(0, false), true);
  });
});

describe("conversation list", () => {
  it("writes the age in the reader's language with the largest unit that fits", () => {
    const now = Date.UTC(2026, 10, 10, 12);
    const expected = (locale: string, value: number, unit: "minute" | "hour" | "day") =>
      new Intl.RelativeTimeFormat(locale, { numeric: "always", style: "short" }).format(-value, unit);
    for (const locale of LOCALES) {
      assert.equal(product.formatAgentRelativeTime(now - 5 * 60_000, locale, now), expected(locale, 5, "minute"));
      assert.equal(product.formatAgentRelativeTime(now - 3 * 3_600_000, locale, now), expected(locale, 3, "hour"));
      assert.equal(product.formatAgentRelativeTime(now - 2 * 86_400_000, locale, now), expected(locale, 2, "day"));
      assert.equal(product.formatAgentRelativeTime(now, locale, now), expected(locale, 1, "minute"), "a fresh row never reads as zero");
    }
  });

  it("carries no one-letter badges", () => {
    const html = product.sessions();
    assert.doesNotMatch(html, /<em/);
    assert.match(html, /agent-session-row__body/);
  });
});

describe("empty conversation", () => {
  it("shows four examples as buttons outside the transcript, and the two notes", () => {
    const html = product.list([], false);
    const firstRun = html.match(/<section class="agent-first-run"[\s\S]*?<\/section>/)?.[0] ?? "";
    assert.equal(firstRun.match(/<button type="button"/g)?.length, 4);
    for (const id of ["draw", "photo", "many", "video"]) {
      assert.ok(firstRun.includes(ko.agent.firstRun[`${id}Prompt`]), `${id} example sentence`);
    }
    assert.equal(firstRun.match(/class="agent-first-run__note"/g)?.length, 2);
    assert.match(html, /<div class="agent-message-list" role="log"[^>]*hidden=""/, "the empty log is not shown beside the examples");
    assert.ok(html.indexOf("agent-first-run") < html.indexOf('role="log"'), "the examples are not log content");
  });

  it("marks the video example only when the Grok account is known to be missing", () => {
    assert.ok(product.list([], true).includes(ko.agent.firstRun.videoNeedsGrok));
    assert.ok(!product.list([], false).includes(ko.agent.firstRun.videoNeedsGrok));
  });

  it("holds back only the photo example until the conversation can take an attachment", () => {
    assert.doesNotMatch(product.list([], false), /<button type="button" disabled=""/);
    assert.equal(product.list([], false, false).match(/<button type="button" disabled=""/g)?.length, 1);
  });

  it("gives way to the transcript once there is a message", () => {
    const html = product.list([userTurn], false);
    assert.doesNotMatch(html, /agent-first-run/);
    assert.doesNotMatch(html, /hidden=""/);
  });
});

describe("what a product build leaves out", () => {
  it("the tool-run row is a development view", () => {
    assert.doesNotMatch(product.run([toolTurn, replyTurn]), /agent-message--tool/);
    assert.match(product.run([toolTurn, replyTurn]), /agent-run__steps/);
    assert.match(development.run([toolTurn, replyTurn]), /agent-message--tool/);
  });

  it("a run that so far has only tool turns is not an empty reply bubble", () => {
    assert.equal(product.run([toolTurn]), "");
    assert.match(development.run([toolTurn]), /agent-message--tool/);
  });
});

describe("example sentences against the regex plan (what runs when the LLM planner fails)", () => {
  const plan = (prompt: string) => deriveAgentGenerationPlan({ prompt, settings: DEFAULT_AGENT_GENERATION_SETTINGS });

  for (const locale of LOCALES) {
    it(`${locale}: no example makes more than its card says`, () => {
      const examples = dictionary(locale).agent.firstRun;
      for (const id of ["draw", "photo"]) {
        const result = plan(examples[`${id}Prompt`]);
        assert.equal(result.mode, "single", id);
        assert.equal(result.plannedVariants, 1, id);
      }
      const many = plan(examples.manyPrompt);
      assert.notEqual(many.mode, "video");
      assert.ok(many.plannedVariants <= 4, `many planned ${many.plannedVariants}`);
      assert.ok(plan(examples.videoPrompt).plannedVariants <= 1);
    });
  }

  for (const locale of ["ko", "en"]) {
    it(`${locale}: each example asks for what its card says`, () => {
      const examples = dictionary(locale).agent.firstRun;
      assert.equal(plan(examples.photoPrompt).sourceImagePolicy, "current", "the attached photo is the one that gets changed");
      assert.equal(plan(examples.manyPrompt).plannedVariants, 4);
      assert.equal(plan(examples.videoPrompt).mode, "video");
      assert.equal(plan(examples.drawPrompt).sourceImagePolicy, "none");
    });
  }
});
