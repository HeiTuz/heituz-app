import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";
import type { ButtonProps } from "../ui/src/components/ui/Button.tsx";
import { toastHostOf } from "../ui/src/theme/toastHost.ts";

/**
 * P4 wave 1a correction of the ui layer (what the settings pilot found and what wave 1b needs): the form wrappers take the HTML names and a state
 * word, the status components carry an id, data-* and a live setting, InfoTip keeps a described-by copy, SideNav is a wrapper with the app's name and
 * a controlled collapse, and the toast stack's place is one function.
 */

const useThemeStandIn: Plugin = { name: "use-theme-stand-in", setup(b) {
  b.onResolve({ filter: /hooks\/useTheme$/ }, () => ({ path: "use-theme", namespace: "use-theme-stand-in" }));
  b.onLoad({ filter: /.*/, namespace: "use-theme-stand-in" }, () => ({ loader: "js", contents: "export const useTheme = () => ({ mode: 'light' }); export const resolveTheme = (mode) => (mode === 'dark' ? 'dark' : 'light');" }));
} };

interface Entry {
  render(name: string): string;
  textProps(): { autoFocus: unknown; spellCheck: unknown; astryxNames: unknown };
}

const ENTRY = `
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AstryxProvider from "./ui/src/theme/AstryxProvider";
import { TextInput, Switch, StatusNote, StatusMark, InfoTip, SideNav, SideNavSection, SideNavItem } from "./ui/src/components/ui";
const nav = (collapsed) => (
  <SideNav label="Main navigation" collapsed={collapsed} onCollapse={() => {}} macInset className="app-nav" data-testid="desktop-nav">
    <SideNavSection title="보관">
      <SideNavItem label="라이브러리" icon={<i />} badge={3} badgeLabel="3개 대기 중" className="app-nav-item" data-testid="nav-library" />
      <SideNavItem label="홈" icon={<i />} selected data-testid="nav-home" />
    </SideNavSection>
  </SideNav>
);
const cases = {
  stateSwitch: <Switch label="자동 업데이트" isLabelHidden checked stateLabel="켜짐" className="row-switch" data-ui-inline data-testid="state-switch" onChange={() => {}} />,
  plainSwitch: <Switch label="다듬기" checked className="row-switch" data-testid="plain-switch" onChange={() => {}} />,
  noteData: <StatusNote tone="done" id="note-id" data-account-state="connected" data-testid="note-testid">연결됨</StatusNote>,
  noteQuiet: <StatusNote tone="done" live="off" data-testid="note-quiet">연결됨</StatusNote>,
  noteLoud: <StatusNote tone="warning" live="assertive" data-testid="note-loud">곧 한도</StatusNote>,
  noteDefaultError: <StatusNote tone="error" data-testid="note-error">실패</StatusNote>,
  noteDefaultWarning: <StatusNote tone="warning" data-testid="note-warning">주의</StatusNote>,
  markLive: <StatusMark tone="done" live="polite" id="mark-id" data-chip="provider" data-testid="mark-live" />,
  markPlain: <StatusMark tone="done" data-testid="mark-plain" />,
  tipDescribed: <InfoTip label="크기" describedById="size-help">비율을 고르세요</InfoTip>,
  tipPlain: <InfoTip label="크기">비율을 고르세요</InfoTip>,
  navOpen: nav(false),
  navCollapsed: nav(true),
};
export function render(name) { return renderToStaticMarkup(h(AstryxProvider, null, cases[name])); }
export function textProps() {
  const el = TextInput({ label: "키", value: "", autoFocus: true, spellCheck: false });
  const both = TextInput({ label: "키", value: "", hasAutoFocus: true });
  return { autoFocus: el.props.hasAutoFocus, spellCheck: el.props.hasSpellCheck, astryxNames: both.props.hasAutoFocus };
}`;

interface El { tag: string; attrs: Record<string, string> }
function elements(html: string): El[] {
  const out: El[] = [];
  for (const tag of html.matchAll(/<([a-zA-Z][\w-]*)((?:\s+[^\s=>/"]+(?:="[^"]*")?)*)\s*\/?>/g)) {
    const attrs: Record<string, string> = {};
    for (const attr of tag[2]!.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) attrs[attr[1]!] = attr[2] ?? "";
    out.push({ tag: tag[1]!.toLowerCase(), attrs });
  }
  return out;
}
const hasClass = (el: El, name: string) => (el.attrs.class ?? "").split(/\s+/).includes(name);
function only(html: string, what: string, pick: (el: El) => boolean): El {
  const found = elements(html).filter(pick);
  assert.equal(found.length, 1, `${what}: expected one element, found ${found.length}`);
  return found[0]!;
}
const byTestId = (html: string, id: string) => only(html, id, (el) => el.attrs["data-testid"] === id);

const modulePromise = loadUiModule<Entry>(ENTRY, [useThemeStandIn]);
const render = async (name: string) => (await modulePromise).render(name);

test("TextInput takes autoFocus and spellCheck by their HTML names (the astryx names still pass)", async () => {
  const props = (await modulePromise).textProps();
  assert.equal(props.autoFocus, true);
  assert.equal(props.spellCheck, false);
  assert.equal(props.astryxNames, true);
});

test("a Switch with a state word keeps the name on the switch and draws the word beside it, hidden from a reader", async () => {
  const html = await render("stateSwitch");
  const outer = byTestId(html, "state-switch");
  assert.ok(hasClass(outer, "ui-switch-state") && hasClass(outer, "row-switch"), "the class and the data-* are on the box that holds both");
  assert.ok("data-ui-inline" in outer.attrs);
  const control = only(html, "the switch", (el) => el.attrs.role === "switch");
  assert.equal(control.tag, "input");
  assert.ok(html.includes("자동 업데이트"), "the name is in the markup (hidden label)");
  const word = only(html, "the state word", (el) => hasClass(el, "ui-switch-state__text"));
  assert.equal(word.attrs["aria-hidden"], "true");
  assert.match(html, /ui-switch-state__text"[^>]*>켜짐</);
  const plain = byTestId(await render("plainSwitch"), "plain-switch");
  assert.ok(!hasClass(plain, "ui-switch-state"), "without a state word there is no extra box");
  assert.ok(hasClass(plain, "row-switch"), "and the class stays on astryx's box");
});

test("StatusNote carries an id and data-* to its root and takes a live setting", async () => {
  const note = byTestId(await render("noteData"), "note-testid");
  assert.equal(note.attrs.id, "note-id");
  assert.equal(note.attrs["data-account-state"], "connected");
  assert.equal(note.attrs.role, "status", "a finished step is polite by its tone");
  assert.equal(byTestId(await render("noteDefaultError"), "note-error").attrs.role, "alert");
  assert.ok(!("role" in byTestId(await render("noteDefaultWarning"), "note-warning").attrs), "a warning says nothing by its tone");
  assert.ok(!("role" in byTestId(await render("noteQuiet"), "note-quiet").attrs), "live off drops the tone's role");
  assert.equal(byTestId(await render("noteLoud"), "note-loud").attrs.role, "alert", "assertive makes it an alert");
});

test("StatusMark carries id and data-* and is a live region only when asked", async () => {
  const live = byTestId(await render("markLive"), "mark-live");
  assert.equal(live.attrs.role, "status");
  assert.equal(live.attrs.id, "mark-id");
  assert.equal(live.attrs["data-chip"], "provider");
  assert.ok(!("role" in byTestId(await render("markPlain"), "mark-plain").attrs));
});

test("InfoTip keeps a hidden copy of the text under describedById, and only then", async () => {
  const described = await render("tipDescribed");
  const copy = only(described, "the described-by copy", (el) => el.attrs.id === "size-help");
  assert.ok("hidden" in copy.attrs);
  assert.match(described, /id="size-help"[^>]*>비율을 고르세요</);
  assert.ok(!(await render("tipPlain")).includes("비율을 고르세요"), "without it the text is not in the page until shown");
});

test("SideNav is a navigation named by the app, with the app's class and test id on it and on its items", async () => {
  const open = await render("navOpen");
  const nav = byTestId(open, "desktop-nav");
  assert.equal(nav.tag, "nav");
  assert.equal(nav.attrs["aria-label"], "Main navigation");
  assert.ok(hasClass(nav, "app-nav"));
  assert.equal(only(open, "the mac inset", (el) => hasClass(el, "ui-sidenav__inset")).tag, "div");
  const library = byTestId(open, "nav-library");
  assert.equal(library.tag, "button", "an item without a link is a button");
  assert.ok(hasClass(library, "app-nav-item"));
  assert.equal(byTestId(open, "nav-home").attrs["aria-current"], "page");
  assert.match(open, /ui-sidenav__count"[^>]*>3</, "a count sits beside the label while the rail is open");
  assert.ok(!open.includes("ui-sidenav__dot"));
});

test("a collapsed SideNav item says its count in its name and draws a dot on the icon instead", async () => {
  const collapsed = await render("navCollapsed");
  assert.equal(byTestId(collapsed, "nav-library").attrs["aria-label"], "라이브러리, 3개 대기 중");
  assert.equal(only(collapsed, "the dot", (el) => hasClass(el, "ui-sidenav__dot")).attrs["aria-hidden"], "true");
  assert.ok(!collapsed.includes("ui-sidenav__count"));
  assert.equal(byTestId(collapsed, "nav-home").attrs["aria-label"], "홈", "an item without a count is named by its label");
});

test("the toast stack's place: bottom-right on a desktop; on a phone above the tab bar, and from the top on the create screen", () => {
  const desktop = toastHostOf(false, false);
  assert.equal(desktop.position, "bottomEnd");
  assert.equal(toastHostOf(false, true).position, "bottomEnd", "the create screen only differs on a phone");
  const phone = toastHostOf(true, false);
  assert.equal(phone.position, "bottomEnd");
  assert.match(String(phone.inset?.bottom), /--mobile-nav-h/, "above the phone's tab bar");
  assert.match(String(phone.inset?.bottom), /--preview-banner-h/, "and the offline preview's strip");
  const create = toastHostOf(true, true);
  assert.equal(create.position, "topEnd");
  assert.match(String(create.inset?.top), /safe-area-inset-top/);
  assert.match(String(create.inset?.top), /--create-head-bottom/, "below the create screen's own head");
  assert.equal(create.inset?.bottom, undefined);
});

test("types: a Button's name is its label, an aria-label does not compile", () => {
  // @ts-expect-error the accessible name is `label` (astryx sets its own aria-label from it)
  const named: ButtonProps = { label: "저장", "aria-label": "다른 이름" };
  void named;
});
