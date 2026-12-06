// The left rail used to be icon-only, relying on the native `title` tooltip: a ~500ms
// browser delay that keyboard users never see at all. These assertions fail on the
// pre-fix tree and pass after it (devlog/_plan/260812_navrail_grok_autotag/010).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { touchLen } from "./_cssLength.ts";

const NAV_RAIL_TSX = new URL("../ui/src/components/NavRail.tsx", import.meta.url);
const NAV_RAIL_CSS = new URL("../ui/src/styles/nav-rail.css", import.meta.url);

function mobileButtonRule(css: string): string {
  return css.match(/\.nav-rail--mobile \.nav-rail__btn\s*\{[^}]*\}/)?.[0] ?? "";
}

test("rail buttons render a styled label instead of the native title tooltip", () => {
  const src = readFileSync(NAV_RAIL_TSX, "utf8");
  assert.match(src, /className="nav-rail__label" aria-hidden="true"/);
  assert.doesNotMatch(src, /title=\{t\(item\.labelKey\)\}/);
  // The accessible name still comes from aria-label, not from the visual label.
  assert.match(src, /aria-label=\{label\}/);
  assert.match(src, /: t\(item\.labelKey\);/, "an ordinary item is named by its label");
  // The one item that carries a count has it in the accessible name; the badge itself is hidden from assistive tech.
  assert.match(src, /item\.attentionAction \? t\("nav\.attentionCount", \{ n: attentionCount \}\)/);
  assert.match(src, /className="nav-rail__badge" aria-hidden="true"/);
});

test("the desktop rail is the astryx SideNav: an icon strip whose items are named by their labels and tooltips, with no flyout of its own", () => {
  const nav = readFileSync(new URL("../ui/src/components/shell/DesktopNav.tsx", import.meta.url), "utf8");
  const css = readFileSync(NAV_RAIL_CSS, "utf8");
  assert.match(nav, /<SideNav\b/);
  assert.match(nav, /className="nav-rail"/);
  assert.match(nav, /label=\{t\("nav\.ariaLabel"\)\}/, "the landmark is named in every locale (en: Main navigation)");
  // The old rail flew its label out beside the button on hover; the SideNav's collapsed items show astryx's own tooltip.
  assert.doesNotMatch(css, /\.nav-rail__btn:hover \.nav-rail__label/);
  assert.doesNotMatch(css, /left:\s*calc\(100% \+ 8px\)/);
});

test("the rail's width follows its state through --nav-rail-w, which every workspace's grid reads", () => {
  const css = readFileSync(new URL("../ui/src/styles/ui-shell.css", import.meta.url), "utf8");
  // The icon strip is the default and at most 56px; the open rail only widens the same token.
  const strip = css.match(/\.app:not\(\[data-mobile="1"\]\)\s*\{\s*--nav-rail-w:\s*(\d+)px;/);
  assert.ok(strip, "the icon strip's width is set on the desktop app");
  assert.ok(Number(strip[1]) <= 56, "the icon strip is 56px or narrower");
  assert.match(css, /\.app--rail-open\s*\{\s*--nav-rail-w:\s*\d+px;/);
});

test("the touch tab bar keeps its labels permanently visible", () => {
  const css = readFileSync(NAV_RAIL_CSS, "utf8");
  assert.doesNotMatch(css, /\.nav-rail--mobile \.nav-rail__label\s*\{[^}]*opacity:\s*0/);
  assert.match(css, /\.nav-rail__label\s*\{[^}]*white-space:\s*nowrap/);
});

test("the touch tab bar keeps a 44px touch target in both axes", () => {
  const rule = mobileButtonRule(readFileSync(NAV_RAIL_CSS, "utf8"));
  assert.match(rule, new RegExp(String.raw`min-width:\s*${touchLen()}`));
  assert.match(rule, new RegExp(String.raw`min-height:\s*${touchLen()}`));
});

test("mobile navigation scrolls its own horizontal rail", () => {
  const src = readFileSync(NAV_RAIL_TSX, "utf8");
  const css = readFileSync(NAV_RAIL_CSS, "utf8");
  assert.match(src, /mobileNavRef/);
  assert.match(src, /nav\.scrollLeft/);
  assert.doesNotMatch(src, /scrollIntoView/);
  assert.match(css, /overflow-x:\s*auto/);
  assert.match(css, /flex:\s*0 0 auto/);
});
