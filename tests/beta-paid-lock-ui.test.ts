import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { CreditPlanAnswer } from '../shared/cloud/plans.ts';
import { buildServerModelCapabilities } from '../lib/modelCapabilities.ts';
import { creditContextOf } from '../ui/src/lib/creditPlanModel.ts';
import { planDialogModel, planOutcome } from '../ui/src/lib/runPlanDialogModel.ts';
import { creditsFalExact, labelOf, subscriptionOnly } from './fixtures/run-plan-dialog-plans.ts';
import { loadUiModule } from './_renderUi.ts';

const balance = { available: 100, granted: 100, held: 0, spent: 0, expired: 0, nextExpiry: null };
const ready: CreditPlanAnswer = { state: 'ready-beta', accountId: 'owner', balance, paymentsOpen: false, hasGrants: true, nextExpiring: null,
  view: { balance, enrollment: null, plans: [], addons: [], everGranted: false, nextExpiring: null } };
const capabilities = buildServerModelCapabilities(12).capabilities;
interface Page {
  render(answer: CreditPlanAnswer | null, locale: string, capabilities: unknown): { html: string; calls: string[] };
}

function renderer(dev = false): Promise<Page> {
  return loadUiModule<Page>(`
    import { createElement as h } from "react"; import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore"; import { t } from "./ui/src/i18n";
    import { setAnswer } from "./ui/src/hooks/useCreditPlan";
    import { noteCreditRunState, creditRunStateOf } from "./ui/src/lib/creditPlanModel";
    import { buildCoreLaneGroups, withChipText } from "./ui/src/lib/laneRows";
    import { changeProvider } from "./ui/src/components/genModelSelect/selectionHandlers";
    import { Select } from "./ui/src/components/controls/Select"; import { NodeCommandPalette } from "./ui/src/components/node-canvas/NodeCommandPalette";
    const command = (type, billing) => ({ type, billing, label: type, description: type, category: "generate",
      keywords: [], inputPorts: [], outputPorts: [], createData() { return {}; } });
    const commands = [command("fal-example", "fal"), command("video-generate", "subscription"), command("segment-map")];
    const put = answer => { setAnswer(answer); noteCreditRunState(creditRunStateOf(answer));
      Object.assign(useAppStore.getState(), { graphNodes: [], graphEdges: [] }); };
    export function render(answer, locale, capabilities) {
      put(answer); Object.assign(useAppStore.getState(), { locale, modelCapabilities: capabilities });
      globalThis.window = { innerWidth: 1440, innerHeight: 900 };
      const groups = withChipText(buildCoreLaneGroups({ t, devUi: ${dev}, capabilities, connectionOf: () => "connected",
        laneCatalog: { oauth: { status: "ready" }, fal: { status: "ready" } }, selectedLane: "oauth" }), t, null);
      const calls = [];
      for (const lane of ["fal", "oauth"]) changeProvider("core:" + lane, { setProvider: value => calls.push(value) });
      const html = renderToStaticMarkup(h("main", null, h(Select, { groups, value: "core:oauth", onChange() {} }),
        h(NodeCommandPalette, { open: true, anchor: { clientX: 10, clientY: 80 }, commands, onInsert() {}, onClose() {} })));
      return { html, calls };
    }`,
  [{ name: 'beta-fixtures', setup(build) {
    build.onResolve({ filter: /useCreditPlan$/ }, () => ({ path: 'answer', namespace: 'beta' }));
    build.onLoad({ filter: /.*/, namespace: 'beta' }, () => ({ loader: 'js', contents: 'let answer; export const setAnswer = value => { answer = value; }; export const useCreditPlan = () => answer;' }));
  } }], dev ? '{"DEV":true}' : '{}');
}

const escaped = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

test('product paid entries stay visible and locked until ready, and say which state locks them, across all cloud states and locales', async () => {
  const ui = await renderer();
  const reasons: Array<[CreditPlanAnswer | null, string]> = [
    [null, 'loading'], [{ state: 'signedOut' }, 'signedOut'], [{ state: 'error', code: 'OFFLINE' }, 'error'], [{ ...ready, creditAccess: false }, 'betaRequired'],
  ];
  for (const locale of ['ko', 'en', 'zh-Hans', 'zh-Hant']) {
    const dictionary = JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), 'utf8'));
    for (const [answer, state] of reasons) {
      const { html, calls } = ui.render(answer, locale, capabilities);
      // The lane row is chosen in every one of these states (the plan dialog answers); only the paid entries of the graph keep their lock.
      assert.deepEqual(calls, ['fal', 'oauth'], state);
      assert.doesNotMatch(html, /<option[^>]*value="core:fal"[^>]*disabled/, state);
      assert.match(html, /<button[^>]*id="[^"]*-fal-example"[^>]*disabled/, state);
      assert.ok(html.includes(escaped(dictionary.credit.row[state])), `${locale} ${state}: the lock says its state`);
      assert.ok(!html.includes(dictionary.model.soon), `${locale} ${state}: only an unavailable credit state is "coming soon"`);
      for (const command of ['video-generate', 'segment-map']) assert.doesNotMatch(html, new RegExp('<button[^>]*id="[^"]*-' + command + '"[^>]*disabled'));
    }
    // No cloud at all: the row cannot be asked (closed, "coming soon"), and the entries are not locked (the same truth table as before).
    const none = ui.render({ state: 'unavailable' }, locale, capabilities);
    assert.deepEqual(none.calls, ['oauth']);
    assert.match(none.html, /<option[^>]*value="core:fal"[^>]*disabled/);
    assert.ok(none.html.includes(dictionary.model.soon));
    for (const creditAccess of [undefined, true]) {
      const { html, calls } = ui.render({ ...ready, creditAccess }, locale, capabilities);
      assert.deepEqual(calls, ['fal', 'oauth']);
      assert.ok(!html.includes(dictionary.model.soon), 'a ready credit state is never "coming soon"');
    }
  }
});

test('product workflow credit plans block every context that is not an answer with the block that says what is missing, never "coming soon", without blocking subscription plans', () => {
  const blocks: Array<[CreditPlanAnswer | null, string]> = [[null, 'creditsUnknown'], [{ state: 'signedOut' }, 'signInRequired'], [{ state: 'error', code: 'OFFLINE' }, 'creditsUnknown'],
    [{ ...ready, creditAccess: false }, 'creditBetaRequired']];
  for (const [answer, blocked] of blocks) {
    for (const devUi of [false, true]) {
      const context = { labelOf, ...creditContextOf(answer, 100, devUi) };
      const model = planDialogModel(creditsFalExact(), context);
      assert.equal(model.blocked, blocked, `${JSON.stringify(answer)} devUi=${devUi}`);
      assert.equal(planOutcome(model, false), null, 'a blocked plan has no confirmation: nothing is sent (I1)');
      assert.equal(planDialogModel(subscriptionOnly(), context).blocked, null);
    }
  }
  assert.equal(planDialogModel(creditsFalExact(), { labelOf, ...creditContextOf(ready, 100, false) }).blocked, null);
});
