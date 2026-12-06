import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { product, type Drafts, type Turn } from "./_talkCreateUi.ts";

/**
 * "Talk to create", stage 2, the flows around the frame: what happens to the
 * words when a request does not go out, where the screen comes back to after the account settings, when the server is
 * asked again, and where the focus goes when what it stood on leaves the screen.
 */

describe("the composer's words", () => {
  it("the photo example's sentence goes to the conversation its photo created", () => {
    // Nothing was on the server when the card was pressed; the photo created "s-new", and the sentence arrives after that.
    const afterPhoto = product.adoptNewConversationDraft(new Map([[null, ""]]), "s-new");
    const filled = product.withDraftAppended(afterPhoto, "s-new", "change the background to a beach");
    assert.equal(product.draftOf(filled, "s-new"), "change the background to a beach");
    assert.equal(product.draftOf(filled, null), "", "the next new conversation does not open with it");
  });

  it("what was typed while the photo was on its way is kept, once", () => {
    const typed: Drafts = new Map([[null, "and make it night"]]);
    const filled = product.withDraftAppended(product.adoptNewConversationDraft(typed, "s-new"), "s-new", "change the background");
    assert.equal(product.draftOf(filled, "s-new"), "and make it night\n\nchange the background");
    assert.equal(product.draftOf(filled, null), "");
  });

  it("a request that did not go out comes back to its own conversation, ahead of what was typed since", () => {
    const drafts: Drafts = new Map([["s1", "next idea"], ["s2", "elsewhere"]]);
    const back = product.withDraftGivenBack(drafts, "s1", "a red fox");
    assert.equal(product.draftOf(back, "s1"), "a red fox\n\nnext idea");
    assert.equal(product.draftOf(back, "s2"), "elsewhere");
    assert.equal(product.draftOf(product.withDraftGivenBack(new Map(), null, "a red fox"), null), "a red fox");
  });
});

describe("a request that never reached the server", () => {
  const turn = (id: string, role: string): Turn => ({ id, role, text: id });

  it("leaves nothing in the conversation: no words pinned to its end, no failure without a way on", () => {
    const current = { turnsBySession: { s1: [turn("u-server", "user"), turn("agent-local-user-1", "user"), turn("agent-local-pending-2", "assistant")], s2: [turn("other", "user")] } };
    const next = product.withoutTurns(current, "s1", ["agent-local-user-1", "agent-local-pending-2"]);
    assert.deepEqual(next.turnsBySession.s1!.map((item) => item.id), ["u-server"]);
    assert.equal(next.turnsBySession.s2, current.turnsBySession.s2);
    // The next request is then the latest one again, so a failure the server reports for it keeps its buttons.
    const failed = { id: "q2", status: "failed", createdAt: 200, startedAt: 201, finishedAt: 260, errorCode: "RATE_LIMITED" };
    const thread = product.buildAgentThread([{ ...turn("u2", "user"), createdAt: 199 }], [failed]);
    const card = thread.find((entry) => entry.kind === "failure");
    assert.equal(card?.kind === "failure" ? card.retryItemId : null, "q2");
  });

  it("is a no-op for a conversation that is not loaded", () => {
    const current = { turnsBySession: {} as Record<string, Turn[]> };
    assert.equal(product.withoutTurns(current, "gone", ["x"]), current);
  });
});

describe("asking the server again", () => {
  const ready = { runtimeStatus: "ready", bootFailed: false };

  it("follows the conversation on screen, faster while it has work", () => {
    const idle = product.pollIntervalOf({ conversationOpen: true, busy: false, ...ready });
    const busy = product.pollIntervalOf({ conversationOpen: true, busy: true, ...ready });
    assert.ok(idle !== null && busy !== null && busy < idle);
  });

  it("the first screen of a new conversation has nothing to follow", () => {
    assert.equal(product.pollIntervalOf({ conversationOpen: false, busy: false, ...ready }), null);
  });

  it("but once the server stopped answering it is asked until it answers, or sending would stay blocked there", () => {
    assert.notEqual(product.pollIntervalOf({ conversationOpen: false, busy: false, runtimeStatus: "reconnecting", bootFailed: false }), null);
    assert.equal(product.pollIntervalOf({ conversationOpen: false, busy: false, runtimeStatus: "reconnecting", bootFailed: true }), null, "a failed first load has its own 'try again'");
  });
});

describe("coming back to the screen", () => {
  it("opens the conversation the user left, by id", () => {
    assert.deepEqual(product.bootTargetOf(product.viewOf("s7")), { preferredId: "s7", keepNewConversation: false });
  });

  it("stays on a new conversation the user was on, although the server names its newest", () => {
    assert.deepEqual(product.bootTargetOf(product.viewOf(null)), { preferredId: null, keepNewConversation: true });
  });

  it("the first time, the server's choice stands", () => {
    assert.deepEqual(product.bootTargetOf(null), { preferredId: null, keepNewConversation: false });
  });
});

describe("the viewer", () => {
  it("is done when there is no result left to show, so the next result does not bring it back", () => {
    assert.equal(product.viewerMayStayOpen("single-pane", true), true);
    assert.equal(product.viewerMayStayOpen("single-pane", false), false);
  });

  it("is done once the window has room for the result area", () => {
    assert.equal(product.viewerMayStayOpen("two-pane", true), false);
  });
});

describe("the conversation list", () => {
  it("gives the focus to a neighbouring row when the row that had it is deleted", () => {
    assert.equal(product.rowAfterRemoval(["a", "b", "c"], "b", ["a", "c"]), "c", "the row that took its place");
    assert.equal(product.rowAfterRemoval(["a", "b", "c"], "c", ["a", "b"]), "b", "the last row: the one before");
    assert.equal(product.rowAfterRemoval(["a"], "a", []), null, "none left: the list itself");
    assert.equal(product.rowAfterRemoval(["a", "b"], "b", ["a", "b"]), null, "it is still there");
  });
});
