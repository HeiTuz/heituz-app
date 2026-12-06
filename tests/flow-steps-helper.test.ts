import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MODAL_SELECTOR, optionMatches, startFlow } from "../ui/e2e/_flowSteps.ts";

/**
 * The flow helper the e2e specs count actions with (ui/e2e/_flowSteps.ts), driven with stand-ins for a Playwright page and locator:
 * a step must mean the same thing on a native <select> and on the astryx combobox that replaces it, and a closed astryx <dialog>
 * (which keeps aria-modal="true" in the page) is not an open modal.
 */

function nativeSelect(labels: string[]) {
  const chosen: string[] = [];
  const target = {
    evaluate: async () => true,
    locator: () => ({ allTextContents: async () => labels }),
    selectOption: async ({ label }: { label: string }) => { chosen.push(label); },
  };
  return { target, chosen };
}

test("a string option matches the way the astryx branch does: a substring, with case and spacing ignored", async () => {
  const { target, chosen } = nativeSelect(["Seedream 4", "GPT Image 2", "GPT Image 2 HD"]);
  await startFlow({} as never).select(target as never, "gpt image");
  assert.deepEqual(chosen, ["GPT Image 2"], "the first option that contains the text, not a timeout on an exact label");
  assert.equal(optionMatches("GPT  Image 2", "gpt image 2"), true);
  assert.equal(optionMatches("Seedream", "GPT"), false);
});

test("a pattern option picks the first label it matches, and no match is an error that names the option", async () => {
  const { target, chosen } = nativeSelect(["하나", "둘"]);
  const flow = startFlow({} as never);
  await flow.select(target as never, /둘/);
  assert.deepEqual(chosen, ["둘"]);
  await assert.rejects(flow.select(target as never, "셋"), /no option of the select matches 셋/);
  assert.equal(flow.count(), 2, "a step that was tried is counted");
});

test("the modal count asks for open modals only, by the rule useAnyModalOpen uses", async () => {
  const asked: string[] = [];
  const page = { locator: (selector: string) => ({ count: async () => { asked.push(selector); return 2; } }) };
  assert.equal(await startFlow(page as never).modalCount(), 2);
  assert.deepEqual(asked, [MODAL_SELECTOR]);
  const rule = /const LEGACY_MODAL = '([^']+)'/.exec(readFileSync(new URL("../ui/src/components/ui/overlay/useAnyModalOpen.ts", import.meta.url), "utf8"));
  assert.equal(MODAL_SELECTOR, rule?.[1], "the closed <dialog> that keeps aria-modal is left out here as it is in the app");
});
