import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readSourceTree } from "./_readTree.mjs";
import { touchLen, rootTokens, toPx } from "./_cssLength.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const settings = readFileSync(join(root, "ui/src/components/SettingsWorkspace.tsx"), "utf8");
const settingsTabs = readFileSync(join(root, "ui/src/components/settings/settingsTabs.ts"), "utf8");
const providersRows = readFileSync(join(root, "ui/src/components/settings/SettingsProvidersRows.tsx"), "utf8");
const reasoningSelect = readFileSync(join(root, "ui/src/components/ReasoningEffortSelect.tsx"), "utf8");
const css = readSourceTree("ui/src/index.css");
const settingsControlsCss = readFileSync(join(root, "ui/src/styles/settings-controls.css"), "utf8");
const uiSettingsCss = readFileSync(join(root, "ui/src/styles/ui-settings.css"), "utf8");
const tabBar = readFileSync(join(root, "ui/src/components/settings/SettingsTabBar.tsx"), "utf8");
const scrollHook = ["useSettingsScroll", "useScrollJump", "useTabObserver"].map((name) => readFileSync(join(root, `ui/src/components/settings/${name}.ts`), "utf8")).join("\n");

test("settings workspace keeps its navigation in one row of its own above the content, so nothing shares a grid cell with it", () => {
  // The two old navs (a side list on desktop, a chip row on a phone) are one bar of tabs now: a <nav> of buttons with aria-current on the
  // current tab (the navigation pattern of ui/Tabs), in its own grid row; the content below it is the only thing that scrolls.
  assert.match(tabBar, /<Tabs\s+pattern="navigation"/);
  assert.match(tabBar, /label=\{t\("settings\.navAria"\)\}/);
  assert.doesNotMatch(tabBar, /role="tablist"|pattern="tablist"/);
  assert.doesNotMatch(settings, /settings-nav|settings-mobile-nav/);
  assert.match(settings, /<div className="settings-tabbar-slot">\s*<SettingsTabBar/);
  assert.match(uiSettingsCss, /\.settings-workspace \.settings-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\);/);
  assert.match(uiSettingsCss, new RegExp(String.raw`@media \(max-width: 680px\)\s*\{[^}]*\.settings-tabbar \[data-tab-value\]\s*\{\s*min-height:\s*${touchLen()};`), "the tabs are 44px tap targets on a phone");
  assert.match(uiSettingsCss, /\.settings-tabbar-slot\s*\{[^}]*flex:\s*0 0 auto;/, "on a phone the layout is a column and the bar keeps its height");
  assert.match(css, /@media \(max-width:\s*600px\)[\s\S]*?\.settings-workspace\s*\{[\s\S]*?padding:\s*0;/);
  assert.match(css, /@media \(max-width:\s*600px\)[\s\S]*?\.settings-row\s*\{[\s\S]*?gap:\s*var\(--sp-3\);/);
  assert.equal(toPx(rootTokens()["--sp-3"]), 12);
  assert.match(css, /@media \(max-width:\s*600px\)[\s\S]*?\.settings-row__control > \*/);
  assert.match(css, /@media \(max-width:\s*800px\)[\s\S]*?\.app\.app--settings-open\s*\{[\s\S]*?height:\s*100dvh;[\s\S]*?overflow:\s*hidden;/);
  assert.match(css, /@media \(max-width:\s*800px\)[\s\S]*?\.app\.app--settings-open \.history-strip\s*\{[\s\S]*?display:\s*none;/);
});

test("open settings collapses the app grid to a single row so nothing can scroll it away", () => {
  // The settings workspace spans `grid-column: 2 / -1`, leaving no room in row 1
  // for the sidebar, history strip, or right panel. If those stay displayed they
  // auto-place into a second full-height row, making the app twice the viewport
  // height inside an `overflow: hidden` box. A focus or scrollIntoView in that
  // offscreen row then pushed settings above the top edge, unreachable.
  assert.match(css, /\.app--settings-open\s*\{[\s\S]*?grid-template-rows:\s*minmax\(0,\s*1fr\);/);
  assert.match(
    css,
    /\.app\.app--settings-open > \.history-strip,[\s\S]*?\.app\.app--settings-open > \.right-panel\s*\{[\s\S]*?display:\s*none;/,
  );
  assert.match(css, /\.app--settings-open \.settings-workspace\s*\{[\s\S]*?grid-column:\s*2 \/ -1;[\s\S]*?height:\s*100dvh;/);
  // Mobile reserves bottom-tab-bar padding on `.app`; settings owns the whole
  // screen, so that reserve would re-introduce the same offscreen scroll room.
  assert.match(css, /@media \(max-width:\s*800px\)[\s\S]*?\.app\.app--settings-open\s*\{[\s\S]*?padding-bottom:\s*0;/);
});

test("settings section shortcuts scroll only the settings content container", () => {
  assert.match(scrollHook, /const contentRef = useRef<HTMLElement \| null>\(null\)/);
  assert.match(scrollHook, /const root = contentRef\.current/);
  assert.match(settings, /<section ref=\{contentRef\} className="settings-content"/);
  assert.match(scrollHook, /content\.scrollTo\(\{/);
  assert.doesNotMatch(settings + scrollHook, /scrollIntoView/);
  // The current tab follows what the reader sees: an observer on the blocks the tabs stand for, quiet while a jump scrolls.
  assert.match(scrollHook, /new IntersectionObserver\(/);
  assert.match(scrollHook, /if \(!quiet\.current\) judgeNow\(\);/);
  assert.match(scrollHook, /Math\.abs\(content\.scrollTop - jumpTop\.current\) > 2\) judge\.current\?\.\(\)/, "a scroll that went on during a jump is judged when the jump's quiet time ends");
});

test("desktop settings rows use a compact title-control-description stack", () => {
  assert.match(
    css,
    /\.settings-row\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\);/,
  );
  assert.match(css, /\.settings-section__body\s*\{[\s\S]*?max-width:\s*none;/);
  assert.match(css, /\.settings-row__copy\s*\{[\s\S]*?display:\s*contents;/);
  for (const selector of [/\.settings-row__control\s*\{[^}]*\}/, /\.settings-note h4\s*\{[^}]*\}/, /\.settings-note p\s*\{[^}]*\}/]) {
    const rule = css.match(selector)?.[0];
    assert.ok(rule);
    assert.doesNotMatch(rule, /\border\s*:/);
  }
  assert.match(css, /\.settings-row p,[\s\S]*?\.settings-note p\s*\{[\s\S]*?max-width:\s*none;/);
  assert.match(settingsControlsCss, /\.settings-workspace \.settings-row\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.doesNotMatch(settingsControlsCss, /minmax\(260px,\s*min\(360px,\s*46%\)\)/);
  assert.match(css, /\.settings-row__control > \*\s*\{[\s\S]*?width:\s*100%;/);
  assert.match(css, /\.settings-row__control > \.lang-toggle,[\s\S]*?\.settings-row__control > \.history-layout-toggle,[\s\S]*?\.settings-row__control > \.web-search-toggle\s*\{[\s\S]*?width:\s*fit-content;/);
  assert.match(reasoningSelect, /className="ctl-select-wrap settings-reasoning-effort"/);
  assert.match(css, /\.ctl-select__trigger\s*\{[\s\S]*?width:\s*100%;/);
});

test("workspace profile settings use a dropdown followed by selected-profile help", () => {
  const workspaceSettings = readFileSync(join(root, "ui/src/components/settings/WorkspaceProfileSettings.tsx"), "utf8");

  assert.match(workspaceSettings, /<Select[\s\S]*id="workspace-profile-select"/);
  assert.match(workspaceSettings, /onChange=\{\(v\) => setProfile\(v as WorkspaceProfile\)\}/);
  assert.match(workspaceSettings, /ariaLabel=\{t\("workspace\.profileLabel"\)\}/);
  assert.doesNotMatch(workspaceSettings, /type="radio"/);
  assert.doesNotMatch(workspaceSettings, /settings-radio-option/);
  assert.doesNotMatch(workspaceSettings, /settings-field__label/);
  assert.doesNotMatch(workspaceSettings, /settings-field__description/);
  assert.match(settingsControlsCss, /\.settings-row__control \.ctl-select\s*\{[\s\S]*?min-width:/);
});

test("the desktop block appears only inside the desktop shell, between general and about, and providers lists the work defaults first", () => {
  assert.match(settings, /\{inDesktopShell \? \(\s*<SettingsSectionBlock id="desktop">\s*<DesktopSettingsSection \/>/);
  // The external AI tools block is the desktop shell's too, and sits between the defaults and the app sections; the browser session has neither the block nor its tab.
  assert.match(settings, /\{inDesktopShell \? <ExternalToolsSection \/> : null\}/);
  assert.ok(settings.indexOf('id="providers"') < settings.indexOf("<ExternalToolsSection") && settings.indexOf("<ExternalToolsSection") < settings.indexOf('id="workspace"'));
  assert.match(settingsTabs, /return inDesktopShell \? SETTINGS_TABS : SETTINGS_TABS\.filter\(\(tab\) => !tab\.desktopOnly\)/);
  assert.deepEqual([...settingsTabs.matchAll(/\{ id: "(\w+)", anchors/g)].map((match) => match[1]), ["account", "credits", "defaults", "external", "app"], "five tabs in page order");
  assert.match(settingsTabs, /id: "credits", anchors: \["settings-account-plan"\]/, "the credits tab lands where openAccountSettings(\"plan\") does");
  assert.ok(settings.indexOf('id="general"') < settings.indexOf('id="desktop"') && settings.indexOf('id="desktop"') < settings.indexOf('id="about"'));
  assert.ok(settings.indexOf('id="providers"') < settings.indexOf('<SettingsProvidersRows') && settings.indexOf('<SettingsProvidersRows') < settings.indexOf('id="workspace"'), "the providers section holds the providers rows");
  const providers = providersRows;
  const order = ["onOpenWorkSettings", "<ImageModelSelect", "<MpwSettings />", "<ReasoningEffortSelect />", "<PromptBuilderSettings />", "readiness.open"].map((marker) => providers.indexOf(marker));
  assert.ok(order.every((at) => at >= 0), "every providers row is there");
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "providers rows keep the agreed order");
  // The dialog over the page takes Escape alone: useModalFocus prevents the key on the document before this window listener runs.
  assert.match(settings, /event\.key === "Escape" && \(!event\.defaultPrevented \|\| fromTabs\)/);
  assert.match(settings, /closest\("\.settings-tabbar"\)/, "a tab of the tab bar swallows Escape; the settings still close from there");
  // The block holds the native window's items itself (B6): it reads them through the desktop bridge, it no longer just opens that window.
  assert.match(readFileSync(join(root, "ui/src/hooks/useDesktopSettings.ts"), "utf8"), /bridge\?\.getSettings/);
  assert.doesNotMatch(readFileSync(join(root, "ui/src/components/settings/DesktopSettingsSection.tsx"), "utf8"), /openSettings/);
});
