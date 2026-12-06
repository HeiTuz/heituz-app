import type { Locator, Page } from "@playwright/test";

/**
 * Counts what a user has to do, and nothing else (plan v2 1.0, "how actions are counted"). A click, a choice and a typed value are one action
 * each; opening the system browser to sign in or to pay is one (`external`). Putting the page into a state with a fixture (a route, a stored
 * value, an event the test fires) is not an action and is never counted: it is not a thing the user does. A spec drives a flow only through the
 * four methods below and reads the total from `count()`:
 *
 *   const flow = startFlow(page);
 *   await flow.click(page.getByRole("button", { name: "Connect an account" }));
 *   await flow.select(page.getByRole("combobox", { name: "Model" }), "GPT Image 2");
 *   expect(flow.count()).toBeLessThanOrEqual(6);
 *   expect(await flow.modalCount()).toBeLessThanOrEqual(1);
 */
export interface Flow {
  /** One click. */
  click(target: Locator): Promise<void>;
  /** One value typed into a field (replaces what is there). */
  fill(target: Locator, value: string): Promise<void>;
  /**
   * One choice from a list. A native <select> takes the option by its label; an astryx selector (a combobox) is opened with its trigger and
   * the option is clicked, which is still one action for the user. A string matches the option's name as a substring, as getByRole does.
   */
  select(target: Locator, option: string | RegExp): Promise<void>;
  /** One trip outside the app (a sign-in or a payment page): `leave` is what the test does to stand in for it, and is not counted again. */
  external<T = void>(leave: () => Promise<T>): Promise<T>;
  /** The actions counted so far. */
  count(): number;
  /** How many modal surfaces are open in the page right now (an `aria-modal` element; a closed native <dialog> keeps its aria-modal and is not one). */
  modalCount(): Promise<number>;
}

/** The same rule as `useAnyModalOpen`: an astryx <dialog> keeps `aria-modal="true"` in the page while it is closed, so a closed one is not counted. */
export const MODAL_SELECTOR = '[aria-modal="true"]:not(dialog:not([open]))';

/** How getByRole matches a name that is not exact: case and the spacing do not matter, and the option may hold more than the text. */
export function optionMatches(text: string, option: string | RegExp): boolean {
  if (typeof option !== "string") return option.test(text);
  const squash = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
  return squash(text).includes(squash(option));
}

/** A native <select> takes selectOption; anything else (the astryx combobox) is opened and its option clicked. */
async function choose(page: Page, target: Locator, option: string | RegExp): Promise<void> {
  const native = await target.evaluate((element) => element.tagName === "SELECT");
  if (native) {
    // selectOption takes an exact label: the option is resolved to the label of the first one that matches it the way the astryx branch matches
    // (a substring for a string), so the same step passes on a native <select> and on the combobox that replaces it.
    const labels = await target.locator("option").allTextContents();
    const label = labels.find((text) => optionMatches(text, option));
    if (label === undefined) throw new Error(`no option of the select matches ${String(option)}`);
    await target.selectOption({ label });
    return;
  }
  await target.click();
  await page.getByRole("option", { name: option }).first().click();
}

export function startFlow(page: Page): Flow {
  let actions = 0;
  const counted = async <T>(run: () => Promise<T>): Promise<T> => {
    actions += 1;
    return run();
  };
  return {
    click: (target) => counted(() => target.click()),
    fill: (target, value) => counted(() => target.fill(value)),
    select: (target, option) => counted(() => choose(page, target, option)),
    external: (leave) => counted(leave),
    count: () => actions,
    modalCount: () => page.locator(MODAL_SELECTOR).count(),
  };
}
