import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";

/**
 * P2a: the form primitives of ui/src/components/ui/form (TextInput, TextArea, NumberInput, Select, Selector, Switch, Tabs and the re-exported
 * FieldStatus, CheckboxInput, RadioList) rendered to markup under both astryx providers (the app's, and the detached one of a separate React root).
 * The contract is where className, id and data-testid land: on the element a user types in or presses, so `#id`, `getByTestId` and `getByLabelText`
 * keep working, and where astryx cannot do that (Switch) the wrapper's documented place is pinned instead.
 */

// See ui-primitives-actions.test.ts: the theme mode hook has no server snapshot, so it is stood in; the provider's structure is the real one.
const useThemeStandIn: Plugin = { name: "use-theme-stand-in", setup(b) {
  b.onResolve({ filter: /hooks\/useTheme$/ }, () => ({ path: "use-theme", namespace: "use-theme-stand-in" }));
  b.onLoad({ filter: /.*/, namespace: "use-theme-stand-in" }, () => ({ loader: "js", contents: "export const useTheme = () => ({ mode: 'light' }); export const resolveTheme = (mode) => (mode === 'dark' ? 'dark' : 'light');" }));
} };

interface Rendered { [name: string]: string }
interface Entry {
  names: string[];
  controlNames: string[];
  renderAll(detached: boolean): Rendered;
  adapt(): { text: unknown[]; area: unknown[]; number: unknown[]; switched: unknown[]; textProps: string[]; event: unknown };
}

const ENTRY = `
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AstryxProvider, { DetachedAstryxProvider } from "./ui/src/theme/AstryxProvider";
import * as ui from "./ui/src/components/ui";
import { TextInput, TextArea, NumberInput, Select, Selector, Switch, Tabs } from "./ui/src/components/ui/form";
import * as controls from "./ui/src/components/controls";
import { InfoTip as ControlsInfoTip } from "./ui/src/components/controls/InfoTip";
const models = [
  { title: "내 계정", options: [{ value: "own", label: "구독 모델", description: "구독 포함" }] },
  { title: "크레딧", options: [{ value: "credit", label: "크레딧 모델", description: "크레딧 8" }, { value: "off", label: "꺼진 모델", disabled: true }] },
];
const cases = {
  textInput: <TextInput label="이름" value="값" className="app-field" id="name-id" data-testid="name-testid" onChange={() => {}} />,
  textInputDisabled: <TextInput label="이름" value="값" disabled data-testid="name-disabled" />,
  textInputReadOnly: <TextInput label="이름" value="값" readOnly isLabelHidden data-testid="name-readonly" />,
  textArea: <TextArea label="설명" value="본문" className="app-area" id="area-id" data-testid="area-testid" onChange={() => {}} />,
  number: <NumberInput label="수량" value={3} className="app-number" id="number-id" data-testid="number-testid" onChange={() => {}} />,
  select: <Select items={[{ value: "a", label: "하나" }, { value: "b", label: "둘", sub: "보조" }, { value: "c", label: "셋", disabled: true }]} value="a" onChange={() => {}} className="app-select" id="select-id" data-testid="select-testid" ariaLabel="품질" />,
  selectGroups: <Select groups={[{ label: "내 계정", items: [{ value: "a", label: "하나" }] }, { label: "크레딧", items: [{ value: "b", label: "둘" }] }]} value="zzz" onChange={() => {}} placeholder="고르세요" />,
  selectDisabled: <Select items={[{ value: "a", label: "하나" }]} value="a" onChange={() => {}} disabled data-testid="select-disabled" />,
  selector: <Selector label="모델" value="own" sections={models} id="sidebar-generation-model" data-testid="sidebar-generation-model" className="app-selector" hasSearch renderOption={(o) => <span data-testid={"row-" + o.value}>{o.label}</span>} />,
  selectorFlat: <Selector label="품질" isLabelHidden value="hd" options={[{ value: "draft", label: "초안" }, { value: "hd", label: "고화질" }]} data-testid="quality" />,
  selectorDisabled: <Selector label="모델" value="own" sections={models} disabled data-testid="selector-disabled" />,
  switchOn: <Switch label="다듬기" checked className="app-switch" id="switch-id" data-testid="switch-testid" describedBy="why-locked" onChange={() => {}} />,
  switchDisabled: <Switch label="잠김" checked={false} disabled isLabelHidden data-testid="switch-disabled" onChange={() => {}} />,
  tabs: <Tabs label="설정 구획" value="a" items={[{ value: "a", label: "계정", testId: "tab-a", panelId: "panel-a" }, { value: "b", label: "크레딧", testId: "tab-b", panelId: "panel-b" }]} onChange={() => {}} className="app-tabs" data-testid="tabs-testid" />,
  tabsNav: <Tabs label="보기" pattern="navigation" value="a" items={[{ value: "a", label: "목록" }, { value: "b", label: "격자" }]} onChange={() => {}} data-testid="nav-tabs" />,
  fieldStatus: <ui.FieldStatus type="error" message="형식이 맞지 않아요" />,
  // controls/ (B0): the app's own shared controls, now delegating to the wrappers above.
  ctlToggleLabel: <controls.Toggle checked label={<b>다듬기</b>} className="web-search-toggle" id="ctl-toggle-id" describedBy="ctl-why" onChange={() => {}} />,
  ctlToggleAria: <controls.Toggle checked={false} ariaLabel="웹 검색" onChange={() => {}} />,
  ctlToggleBoth: <controls.Toggle checked ariaLabel="자동 열기" label="켜짐" className="desktop-settings__toggle" id="ctl-both-id" onChange={() => {}} />,
  ctlToggleLocked: <controls.Toggle checked={false} disabled label="잠김" onChange={() => {}} />,
  ctlSegmented: <controls.Segmented title="보기" items={[{ value: "a", label: "목록" }, { value: "b", label: "격자", sub: "빠름" }, { value: "c", label: "끔", disabled: true }]} value="b" onChange={() => {}} className="ctl-seg-box" />,
  ctlSegmentedTip: <controls.Segmented title="보기" help="두 보기 중 하나예요" helpTone="info" items={[{ value: "a", label: "목록" }, { value: "b", label: "격자" }]} value="a" onChange={() => {}} />,
  ctlInfoTip: <ControlsInfoTip label="크기" describedById="size-help" className="app-tip">비율을 고르세요</ControlsInfoTip>,
  ctlChip: <controls.ChipRow ariaLabel="요소"><controls.Chip selected onSelect={() => {}} onRemove={() => {}} removeLabel="캐릭터 빼기" className="app-chip">캐릭터</controls.Chip></controls.ChipRow>,
};
export const names = Object.keys(ui);
export const controlNames = Object.keys(controls);
export function renderAll(detached) {
  const Provider = detached ? DetachedAstryxProvider : AstryxProvider;
  const out = {};
  for (const [name, element] of Object.entries(cases)) out[name] = renderToStaticMarkup(h(Provider, null, element));
  return out;
}
// The wrappers that hold no hook are plain functions: calling them gives the astryx element, whose handlers are what astryx will call.
export function adapt() {
  const text = [], area = [], number = [], switched = [];
  const event = { target: { value: "event-value" } };
  const textEl = TextInput({ label: "t", value: "", onChange: (e) => text.push(e), onValueChange: (v) => text.push(v) });
  textEl.props.onChange("typed", event);
  const areaEl = TextArea({ label: "a", value: "", onChange: (e) => area.push(e), onValueChange: (v) => area.push(v) });
  areaEl.props.onChange("typed", event);
  const numberEl = NumberInput({ label: "n", value: 1, onChange: (v) => number.push(v) });
  numberEl.props.onChange(7);
  const switchEl = Switch({ label: "s", checked: false, onChange: (next) => switched.push(next) });
  switchEl.props.onChange(true, event);
  return { text, area, number, switched, textProps: Object.keys(textEl.props), event };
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

const PROVIDERS = [["AstryxProvider", false], ["DetachedAstryxProvider", true]] as const;
const modulePromise = loadUiModule<Entry>(ENTRY, [useThemeStandIn]);
const renderedFor = async (detached: boolean): Promise<Rendered> => (await modulePromise).renderAll(detached);

for (const [provider, detached] of PROVIDERS) {
  test(`TextInput, TextArea and NumberInput: id and data-testid on the native control, className on the field box (${provider})`, async () => {
    const r = await renderedFor(detached);
    for (const [name, tag, id, testId, box] of [["textInput", "input", "name-id", "name-testid", "app-field"], ["textArea", "textarea", "area-id", "area-testid", "app-area"], ["number", "input", "number-id", "number-testid", "app-number"]] as const) {
      const control = only(r[name]!, `${name} control`, (el) => el.attrs["data-testid"] === testId);
      assert.equal(control.tag, tag, `${name}: the testid is on the native <${tag}>`);
      assert.equal(control.attrs.id, id, `${name}: so is the id`);
      assert.ok(elements(r[name]!).some((el) => el.tag === "label" && el.attrs.for === id), `${name}: the visible label points at it`);
      assert.ok(!hasClass(control, box), `${name}: className is not on the control`);
      assert.equal(elements(r[name]!).filter((el) => hasClass(el, box)).length, 1, `${name}: className is on the field's outer box, once`);
    }
  });

  test(`a disabled or read-only field is aria-disabled and readOnly, not the disabled attribute (${provider})`, async () => {
    const r = await renderedFor(detached);
    const disabled = only(r.textInputDisabled!, "the disabled field", (el) => el.attrs["data-testid"] === "name-disabled");
    assert.equal(disabled.attrs["aria-disabled"], "true");
    assert.ok(!("disabled" in disabled.attrs));
    assert.ok("readonly" in disabled.attrs || "readOnly" in disabled.attrs, "a disabled astryx field is also read-only");
    const readOnly = only(r.textInputReadOnly!, "the read-only field", (el) => el.attrs["data-testid"] === "name-readonly");
    assert.ok("readonly" in readOnly.attrs || "readOnly" in readOnly.attrs);
  });

  test(`NumberInput is a spinbutton and always carries an empty assertive alert region (${provider})`, async () => {
    const r = await renderedFor(detached);
    assert.equal(only(r.number!, "the number control", (el) => el.attrs["data-testid"] === "number-testid").attrs.role, "spinbutton");
    const alerts = elements(r.number!).filter((el) => el.attrs.role === "alert");
    assert.equal(alerts.length, 1, "the status announcement: a test that counts role=alert scopes its query");
    assert.equal(alerts[0]!.attrs["aria-live"], "assertive");
  });

  test(`Select is the native select: id and data-testid on it, className on the box, real disabled, a placeholder for an unknown value (${provider})`, async () => {
    const r = await renderedFor(detached);
    const select = only(r.select!, "the select", (el) => el.tag === "select");
    assert.equal(select.attrs.id, "select-id");
    assert.equal(select.attrs["data-testid"], "select-testid");
    assert.equal(select.attrs["aria-label"], "품질");
    assert.ok(elements(r.select!).some((el) => el.tag === "div" && hasClass(el, "app-select") && hasClass(el, "ui-select")), "className on the outer box");
    assert.equal(elements(r.select!).filter((el) => el.tag === "option").length, 3);
    assert.ok(elements(r.select!).some((el) => el.tag === "option" && "disabled" in el.attrs), "a disabled option is disabled");
    assert.match(r.select!, /둘 · 보조/, "sub is appended to the option label");
    const grouped = elements(r.selectGroups!);
    assert.equal(grouped.filter((el) => el.tag === "optgroup").length, 2);
    assert.ok(grouped.some((el) => el.tag === "option" && el.attrs.value === "" && "disabled" in el.attrs), "an unknown value shows the disabled placeholder, not a wrong option");
    assert.match(r.selectGroups!, /고르세요/);
    assert.ok("disabled" in only(r.selectDisabled!, "the disabled select", (el) => el.tag === "select").attrs, "the native element, so the real disabled attribute");
  });

  test(`Selector puts id and data-testid on the trigger button that opens the list, and the label points at it (${provider})`, async () => {
    const r = await renderedFor(detached);
    const trigger = only(r.selector!, "the selector trigger", (el) => el.attrs["data-testid"] === "sidebar-generation-model");
    assert.equal(trigger.tag, "button");
    assert.equal(trigger.attrs.id, "sidebar-generation-model", "#sidebar-generation-model is the button you click");
    assert.equal(trigger.attrs["aria-haspopup"], "listbox", "with hasSearch the search field in the popup is the combobox, so the trigger is a plain listbox opener");
    assert.equal(trigger.attrs["aria-expanded"], "false");
    assert.ok(elements(r.selector!).some((el) => el.tag === "label" && el.attrs.for === "sidebar-generation-model"));
    assert.equal(elements(r.selector!).filter((el) => el.attrs.id === "sidebar-generation-model").length, 1, "one element carries the id");
    assert.equal(only(r.selectorFlat!, "the flat selector trigger", (el) => el.attrs["data-testid"] === "quality").attrs.role, "combobox", "without a search the trigger itself is the combobox");
    const disabled = only(r.selectorDisabled!, "the disabled selector trigger", (el) => el.attrs["data-testid"] === "selector-disabled");
    assert.equal(disabled.attrs["aria-disabled"], "true");
    assert.ok(!("disabled" in disabled.attrs));
  });

  test(`Switch: className, id and data-testid are on the outer box, the input is a role=switch with its own id and the described-by (${provider})`, async () => {
    const r = await renderedFor(detached);
    const box = only(r.switchOn!, "the switch box", (el) => el.attrs["data-testid"] === "switch-testid");
    assert.equal(box.tag, "div", "astryx cannot put them on the input: this is the documented place");
    assert.ok(hasClass(box, "app-switch"));
    assert.equal(box.attrs.id, "switch-id");
    const input = only(r.switchOn!, "the switch input", (el) => el.attrs.role === "switch");
    assert.equal(input.tag, "input");
    assert.notEqual(input.attrs.id, "switch-id", "the input's id is generated, so a test selects it by role or label");
    assert.ok("checked" in input.attrs);
    assert.equal(input.attrs["aria-describedby"], "why-locked");
    const locked = only(r.switchDisabled!, "the disabled switch input", (el) => el.attrs.role === "switch");
    assert.equal(locked.attrs["aria-disabled"], "true");
    assert.ok(!("disabled" in locked.attrs));
  });

  test(`Tabs is a tablist of tabs with aria-selected and a roving tabindex; the navigation pattern is a nav with aria-current (${provider})`, async () => {
    const r = await renderedFor(detached);
    const list = only(r.tabs!, "the tablist", (el) => el.attrs.role === "tablist");
    assert.equal(list.attrs["aria-label"], "설정 구획");
    const tabs = elements(r.tabs!).filter((el) => el.attrs.role === "tab");
    assert.equal(tabs.length, 2);
    assert.deepEqual(tabs.map((tab) => tab.attrs["aria-selected"]), ["true", "false"]);
    assert.deepEqual(tabs.map((tab) => tab.attrs.tabindex), ["0", "-1"], "Tab enters the row on the chosen tab; the arrows move inside it");
    assert.deepEqual(tabs.map((tab) => tab.attrs["data-testid"]), ["tab-a", "tab-b"]);
    assert.deepEqual(tabs.map((tab) => tab.attrs["aria-controls"]), ["panel-a", "panel-b"]);
    const outer = only(r.tabs!, "the tablist's box", (el) => el.attrs["data-testid"] === "tabs-testid");
    assert.ok(hasClass(outer, "app-tabs"), "className and data-testid are on the box around the tablist");
    const nav = elements(r.tabsNav!);
    assert.equal(nav.filter((el) => el.attrs.role === "tab" || el.attrs.role === "tablist").length, 0);
    assert.equal(nav.filter((el) => el.attrs["aria-current"] === "true").length, 1);
  });

  test(`FieldStatus renders as astryx draws it (${provider})`, async () => {
    const r = await renderedFor(detached);
    assert.match(r.fieldStatus!, /형식이 맞지 않아요/);
  });
}

test("the wrappers hand the app the change event, the number and the boolean it already works with", async () => {
  const { adapt } = await modulePromise;
  const seen = adapt();
  assert.deepEqual(seen.text, ["typed", seen.event], "TextInput: the plain value to onValueChange, the astryx event to the app's onChange(event)");
  assert.deepEqual(seen.area, ["typed", seen.event], "TextArea: the same");
  assert.deepEqual(seen.number, [7], "NumberInput: the number");
  assert.deepEqual(seen.switched, [true], "Switch: onChange(next)");
  assert.ok(!seen.textProps.includes("className"), "className never reaches astryx, which drops it on inputs");
  assert.ok(seen.textProps.includes("containerClassName"));
});

// controls/ (B0) delegates to the wrappers; the markup it produces is the astryx control's, and the contract is what a screen and its tests rely on.
for (const [provider, detached] of PROVIDERS) {
  test(`controls/Toggle is the astryx switch: role=switch on the input, the box carries the id and className, a disabled one is aria-disabled (${provider})`, async () => {
    const r = await renderedFor(detached);
    const box = only(r.ctlToggleLabel!, "the toggle's outer box", (el) => el.attrs.id === "ctl-toggle-id");
    assert.ok(hasClass(box, "ctl-toggle") && hasClass(box, "web-search-toggle"), "the layout hook and the caller's class are on the outer box");
    const input = only(r.ctlToggleLabel!, "the switch input", (el) => el.attrs.role === "switch");
    assert.equal(input.tag, "input");
    assert.ok("checked" in input.attrs);
    assert.equal(input.attrs["aria-describedby"], "ctl-why");
    assert.match(r.ctlToggleLabel!, />다듬기<\/label>/, "a ReactNode label is read as text and is the visible, clickable name");
    assert.ok(!r.ctlToggleLabel!.includes("ctl-toggle__track"), "the retired visual classes are gone");
    const locked = only(r.ctlToggleLocked!, "the locked switch input", (el) => el.attrs.role === "switch");
    assert.equal(locked.attrs["aria-disabled"], "true");
    assert.ok(!("disabled" in locked.attrs));
  });

  test(`controls/Toggle with only ariaLabel names the switch without drawing the name; with both, the name stays the ariaLabel and the text is drawn beside it (${provider})`, async () => {
    const r = await renderedFor(detached);
    assert.equal(only(r.ctlToggleAria!, "the aria-only switch", (el) => el.attrs.role === "switch").tag, "input");
    assert.match(r.ctlToggleAria!, /<label [^>]*>웹 검색<\/label>/, "the name is a label");
    const row = only(r.ctlToggleBoth!, "the row that holds the switch and its text", (el) => el.attrs.id === "ctl-both-id");
    assert.ok(hasClass(row, "ctl-toggle") && hasClass(row, "ctl-toggle--text") && hasClass(row, "desktop-settings__toggle"));
    assert.match(r.ctlToggleBoth!, /<label [^>]*>자동 열기<\/label>/, "the switch's name is the aria label, not the visible words");
    assert.match(r.ctlToggleBoth!, /<span aria-hidden="true">켜짐<\/span>/, "the visible words are drawn beside it and hidden from assistive technology");
  });

  test(`controls/Segmented is the astryx segmented control: a radiogroup of radios named by its title, not a select (${provider})`, async () => {
    const r = await renderedFor(detached);
    const group = only(r.ctlSegmented!, "the radiogroup", (el) => el.attrs.role === "radiogroup");
    assert.equal(group.attrs["aria-label"], "보기");
    const radios = elements(r.ctlSegmented!).filter((el) => el.attrs.role === "radio");
    assert.deepEqual(radios.map((radio) => radio.attrs["aria-checked"]), ["false", "true", "false"]);
    assert.ok(!elements(r.ctlSegmented!).some((el) => el.tag === "select"), "it used to be a select");
    assert.match(r.ctlSegmented!, /격자 · 빠름/, "sub is appended to the label");
    assert.ok(elements(r.ctlSegmented!).some((el) => hasClass(el, "option-group") && hasClass(el, "ctl-seg-box")), "className is on the group's outer box");
    const tip = only(r.ctlSegmentedTip!, "the (i) beside the title", (el) => el.tag === "button" && (el.attrs["aria-label"] ?? "").endsWith("설명"));
    assert.equal(tip.attrs["aria-label"], "보기 설명");
  });

  test(`controls/InfoTip is the astryx InfoTip named "{label} 설명", with its explanation kept under describedById and no panel while closed (${provider})`, async () => {
    const r = await renderedFor(detached);
    const button = only(r.ctlInfoTip!, "the (i) button", (el) => el.tag === "button");
    assert.equal(button.attrs["aria-label"], "크기 설명");
    assert.equal(button.attrs["aria-expanded"], "false");
    assert.ok(elements(r.ctlInfoTip!).some((el) => el.tag === "span" && hasClass(el, "info-tip") && hasClass(el, "app-tip")), "the layout hook other stylesheets address, with the caller's class");
    assert.match(r.ctlInfoTip!, /<span id="size-help" hidden="">비율을 고르세요<\/span>/, "an element elsewhere can point at the text with aria-describedby");
    assert.ok(!r.ctlInfoTip!.includes("info-tip__panel"), "no panel of the app's own");
  });

  test(`controls/Chip is a toggle button named by its text and pressed when selected, with a named remove button (${provider})`, async () => {
    const r = await renderedFor(detached);
    assert.equal(only(r.ctlChip!, "the chip group", (el) => el.attrs.role === "group").attrs["aria-label"], "요소");
    const pressed = only(r.ctlChip!, "the chip", (el) => el.tag === "button" && el.attrs["aria-pressed"] !== undefined);
    assert.equal(pressed.attrs["aria-pressed"], "true");
    assert.equal(pressed.attrs["aria-label"], "캐릭터");
    assert.equal(only(r.ctlChip!, "the remove button", (el) => el.attrs["aria-label"] === "캐릭터 빼기").tag, "button");
    assert.ok(elements(r.ctlChip!).some((el) => hasClass(el, "ctl-chip") && hasClass(el, "app-chip")));
    assert.ok(!r.ctlChip!.includes("ctl-chip__body"));
  });
}

test("controls/index.ts exports the same names it always did", async () => {
  const { controlNames } = await modulePromise;
  assert.deepEqual([...controlNames].sort(), ["CheckIcon", "Chip", "ChipRow", "EditIcon", "FavoriteStarButton", "FavoriteStarIcon", "Segmented", "Select", "Toggle"]);
});

test("the form index exports its primitives and re-exports FieldStatus, CheckboxInput and RadioList", async () => {
  const { names } = await modulePromise;
  const expected = ["TextInput", "TextArea", "NumberInput", "Field", "Select", "Selector", "Switch", "Tabs", "FieldStatus", "CheckboxInput", "RadioList", "RadioListItem"];
  assert.deepEqual(expected.filter((name) => !names.includes(name)), []);
});
