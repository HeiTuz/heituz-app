import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ANCHOR_ORDER, SETTINGS_TABS, sectionOfAnchor, tabOfAnchor, tabOfSection, tabsFor } from "../ui/src/components/settings/settingsTabs.ts";

/**
 * The settings page's five tabs (plan v2 P4 B9): which block each stands for, where the blocks are on the page, which of them a browser
 * session has, and that the landing place the other screens use (openAccountSettings) is the one the credits tab jumps to.
 */

const read = (path: string) => readFileSync(path, "utf8");
const workspace = read("ui/src/components/SettingsWorkspace.tsx");
const accountSection = read("ui/src/components/settings/AccountCreditsSection.tsx");

test("five tabs in page order, each with its name in all four languages", () => {
  assert.deepEqual(SETTINGS_TABS.map((tab) => tab.id), ["account", "credits", "defaults", "external", "app"]);
  for (const tab of SETTINGS_TABS) for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"] as const) assert.ok(tab.label[locale].length > 0, `${tab.id} ${locale}`);
});

test("the credits tab lands on the block openAccountSettings(\"plan\") focuses, and the account tab on the one it focuses for \"connections\"", () => {
  const byId = (id: string) => SETTINGS_TABS.find((tab) => tab.id === id)!;
  assert.equal(byId("credits").anchors[0], "settings-account-plan");
  assert.equal(byId("account").anchors[0], "settings-account-connections");
  assert.match(accountSection, /useFocusWhenAsked\("plan"\);[\s\S]*?id="settings-account-plan"/);
  assert.match(accountSection, /useFocusWhenAsked\("connections"\);[\s\S]*?id="settings-account-connections"/);
  assert.match(read("ui/src/lib/settingsFocusRequest.ts"), /export type AccountFocusTarget = "connections" \| "plan";/, "the focus targets other screens use are as they were");
});

test("the browser session has no external AI tools tab, and the desktop shell has all five", () => {
  assert.deepEqual(tabsFor(false).map((tab) => tab.id), ["account", "credits", "defaults", "app"]);
  assert.equal(tabsFor(true).length, 5);
});

test("ANCHOR_ORDER is the order the blocks are on the page, and every tab anchor is in it", () => {
  for (const tab of SETTINGS_TABS) for (const anchor of tab.anchors) assert.ok(ANCHOR_ORDER.includes(anchor), anchor);
  const renderedAt = (tag: string) => accountSection.indexOf(`<${tag} />`);
  assert.ok(renderedAt("ImageAccountsBlock") >= 0 && renderedAt("ImageAccountsBlock") < renderedAt("PlanBlock") && renderedAt("PlanBlock") < renderedAt("PromptAccountsBlock"), "image accounts, the plan under them (on the first screen), then the prompt polishing accounts");
  const sectionAt = (id: string) => workspace.indexOf(`id="${id}"`);
  const pageOrder = ["providers", "workspace", "general", "desktop", "about"].map(sectionAt);
  assert.deepEqual(pageOrder, [...pageOrder].sort((a, b) => a - b));
  assert.ok(workspace.indexOf("<AccountCreditsSection") < sectionAt("providers") && sectionAt("providers") < workspace.indexOf("<ExternalToolsSection") && workspace.indexOf("<ExternalToolsSection") < sectionAt("workspace"));
  assert.deepEqual(ANCHOR_ORDER, ["settings-account-connections", "settings-account-plan", "settings-account-prompt", "providers", "settings-external-tools", "workspace", "general", "desktop", "about"]);
});

test("a reader's position, or an opener's section, maps to a tab; the SettingsSection union is as it was", () => {
  assert.equal(tabOfAnchor("settings-account-prompt"), "account");
  assert.equal(tabOfAnchor("settings-account-plan"), "credits");
  assert.equal(tabOfAnchor("about"), "app");
  assert.equal(tabOfAnchor("somewhere-else"), null);
  assert.deepEqual((["account", "providers", "workspace", "general", "desktop", "about"] as const).map(tabOfSection), ["account", "defaults", "app", "app", "app", "app"]);
  assert.equal(sectionOfAnchor("settings-account-plan"), "account");
  assert.equal(sectionOfAnchor("settings-external-tools"), null, "the external tools are not one of the sections, so they never move the store's section");
  assert.match(read("ui/src/types.ts"), /export type SettingsSection =\s*\|?\s*"account"\s*\|\s*"providers"\s*\|\s*"workspace"\s*\|\s*"general"\s*\|\s*"desktop"\s*\|\s*"about";/);
});
