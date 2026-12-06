import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildServerModelCapabilities } from '../lib/modelCapabilities.ts';
import type { CreditPlanAnswer } from '../shared/cloud/plans.ts';
import { creditContextOf, creditRunStateOf, creditSurfaceStateOf, noteCreditRunState } from '../ui/src/lib/creditPlanModel.ts';
import { costLineOf, costLineStopsRun } from '../ui/src/lib/costLine.ts';
import { creditsRunnable } from '../ui/src/lib/modelRowChips.ts';
import { planDialogModel, planOutcome } from '../ui/src/lib/runPlanDialogModel.ts';
import { creditsFalExact, labelOf, subscriptionOnly } from './fixtures/run-plan-dialog-plans.ts';
import { loadUiModule } from './_renderUi.ts';

const answerOf = (creditAccess?: boolean): CreditPlanAnswer => {
  const balance = { available: 100, granted: 100, held: 0, spent: 0, expired: 0, nextExpiry: null };
  return { state: 'ready-beta', accountId: 'beta-account', balance, paymentsOpen: false, hasGrants: true, nextExpiring: null,
    view: { balance, enrollment: null, plans: [], addons: [], everGranted: false, nextExpiring: null },
    ...(creditAccess === undefined ? {} : { creditAccess }) };
};

for (const access of [undefined, true, false]) {
  test(`credit access ${String(access)} controls execution without changing subscription runs`, () => {
    const answer = answerOf(access), state = creditRunStateOf(answer);
    noteCreditRunState(state);
    try {
      assert.equal(state, access === false ? 'betaRequired' : 'ready');
      // A beta account without credit access is still asked: the form says so and the plan dialog blocks the credit step (I1).
      const surface = creditSurfaceStateOf(answer);
      const runnable = creditsRunnable({ laneReady: true, devUi: true, creditState: surface });
      assert.equal(runnable, true);
      const line = costLineOf({ billing: 'credits', count: 1, maximum: false, mpw: false, creditState: surface, creditsRunnable: runnable });
      assert.equal(costLineStopsRun(line), false);
      assert.deepEqual(line, access === false ? { kind: 'creditsState', state: 'betaRequired' } : { kind: 'credits', price: null });
      const context = { labelOf, ...creditContextOf(answer, 100) };
      const creditPlan = planDialogModel(creditsFalExact(), context);
      assert.equal(creditPlan.blocked, access === false ? 'creditBetaRequired' : null);
      assert.equal(planOutcome(creditPlan, false) === null, access === false);
      assert.equal(planDialogModel(subscriptionOnly(), context).blocked, null);
    } finally { noteCreditRunState('loading'); }
  });
}

interface UiResult {
  readonly html: string;
  readonly disabled: boolean | undefined;
  readonly calls: readonly string[];
}
type Ui = { render(answer: CreditPlanAnswer, locale: string, capabilities: unknown): UiResult };

async function renderer() {
  return loadUiModule<Ui>(`
    import { createElement as h } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { t } from "./ui/src/i18n";
    import { noteCreditRunState, creditRunStateOf } from "./ui/src/lib/creditPlanModel";
    import { setAnswer } from "./ui/src/hooks/useCreditPlan";
    import { buildCoreLaneGroups, withChipText } from "./ui/src/lib/laneRows";
    import { changeProvider } from "./ui/src/components/genModelSelect/selectionHandlers";
    import { Select } from "./ui/src/components/controls/Select";
    import { NodeCommandPalette } from "./ui/src/components/node-canvas/NodeCommandPalette";
    const command = billing => ({ type: billing === "fal" ? "fal-fixture" : "fixture-account", label: billing,
      description: billing, category: "generate", billing, keywords: [], inputPorts: [], outputPorts: [], createData() { return {}; } });
    export function render(answer, locale, capabilities) {
      Object.assign(useAppStore.getState(), { locale, modelCapabilities: capabilities });
      noteCreditRunState(creditRunStateOf(answer)); setAnswer(answer);
      globalThis.window = { innerWidth: 1440, innerHeight: 900 };
      const groups = withChipText(buildCoreLaneGroups({ t, devUi: false, capabilities,
        connectionOf: () => "connected", laneCatalog: { oauth: { status: "ready" }, fal: { status: "ready" } }, selectedLane: "oauth" }), t, null);
      const calls = [];
      for (const value of ["core:fal", "core:oauth"]) changeProvider(value, { setProvider: value => calls.push(value) });
      const html = renderToStaticMarkup(h("main", null,
        h(Select, { groups, value: "core:oauth", onChange() {} }),
        h(NodeCommandPalette, { open: true, anchor: { clientX: 10, clientY: 80 }, commands: [command("fal"), command("subscription")], onInsert() {}, onClose() {} })));
      return { html, disabled: groups.flatMap(g => g.items).find(i => i.value === "core:fal").disabled, calls };
    }`,
  [{ name: 'credit-answer-fixture', setup(build) {
    build.onResolve({ filter: /useCreditPlan$/ }, () => ({ path: 'credit-answer', namespace: 'fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ loader: 'js',
      contents: 'let answer; export const setAnswer = value => { answer = value; }; export const useCreditPlan = () => answer;' }));
  } }]);
}

test('beta credit rows can be chosen and say the beta needs registering; the node entries stay locked; subscription rows remain selectable', async () => {
  const ui = await renderer(), capabilities = buildServerModelCapabilities(12).capabilities;
  for (const locale of ['ko', 'en', 'zh-Hans', 'zh-Hant']) {
    const dictionary = JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), 'utf8'));
    const locked = ui.render(answerOf(false), locale, capabilities);
    assert.equal(locked.disabled, undefined, 'the row is chosen; the plan dialog answers the beta (C3)');
    assert.deepEqual(locked.calls, ['fal', 'oauth']);
    assert.doesNotMatch(locked.html, /<option[^>]*value="core:fal"[^>]*disabled/);
    assert.match(locked.html, /<button[^>]*id="[^"]*-fal-fixture"[^>]*disabled/, 'a paid node entry keeps its lock (the same truth table)');
    assert.ok(locked.html.includes(dictionary.credit.row.betaRequired));
    assert.ok(!locked.html.includes(dictionary.model.soon), 'a beta lock is not "coming soon"');
    assert.doesNotMatch(locked.html, /<button[^>]*id="[^"]*-fixture-account"[^>]*disabled/);
    for (const access of [undefined, true]) {
      const unlocked = ui.render(answerOf(access), locale, capabilities);
      assert.equal(unlocked.disabled, undefined);
      assert.deepEqual(unlocked.calls, ['fal', 'oauth']);
      assert.doesNotMatch(unlocked.html, /<button[^>]*id="[^"]*-fal-fixture"[^>]*disabled/);
    }
  }
});
