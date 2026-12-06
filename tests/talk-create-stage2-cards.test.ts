import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseAgentSlashCommand } from "../lib/agentCommandParser.ts";
import { deriveAgentGenerationPlan } from "../lib/agentGenerationPlanner.ts";
import { DEFAULT_AGENT_GENERATION_SETTINGS } from "../lib/agentSettings.ts";
import { buttons, development, image, ko, product, settings, type ConfirmDeps, type Entry, type QueueItem, type Turn } from "./_talkCreateUi.ts";

/**
 * "Talk to create", stage 2, inside the conversation: the queue has no surface
 * of its own, so what it knows is drawn where the user is reading. A reply sits under the request it answers, a request
 * being made has a progress card where its reply will be, one that waits says so and can be cancelled, a failure is a card
 * in the user's language with what to do, results are one large picture or a grid, and many pictures or a video are
 * confirmed before they are sent.
 */

const user = (id: string, createdAt: number, text = `request ${id}`): Turn => ({ id, role: "user", text, status: "complete", createdAt });
const reply = (id: string, createdAt: number, imageIds: string[] = []): Turn => ({ id, role: "assistant", text: `reply ${id}`, status: "complete", createdAt, imageIds });
const failed = (id: string, createdAt: number, text = "upstream said no [X]"): Turn => ({ id, role: "assistant", text, status: "error", createdAt });
const item = (id: string, status: string, createdAt: number, times: Partial<QueueItem> = {}): QueueItem => ({ id, status, createdAt, startedAt: null, finishedAt: null, ...times });
const kinds = (entries: Entry[]) => entries.map((entry) => entry.kind);
const of = <K extends Entry["kind"]>(entries: Entry[], kind: K) => entries.filter((entry): entry is Extract<Entry, { kind: K }> => entry.kind === kind);

describe("a reply sits under the request it answers", () => {
  it("when the second request was sent before the first was answered", () => {
    // The server stores turns as they are written: both requests, then both replies.
    const turns = [user("u1", 100), user("u2", 110), reply("a1", 150), reply("a2", 250)];
    const queue = [item("q1", "succeeded", 100, { startedAt: 101, finishedAt: 151 }), item("q2", "succeeded", 110, { startedAt: 152, finishedAt: 251 })];
    const entries = product.buildAgentThread(turns, queue);
    assert.deepEqual(entries.map((entry) => entry.key), ["u1", "run-a1", "u2", "run-a2"]);
  });

  it("keeps the stored order for a conversation the queue no longer lists", () => {
    const turns = [user("u1", 100), reply("a1", 150), user("u2", 200), reply("a2", 250)];
    assert.deepEqual(product.buildAgentThread(turns, []).map((entry) => entry.key), ["u1", "run-a1", "u2", "run-a2"]);
  });

  it("a reply keeps its key while it grows, so it is not drawn anew", () => {
    const queue = [item("q1", "running", 100, { startedAt: 101 })];
    const before = product.buildAgentThread([user("u1", 100), reply("a1", 120)], queue);
    const after = product.buildAgentThread([user("u1", 100), reply("a1", 120), reply("a2", 130)], queue);
    assert.equal(of(before, "reply")[0]!.key, of(after, "reply")[0]!.key);
    assert.equal(of(after, "reply")[0]!.turns.length, 2);
    assert.equal(of(before, "progress")[0]!.key, of(after, "progress")[0]!.key);
  });
});

describe("a request being made", () => {
  const turns = [user("u1", 100), user("u2", 110)];
  const queue = [item("q1", "running", 100, { startedAt: 101 }), item("q2", "queued", 110)];

  it("has the progress card where its reply will be, and the next request waits below it", () => {
    const entries = product.buildAgentThread(turns, queue);
    assert.deepEqual(kinds(entries), ["user", "progress", "user"]);
    assert.equal(of(entries, "progress")[0]!.itemId, "q1");
    assert.deepEqual(of(entries, "user").map((entry) => entry.note), [null, { kind: "waiting", itemId: "q2" }]);
  });

  it("the card stops the request, and the waiting request can be cancelled", () => {
    const html = product.thread(turns, queue, { status: "running", startedAt: null });
    assert.equal(buttons(html), 2);
    assert.match(html, new RegExp(`agent-progress-card[\\s\\S]*>${ko.agent.stopRun}<`));
    assert.match(html, new RegExp(`${ko.agent.waitingNote}[\\s\\S]*>${ko.common.cancel}<`));
    assert.doesNotMatch(html, /agent-run-status/, "no status row beside the composer");
  });

  it("a request alone in the queue is the one being made, not one that waits", () => {
    const entries = product.buildAgentThread([user("u1", 100)], [item("q1", "queued", 100)]);
    assert.deepEqual(kinds(entries), ["user", "progress"]);
    assert.equal(of(entries, "user")[0]!.note, null);
  });

  it("before the server has the request there is progress and nothing to stop", () => {
    const sending = product.buildAgentThread([{ id: "agent-local-user-1", role: "user", text: "draw" }], []);
    assert.deepEqual(kinds(sending), ["user", "progress"]);
    assert.equal(of(sending, "progress")[0]!.itemId, null);
    assert.equal(buttons(product.progressCard(null)), 0);
    // Sent while another request is being made: it waits, and cannot be cancelled until the server knows it.
    const behind = product.buildAgentThread([user("u1", 100), { id: "agent-local-user-2", role: "user", text: "more" }], [item("q1", "running", 100, { startedAt: 101 })]);
    assert.deepEqual(kinds(behind), ["user", "progress", "user"]);
    assert.deepEqual(of(behind, "user")[1]!.note, { kind: "waiting", itemId: null });
    assert.equal(buttons(product.message(of(behind, "user")[1]!.turn, { kind: "waiting", itemId: null })), 0);
  });

  it("says its stage and how long it has run", () => {
    assert.equal(product.progressStageKey(null), "agent.progressPlanning");
    assert.equal(product.progressStageKey({ status: "queued" }), "agent.progressQueued");
    assert.equal(product.progressStageKey({ status: "running" }), "agent.progressGenerating");
    assert.equal(product.progressStageKey({ status: "running", progressStage: "downloading" }), "agent.progressDownloading");
    assert.equal(product.formatElapsed(null, 5_000), null);
    assert.equal(product.formatElapsed(1_000, 42_000), "00:41");
    assert.equal(product.formatElapsed(1_000, 126_000), "02:05");
    assert.equal(product.formatElapsed(9_000, 1_000), "00:00", "a clock that is behind never shows a negative time");
    const card = product.progressCard({ status: "running", startedAt: 1, jobKind: "image", variantCount: 4 }, true);
    assert.match(card, /<time[^>]*aria-hidden="true"/, "the clock is not read aloud every second");
    assert.ok(card.includes(ko.agent.mediaKind.image));
  });
});

describe("a failed request", () => {
  const expired = item("q1", "failed", 100, { startedAt: 101, finishedAt: 159, errorCode: "AUTH_CHATGPT_EXPIRED", errorMessage: "token is expired" });

  it("is one card that can run it again while it is the latest request", () => {
    const entries = product.buildAgentThread([user("u1", 100), failed("e1", 160)], [expired]);
    assert.deepEqual(kinds(entries), ["user", "failure"]);
    assert.deepEqual(of(entries, "failure").map((entry) => [entry.item?.id, entry.retryItemId]), [["q1", "q1"]]);
    const later = product.buildAgentThread([user("u1", 100), failed("e1", 160), user("u2", 200), reply("a2", 220)],
      [expired, item("q2", "succeeded", 200, { startedAt: 201, finishedAt: 221 })]);
    assert.equal(of(later, "failure")[0]!.retryItemId, null, "an older failure is a record, not something to run from far up the page");
  });

  it("still has its card when the server wrote no turn for the failure", () => {
    const entries = product.buildAgentThread([user("u1", 100)], [item("q1", "failed", 100, { errorCode: "server_restart" })]);
    assert.deepEqual(kinds(entries), ["user", "failure"]);
    assert.equal(of(entries, "failure")[0]!.retryItemId, "q1");
  });

  it("after it was run again and answered, the earlier failure does not label the reply", () => {
    const turns = [user("u1", 100), failed("e1", 160), reply("a1", 300)];
    const entries = product.buildAgentThread(turns, [item("q1", "succeeded", 100, { startedAt: 250, finishedAt: 301 })]);
    assert.deepEqual(kinds(entries), ["user", "failure", "reply"]);
    assert.deepEqual(of(entries, "failure").map((entry) => [entry.item, entry.retryItemId]), [[null, null]]);
    const html = product.thread(turns, [item("q1", "succeeded", 100, { startedAt: 250, finishedAt: 301 })]);
    assert.ok(html.includes(`>${ko.agent.assistant}<`));
    assert.ok(!html.includes(`>${ko.agent.errorRole}<`));
    assert.equal(buttons(html), 0, "nothing is left to retry");
  });

  it("a request that could not be sent shows as a failure, with no progress left", () => {
    const entries = product.buildAgentThread([{ id: "agent-local-user-1", role: "user", text: "draw" }, { id: "agent-local-error-2", role: "assistant", text: "offline", status: "error" }], []);
    assert.deepEqual(kinds(entries), ["user", "failure"]);
  });

  it("reads in the user's language, with the server's words folded away", () => {
    const html = product.failureCard(expired, "token is expired [AUTH_CHATGPT_EXPIRED]", true);
    assert.ok(html.includes(ko.errorCard.accountExpired.title));
    assert.ok(html.includes(ko.errorCard.accountExpired.body));
    const details = html.match(/<details[\s\S]*<\/details>/)?.[0] ?? "";
    assert.ok(details.includes("token is expired [AUTH_CHATGPT_EXPIRED]"));
    assert.ok(!html.replace(details, "").includes("AUTH_CHATGPT_EXPIRED"), "the code is only inside the fold");
    assert.doesNotMatch(details, /<details[^>]*open/);
  });

  it("offers a retry and, when the account is the cause, the way to the account", () => {
    const account = product.failureCard(expired, "", true);
    assert.equal(buttons(account), 2);
    assert.ok(account.includes(`>${ko.agent.retryQueue}<`));
    assert.ok(account.includes(`>${ko.errorCard.accountExpired.cta}<`), "the create screen's own words for it");
    const plain = product.failureCard(item("q2", "failed", 1, { errorCode: "AGENT_QUEUE_FAILED", errorMessage: "boom" }), "boom", true);
    assert.equal(buttons(plain), 1);
    assert.ok(plain.includes(ko.agent.failure.title));
    const refused = product.failureCard(item("q3", "failed", 1, { errorCode: "MODERATION_REFUSED", errorMessage: "moderation refused" }), "", true);
    assert.equal(buttons(refused), 0, "sending the same words again cannot help");
    assert.equal(buttons(product.failureCard(expired, "", false)), 0, "an older failure offers nothing");
  });

  it("names the app's own endings instead of calling them unknown", () => {
    const key = (code: string) => product.agentFailureCopy(item("q", "failed", 1, { errorCode: code, errorMessage: code }), (k) => k);
    assert.equal(key("timeout").title, "agent.failure.timeoutTitle");
    assert.equal(key("server_restart").title, "agent.failure.restartTitle");
    assert.deepEqual(product.agentFailureCopy(null, (k) => k), { title: "agent.failure.title", body: "agent.failure.body", accountAction: null, canRetry: true });
    assert.deepEqual(key("AUTH_CHATGPT_REQUIRED"), {
      title: "errorCard.accountLoginRequired.title", body: "errorCard.accountLoginRequired.body", accountAction: "errorCard.accountLoginRequired.cta", canRetry: true,
    });
  });
});

describe("a stopped request", () => {
  it("says so on the request and can be run again while it is the latest", () => {
    const entries = product.buildAgentThread([user("u1", 100)], [item("q1", "canceled", 100, { startedAt: 101, finishedAt: 120 })]);
    assert.deepEqual(kinds(entries), ["user"]);
    assert.deepEqual(of(entries, "user")[0]!.note, { kind: "stopped", retryItemId: "q1" });
    const html = product.message(user("u1", 100), { kind: "stopped", retryItemId: "q1" });
    assert.equal(buttons(html), 1);
    assert.ok(html.includes(ko.agent.stoppedNote));
    assert.equal(buttons(product.message(user("u1", 100), { kind: "stopped", retryItemId: null })), 0);
  });
});

describe("the results of a turn", () => {
  const pictures = [image("i1", 1), image("i2", 2), image("i3", 3)];

  it("one result is shown large, as the picture itself", () => {
    assert.equal(product.resultCardLayout(1), "single");
    const html = product.resultCard([{ ...pictures[0]!, thumbUrl: "/generated/thumbs/i1.webp" } as never]);
    assert.match(html, /agent-result-card--single/);
    assert.match(html, /<img[^>]*src="\/generated\/i1\.png"/);
    assert.equal(buttons(html), 1);
  });

  it("several share a grid, and pressing one only looks at it", () => {
    assert.equal(product.resultCardLayout(2), "grid");
    assert.equal(product.resultCardLayout(8), "grid");
    const html = product.resultCard(pictures, { viewedImageId: "i2", editTargetId: "i3" });
    assert.match(html, /agent-result-card--grid/);
    const thumbs = html.match(/<button[^>]*>/g) ?? [];
    assert.equal(thumbs.length, 3);
    assert.match(thumbs[1]!, /is-selected/);
    assert.match(thumbs[2]!, /is-edit-target/, "the picture being edited is marked where it was made");
    assert.doesNotMatch(thumbs[1]!, /is-edit-target/);
    for (const thumb of thumbs) assert.ok(thumb.includes(ko.agent.mediaView));
  });

  it("a reply with results draws them under its words, and a reply without draws no card", () => {
    const turns = [user("u1", 100), reply("a1", 150, ["i1", "i2"]), user("u2", 200), reply("a2", 250)];
    const html = product.thread(turns, [], null, pictures);
    assert.equal(html.match(/agent-result-card /g)?.length, 1);
  });
});

describe("what can be done with a result", () => {
  const picture = image("i1", 1);

  it("is the dictionary's agent row: edit and new workflow, save, and more with the library, the variation and the trash", () => {
    const html = product.stage(picture, [picture], null);
    const row = html.match(/<div class="agent-result-actions" role="group"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? "";
    const labels = [...row.matchAll(/<button\b([^>]*)>([^<]*)</g)].map((match) => /aria-label="([^"]*)"/.exec(match[1]!)?.[1] ?? match[2]);
    assert.deepEqual(labels, [ko.result.action.edit, ko.result.action.toWorkflowNew, ko.result.action.save, ko.result.more]);
    assert.match(row, /data-items="showInLibrary,vary,trash"/);
    // The words are the dictionary's, so every other screen calls the same things by the same names.
    for (const old of [ko.result.delete]) assert.ok(!html.includes(`>${old}<`), old);
  });

  it("offers no photo editor and no workflow for a video, and says why", () => {
    const clip = { ...image("v1", 2), filename: "v1.mp4", url: "/generated/v1.mp4" };
    const html = product.stage(clip, [clip], null);
    assert.match(html, new RegExp(`<button[^>]*--edit"[^>]*disabled=""[^>]*title="${ko.result.unavailable.notImage}"`));
    assert.match(html, new RegExp(`<button[^>]*--toWorkflowNew"[^>]*disabled=""[^>]*title="${ko.result.unavailable.notImage}"`));
    assert.ok(html.includes(`>${ko.result.action.save}<`));
  });

  it("acts on the library's own record of the result when it has one", () => {
    const stored = { filename: "i1.png", prompt: "the full record" };
    assert.equal(product.libraryItemOf(picture, [{ filename: "other.png" }, stored]), stored);
    const made = product.libraryItemOf(picture, []);
    assert.equal(made.filename, "i1.png");
    assert.equal(made.kind, "agent");
  });
});

describe("before a request is sent", () => {
  const auto = settings({ maxAutoVariants: 24 });
  const eight = "고양이 사진 8장 만들어줘";

  it("five pictures or more are confirmed, four are not", () => {
    assert.equal(product.CONFIRM_FROM_COUNT, 5);
    assert.deepEqual(product.sendCheckFor(eight, auto, false), { kind: "many", count: 8 });
    assert.deepEqual(product.sendCheckFor("고양이 사진 5장 만들어줘", auto, false), { kind: "many", count: 5 });
    assert.deepEqual(product.sendCheckFor("고양이 사진 4장 만들어줘", auto, false), { kind: "none" });
    assert.deepEqual(product.sendCheckFor("비 오는 골목의 고양이 그려줘", auto, false), { kind: "none" });
  });

  it("asks about the count that was asked for, in a conversation that starts now too", () => {
    // The automatic maximum of a new conversation is 4. Asked after that cut, "8 pictures" was never confirmed and became 4 without a word.
    assert.equal(product.requestedCountOf(eight, settings()), 8);
    assert.deepEqual(product.sendCheckFor(eight, settings(), false), { kind: "many", count: 8 });
    assert.deepEqual(product.sendCheckFor("고양이", settings({ generationStrategy: "manual", variants: 8 }), false), { kind: "many", count: 8 });
    assert.deepEqual(product.sendCheckFor(eight, settings({ generationStrategy: "manual", variants: 2 }), false), { kind: "none" }, "a fixed count is the count");
  });

  it("the pictures the user agreed to are allowed for that one request", () => {
    const agreed = product.requestOptionsOf(settings(), { kind: "many", count: 8 });
    assert.equal(agreed.maxAutoVariants, 8);
    assert.equal("maxAutoVariants" in product.requestOptionsOf(settings(), { kind: "none" }), false, "nothing to raise: the conversation's own maximum stands");
    const fixed = product.requestOptionsOf(settings({ generationStrategy: "manual", variants: 8 }), { kind: "many", count: 8 });
    assert.equal("maxAutoVariants" in fixed, false, "a fixed count is not held to the automatic maximum");
  });

  it("a request carries the settings the screen shows and leaves the rest to the server", () => {
    const sent = product.requestOptionsOf(settings({ quality: "high", maxAutoVariants: 24, parallelism: 12 }), { kind: "none" });
    assert.deepEqual(Object.keys(sent).sort(), ["generationStrategy", "model", "provider", "quality", "size", "variants", "webSearchEnabled"]);
    assert.equal(sent.quality, "high");
  });

  it("a video is always confirmed, and is not sent without the Grok account", () => {
    const clip = ko.agent.firstRun.videoPrompt;
    assert.deepEqual(product.sendCheckFor(clip, settings(), false), { kind: "video" });
    assert.deepEqual(product.sendCheckFor(clip, settings(), true), { kind: "videoAccount" });
    assert.deepEqual(product.sendCheckFor("유튜브 영상 제작용 썸네일 만들어줘", settings(), true), { kind: "none" }, "a still that is for a video is a still");
  });

  it("a fixed count does not turn a question into pictures", () => {
    const four = settings({ generationStrategy: "manual", variants: 4 });
    assert.equal(product.requestSettingsOf("왜 실패했어?", four).generationStrategy, "auto", "sent the automatic way, the planner answers it");
    assert.equal(product.requestSettingsOf("영상도 만들 수 있어？ ", four).generationStrategy, "auto");
    assert.equal(product.requestSettingsOf("비 오는 골목의 고양이 그려줘", four), four, "a request keeps the fixed count");
    const automatic = settings();
    assert.equal(product.requestSettingsOf("왜 실패했어?", automatic), automatic);
  });
});

describe("a typed command is read as the server reads it", () => {
  const auto = settings({ maxAutoVariants: 24 });
  const clip = ko.agent.firstRun.videoPrompt;
  // What the server plans for the same words: the screen's check must not be more lenient than that.
  const planned = (text: string) => {
    const command = parseAgentSlashCommand(text);
    return deriveAgentGenerationPlan({ prompt: command ? command.prompt : text, settings: { ...DEFAULT_AGENT_GENERATION_SETTINGS, maxAutoVariants: 24 }, command });
  };

  it("a count typed after /variants or /generate is confirmed like any other", () => {
    assert.deepEqual(product.sendCheckFor("/variants 8 고양이", auto, false), { kind: "many", count: 8 });
    assert.equal(planned("/variants 8 고양이").plannedVariants, 8);
    assert.deepEqual(product.sendCheckFor("/g 5 고양이", auto, false), { kind: "many", count: 5 });
    assert.deepEqual(product.sendCheckFor("/variants 2 고양이", auto, false), { kind: "none" });
    assert.deepEqual(product.sendCheckFor("/variants 고양이", auto, false), { kind: "none" }, "no number: the server makes three");
    assert.equal(planned("/variants 고양이").plannedVariants, 3);
  });

  it("a video behind a command is still a video", () => {
    for (const text of [`/v 1 ${clip}`, `/p 2 ${clip}`]) {
      assert.equal(planned(text).mode, "video", text);
      assert.deepEqual(product.sendCheckFor(text, auto, false), { kind: "video" }, text);
      assert.deepEqual(product.sendCheckFor(text, auto, true), { kind: "videoAccount" }, text);
    }
  });

  it("the sentence after a command that does not set the count is read for its count", () => {
    const text = "/p 2 고양이 사진 10장 만들어줘";
    assert.equal(planned(text).plannedVariants, 10);
    assert.deepEqual(product.sendCheckFor(text, auto, false), { kind: "many", count: 10 });
  });

  it("a word after a slash that is not a command is an ordinary request", () => {
    const text = "/cat make 12 image variants";
    assert.equal(parseAgentSlashCommand(text), null);
    assert.equal(planned(text).plannedVariants, 12);
    assert.deepEqual(product.sendCheckFor(text, auto, false), { kind: "many", count: 12 });
  });

  it("a question and the help make nothing, so there is nothing to confirm", () => {
    assert.equal(planned(`/question ${clip}`).mode, "question");
    assert.deepEqual(product.sendCheckFor(`/question ${clip}`, auto, true), { kind: "none" });
    assert.deepEqual(product.sendCheckFor("/help", auto, false), { kind: "none" });
  });
});

describe("the confirmation stands between the request and the queue", () => {
  const asking = (answer: boolean) => {
    const asked: string[] = [];
    let opened = 0;
    const deps: ConfirmDeps = { ask: async (model) => { asked.push(`${model.kind}:${model.subject}`); return answer; }, openAccounts: () => { opened += 1; } };
    return { deps, asked, opened: () => opened };
  };

  it("a request that needs no confirming goes out without a question", async () => {
    const { deps, asked } = asking(false);
    assert.equal(await product.confirmAgentSend({ kind: "none" }, deps), true);
    assert.deepEqual(asked, []);
  });

  it("many pictures and a video go out only on a yes", async () => {
    for (const check of [{ kind: "many", count: 8 }, { kind: "video" }] as const) {
      const yes = asking(true), no = asking(false);
      assert.equal(await product.confirmAgentSend(check, yes.deps), true, check.kind);
      assert.equal(await product.confirmAgentSend(check, no.deps), false, check.kind);
      assert.equal(yes.asked.length, 1);
      assert.equal(no.asked.length, 1);
      assert.equal(yes.opened() + no.opened(), 0);
    }
    const many = asking(true);
    await product.confirmAgentSend({ kind: "many", count: 8 }, many.deps);
    assert.deepEqual(many.asked, ["confirmManyImages:8"], "the dialog names the count");
  });

  it("a video without the Grok account never goes out: a yes opens the account settings", async () => {
    const yes = asking(true), no = asking(false);
    assert.equal(await product.confirmAgentSend({ kind: "videoAccount" }, yes.deps), false);
    assert.equal(yes.opened(), 1);
    assert.equal(await product.confirmAgentSend({ kind: "videoAccount" }, no.deps), false);
    assert.equal(no.opened(), 0);
    assert.deepEqual(yes.asked, ["connectForVideo:"]);
  });
});

describe("tool calls", () => {
  const toolTurn: Turn = { id: "t1", role: "tool", text: "imggen2.generate_image", status: "complete", createdAt: 120 };

  it("are drawn in a development build only, inside the reply they belong to", () => {
    const turns = [user("u1", 100), toolTurn, reply("a1", 150)];
    assert.doesNotMatch(product.thread(turns, []), /agent-message--tool/);
    assert.match(development.thread(turns, []), /agent-message--tool/);
    assert.deepEqual(kinds(product.buildAgentThread(turns, [])), ["user", "reply"]);
  });
});
