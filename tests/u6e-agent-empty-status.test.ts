import assert from "node:assert/strict";
import { test } from "node:test";
import { agentText } from "../ui/src/i18n/uiAgent.ts";
import { ko, product } from "./_talkCreateUi.ts";

/**
 * U6e: the empty conversation says what to do in words on the page (not behind an (i)): the screen's name (the rail's) with one line on what it
 * does, example requests and what the screen does with the results. The header's status badge is gone: an account that is certainly gone is said by
 * the strip under the header and by what stands in the composer's place (tests/talk-create-stage2-screens.test.ts, "no account").
 */

test("the empty chat names the screen and says what it does on the page, with no (i) to open", () => {
  const html = product.thread([], []);
  // The screen's title is the rail's, so it reads the same wherever it is seen (plan v2 F13).
  assert.match(html, new RegExp(`<h1[^>]*>${ko.nav.agent}</h1>`));
  assert.ok(html.includes(`>${agentText("ko", "emptySubtitle")}<`), "one line under it on what the screen does");
  for (const note of ["savedNote", "limitNote"]) assert.ok(html.includes(`<p class="agent-first-run__note">${ko.agent.firstRun[note]}</p>`), note);
  assert.doesNotMatch(html, /info-tip/);
});
