import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import type { LaneCatalogSnapshot } from "../ui/src/lib/laneCatalog";

const ui = fileURLToPath(new URL("../ui/", import.meta.url));
const requireUi = createRequire(ui + "package.json");
const react = requireUi("react") as typeof import("../ui/node_modules/@types/react/index");
const server = requireUi("react-dom/server") as { renderToStaticMarkup(element: unknown): string };
// What the picker hands the astryx Selector (ui/Selector): its sections, as the test stand-in takes them. `groups` is the same list in the shape the old
// native select was given (a header and rows with the chips and the words after the name), so a row is read as it always was.
type PickerRow = { value: string; label: string; disabled?: boolean; row: { chips: string[]; sub: string; priceLine: string | null; valueLine: string | null; billing: string | null } };
type Props = { onChange(value: string): void; sections: Array<{ title?: string; options: PickerRow[] }>; renderOption(option: PickerRow): unknown;
  groups: Array<{ label?: string; items: Array<{ value: string; disabled?: boolean }> }> };
type Fixture = { state: Record<string, unknown>; snapshot: LaneCatalogSnapshot;
  controls: Record<string, Props>; calls: unknown[][];
  oauth: { status: string } | null; grok: { status: string; reason?: string } | null; devUi: boolean; markup: string;
  /** The newest run state of the shared credit read, as `useCreditPlan` would have noted it. Left out: nothing read yet (`loading`). */
  credit?: "loading" | "signedOut" | "failed" | "unavailable" | "betaRequired" | "ready" | "readyBeta" };
let compiled: Promise<string> | undefined;

async function selectorBundle(): Promise<string> {
  try {
    // The bundle also hands out the credit state's setter, so the test can say what the shared credit read answered inside the same module graph.
    compiled ??= build({ stdin: { resolveDir: ui, loader: "ts", contents: 'export * from "./src/components/GenProviderModelSelect.tsx"; export { noteCreditRunState } from "./src/lib/creditPlanModel.ts";' },
      bundle: true, write: false, platform: "node", format: "cjs", jsx: "automatic", loader: { ".css": "empty" },
      external: ["react", "react/jsx-runtime"], logLevel: "silent",
      define: { "import.meta.env": '{}', "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "public-selector-props", setup(builder) {
        // Keyed by the import path without its leading ./ and ../, so the selector and the modules split out of it
        // (genModelSelect/*, the chip component) resolve to the same fixture.
        const modules: Record<string, string> = {
          "store/useAppStore": "export const useAppStore = Object.assign((select)=>select(__fixture.state),{getState:()=>__fixture.state,setState:()=>{throw Error('unexpected state write')}});",
          "hooks/useLaneCatalog": "export const useLaneCatalog=()=>({...__fixture.snapshot,refresh:async()=>{throw Error('unexpected refresh')}});",
          "hooks/useOAuthStatus": "export const useOAuthStatus=()=>__fixture.oauth;",
          "hooks/useGrokStatus": "export const useGrokStatus=()=>__fixture.grok;",
          "lib/devMode": "export const IS_DEV_UI=__fixture.devUi;",
          "lib/settingsFocus": "export const openAccountSettings=(x)=>__fixture.calls.push(['connections',x]);",
          "lib/laneCatalog": "export const getLaneCatalogSnapshot=()=>__fixture.snapshot;",
          "i18n": "export const useI18n=()=>({t:(key)=>key,locale:'en'});",
          // The credit state of the shared read (`AccountStatus.credits.state`): ready-in-beta is told from ready here, which the last run state cannot.
          "hooks/useAccountStatus": "export const useAccountStatus=()=>({status:{credits:{state:__fixture.credit==='failed'?'error':(__fixture.credit??'loading')}}});",
          // The astryx Selector of the ui layer: the test reads what it is given. `groups` is the same list in the shape of the old select's, row by row.
          ui: "export function Selector(props){__fixture.controls[props.id]={...props,groups:props.sections.map((section)=>({label:section.title,items:section.options.map((option)=>({value:option.value,label:option.label,disabled:option.disabled,chips:option.row.chips,sub:option.row.sub||undefined,priceLine:option.row.priceLine,valueLine:option.row.valueLine,billing:option.row.billing}))}))};return null;} export const Badge=()=>null;",
        };
        const family = /[\\/](GenProviderModelSelect|ModelBillingChip)\.tsx$|[\\/]genModelSelect[\\/][^\\/]+$/;
        const keyOf = (path: string) => path.replace(/^(\.{1,2}\/)+/, "");
        builder.onResolve({ filter: /.*/ }, (args) => family.test(args.importer)
          && Object.hasOwn(modules, keyOf(args.path)) ? { path: keyOf(args.path), namespace: "fixture" } : undefined);
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({ contents: modules[args.path], loader: "js" }));
      } }],
    }).then((result) => result.outputFiles[0].text);
    return await compiled;
  } catch (error) { throw new Error(`Selector fixture compilation failed: ${String(error)}`); }
}

function ready(): LaneCatalogSnapshot {
  return { phase: "ready", observedAt: 1, error: null, catalog: { comfy: { status: "ready",
    models: { image: [{ id: "cedar", label: "Cedar" }], video: [{ id: "motion", label: "Motion" }] } } } };
}

async function render(patch: Record<string, unknown> = {}, snapshot = ready(), extra: Partial<Pick<Fixture, "oauth" | "grok" | "devUi" | "credit">> = {}, props: Record<string, unknown> = {}): Promise<Fixture> {
  const f: Fixture = { state: {}, snapshot, controls: {}, calls: [], oauth: null, grok: null, devUi: false, markup: "", ...extra };
  const call = (name: string) => (value: unknown) => { f.calls.push([name, value]); };
  f.state = { provider: "comfy", imageModel: "gpt-5.6-luna", videoModelSelected: false, comfyWorkflow: "cedar", comfyVideoWorkflow: null,
    reasoningEffort: "low", setProvider: call("provider"), setImageModel: call("image"),
    selectVideoModel: call("grok-video"), setComfyWorkflow: call("comfy-image"),
    setComfyVideoWorkflow: call("comfy-video"), setReasoningEffort: call("effort"), ...patch };
  const module = { exports: {} as { GenProviderModelSelect: () => unknown; noteCreditRunState(state: string): void } };
  const context = { __fixture: f, module, exports: module.exports,
    require(name: string) { assert.ok(["react", "react/jsx-runtime"].includes(name), `Unexpected dependency:${name}`); return requireUi(name); } };
  runInNewContext(await selectorBundle(), context, { timeout: 2000 });
  module.exports.noteCreditRunState(f.credit === "readyBeta" ? "ready" : f.credit === "failed" ? "failed" : f.credit ?? "loading");
  f.markup = server.renderToStaticMarkup(react.createElement(module.exports.GenProviderModelSelect as never, props));
  assert.equal(typeof f.controls["sidebar-generation-model"]?.onChange, "function");
  return f;
}

test("actual selector Comfy image/video callbacks admit only current eligible workflows", async () => {
  for (const [value, expected] of [["cedar", ["comfy-image", "cedar"]], ["comfy-video:motion", ["comfy-video", "motion"]]] as const) {
    const f = await render(); f.controls["sidebar-generation-model"].onChange(value);
    assert.deepEqual(f.calls, [expected]);
  }
  for (const value of ["ghost", "comfy-video:ghost", "video:grok-imagine-video-1.5", "effort:high"]) {
    const f = await render(); f.controls["sidebar-generation-model"].onChange(value); assert.deepEqual(f.calls, []);
  }
});

test("Comfy image/video row props require ready snapshot, ready lane and eligible models", async () => {
  for (const [phase, status, modelState, disabled] of [
    ["ready", "ready", "eligible", false],
    ["loading", "ready", "eligible", true],
    ["error", "ready", "eligible", true],
    ["idle", "ready", "eligible", true],
    ["ready", "disconnected", "eligible", true],
    ["ready", "locked", "eligible", true],
    ["ready", "ready", "offline", true],
    ["ready", "ready", "locked", true],
  ] as const) {
    const snapshot: LaneCatalogSnapshot = { ...ready(), phase, error: phase === "error" ? "request" : null };
    const lane = snapshot.catalog!.comfy;
    lane.status = status;
    for (const model of [...lane.models.image, ...lane.models.video]) {
      if (modelState === "offline") model.description = "origin (offline)";
      if (modelState === "locked") model.executable = false;
    }
    const f = await render({}, snapshot);
    const rows = f.controls["sidebar-generation-model"].groups.flatMap((group) => group.items);
    for (const value of ["cedar", "comfy-video:motion"]) {
      const row = rows.find((item) => item.value === value);
      const scenario = `${phase}/${status}/${modelState}: ${value}`;
      assert.ok(row, scenario);
      assert.equal(Boolean(row.disabled), disabled, scenario);
    }
  }
});

test("captured callbacks reject fresh-loading, disconnected, locked and stale-context state", async () => {
  for (const change of [
    (f: Fixture) => { f.snapshot = { ...f.snapshot, phase: "loading" }; },
    (f: Fixture) => { f.snapshot.catalog!.comfy.status = "disconnected"; },
    (f: Fixture) => { f.snapshot.catalog!.comfy.models.video[0].executable = false; },
    (f: Fixture) => { f.snapshot.catalog!.comfy.models.video[0].description = "origin (offline)"; },
    (f: Fixture) => { f.state.provider = "oauth"; },
  ]) {
    const f = await render(); const previous = f.controls["sidebar-generation-model"].onChange;
    change(f); previous("comfy-video:motion"); assert.deepEqual(f.calls, []);
  }
  for (const patch of [{ provider: "oauth" }]) {
    const f = await render(); const previous = f.controls["sidebar-generation-model"].onChange;
    Object.assign(f.state, patch); previous("cedar"); assert.deepEqual(f.calls, []);
  }
});

test("other core contexts never interpret reserved Comfy values as setters", async () => {
  const gpt = await render({ provider: "oauth", comfyWorkflow: null });
  gpt.controls["sidebar-generation-model"].onChange("comfy-video:motion"); assert.deepEqual(gpt.calls, []);
  gpt.controls["sidebar-generation-model"].onChange("effort:high"); assert.deepEqual(gpt.calls, [["effort", "high"]]);
});

test("missing lane retains Comfy setup option and unavailable selected ID without enabling it", async () => {
  const f = await render({ comfyWorkflow: "deleted" }, { phase: "ready", observedAt: 1, error: null,
    catalog: { oauth: { status: "ready", models: { image: [], video: [] } } } });
  assert.ok(f.controls["sidebar-generation-provider"].groups.flatMap((g) => g.items).some((i) => i.value === "core:comfy"));
  const ghost = f.controls["sidebar-generation-model"].groups.flatMap((g) => g.items).find((i) => i.value === "deleted");
  assert.equal(ghost?.disabled, true);
  f.controls["sidebar-generation-model"].onChange("deleted"); assert.deepEqual(f.calls, []);
});

// P5b S11b: the lane list names who pays on every row, and a product build lists none of the development lanes.
const capabilities = buildServerModelCapabilities(12).capabilities;
const LANES = ["oauth", "api", "grok", "grok-api", "agy", "gemini-api", "atlascloud", "minimax", "nai", "comfy", "kie", "fal"];
const DEV_LANES = ["api", "grok-api", "agy", "gemini-api", "atlascloud", "minimax", "nai", "comfy", "kie"];
function everyLane(statuses: Record<string, string> = {}): LaneCatalogSnapshot {
  return { phase: "ready", observedAt: 1, error: null, catalog: Object.fromEntries(LANES.map((id) => [id,
    { status: statuses[id] ?? "ready", models: { image: [], video: [] } }])) as LaneCatalogSnapshot["catalog"] };
}
// The component runs in its own vm context, so its arrays have another realm's prototype; a JSON round trip makes them comparable.
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const rowsOf = (f: Fixture, id: string) => plain(f.controls[id].groups.flatMap((group) => group.items)) as Array<{ value: string; sub?: string; chips?: string[] }>;
const headers = (f: Fixture) => plain(f.controls["sidebar-generation-provider"].groups.map((group) => (group as { label?: string }).label));

test("a product build lists no development lane; the lane list is in the two sections, and the selected development lane stays listed", async () => {
  const f = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), { credit: "unavailable" });
  const values = rowsOf(f, "sidebar-generation-provider").map((row) => row.value);
  assert.deepEqual(values.filter((value) => DEV_LANES.includes(value.slice("core:".length))), []);
  for (const lane of ["oauth", "grok", "fal"]) assert.ok(values.includes(`core:${lane}`), lane);
  // B3a: the sections are the two billing ones (decision O4), whatever the state; a lane that cannot run now ends its section instead of a header of its own.
  assert.deepEqual(headers(f), ["My account", "Credit models"]);
  const sections = plain(f.controls["sidebar-generation-provider"].groups) as Array<{ items: Array<{ value: string; disabled?: boolean }> }>;
  assert.deepEqual(sections[0]!.items.map((row) => row.value), ["core:oauth", "core:grok"]);
  assert.deepEqual(sections[1]!.items.map((row) => row.value), ["core:fal"], "fal is the credit section's row");
  assert.equal(sections[1]!.items[0]!.disabled, true, "with no cloud the credit row cannot be asked");
  // Any other credit state can be asked: the same two sections, the credit row chosen like any other.
  const signedOut = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), { credit: "signedOut" });
  assert.deepEqual(headers(signedOut), ["My account", "Credit models"]);
  assert.ok(rowsOf(signedOut, "sidebar-generation-provider").some((row) => row.value === "core:fal"));
  const kept = await render({ provider: "nai", modelCapabilities: capabilities }, everyLane());
  assert.ok(rowsOf(kept, "sidebar-generation-provider").some((row) => row.value === "core:nai"));
});

test("a development build adds one development header and nothing named after who pays", async () => {
  const f = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), { devUi: true });
  assert.deepEqual(headers(f), ["My account", "Credit models", "capability.billing.dev"]);
  const dev = plain(f.controls["sidebar-generation-provider"].groups.at(-1)!.items as Array<{ value: string }>).map((row) => row.value).sort();
  assert.deepEqual(dev, DEV_LANES.map((lane) => `core:${lane}`).sort());
});

test("every row says who pays: account, connect needed, credits and coming soon, not verified", async () => {
  const product = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), { oauth: { status: "auth_required" }, grok: { status: "ready" }, credit: "unavailable" });
  const lane = (id: string) => rowsOf(product, "sidebar-generation-provider").find((row) => row.value === `core:${id}`);
  assert.deepEqual(lane("oauth")?.chips, ["needsConnect"]);
  assert.deepEqual(lane("grok")?.chips, ["account"]);
  assert.deepEqual(lane("fal")?.chips, ["credits", "soon"], "a product build with no cloud has no credit plans");
  for (const credit of ["loading", "signedOut", "failed", "betaRequired", "ready"] as const) {
    const open = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), { oauth: { status: "ready" }, credit });
    const fal = rowsOf(open, "sidebar-generation-provider").find((row) => row.value === "core:fal");
    assert.deepEqual(fal?.chips, ["credits"], `${credit}: a credits row, never "coming soon"`);
    assert.doesNotMatch(fal?.sub ?? "", /model\.soon|credit\.row\.unavailable/, credit);
  }
  const signedOutFal = rowsOf(await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), { credit: "signedOut" }), "sidebar-generation-provider").find((row) => row.value === "core:fal");
  assert.match(signedOutFal?.sub ?? "", /credit\.row\.signedOut/, "a signed-out credit row says so after its chip");
  const dev = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), { devUi: true, oauth: { status: "ready" } });
  const devLane = (id: string) => rowsOf(dev, "sidebar-generation-provider").find((row) => row.value === `core:${id}`);
  assert.deepEqual(devLane("oauth")?.chips, ["account"]);
  assert.deepEqual(devLane("fal")?.chips, ["credits"]);
  assert.deepEqual(devLane("comfy")?.chips, ["unverified"], "no capability backs ComfyUI");
  assert.deepEqual(devLane("nai")?.chips, [], "the development header says it, not a chip");
  assert.match(devLane("grok")?.sub ?? "", /capability\.billing\.subscription/, "the words follow the name in the list");
  assert.equal(devLane("oauth")?.sub, undefined, "the selected row leaves them to the strip beside the selects");
  const notReady = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane({ fal: "key-missing" }), { devUi: true });
  const notReadyFal = rowsOf(notReady, "sidebar-generation-provider").find((row) => row.value === "core:fal");
  assert.deepEqual(notReadyFal?.chips, ["credits"], "a lane that is not ready says so with its own badge, not 'coming soon'");
  assert.match(notReadyFal?.sub ?? "", /model\.laneKeyMissing/);
});

// fal is retired: the model list offers Seedream 5.5 as the one credit model, so a firm price, a start and no hint are shown by changing its hint.
const hinted = (hint?: { amount: number; basis: "firm" | "provisional" }): LaneCatalogSnapshot => {
  const catalog = everyLane();
  catalog.catalog!.fal!.creditHints = hint ? { "seedream-5-5": hint } : {};
  return catalog;
};

test("a credit model row states the price the lane catalog carries: each for a firm price, from for a start, nothing where the server states none", async () => {
  const subOf = async (catalog: LaneCatalogSnapshot, credit: "ready" | "signedOut" | "unavailable") => {
    const f = await render({ provider: "fal", imageModel: "seedream-5-5", modelCapabilities: capabilities }, catalog, { credit });
    return rowsOf(f, "sidebar-generation-model").find((row) => row.value === "seedream-5-5")?.sub ?? "";
  };
  const firm = hinted({ amount: 6, basis: "firm" });
  assert.match(await subOf(firm, "ready"), /credit\.row\.ready(?!From)/, "a firm price");
  assert.match(await subOf(hinted({ amount: 9, basis: "provisional" }), "ready"), /credit\.row\.readyFrom/, "a start is never said as a price");
  assert.doesNotMatch(await subOf(hinted(), "ready"), /credit\.row/, "a model with no hint says only that it uses credits");
  // A state that cannot price says the state, not a price, and a closed row says coming soon only.
  assert.match(await subOf(firm, "signedOut"), /credit\.row\.signedOut/);
  assert.doesNotMatch(await subOf(firm, "signedOut"), /credit\.row\.ready/);
  assert.equal(await subOf(firm, "unavailable"), "model.soon");
});

test("model rows carry the chips of their own capability, and a row nothing backs says it is not verified", async () => {
  const gpt = await render({ provider: "oauth", imageModel: "gpt-6-luna", modelCapabilities: capabilities }, everyLane(), { oauth: { status: "ready" } });
  const luna = rowsOf(gpt, "sidebar-generation-model").find((row) => row.value === "gpt-6-luna");
  assert.deepEqual(luna?.chips, ["account"]);
  const comfy = await render({ provider: "comfy", modelCapabilities: capabilities }, ready());
  assert.deepEqual(rowsOf(comfy, "sidebar-generation-model").find((row) => row.value === "cedar")?.chips, ["unverified"]);
});

test("picking an account lane whose account is not connected only selects it; the connection block is behind a button", async () => {
  const signedOut = await render({ provider: "grok", modelCapabilities: capabilities }, everyLane(), { oauth: { status: "auth_required" }, grok: { status: "ready" } });
  signedOut.controls["sidebar-generation-provider"].onChange("core:oauth");
  assert.deepEqual(plain(signedOut.calls), [["provider", "oauth"]], "a change event, which a keyboard fires just by moving through the list, opens nothing");
  assert.doesNotMatch(signedOut.markup, /gen-provider-model__connect/, "the selected Grok row is connected");
  const selected = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), { oauth: { status: "auth_required" } });
  assert.match(selected.markup, /<button[^>]*gen-provider-model__connect[^>]*>home\.connect\.action<\/button>/, "the selected row needs a connection");
  const compact = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), { oauth: { status: "auth_required" } }, { compact: true });
  assert.match(compact.markup, /gen-provider-model__connect/, "the phone bar has no chip strip but keeps the way to connect");
  for (const oauth of [{ status: "ready" }, { status: "starting" }]) {
    const quiet = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), { oauth });
    assert.doesNotMatch(quiet.markup, /gen-provider-model__connect/, `Codex ${oauth.status} says nothing`);
  }
});

test("the create form carries one connect button: its own hint speaks when no account is connected, the selector's when only this lane's is missing", async () => {
  const buttons = (markup: string) => markup.match(/gen-provider-model__connect/g)?.length ?? 0;
  const noAccount = { oauth: { status: "auth_required" }, grok: { status: "offline", reason: "login_required" } };
  const formNone = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), noAccount, { showChips: false, formConnectHint: true });
  assert.equal(buttons(formNone.markup), 0, "FormConnectHint owns the button while no account is connected");
  const wideNone = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), noAccount);
  assert.equal(buttons(wideNone.markup), 1, "the sidebar has no form hint, so the selector keeps its button");
  const onlyGrok = { oauth: { status: "auth_required" }, grok: { status: "ready" } };
  const formOne = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), onlyGrok, { showChips: false, formConnectHint: true });
  assert.equal(buttons(formOne.markup), 1, "one account is connected, so the form hint is silent and the selector's button stays");
});

test("a Grok status that is not 'login required' never asks for a connection", async () => {
  const chipsOfGrok = async (grok: { status: string; reason?: string }) => {
    const f = await render({ provider: "grok", modelCapabilities: capabilities }, everyLane(), { grok });
    return { chips: rowsOf(f, "sidebar-generation-provider").find((row) => row.value === "core:grok")?.chips, markup: f.markup };
  };
  const loggedOut = await chipsOfGrok({ status: "offline", reason: "login_required" });
  assert.deepEqual(loggedOut.chips, ["needsConnect"]);
  assert.match(loggedOut.markup, /gen-provider-model__connect/);
  for (const grok of [{ status: "offline" }, { status: "error", reason: "HTTP 500" }, { status: "no_image_model" }]) {
    const quiet = await chipsOfGrok(grok);
    assert.deepEqual(quiet.chips, ["account"], JSON.stringify(grok));
    assert.doesNotMatch(quiet.markup, /gen-provider-model__connect/, JSON.stringify(grok));
  }
});

test("the selected row's chips are drawn beside the selects where there is room, and kept in the closed control where there is not", async () => {
  const signedOut = { oauth: { status: "auth_required" } };
  const wide = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), signedOut);
  assert.match(wide.markup, /data-chip="needsConnect"/);
  assert.equal(rowsOf(wide, "sidebar-generation-provider").find((row) => row.value === "core:oauth")?.sub, undefined);
  const compact = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), signedOut, { compact: true });
  assert.doesNotMatch(compact.markup, /data-chip=/);
  assert.match(rowsOf(compact, "sidebar-generation-provider").find((row) => row.value === "core:oauth")?.sub ?? "", /model\.needsConnect/);
  const form = await render({ provider: "oauth", modelCapabilities: capabilities }, everyLane(), signedOut, { showChips: false });
  assert.doesNotMatch(form.markup, /data-chip=/, "the create form shows its own facts chips");
  assert.match(rowsOf(form, "sidebar-generation-provider").find((row) => row.value === "core:oauth")?.sub ?? "", /model\.needsConnect/);
});

// B3a: the rows read the credit state of the shared read (`AccountStatus.credits.state`), not the state of the last run (`creditRunStateNow`), which cannot tell
// ready from ready-in-beta (it answers "ready" for both): a beta account sees the beta on every credit row.
const priceLines = (f: Fixture, id: string) => Object.fromEntries(rowsOf(f, id).map((row) => [row.value, (row as { priceLine?: string | null }).priceLine ?? null]));
function withHints(basis: "firm" | "provisional" = "firm"): LaneCatalogSnapshot {
  const catalog = everyLane();
  catalog.catalog!.fal!.creditHints = { "seedream-5-5": { amount: 6, basis } };
  return catalog;
}

test("a credit row of a beta account says beta, in the model list and in the lane list; the same account out of beta does not", async () => {
  const state = { provider: "fal", imageModel: "seedream-5-5", modelCapabilities: capabilities };
  const beta = await render(state, withHints(), { credit: "readyBeta" });
  assert.equal(priceLines(beta, "sidebar-generation-model")["seedream-5-5"], "credit.row.readyBeta");
  assert.equal(priceLines(await render(state, withHints("provisional"), { credit: "readyBeta" }), "sidebar-generation-model")["seedream-5-5"], "credit.row.readyBetaFrom");
  assert.equal(priceLines(beta, "sidebar-generation-provider")["core:fal"], "credit.row.readyBetaNoPrice");
  const plain = await render(state, withHints(), { credit: "ready" });
  assert.equal(priceLines(plain, "sidebar-generation-model")["seedream-5-5"], "credit.row.ready");
  assert.equal(priceLines(await render(state, withHints("provisional"), { credit: "ready" }), "sidebar-generation-model")["seedream-5-5"], "credit.row.readyFrom");
  assert.equal(priceLines(plain, "sidebar-generation-provider")["core:fal"], "credit.row.readyNoPrice");
});

test("C1: every credit row the server states a price for shows it as each or from, and an account row says it uses no credits", async () => {
  const credit = await render({ provider: "fal", imageModel: "seedream-5-5", modelCapabilities: capabilities }, withHints(), { credit: "ready" });
  const hintedModels = ["seedream-5-5"];
  const lines = priceLines(credit, "sidebar-generation-model");
  for (const model of hintedModels) assert.match(lines[model] ?? "", /^credit\.row\.ready(From)?$/, model);
  const account = await render({ provider: "oauth", imageModel: "gpt-6-luna", modelCapabilities: capabilities }, everyLane(), { oauth: { status: "ready" } });
  const accountLines = Object.values(priceLines(account, "sidebar-generation-model")).filter((line) => line !== null);
  assert.ok(accountLines.length > 0);
  for (const line of accountLines) assert.equal(line, "No credits are used");
  // The default selection is a row of "my account": the lane the form starts on is not a credit row.
  const start = await render({ provider: "oauth", modelCapabilities: capabilities }, withHints(), { oauth: { status: "ready" }, credit: "ready" });
  const sections = plain(start.controls["sidebar-generation-provider"].groups) as Array<{ label?: string; items: Array<{ value: string }> }>;
  assert.equal(sections.find((section) => section.items.some((row) => row.value === "core:oauth"))?.label, "My account");
});
