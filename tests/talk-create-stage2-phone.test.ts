import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";
import { buttons, image, ko, product, type Turn } from "./_talkCreateUi.ts";

/**
 * "Talk to create", stage 2, the phone and the narrow window: what the screen shows where it has no result area beside
 * the conversation. A result carries its buttons under it, a pressed result opens in a viewer that is leafed through, and
 * the phone rules follow the one width the app's tab bar follows. The frame is in talk-create-stage2-screens.test.ts and
 * the cards in talk-create-stage2-cards.test.ts.
 */

const first = image("i1", 1);
const second = image("i2", 2);
const third = image("i3", 3);
const clip = { ...image("v1", 4), filename: "v1.mp4", url: "/generated/v1.mp4" };
/** The buttons of a markup in the order they stand, by the name a user reads: the label of an icon-only button, else its text. */
const labelsOf = (html: string) => [...html.matchAll(/<button\b([^>]*)>([^<]*)</g)].map((match) => /aria-label="([^"]*)"/.exec(match[1]!)?.[1] ?? match[2]);
const compactBar = (html: string) => html.match(/<div class="agent-result-bar agent-result-bar--compact">[\s\S]*?<\/button><\/div><\/div>/)?.[0] ?? "";
const dictionaryRow = (html: string) => html.match(/<div class="agent-result-actions" role="group"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? "";
/** What the row's "more" menu lists, by dictionary id. */
const menuOf = (html: string) => html.match(/data-items="([^"]*)"/)?.[1]?.split(",") ?? [];

describe("the buttons under a result card", () => {
  it("are the result action dictionary's agent row: edit and new workflow, save, and more with the rest", () => {
    const bar = compactBar(product.resultCard([first], { actions: true }));
    assert.deepEqual(labelsOf(dictionaryRow(bar)), [ko.result.action.edit, ko.result.action.toWorkflowNew, ko.result.action.save, ko.result.more]);
    assert.deepEqual(menuOf(bar), ["showInLibrary", "vary", "trash"]);
    // "Edit this picture" is the conversation's, not the dictionary's: it stands apart from the row.
    assert.ok(!dictionaryRow(bar).includes(ko.agent.editThis));
    assert.match(bar, new RegExp(`<div class="agent-result-bar__conversation"><button[^>]*class="agent-edit-target"[^>]*>${ko.agent.editThis}<`));
  });

  it("leave nothing out that the result area offers, and say why a clip cannot go to the editor or the workflow", () => {
    for (const result of [first, clip]) {
      const compact = compactBar(product.resultCard([result], { actions: true }));
      const area = product.stage(result, [result], null).match(/<div class="agent-result-bar">[\s\S]*?<\/button><\/div><\/div>/)?.[0] ?? "";
      assert.deepEqual(labelsOf(dictionaryRow(compact)), labelsOf(dictionaryRow(area)));
      assert.deepEqual(menuOf(compact), menuOf(area));
    }
    const row = dictionaryRow(compactBar(product.resultCard([clip], { actions: true })));
    for (const id of ["edit", "toWorkflowNew"]) {
      assert.match(row, new RegExp(`<button[^>]*--${id}"[^>]*disabled=""[^>]*title="${ko.result.unavailable.notImage}"`), `${id} works on stills`);
    }
    assert.doesNotMatch(row, /--save"[^>]*disabled/);
  });

  it("say so when the result is already the picture being edited", () => {
    const bar = compactBar(product.resultCard([first], { actions: true, editTargetId: "i1" }));
    assert.match(bar, new RegExp(`<button[^>]*disabled=""[^>]*>${ko.agent.editingThis}<`));
  });

  it("are for one result: a grid has none, since its row could not say which result it is for", () => {
    assert.equal(compactBar(product.resultCard([first, second], { actions: true })), "");
    assert.equal(buttons(product.resultCard([first, second], { actions: true })), 2, "pressing one opens it in the viewer");
  });

  it("are absent where the result area beside the conversation holds them", () => {
    assert.equal(compactBar(product.resultCard([first])), "");
    assert.equal(buttons(product.resultCard([first])), 1);
  });

  it("stand under a reply's result, never under a photo the user sent", () => {
    const turns: Turn[] = [
      { id: "u1", role: "user", text: "edit my photo", status: "complete", imageIds: ["i1"], createdAt: 100 },
      { id: "a1", role: "assistant", text: "done", status: "complete", imageIds: ["i2"], createdAt: 150 },
    ];
    const html = product.thread(turns, [], null, [first, second], true);
    assert.equal(html.match(/agent-result-bar--compact/g)?.length, 1);
    const sent = html.match(/<article class="agent-message agent-message--user[\s\S]*?<\/article>/)?.[0] ?? "";
    assert.doesNotMatch(sent, /agent-result-bar/);
    assert.doesNotMatch(product.thread(turns, [], null, [first, second]), /agent-result-bar/);
  });
});

describe("leafing through the results", () => {
  const all = [first, second, third];

  it("knows where the result on screen stands", () => {
    assert.deepEqual(product.positionOf(all, "i2"), { index: 1, count: 3 });
    assert.equal(product.positionOf(all, "gone"), null);
    assert.equal(product.positionOf(all, null), null);
    assert.equal(product.positionOf([], "i1"), null);
  });

  it("steps to the neighbour and stops at either end", () => {
    assert.equal(product.neighbourOf(all, "i2", 1), "i3");
    assert.equal(product.neighbourOf(all, "i2", -1), "i1");
    assert.equal(product.neighbourOf(all, "i1", -1), null, "the row does not wrap around");
    assert.equal(product.neighbourOf(all, "i3", 1), null);
    assert.equal(product.neighbourOf(all, "gone", 1), null);
  });

  it("reads a sideways drag as a step, and leaves a scroll or a press alone", () => {
    const far = product.SWIPE_MIN_DISTANCE + 12;
    assert.equal(product.swipeStep(-far, 0), 1, "dragging the picture to the left brings the next one");
    assert.equal(product.swipeStep(far, 0), -1);
    assert.equal(product.swipeStep(-(product.SWIPE_MIN_DISTANCE - 1), 0), null, "too short: a press");
    assert.equal(product.swipeStep(-far, far), null, "mostly downwards: a scroll");
    assert.equal(product.swipeStep(0, 0), null);
  });

  it("moves by the arrow keys, Home and End, and has nothing to do past an end", () => {
    assert.equal(product.resultForKey(all, "i2", "ArrowRight"), "i3");
    assert.equal(product.resultForKey(all, "i2", "ArrowLeft"), "i1");
    assert.equal(product.resultForKey(all, "i2", "Home"), "i1");
    assert.equal(product.resultForKey(all, "i2", "End"), "i3");
    assert.equal(product.resultForKey(all, "i3", "ArrowRight"), null);
    assert.equal(product.resultForKey(all, "i1", "Home"), null);
    assert.equal(product.resultForKey(all, "i2", "Enter"), null);
    assert.equal(product.resultForKey([], null, "ArrowRight"), null);
  });
});

describe("the viewer", () => {
  const all = [first, second, third];
  const pagerLabels = (html: string) => [...html.matchAll(/<button[^>]*class="agent-stage__page[^"]*"[^>]*aria-label="([^"]*)"/g)].map((match) => match[1]);

  const switchedOff = (html: string) => [...html.matchAll(/<button[^>]*class="agent-stage__page[^"]*"[^>]*aria-disabled="true"[^>]*aria-label="([^"]*)"/g)].map((match) => match[1]);

  it("says where the result stands and offers the one before and the one after", () => {
    const html = product.stage(second, all, null, true);
    assert.match(html, /<span class="agent-stage__position"[^>]*>2 \/ 3<\/span>/);
    assert.match(html, /<span class="agent-stage__position" aria-live="polite">/, "leafing is told to a screen reader too");
    assert.deepEqual(pagerLabels(html), [ko.library.prev, ko.library.next]);
    assert.deepEqual(switchedOff(html), []);
  });

  it("at an end, the button on that side stays where it is, switched off", () => {
    // Taken away, the button that had just been pressed would drop the keyboard's focus out of the viewer.
    const atStart = product.stage(first, all, null, true), atEnd = product.stage(third, all, null, true);
    assert.deepEqual(pagerLabels(atStart), [ko.library.prev, ko.library.next]);
    assert.deepEqual(switchedOff(atStart), [ko.library.prev]);
    assert.deepEqual(switchedOff(atEnd), [ko.library.next]);
    assert.doesNotMatch(atEnd, /class="agent-stage__page[^"]*"[^>]* disabled/, "not the disabled attribute: that would let go of the focus as well");
  });

  it("is just the result when there is only one", () => {
    const html = product.stage(first, [first], null, true);
    assert.deepEqual(pagerLabels(html), []);
    assert.doesNotMatch(html, /agent-stage__position/);
  });

  it("takes the arrow keys as soon as it opens", () => {
    assert.match(product.stage(second, all, null, true), /<div class="agent-stage__viewport"[^>]*data-modal-initial-focus=""/);
    assert.doesNotMatch(product.stage(first, [first], null, true), /data-modal-initial-focus/, "one result: the close button is what there is to focus");
  });

  it("keeps the whole row of actions, like the result area", () => {
    const html = product.stage(second, all, null, true);
    assert.deepEqual(labelsOf(dictionaryRow(html)), [ko.result.action.edit, ko.result.action.toWorkflowNew, ko.result.action.save, ko.result.more]);
    assert.deepEqual(menuOf(html), ["showInLibrary", "vary", "trash"]);
  });

  it("the result area beside the conversation is not leafed through by buttons: it has the filmstrip under it", () => {
    const html = product.stage(second, all, null);
    assert.deepEqual(pagerLabels(html), []);
    assert.doesNotMatch(html, /agent-stage__position|data-modal-initial-focus/);
  });
});

describe("following the newest entry while a result is still arriving", () => {
  // The list scrolled itself to 124 (its end then). Before that scroll's own event arrived, the picture of the newest
  // result loaded and the list grew by 385: measured now, the end is far away, though the reader never moved.
  const grown = { scrollTop: 124, scrollHeight: 1040, clientHeight: 531 };

  it("is not ended by the list's own scroll event arriving after an entry has grown", () => {
    assert.equal(product.followsAfterScroll(true, grown, 124), true);
    assert.equal(product.followsAfterScroll(false, grown, 124), false, "nor is a reader who had scrolled away pulled back by it");
  });

  it("is ended when the reader scrolls up, and taken up again at the end", () => {
    assert.equal(product.followsAfterScroll(true, { ...grown, scrollTop: 60 }, 124), false);
    assert.equal(product.followsAfterScroll(false, { ...grown, scrollTop: 509 }, 124), true);
    assert.equal(product.followsAfterScroll(false, { ...grown, scrollTop: 400 }, null), true, "close enough to the end counts as following");
    assert.equal(product.followsAfterScroll(true, { ...grown, scrollTop: 300 }, null), false);
  });
});

describe("the phone's rules", () => {
  const styles = new URL("../ui/src/styles/", import.meta.url);
  const sheets = readdirSync(styles).filter((name) => /^agent-.*\.css$/.test(name));
  const read = (name: string) => readFileSync(new URL(name, styles), "utf8");

  it("follow one width, the one the app's tab bar follows: there is no layout between the phone's and the desktop's", () => {
    const tabBar = readFileSync(new URL("../ui/src/hooks/useIsMobile.ts", import.meta.url), "utf8").match(/max-width: (\d+)px/)?.[1];
    assert.ok(tabBar);
    const widths = new Set<string>();
    for (const name of sheets) {
      // The one rule kept for another screen's control is not this screen's layout.
      const own = read(name).replace(/@media \(max-width: \d+px\) \{\s*\.in-flight-cancel[^}]*\}\s*\}/, "");
      for (const match of own.matchAll(/@media[^{]*?(?:max|min)-width: (\d+)px/g)) widths.add(match[1]!);
    }
    assert.deepEqual([...widths], [tabBar]);
  });

  it("end the screen where the tab bar and the preview strip begin; its dialogs are the kit's sheets on a phone", () => {
    const workspace = read("agent-workspace.css").match(/\[data-mobile="1"\] \.agent-workspace \{\s*height: ([^;]*);/)?.[1] ?? "";
    assert.equal(workspace.replace(/\s+/g, " "), "calc(100dvh - var(--mobile-nav-h) - var(--preview-banner-h, 0px))");
    const source = (name: string) => readFileSync(new URL(`../ui/src/components/agent/${name}`, import.meta.url), "utf8");
    assert.match(source("AgentSessionDrawer.tsx"), /if \(phone\) return <Sheet/);
    assert.match(source("AgentWorkspace.tsx"), /settingsPresentation=\{phone \? "sheet" : "popover"\}/);
  });

  it("no stylesheet of the screen is longer than 500 lines", () => {
    assert.ok(sheets.length >= 9);
    for (const name of sheets) assert.ok(read(name).split("\n").length <= 500, name);
  });
});
