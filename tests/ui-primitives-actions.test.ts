import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { build, stop, type Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";
import type { ButtonProps } from "../ui/src/components/ui/Button.tsx";
import type { IconButtonProps } from "../ui/src/components/ui/IconButton.tsx";

/**
 * P2a: the action primitives of ui/src/components/ui (Button, IconButton, ToggleButton, Segmented, Menu, Hint, Kbd, CommandPalette, Card, Badge)
 * rendered to markup under both astryx providers: the app's (Theme + messages + Layer) and the detached one a separate React root uses (no Theme,
 * no Layer, the partial edit dialog). They are rendered the way the plan's contract names them: className, id and data-testid are on the element a
 * user presses, a closed overlay puts none of its text in the page, and astryx's own habits (aria-disabled, the status live region) are the ones the
 * wrappers document.
 */

// AstryxProvider reads the theme mode through a hook that has no server snapshot, so it cannot render on a server as it is. The mode is not
// what is under test: it is stood in, and the provider's own structure (Theme, messages, Layer) is the real one.
const useThemeStandIn: Plugin = { name: "use-theme-stand-in", setup(b) {
  b.onResolve({ filter: /hooks\/useTheme$/ }, () => ({ path: "use-theme", namespace: "use-theme-stand-in" }));
  b.onLoad({ filter: /.*/, namespace: "use-theme-stand-in" }, () => ({ loader: "js", contents: "export const useTheme = () => ({ mode: 'light' }); export const resolveTheme = (mode) => (mode === 'dark' ? 'dark' : 'light');" }));
} };

interface Rendered { [name: string]: string }
interface Entry { renderAll(detached: boolean): Rendered }

const ENTRY = `
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AstryxProvider, { DetachedAstryxProvider } from "./ui/src/theme/AstryxProvider";
import * as ui from "./ui/src/components/ui";
const { Button, IconButton, ToggleButton, ToggleButtonGroup, Segmented, Menu, MoreMenu, ContextMenu, Hint, Kbd, CommandPalette, Card, Badge } = ui;
const trigger = (props) => <button {...props} className="app-trigger" data-testid="menu-trigger">열기</button>;
const cases = {
  button: <Button label="만들기" className="app-btn" id="btn-id" data-testid="btn-testid" onClick={() => {}} />,
  buttonVisible: <Button label="이미지 만들기" data-testid="btn-visible">만들기</Button>,
  buttonText: <Button data-testid="btn-text">글자만</Button>,
  buttonDisabled: <Button label="막힘" disabled data-testid="btn-disabled" />,
  buttonTitle: <Button label="제목" title="힌트 문구" data-testid="btn-title" />,
  buttonLoading: <Button label="진행" isLoading data-testid="btn-loading" />,
  buttonSubmit: <Button label="보내기" type="submit" data-testid="btn-submit" />,
  iconButton: <IconButton label="닫기" icon={<i data-icon="x" />} className="app-icon-btn" id="icon-id" data-testid="icon-testid" />,
  iconButtonDisabled: <IconButton label="막힌 아이콘" icon={<i />} disabled data-testid="icon-disabled" />,
  toggle: <ToggleButton label="칩" isPressed className="app-chip" id="chip-id" data-testid="chip-testid" onPressedChange={() => {}} />,
  toggleGroup: <ToggleButtonGroup label="옵션" value="a" onChange={() => {}} className="app-chips" data-testid="chips"><ToggleButton label="가" value="a" data-testid="chip-a" /><ToggleButton label="나" value="b" data-testid="chip-b" /></ToggleButtonGroup>,
  segmented: <Segmented title="보기" items={[{ value: "a", label: "하나", testId: "seg-a" }, { value: "b", label: "둘", sub: "보조", testId: "seg-b" }, { value: "c", label: "셋", disabled: true }]} value="a" onChange={() => {}} className="app-seg" help="도움말 문단" />,
  segmentedInfo: <Segmented title="비율" items={[{ value: "a", label: "하나" }]} value="a" onChange={() => {}} help="설명 본문" helpTone="info" testId="seg-group" />,
  menu: <Menu label="작업" items={[{ label: "복제본 만들기" }, { type: "divider" }, { label: "삭제하기", destructive: true }]} renderTrigger={trigger} />,
  more: <MoreMenu label="더 보기" items={[{ label: "이름 바꾸기" }]} className="app-more" id="more-id" data-testid="more-testid" />,
  context: <ContextMenu label="노드 메뉴" items={[{ label: "노드 복제하기" }]} data-testid="ctx-testid"><div id="ctx-body">노드 본문</div></ContextMenu>,
  hint: <Hint content="툴팁 본문 문구"><span id="hint-target" data-testid="hint-target">대상</span></Hint>,
  kbd: <Kbd keys="mod+k" />,
  paletteClosed: <CommandPalette isOpen={false} onOpenChange={() => {}} label="명령" items={[{ id: "c1", label: "팔레트 명령어", onSelect: () => {} }]} />,
  paletteOpen: <CommandPalette isOpen onOpenChange={() => {}} label="명령" items={[{ id: "c1", label: "팔레트 명령어", onSelect: () => {} }]} />,
  card: <Card className="app-card" data-testid="card-testid">카드 본문</Card>,
  badge: <Badge label="베타" className="app-badge" data-testid="badge-testid" />,
};
export const names = Object.keys(ui);
export function renderAll(detached) {
  const Provider = detached ? DetachedAstryxProvider : AstryxProvider;
  const out = {};
  for (const [name, element] of Object.entries(cases)) out[name] = renderToStaticMarkup(h(Provider, null, element));
  return out;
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
const byTestId = (html: string, id: string) => elements(html).filter((el) => el.attrs["data-testid"] === id);
function only(html: string, what: string, pick: (el: El) => boolean): El {
  const found = elements(html).filter(pick);
  assert.equal(found.length, 1, `${what}: expected one element, found ${found.length}`);
  return found[0]!;
}
const textOf = (html: string) => html.replace(/<[^>]*>/g, "");
const count = (html: string, needle: string) => html.split(needle).length - 1;

const PROVIDERS = [["AstryxProvider", false], ["DetachedAstryxProvider", true]] as const;
const modulePromise = loadUiModule<Entry & { names: string[] }>(ENTRY, [useThemeStandIn]);
const renderedFor = async (detached: boolean): Promise<Rendered> => (await modulePromise).renderAll(detached);

for (const [provider, detached] of PROVIDERS) {
  test(`Button puts className, id and data-testid on the root <button> (${provider})`, async () => {
    const r = await renderedFor(detached);
    const button = only(r.button!, "the button", (el) => el.tag === "button");
    assert.ok(hasClass(button, "app-btn"), "className");
    assert.equal(button.attrs.id, "btn-id");
    assert.equal(button.attrs["data-testid"], "btn-testid");
    assert.equal(button.attrs.type, "button", "type defaults to button, so a button in a form does not submit it");
    assert.equal(only(r.buttonSubmit!, "the submit button", (el) => el.tag === "button").attrs.type, "submit");
    assert.equal(only(r.buttonVisible!, "the labelled button", (el) => el.tag === "button").attrs["aria-label"], "이미지 만들기", "label is the name when children is the visible text");
    assert.match(textOf(r.buttonVisible!), /만들기/);
    only(r.buttonText!, "the text-only button", (el) => el.tag === "button");
    assert.match(textOf(r.buttonText!), /글자만/, "a string child is the label too: it is drawn and it names the button");
  });

  test(`a disabled Button is aria-disabled, not the disabled attribute, and keeps astryx's status live region (${provider})`, async () => {
    const r = await renderedFor(detached);
    for (const name of ["buttonDisabled", "iconButtonDisabled"]) {
      const button = only(r[name]!, name, (el) => el.tag === "button");
      assert.equal(button.attrs["aria-disabled"], "true", name);
      assert.ok(!("disabled" in button.attrs), `${name}: a native disabled attribute would stop the click the wrapper wants to cancel itself`);
    }
    const status = elements(r.buttonDisabled!).filter((el) => el.attrs.role === "status");
    assert.equal(status.length, 1, "every astryx button holds one empty role=status span: a test scopes its status queries");
    assert.equal(status[0]!.attrs["aria-live"], "polite");
    const loading = only(r.buttonLoading!, "the loading button", (el) => el.tag === "button");
    assert.equal(loading.attrs["aria-busy"], "true");
    assert.equal(loading.attrs["aria-disabled"], "true");
  });

  test(`Button title becomes the hint; without anchor positioning (server, old browser) it stays the native title (${provider})`, async () => {
    const r = await renderedFor(detached);
    const button = only(r.buttonTitle!, "the titled button", (el) => el.tag === "button");
    assert.equal(button.attrs.title, "힌트 문구");
    assert.ok(!r.buttonTitle!.includes("role=\"tooltip\""), "no tooltip layer is in the markup before a hover");
  });

  test(`IconButton puts className, id and data-testid on the <button> and names it with label (${provider})`, async () => {
    const r = await renderedFor(detached);
    const button = only(r.iconButton!, "the icon button", (el) => el.tag === "button");
    assert.ok(hasClass(button, "app-icon-btn"));
    assert.equal(button.attrs.id, "icon-id");
    assert.equal(button.attrs["data-testid"], "icon-testid");
    assert.equal(button.attrs["aria-label"], "닫기", "an icon says nothing to a screen reader: the label is the name");
    assert.ok(!textOf(r.iconButton!).includes("닫기"), "and it is not drawn");
  });

  test(`ToggleButton and its group keep className, id and data-testid; the label is in the markup twice (${provider})`, async () => {
    const r = await renderedFor(detached);
    const toggle = only(r.toggle!, "the toggle", (el) => el.tag === "button");
    assert.ok(hasClass(toggle, "app-chip"));
    assert.equal(toggle.attrs.id, "chip-id");
    assert.equal(toggle.attrs["data-testid"], "chip-testid");
    assert.equal(toggle.attrs["aria-pressed"], "true");
    assert.equal(count(textOf(r.toggle!), "칩"), 2, "visible span plus aria-hidden twin: match by role and aria-pressed, not text");
    assert.equal(byTestId(r.toggleGroup!, "chips").length, 1);
    assert.equal(byTestId(r.toggleGroup!, "chip-a").length, 1);
    assert.equal(byTestId(r.toggleGroup!, "chip-b").length, 1);
  });

  test(`Segmented takes the old props: an outer className, a named radiogroup, a testid per item (${provider})`, async () => {
    const r = await renderedFor(detached);
    const outer = only(r.segmented!, "the outer box", (el) => hasClass(el, "app-seg"));
    assert.ok(hasClass(outer, "option-group"), "the old wrapper's class stays so the old stylesheet rules still apply");
    const group = only(r.segmented!, "the radiogroup", (el) => el.attrs.role === "radiogroup");
    assert.equal(group.attrs["aria-label"], "보기", "title names the group");
    assert.equal(byTestId(r.segmented!, "seg-a").length, 1);
    assert.equal(byTestId(r.segmented!, "seg-b").length, 1);
    assert.ok(elements(r.segmented!).some((el) => el.attrs["aria-disabled"] === "true"), "a disabled item is aria-disabled");
    assert.match(textOf(r.segmented!), /둘 · 보조/, "sub is appended to the label");
    assert.match(r.segmented!, /<p class="option-help">도움말 문단<\/p>/, "the default help tone is a paragraph");
    assert.equal(byTestId(r.segmentedInfo!, "seg-group").length, 1, "testId is on the radiogroup");
    assert.ok(!textOf(r.segmentedInfo!).includes("설명 본문"), "an info help is behind its (i), not in the page");
    // Named as the control it replaces named it (common.infoAbout: "{label} 설명"), so it is not a second thing called just "비율".
    only(r.segmentedInfo!, "the (i) button", (el) => el.tag === "button" && el.attrs["aria-label"] === "비율 설명");
    assert.ok(!elements(r.segmentedInfo!).some((el) => el.tag === "button" && el.attrs["aria-label"] === "비율"), "no button is named like the group it belongs to");
  });

  test(`a closed Menu, MoreMenu and ContextMenu put none of their item text in the page (${provider})`, async () => {
    const r = await renderedFor(detached);
    for (const [name, words] of [["menu", ["복제본 만들기", "삭제하기"]], ["more", ["이름 바꾸기"]], ["context", ["노드 복제하기"]]] as const) {
      for (const word of words) assert.ok(!r[name]!.includes(word), `${name}: "${word}" is in the markup of a closed menu`);
      assert.ok(!elements(r[name]!).some((el) => el.attrs.role === "menu" || el.attrs.role === "menuitem"), `${name}: no menu or menuitem before the first press`);
    }
  });

  test(`Menu keeps the app's own trigger as it is; MoreMenu puts its props on the icon button; ContextMenu wraps its children (${provider})`, async () => {
    const r = await renderedFor(detached);
    const trigger = only(r.menu!, "the menu trigger", (el) => el.attrs["data-testid"] === "menu-trigger");
    assert.equal(trigger.tag, "button");
    assert.ok(hasClass(trigger, "app-trigger"), "the app's class survives");
    assert.equal(trigger.attrs["aria-haspopup"], "menu");
    assert.equal(trigger.attrs["aria-expanded"], "false");
    assert.ok(!("aria-controls" in trigger.attrs), "there is no menu yet to control");
    const more = only(r.more!, "the more button", (el) => el.attrs["data-testid"] === "more-testid");
    assert.equal(more.tag, "button");
    assert.ok(hasClass(more, "app-more"));
    assert.equal(more.attrs.id, "more-id");
    assert.equal(more.attrs["aria-label"], "더 보기");
    assert.equal(more.attrs["aria-haspopup"], "menu");
    assert.equal(only(r.context!, "the context target", (el) => el.attrs["data-testid"] === "ctx-testid").tag, "div");
    assert.match(r.context!, /<div id="ctx-body">노드 본문<\/div>/, "the children are rendered in place");
  });

  test(`a Hint renders its child alone: no tooltip text before the first hover or focus (${provider})`, async () => {
    const r = await renderedFor(detached);
    assert.ok(!r.hint!.includes("툴팁 본문 문구"));
    assert.equal(byTestId(r.hint!, "hint-target").length, 1);
    assert.equal(elements(r.hint!).filter((el) => el.attrs.role === "tooltip").length, 0);
  });

  test(`Kbd is an image with a spoken name and aria-hidden keys (${provider})`, async () => {
    const r = await renderedFor(detached);
    const kbd = only(r.kbd!, "the chord", (el) => el.attrs.role === "img");
    assert.equal(kbd.tag, "span");
    assert.match(kbd.attrs["aria-label"]!, /K$/, "the name ends with the key");
    assert.match(kbd.attrs["aria-label"]!, /\+/, "and joins the keys with a plus");
    assert.equal(elements(r.kbd!).filter((el) => el.tag === "kbd" && el.attrs["aria-hidden"] === "true").length, 2);
  });

  test(`CommandPalette draws nothing on the server, open or not: astryx's palette loads on first open (${provider})`, async () => {
    const r = await renderedFor(detached);
    for (const name of ["paletteClosed", "paletteOpen"]) {
      assert.ok(!textOf(r[name]!).includes("팔레트 명령어"), name);
      assert.equal(elements(r[name]!).filter((el) => el.tag === "dialog").length, 0, name);
    }
  });

  test(`Card and Badge keep className and data-testid on the root; a badge's label is also its title (${provider})`, async () => {
    const r = await renderedFor(detached);
    const card = only(r.card!, "the card", (el) => el.attrs["data-testid"] === "card-testid");
    assert.ok(hasClass(card, "app-card"));
    const badge = only(r.badge!, "the badge", (el) => el.attrs["data-testid"] === "badge-testid");
    assert.ok(hasClass(badge, "app-badge"));
    assert.equal(badge.attrs.title, "베타");
  });
}

test("the root index exports every action primitive and every as-is re-export of the plan's 2.2 table", async () => {
  const { names } = await modulePromise;
  const expected = [
    "Button", "IconButton", "ToggleButton", "ToggleButtonGroup", "Segmented", "Menu", "MoreMenu", "ContextMenu", "Hint", "Kbd", "CommandPalette",
    "Card", "ClickableCard", "SelectableCard", "Badge", "ButtonGroup", "Token", "Collapsible", "MetadataList", "MetadataListItem", "Thumbnail",
    "Heading", "Text", "Section", "Stack", "HStack", "VStack", "Divider", "Toolbar", "anchorPositioningSupported", "useAnchorSupported",
  ];
  assert.deepEqual(expected.filter((name) => !names.includes(name)), []);
});

test("the root index re-exports the form, feedback and overlay modules", () => {
  const source = readFileSync(new URL("../ui/src/components/ui/index.ts", import.meta.url), "utf8");
  for (const module of ["form", "feedback", "overlay"]) assert.match(source, new RegExp(`export \\* from "\\./${module}"`));
});

test("the astryx command palette is its own chunk: only a dynamic import reaches it", async () => {
  const source = readFileSync(new URL("../ui/src/components/ui/CommandPalette.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^\s*import\b[^;]*from\s+["']@astryxdesign\/core\/CommandPalette["']/m, "a static import would put the palette in the importer's chunk");
  assert.match(source, /import\("@astryxdesign\/core\/CommandPalette"\)/);
  try {
    const result = await build({
      stdin: { resolveDir: new URL("../", import.meta.url).pathname, loader: "tsx", contents: `export { CommandPalette } from "./ui/src/components/ui/CommandPalette";` },
      bundle: true, splitting: true, format: "esm", outdir: "out", write: false, platform: "browser", logLevel: "silent", jsx: "automatic",
      nodePaths: [new URL("../ui/node_modules", import.meta.url).pathname],
      define: { "process.env.NODE_ENV": '"production"' },
      loader: { ".css": "empty" },
    });
    const entry = result.outputFiles.find((file) => file.path.endsWith("stdin.js"))!;
    assert.ok(result.outputFiles.length > 1, "the palette code was bundled into the entry chunk instead of a lazy one");
    assert.ok(!entry.text.includes("astryx-command-palette"), "the entry chunk carries the palette's markup");
    assert.ok(result.outputFiles.some((file) => file !== entry && file.text.includes("astryx-command-palette")), "no chunk carries the palette at all");
  } finally { await stop(); }
});

test("types: an IconButton without a label does not compile; a Button needs a label or a text child", () => {
  // @ts-expect-error label is required: the icon alone gives a screen reader nothing
  const unnamed: IconButtonProps = { icon: null };
  const named: IconButtonProps = { icon: null, label: "닫기" };
  // @ts-expect-error neither a label nor a text child
  const nameless: ButtonProps = {};
  const byLabel: ButtonProps = { label: "확인" };
  const byText: ButtonProps = { children: "확인" };
  assert.ok([unnamed, named, nameless, byLabel, byText].length === 5);
});
