import { test } from "node:test";
import assert from "node:assert/strict";
import { generateEntryOf } from "../ui/src/components/composer/generateEntry.ts";
import { workflowReasonKeyOf } from "../ui/src/components/classic/workflowReason.ts";
import { createText, type CreateKey } from "../ui/src/i18n/uiCreate.ts";
import type { ClassicReason } from "../ui/src/lib/basicImageForm.ts";

/**
 * The create screen's small decisions (plan v2 B3b): what stands in the generate slot, and why "move to workflow" is off. The words are the module's own
 * (`uiCreate.ts`), so every locale has every key and the same placeholders.
 */

const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;

test("only a model that bills the user's own account waits on a connected account", () => {
  // The user's own account: nothing connected asks for the connection, a pending or failed read holds the button and says so, a connected one frees it.
  assert.equal(generateEntryOf("subscription", "notConnected"), "connect");
  assert.equal(generateEntryOf("subscription", "checking"), "checking");
  assert.equal(generateEntryOf("subscription", "unreadable"), "unreadable");
  assert.equal(generateEntryOf("subscription", "connected"), "ready");
  // A credit model never asks for an account (decision 19): its press goes to the plan confirmation, whatever the accounts say.
  for (const state of ["notConnected", "checking", "unreadable", "connected"] as const) assert.equal(generateEntryOf("credits", state), "ready", `credits, ${state}`);
  // Nothing known about the model (the list has not answered): the button is the button, as it was.
  for (const state of ["notConnected", "checking", "unreadable", "connected"] as const) assert.equal(generateEntryOf(undefined, state), "ready", `unknown, ${state}`);
});

test("every reason a form cannot be moved to a workflow has its own sentence, and the first one is the one said", () => {
  const reasons: readonly ClassicReason[] = ["surface", "mode", "provider", "count", "imageLane", "insertedPrompts", "storyboard", "elements", "urlReference"];
  const keys = reasons.map((reason) => workflowReasonKeyOf([reason]));
  assert.equal(new Set(keys).size, reasons.length, "no two reasons share a sentence");
  assert.deepEqual(workflowReasonKeyOf([]), null);
  assert.equal(workflowReasonKeyOf(["storyboard", "elements"]), workflowReasonKeyOf(["storyboard"]));
  for (const key of keys) for (const locale of LOCALES) assert.ok(createText(locale, key as CreateKey).length > 0, `${locale} ${String(key)}`);
});

test("the create words fill their placeholders in every locale and keep checking and could-not-check apart", () => {
  for (const locale of LOCALES) {
    for (const key of ["basisChip"] as const) {
      const text = createText(locale, key, { name: "NAME" });
      assert.match(text, /NAME/, `${locale} ${key}: the name has a place`);
      assert.doesNotMatch(text, /\{name\}/, `${locale} ${key}: the placeholder is filled`);
    }
    assert.notEqual(createText(locale, "entryChecking"), createText(locale, "entryUnreadable"), `${locale}: checking and could-not-check are two states`);
    for (const key of ["promptEdit", "promptWrite", "moreSummary", "emptyAction", "recentAction"] as const) assert.ok(createText(locale, key).trim().length > 0, `${locale} ${key}`);
  }
});
