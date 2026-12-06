import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceTree } from "./_readTree.mjs";

const read = (path) => readFileSync(path, "utf8");

const uiModeSource = read("ui/src/lib/uiMode.ts");
const homeHero = read("ui/src/components/home/HomeHero.tsx");
const homeCards = read("ui/src/components/home/HomeActionCards.tsx");
const homeWorkspace = read("ui/src/components/home/HomeWorkspace.tsx");
const homeRecent = read("ui/src/components/home/HomeRecentRow.tsx");
const homePresets = read("ui/src/components/home/HomeStylePresets.tsx");
const homeAccount = read("ui/src/components/home/HomeAccount.tsx");
const navRail = read("ui/src/components/shell/railItems.tsx");
const homeCss = read("ui/src/styles/home-workspace.css");
const navRailCss = read("ui/src/styles/nav-rail.css");
const composerCss = readSourceTree("ui/src/styles/progress-composer.css");
const en = JSON.parse(read("ui/src/i18n/en.json"));
const ko = JSON.parse(read("ui/src/i18n/ko.json"));

test("home is its own screen in the shared mode normalization", () => {
  assert.match(uiModeSource, /case "home":/, "home is its own screen in the shared normalization");
  assert.match(uiModeSource, /default: return "classic";/, "Create must keep the classic fallback");
});

test("the phone keeps the bottom rail above the content and the desktop composer rule desktop-only", () => {
  assert.match(navRailCss, /\.nav-rail--mobile\s*\{[\s\S]*?z-index:\s*160/);
  assert.match(navRailCss, /\.nav-rail--mobile\s*\{[^}]*background:\s*var\(--bg\);/);
  assert.match(composerCss, /@media \(min-width:\s*801px\)[\s\S]*?\.composer--sidebar/, "the 70% desktop rule must stay desktop-only");
  const deadTagRule = composerCss.match(/\.composer__prompt-mirror \.dead-tag\s*\{([\s\S]*?)\}/)?.[1] ?? "";
  assert.match(deadTagRule, /var\(--text-muted\)/, "dead tags should be neutral and de-emphasized");
  assert.doesNotMatch(deadTagRule, /var\(--red\)/, "dead tags must not read as destructive errors");
});

test("home keeps the recent region visible for empty and populated histories", () => {
  assert.match(homeWorkspace, /<HomeHero onStart=\{onStart\} \/>/);
  assert.match(homeHero, /<section className="home-workspace__recent"/);
  assert.doesNotMatch(homeWorkspace, /hasHistory/);
  assert.match(homeRecent, /recent\.length === 0/);
  assert.match(homeRecent, /className="home-recent-empty" role="status">\{t\("history\.emptyRecent"\)\}/);
  assert.match(homeRecent, /className="home-recent-row" role="list"/);
  assert.match(homeCss, /\.home-recent-empty\s*\{[^}]*var\(--surface\)[^}]*var\(--text-muted\)/s);
});

test("home reads the subscription once, shows the hold card, and every way out goes through navigateTo", () => {
  assert.match(homeHero, /const connection = useSubscriptionConnection\(\)/);
  assert.match(homeHero, /<HomeConnectCards connection=\{connection\} \/>/, "the account card is one component, judged by the shared account status");
  assert.match(homeHero, /<HomeHoldCard \/>/);
  assert.match(homeHero, /<HomeActionCards state=\{state\} onStart=\{onStart\} \/>/);
  assert.match(homeCards, /spec\.id === "create" \? onStart : go\(spec\.target\)/, "the create card hands over to the app, which decides about the first-run dialog");
  assert.match(homeCards, /navigateGuarded\(target\)/, "the other ways out ask first where the screen holds unapplied work");
  assert.doesNotMatch(homeHero, /mode: "create"/);
  assert.match(homeAccount, /openAccountSettings\("connections"\)/, "the connect button opens the account block");
  assert.match(homeAccount, /openAccountSettings\("plan"\)/, "the credit-plan link opens the plan block");
  assert.doesNotMatch(homeAccount, /generate|submit|fetch\(/i, "the connect card only opens the account settings");
  for (const [name, source] of [["recent", homeRecent], ["presets", homePresets], ["account", homeAccount]] as const) {
    assert.doesNotMatch(source, /history\.replaceState|MODE_TO_HASH/, `${name}: the address is written by navigateTo only`);
  }
  assert.match(homeRecent, /navigateTo\("classic"\)/);
  assert.match(navRail, /enabled: ENABLE_NODE_MODE/);
  assert.match(navRail, /enabled: ENABLE_AGENT_MODE/);
});

test("home recent media is bounded and fails closed for video and image previews", () => {
  assert.match(homeRecent, /history\.filter\(item => !item\.canvasVersion\)\.slice\(0, 5\)/);
  assert.match(homeRecent, /if \(isVideo\) return item\.thumb/);
  assert.match(homeRecent, /onError=\{\(\) => setFailed\(true\)\}/);
  assert.match(homeRecent, /home-recent-card__fallback/);
  assert.match(homeCss, /\.home-recent-card\s*\{[^}]*aspect-ratio:\s*1\s*\/\s*1/);
  assert.match(homeCss, /\.home-recent-card img\s*\{[^}]*object-fit:\s*cover/);
  assert.doesNotMatch(homeCss, /\.home-recent-card\.is-featured\s*\{[^}]*grid-(?:row|column):/);
});

test("new tray visibility and mobile disclosure copy stays localized", () => {
  for (const locale of [en, ko]) {
    assert.equal(typeof locale.home.recentResultAlt, "string");
    assert.equal(typeof locale.home.mediaUnavailable, "string");
  }
});
