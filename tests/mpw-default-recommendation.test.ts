import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

type Tree = { type: unknown; props: { children?: Tree | Tree[] | string; onClick?: () => void; onChange?: (value: string) => void; id?: string; groups?: { items: { value: string }[] }[]; value?: string } };
type View = {
  refresh(connected: { codex: boolean; claude: boolean; grok: boolean }, saved?: string): Promise<void>;
  choice(): { engine: string; model: string };
  popup(): Tree;
  html(): string;
  toggle(): string;
  saved(): { engine: string; models: Record<string, string> } | null;
};
const none = { codex: false, claude: false, grok: false };
const previousFetch = globalThis.fetch, previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
test.after(() => {
  globalThis.fetch = previousFetch;
  if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

async function fixture(): Promise<View> {
  return loadUiModule<View>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useMpwStore } from "./ui/src/store/mpwStore";
    import { WorkSettingsPopup } from "./ui/src/components/WorkSettingsPopup";
    import { MpwToggle } from "./ui/src/components/composer/MpwToggle";
    const storage = new Map(); let hooks = [], cursor = 0;
    globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
    globalThis.__mpwState = initial => { const i = cursor++; if (!(i in hooks)) hooks[i] = typeof initial === "function" ? initial() : initial; return [hooks[i], next => { hooks[i] = next; }]; };
    export async function refresh(connected, saved) {
      storage.clear(); hooks = [];
      if (saved) storage.set("imggen2.mpw.settings.v1", saved);
      useMpwStore.setState({ enabled: false, engine: "codex", models: { codex: "", claude: "", grok: "" } });
      if (saved) { const value = JSON.parse(saved); useMpwStore.setState(value); }
      globalThis.fetch = async () => Response.json({ connected,
        defaults: { codex: "gpt-6-luna", claude: "opus", grok: "grok-4.3" },
        models: { codex: ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-6-sol", "gpt-6-astra", "gpt-6.1-sol"], claude: ["sonnet", "opus", "fable"], grok: ["grok-4.7", "grok-4.3", "grok-4.6", "grok-4.5"] } });
      await useMpwStore.getState().refresh();
      Object.assign(useMpwStore.getInitialState(), useMpwStore.getState());
    }
    export const choice = () => { const s = useMpwStore.getState(); return { engine: s.engine, model: s.models[s.engine] }; };
    export const popup = () => {
      cursor = 0; let tree;
      function Capture() { tree = WorkSettingsPopup({ first: false, onClose() {}, onBack() {}, onSaved() {} }); return tree; }
      renderToStaticMarkup(createElement(Capture)); return tree;
    };
    export const html = () => renderToStaticMarkup(popup());
    export const toggle = () => { Object.assign(useMpwStore.getInitialState(), { enabled: true }); return renderToStaticMarkup(createElement(MpwToggle)); };
    export const saved = () => JSON.parse(storage.get("imggen2.mpw.settings.v1") ?? "null");
  `, [{ name: "mpw-popup-hooks", setup(b) {
    b.onLoad({ filter: /\.css$/ }, () => ({ loader: "js", contents: "" }));
    b.onResolve({ filter: /^react$/ }, args => args.importer.endsWith("/WorkSettingsPopup.tsx") ? { path: "hooks", namespace: "mpw-popup" } : undefined);
    b.onResolve({ filter: /storePersistence$/ }, () => ({ path: "persistence", namespace: "mpw-popup" }));
    b.onLoad({ filter: /.*/, namespace: "mpw-popup" }, args => ({ loader: "js", contents: args.path === "hooks"
      ? "export const useState = initial => globalThis.__mpwState(initial); export const useEffect = () => {};"
      : "export const saveGenerationDefaultsPatch = () => {};" }));
  } }]);
}

function nodes(tree: Tree | Tree[] | string | undefined): Tree[] {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

test("unsaved MPW defaults follow connected GPT, Claude, Grok priority in the popup and composer", async () => {
  const view = await fixture();
  for (const [connected, expected] of [
    [{ codex: true, claude: true, grok: true }, { engine: "codex", model: "gpt-6.2-sol" }],
    [{ ...none, claude: true, grok: true }, { engine: "claude", model: "sonnet" }],
    [{ ...none, grok: true }, { engine: "grok", model: "grok-4.7" }],
  ] as const) {
    await view.refresh(connected);
    assert.deepEqual(view.choice(), expected);
    assert.match(view.html(), new RegExp('value="' + expected.engine + ':' + expected.model + '" selected=""'));
    assert.match(view.toggle(), new RegExp('value="' + expected.model + '" selected=""'));
    assert.equal(view.saved(), null, "reading a recommendation never persists a choice");
  }
});

test("the popup lists every served model of connected engines and saves a different engine", async () => {
  const view = await fixture();
  await view.refresh({ codex: true, claude: true, grok: true });
  const modelSelect = nodes(view.popup()).find(node => node.props.id === "work-settings-mpw-model");
  assert.ok(modelSelect);
  assert.deepEqual(modelSelect.props.groups?.map(group => group.items.map(item => item.value)), [
    ["codex:gpt-6.2-sol", "codex:gpt-6.1-terra", "codex:gpt-6-luna", "codex:gpt-6-sol", "codex:gpt-6-astra", "codex:gpt-6.1-sol"],
    ["claude:sonnet", "claude:opus", "claude:fable"],
    ["grok:grok-4.7", "grok:grok-4.3", "grok:grok-4.6", "grok:grok-4.5"],
  ]);
  modelSelect.props.onChange?.("claude:opus");
  const save = nodes(view.popup()).find(node => node.props.children === "모델 설정 저장" && node.props.onClick);
  assert.ok(save);
  save.props.onClick?.();
  assert.equal(view.saved()?.engine, "claude");
  assert.equal(view.saved()?.models.claude, "opus");
});

test("an explicit saved choice survives recommendations even when its account disconnects", async () => {
  const view = await fixture();
  const saved = JSON.stringify({ enabled: false, engine: "grok", models: { codex: "gpt-6-sol", claude: "opus", grok: "grok-4.6" } });
  await view.refresh({ codex: true, claude: true, grok: false }, saved);
  assert.deepEqual(view.choice(), { engine: "grok", model: "grok-4.6" });
  assert.doesNotMatch(view.html(), /value="grok:/);
  assert.equal(view.saved()?.engine, "grok");
});
