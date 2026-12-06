import { expect, type Locator, type Page } from "@playwright/test";

/**
 * The lane and model selects of the create form and the sidebar are the astryx Selector (decision E13), not native `<select>`s: `selectOption` and
 * `option` locators do not work on them. A trigger is a `<button role="combobox">` carrying the old ids; clicking it opens a list (a popover, the bottom
 * sheet on a compact touch screen) of `role="option"` rows. A row is drawn the same in both sections ("my account", "credit models"): its name, a billing
 * badge, a value line and a price or state line (`data-row-slot`). The rows of a closed list are in the DOM from the first render but not shown, so a
 * query that reads a row without opening the list says `includeHidden`; a choice opens the list first.
 */

export const LANE_LABEL = "생성 프로바이더";
export const MODEL_LABEL = "생성 모델";

/** The trigger that is on screen (`#sidebar-generation-*` can exist more than once in the page: the hidden one is not the one you click). */
export const laneTrigger = (page: Page): Locator => page.locator("#sidebar-generation-provider:visible").first();
export const modelTrigger = (page: Page): Locator => page.locator("#sidebar-generation-model:visible").first();

/** The name a trigger shows now (without what follows it: the chips as words, the reasoning level). */
export const pickedLabel = (trigger: Locator): Locator => trigger.locator(".model-trigger__label");

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The list of a trigger: its own listbox, named like the trigger. Shown only while it is open. */
const listOf = (page: Page, label: string, includeHidden = false): Locator => page.getByRole("listbox", { name: label, exact: true, includeHidden });

/** A row by its name slot: a string is the whole name ("GPT Image 2.5 Flare" is not the row of "GPT Image 2.5 Flare Pro"); a RegExp is matched as it is. */
function rowNamed(list: Locator, name: string | RegExp): Locator {
  const hasText = typeof name === "string" ? new RegExp(`^${escapeRegExp(name)}$`) : name;
  return list.getByRole("option", { includeHidden: true }).filter({ has: list.page().locator('[data-row-slot="name"]', { hasText }) });
}

/** The rows of a list, shown or not: read what a row says (its price line, its state) without opening the list. */
export const laneRows = (page: Page): Locator => listOf(page, LANE_LABEL, true).first().getByRole("option", { includeHidden: true });
export const modelRows = (page: Page): Locator => listOf(page, MODEL_LABEL, true).first().getByRole("option", { includeHidden: true });
export const laneRow = (page: Page, name: string | RegExp): Locator => rowNamed(listOf(page, LANE_LABEL, true).first(), name);
export const modelRow = (page: Page, name: string | RegExp): Locator => rowNamed(listOf(page, MODEL_LABEL, true).first(), name);

async function choose(page: Page, trigger: Locator, label: string, name: string | RegExp): Promise<void> {
  await trigger.click();
  const list = listOf(page, label).first();
  await expect(list).toBeVisible();
  const hasText = typeof name === "string" ? new RegExp(`^${escapeRegExp(name)}$`) : name;
  await list.getByRole("option").filter({ has: page.locator('[data-row-slot="name"]', { hasText }) }).first().click();
  await expect(list).toBeHidden();
}

/** Opens the lane list and picks a lane by its name ("GPT", "Grok", "크레딧 모델"). Focus returns to the trigger. */
export const chooseLane = (page: Page, name: string | RegExp): Promise<void> => choose(page, laneTrigger(page), LANE_LABEL, name);
/** Opens the model list and picks a model by its name ("GPT-6.1 Sol"). Focus returns to the trigger. */
export const chooseModel = (page: Page, name: string | RegExp): Promise<void> => choose(page, modelTrigger(page), MODEL_LABEL, name);

/** Whether a row is the selected one of its list (read without opening the list). */
export const expectRowSelected = (row: Locator, selected = true): Promise<void> => expect(row).toHaveAttribute("aria-selected", String(selected));
