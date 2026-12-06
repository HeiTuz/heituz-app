import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buttons, chatgptGone, connected, grokGone, image, ko, product } from "./_talkCreateUi.ts";

/**
 * "Talk to create", stage 2, the frame: what the screen shows. One header row, count chips beside the composer, four
 * settings, a strip and a locked composer while the account is gone, a result area where looking at a result does not
 * change what the assistant edits, and no queue surface. The decisions behind it are in talk-create-stage2.test.ts.
 */

describe("conversation header", () => {
  it("is the conversation list (carrying the title), a new conversation and the settings", () => {
    const html = product.header("Harbour at dusk");
    assert.equal(buttons(html), 3);
    assert.match(html, /<button[^>]*aria-haspopup="dialog"[^>]*>[\s\S]*?<strong>Harbour at dusk<\/strong><\/button>/, "the list button shows the title");
    assert.equal(html.match(/Harbour at dusk<\/strong>/g)?.length, 1, "the title is on screen once");
    assert.ok(html.includes(`aria-label="${ko.agent.newSession}"`));
    assert.ok(html.includes(`aria-label="${ko.agent.openSettings}"`));
    assert.doesNotMatch(html, /<select/, "no model or reasoning drop-down");
  });

  it("offers no newer conversation than the one that has not been started", () => {
    const fresh = product.header(ko.agent.newSession, true);
    assert.match(fresh, new RegExp(`<button[^>]*disabled=""[^>]*aria-label="${ko.agent.newSession}"`));
    assert.doesNotMatch(product.header("Harbour"), /disabled=""/);
  });
});

describe("count chips", () => {
  it("offer the assistant's own count, 1, 2 and 4", () => {
    assert.deepEqual([...product.AGENT_COUNT_CHOICES], ["auto", 1, 2, 4]);
    const html = product.composer({ generationStrategy: "auto", variants: 1 });
    const chips = html.match(/<div class="agent-count-chips"[\s\S]*?<\/div>/)?.[0] ?? "";
    assert.equal(buttons(chips), 4);
    assert.equal(chips.match(/aria-pressed="true"/g)?.length, 1);
    assert.match(chips, new RegExp(`aria-pressed="true"[^>]*>${ko.agent.countAuto}<`));
  });

  it("are sent as the settings the server already reads: the automatic plan, or a fixed number of variants", () => {
    assert.deepEqual(product.settingsPatchForCount("auto"), { generationStrategy: "auto" });
    assert.deepEqual(product.settingsPatchForCount(4), { generationStrategy: "manual", variants: 4 });
    assert.equal(product.countChoiceOf({ generationStrategy: "auto", variants: 4 }), "auto", "a number left over from a fixed plan does not show while the plan is automatic");
    assert.equal(product.countChoiceOf({ generationStrategy: "manual", variants: 2 }), 2);
  });

  it("keep a count fixed before the chips existed on screen as one more chip", () => {
    assert.deepEqual([...product.countChoicesFor({ generationStrategy: "manual", variants: 8 })], ["auto", 1, 2, 4, 8]);
    assert.deepEqual([...product.countChoicesFor({ generationStrategy: "manual", variants: 4 })], ["auto", 1, 2, 4]);
    const chips = product.composer({ generationStrategy: "manual", variants: 8 }).match(/<div class="agent-count-chips"[\s\S]*?<\/div>/)?.[0] ?? "";
    assert.match(chips, /aria-pressed="true"[^>]*>8</);
  });

  it("the composer has no web-search button: that is a setting now", () => {
    assert.ok(!product.composer({ generationStrategy: "auto", variants: 1 }).includes(ko.agent.webSearch));
  });
});

describe("settings", () => {
  it("are four labelled choices, and a line about video", () => {
    const html = product.fields({});
    for (const label of [ko.agent.settingsAccount, ko.agent.quality, ko.agent.size, ko.agent.webSearch]) assert.ok(html.includes(label), label);
    assert.ok(html.includes(ko.agent.videoUsesGrok));
    assert.equal(html.match(/<select/g)?.length, 4, "account, model (folded), quality, ratio");
    assert.match(html, /<details class="agent-settings__advanced"><summary>/, "the model sits in a folded group");
    assert.doesNotMatch(html, /<details[^>]*open/);
  });

  it("name the account by product and the quality in the reader's words", () => {
    const html = product.fields({});
    const options = (value: string) => [...html.matchAll(new RegExp(`<option value="${value}"[^>]*>([^<]*)</option>`, "g"))].map((match) => match[1]);
    assert.deepEqual(options("chatgpt"), ["ChatGPT"]);
    assert.deepEqual(options("grok"), ["Grok"]);
    for (const value of ["low", "medium", "high"]) assert.deepEqual(options(value), [ko.quality[`${value}Label`]], value);
  });

  it("an account is the lane its models run on", () => {
    assert.equal(product.agentAccountOf("grok"), "grok");
    for (const provider of ["oauth", "api", "agy", undefined]) assert.equal(product.agentAccountOf(provider), "chatgpt");
    assert.ok(product.agentModelsOf("chatgpt").length > 0);
    assert.ok(product.agentModelsOf("chatgpt").every((model) => model.provider === "oauth"));
    assert.ok(product.agentModelsOf("grok").every((model) => model.provider === "grok"));
  });

  it("picking the other account picks its first model; picking the same one changes nothing", () => {
    const grok = product.agentModelsOf("grok")[0]!;
    assert.deepEqual(product.accountPatch("grok", { provider: "oauth" }), { provider: "grok", model: grok.value });
    assert.deepEqual(product.accountPatch("chatgpt", { provider: "oauth" }), {});
    assert.deepEqual(product.accountPatch("chatgpt", { provider: "api" }), {}, "a lane shown as ChatGPT is not moved by picking ChatGPT");
    assert.deepEqual(product.modelPatch(grok.value), { provider: "grok", model: grok.value });
    assert.deepEqual(product.modelPatch("no-such-model"), {});
  });

  it("Grok's web search shows on and cannot be switched; ChatGPT keeps what was stored", () => {
    for (const webSearchEnabled of [false, true]) {
      assert.equal(product.webSearchOn({ provider: "grok", webSearchEnabled }), true);
      assert.equal(product.webSearchOn({ provider: "oauth", webSearchEnabled }), webSearchEnabled);
      // The switch is an astryx <input type="checkbox" role="switch">: on is `checked`, locked is aria-disabled (not the disabled attribute).
      const grok = product.fields({ provider: "grok", webSearchEnabled }).match(/<input[^>]*role="switch"[^>]*>/)?.[0] ?? "";
      assert.match(grok, /\schecked=""/);
      assert.match(grok, /aria-disabled="true"/);
      const chatgpt = product.fields({ provider: "oauth", webSearchEnabled }).match(/<input[^>]*role="switch"[^>]*>/)?.[0] ?? "";
      assert.equal(/\schecked=""/.test(chatgpt), webSearchEnabled);
      assert.doesNotMatch(chatgpt, /aria-disabled="true"/);
    }
    const locked = product.fields({ provider: "grok" });
    assert.ok(locked.includes(ko.agent.grokSearchAlwaysOn), "the locked switch says why");
    // The reason is tied to the switch, so it is read with it and not as a paragraph somewhere else on the sheet.
    const reasonId = locked.match(/<input[^>]*role="switch"[^>]*>/)?.[0].match(/aria-describedby="([^"]+)"/)?.[1];
    assert.ok(reasonId, "the locked switch names its reason");
    assert.ok(locked.includes(`<p id="${reasonId}"`) && locked.slice(locked.indexOf(`<p id="${reasonId}"`)).includes(ko.agent.grokSearchAlwaysOn));
    const open = product.fields({ provider: "oauth" });
    assert.ok(!open.includes(ko.agent.grokSearchAlwaysOn));
    assert.doesNotMatch(open.match(/<input[^>]*role="switch"[^>]*>/)?.[0] ?? "", /aria-describedby/);
  });

  it("the ratio list never drops the size a conversation already sends", () => {
    assert.deepEqual(product.ratioItemsFor("1024x1024").map((item) => item.label), ["1:1", "3:2", "2:3", "4:5"]);
    const stored = product.ratioItemsFor("2048x2048");
    assert.equal(stored.length, 5);
    assert.equal(stored[4]!.value, "2048x2048");
    assert.match(product.fields({ size: "2048x2048" }), /<option value="2048x2048" selected=""/);
  });
});

describe("no account", () => {
  it("is only a clear answer for the conversation's own account", () => {
    assert.equal(product.agentAccountMissing("oauth", chatgptGone.oauth, chatgptGone.grok), true, "a connected Grok does not cover for ChatGPT");
    assert.equal(product.agentAccountMissing("grok", chatgptGone.oauth, chatgptGone.grok), false);
    assert.equal(product.agentAccountMissing("grok", grokGone.oauth, grokGone.grok), true);
    assert.equal(product.agentAccountMissing("oauth", null, null), false, "an unanswered server is not a missing account");
    assert.equal(product.agentAccountMissing("oauth", { status: "starting" }, null), false);
    assert.equal(product.videoAccountMissing(grokGone.oauth, grokGone.grok), true);
    assert.equal(product.videoAccountMissing(connected.oauth, connected.grok), false);
  });

  it("puts a strip under the header and the way to connect where the composer was", () => {
    const html = product.chat(chatgptGone);
    assert.match(html, /<\/header><p class="agent-account-banner" role="status">[^<]*ChatGPT/);
    assert.doesNotMatch(html, /<textarea/);
    const locked = html.match(/<div class="agent-composer agent-composer--locked"[\s\S]*?<\/div>/)?.[0] ?? "";
    assert.ok(locked.includes("ChatGPT"));
    assert.equal(buttons(locked), 1);
    assert.ok(locked.includes(ko.agent.connectAction));
    const examples = html.match(/<ul class="agent-first-run__examples"[\s\S]*?<\/ul>/)?.[0] ?? "";
    assert.equal(examples.match(/<button type="button" disabled=""/g)?.length, 4, "an example would fill a composer that is not there");
  });

  it("names the Grok account when the conversation runs on Grok", () => {
    const html = product.chat(grokGone, "grok");
    assert.match(html, /class="agent-account-banner"[^>]*>[^<]*Grok/);
    assert.match(html, /agent-composer--locked[\s\S]*?Grok/);
  });

  it("shows neither while the account is connected or not yet known, and no 'ready' badge either", () => {
    for (const accounts of [connected, { oauth: null, grok: null }]) {
      const html = product.chat(accounts);
      assert.doesNotMatch(html, /agent-account-banner|agent-composer--locked|agent-status/);
      assert.match(html, /<textarea/);
    }
  });
});

describe("result area", () => {
  const first = image("i1", 1);
  const second = image("i2", 2);

  it("says what will appear, and that it is saved, before there is a result", () => {
    const html = product.stage(null, [], null);
    assert.ok(html.includes(ko.agent.resultEmpty));
    assert.ok(html.includes(ko.agent.firstRun.savedNote));
    assert.equal(buttons(html), 0);
    assert.doesNotMatch(html, /agent-stage__filmstrip|agent-result-actions/);
  });

  it("shows the result with the request that made it", () => {
    const html = product.stage(second, [first, second], "i2");
    assert.match(html, /<p class="agent-stage__caption">request i2<\/p>/);
    assert.match(html, /<img[^>]*src="\/generated\/i2\.png"/);
    assert.doesNotMatch(html, /<header/, "beside the conversation it needs no header of its own");
  });

  it("looking at an earlier result leaves the edited picture where it was; 'edit this picture' is how it changes", () => {
    const looking = product.stage(first, [first, second], "i2");
    const editButton = (html: string) => html.match(/<button[^>]*class="agent-edit-target"[^>]*>[^<]*<\/button>/)?.[0] ?? "";
    assert.ok(editButton(looking).includes(ko.agent.editThis));
    assert.doesNotMatch(editButton(looking), /disabled/);
    const strip = looking.match(/<div class="agent-stage__filmstrip"[\s\S]*$/)?.[0] ?? "";
    const thumbs = strip.match(/<button[^>]*>/g) ?? [];
    assert.equal(thumbs.length, 2);
    assert.match(thumbs[0]!, /is-selected/);
    assert.match(thumbs[0]!, /aria-current="true"/);
    assert.doesNotMatch(thumbs[0]!, /is-edit-target/);
    assert.match(thumbs[1]!, /is-edit-target/, "the edited picture keeps its mark while another is looked at");
    assert.doesNotMatch(thumbs[1]!, /aria-current/);
    const editing = product.stage(second, [first, second], "i2");
    assert.match(editButton(editing), /disabled=""/);
    assert.ok(editButton(editing).includes(ko.agent.editingThis));
  });

  it("a thumbnail is named as a look, and says when it is the picture being edited", () => {
    const plain = product.thumb(first, {});
    assert.ok(plain.includes(`aria-label="${ko.agent.mediaView}: request i1"`));
    assert.ok(product.thumb(first, { editTarget: true }).includes(`(${ko.agent.currentImage})`));
  });

  it("follows the edited picture, then the newest result, until the user looks at another", () => {
    assert.equal(product.viewedImageOf(null, null, [first, second])?.id, "i2", "the newest result");
    assert.equal(product.viewedImageOf(null, "i1", [first, second])?.id, "i1", "the picture being edited");
    assert.equal(product.viewedImageOf("i1", "i2", [first, second])?.id, "i1", "the one the user is looking at");
    assert.equal(product.viewedImageOf("gone", "i2", [first, second])?.id, "i2", "a look at a picture of another conversation is not kept");
    assert.equal(product.viewedImageOf("i1", null, []), null);
  });

  it("opens as a viewer with its own close button where there is no room beside the conversation", () => {
    assert.match(product.stage(first, [first], "i1", true), /<header class="agent-stage__header"><button/);
  });
});

describe("conversation list rows", () => {
  it("keep rename and delete behind one menu button", () => {
    const html = product.sessions("s1");
    assert.equal(buttons(html), 2, "the row itself and its menu button");
    assert.match(html, /<button[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"/);
    assert.ok(!html.includes(`>${ko.agent.renameSession}<`), "the menu is closed until asked for");
    assert.match(html, /agent-session-row is-active/);
    assert.doesNotMatch(product.sessions(null), /is-active/, "no row is current while a new conversation is on screen");
  });
});

describe("the request being worked on", () => {
  it("is the running one before the ones that wait", () => {
    const item = (id: string, status: string, createdAt: number) => ({ id, status, createdAt, startedAt: status === "running" ? createdAt : null });
    assert.equal(product.findActiveQueueItem([item("q1", "queued", 1), item("q2", "running", 2), item("q3", "failed", 0)])?.id, "q2");
    assert.equal(product.findActiveQueueItem([item("q1", "queued", 5), item("q0", "queued", 1)])?.id, "q0");
    assert.equal(product.findActiveQueueItem([item("q3", "failed", 0), item("q4", "succeeded", 1)]), null);
  });
});
